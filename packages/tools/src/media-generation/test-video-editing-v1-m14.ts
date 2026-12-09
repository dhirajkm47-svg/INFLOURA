import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  MediaObjectAlreadyExistsError,
  MediaStorageSecurityError,
  MediaStorageTransientError,
  MediaUploadSizeExceededError,
  R2ClockSkewError,
  R2ConditionalUnsupportedError,
  R2MediaObjectStore,
  R2_OPERATION_RETRY_POLICY,
  MAX_R2_SINGLE_PUT_BYTES,
} from './index.js';

export async function runVideoEditingV1M14Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m14-'));
  let passed = 0;
  const total = 7;

  try {
    // 1. Bounded exponential retry + Retry-After + jitter on idempotent GET/PUT_BUFFER/COPY
    {
      const delays: number[] = [];
      let attempts = 0;
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-m14',
        accessKeyId: 'ak_m14',
        secretAccessKey: 'sk_m14_secret_value',
        scratchRootDir: path.join(tmpRoot, 's1'),
        retryMaxAttempts: 3,
        retryBaseDelayMs: 100,
        retryMaxDelayMs: 5000,
        retryTotalBudgetMs: 10000,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
        randomFn: () => 0.5,
        fetchFn: async (_input, init) => {
          attempts++;
          const method = (init?.method ?? 'GET').toUpperCase();
          if (method === 'GET' && attempts === 1) {
            return new Response('<Error><Code>SlowDown</Code><Message>Rate limited</Message></Error>', {
              status: 429,
              headers: { 'retry-after': '1' },
            });
          }
          if (method === 'GET' && attempts === 2) {
            return new Response('<Error><Code>ServiceUnavailable</Code><Message>Temp 503</Message></Error>', {
              status: 503,
            });
          }
          return new Response(Buffer.from('recovered-payload'), {
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-length': '17' },
          });
        },
      });

      const res = await r2.get('workspaces/default/assets/retry-ok.mp4');
      assert.ok(res);
      assert.equal(res.body.toString('utf8'), 'recovered-payload');
      assert.equal(attempts, 3);
      assert.equal(delays.length, 2);
      assert.equal(delays[0], 1000); // Retry-After: 1s respected
      assert.ok(delays[1]! >= 100 && delays[1]! <= 200); // 100 * 2^1 * 0.75 = 150
      passed++;
    }

    // 2. Retry exhaustion vs non-retryable 401/403 & non-idempotent live stream upload
    {
      let nonIdempCalls = 0;
      let spoolCalls = 0;
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-m14',
        accessKeyId: 'ak_m14',
        secretAccessKey: 'sk_m14_secret_value',
        scratchRootDir: path.join(tmpRoot, 's2'),
        retryMaxAttempts: 3,
        sleepFn: async () => undefined,
        fetchFn: async (_input, init) => {
          const method = (init?.method ?? 'GET').toUpperCase();
          if (method === 'HEAD') {
            return new Response(null, { status: 404 });
          }
          if (method === 'DELETE') {
            return new Response(null, { status: 404 });
          }
          const hdrs = new Headers(init?.headers);
          if (hdrs.get('x-amz-content-sha256') === 'UNSIGNED-PAYLOAD') {
            nonIdempCalls++;
            return new Response('<Error><Code>InternalError</Code><Message>500 once</Message></Error>', {
              status: 500,
            });
          }
          spoolCalls++;
          if (spoolCalls === 1) {
            throw new Error('ECONNRESET socket hang up');
          }
          return new Response(null, { status: 200, headers: { etag: '"ok"' } });
        },
      });

      // Live ReadableStream with expectedBytes NEVER retries on transient error
      assert.equal(R2_OPERATION_RETRY_POLICY.PUT_STAGED_STREAM.retryableOnTransient, false);
      assert.equal(R2_OPERATION_RETRY_POLICY.PUT_STAGED_SPOOL.retryableOnTransient, true);
      await assert.rejects(
        () =>
          r2.putStreamToStaging({
            stagingKey: '.tmp/default/a1/tok1.part',
            stream: Readable.from([Buffer.from('hello')]),
            maxBytes: 100,
            expectedBytes: 5,
          }),
        MediaStorageTransientError
      );
      assert.equal(nonIdempCalls, 1);

      // Spooled unknown-length stream safely reopens spool file and retries
      const spooled = await r2.putStreamToStaging({
        stagingKey: '.tmp/default/a2/tok2.part',
        stream: Readable.from([Buffer.from('hello-spool')]),
        maxBytes: 100,
      });
      assert.equal(spooled.sizeBytes, 11);
      assert.equal(spoolCalls, 2);
      passed++;
    }

    // 3. Conditional staging promotion (If-None-Match: *, 412 conflict, duplicate rejection, 501 blocker)
    {
      const objects = new Map<string, Buffer>([['.tmp/ws_1/a1/src.part', Buffer.from('media-bytes')]]);
      let simulateConcurrentCreate = true;
      let forceUnsupportedConditional = false;
      const capturedHeaders: Record<string, string>[] = [];

      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-cond',
        accessKeyId: 'ak_c',
        secretAccessKey: 'sk_c',
        scratchRootDir: path.join(tmpRoot, 's3'),
        retryMaxAttempts: 2,
        sleepFn: async () => undefined,
        fetchFn: async (input, init) => {
          const url = new URL(typeof input === 'string' ? input : input.toString());
          const key = url.pathname.replace(/^\/infloura-cond\//, '');
          const method = (init?.method ?? 'GET').toUpperCase();
          const hdrs: Record<string, string> = {};
          new Headers(init?.headers).forEach((v, k) => {
            hdrs[k.toLowerCase()] = v;
          });
          capturedHeaders.push(hdrs);

          if (method === 'HEAD') {
            const obj = objects.get(key);
            return obj
              ? new Response(null, { status: 200, headers: { 'content-length': String(obj.byteLength) } })
              : new Response(null, { status: 404 });
          }

          if (method === 'PUT' && hdrs['x-amz-copy-source']) {
            assert.equal(hdrs['if-none-match'], '*');
            assert.ok(hdrs['authorization']?.includes('if-none-match'));
            if (forceUnsupportedConditional) {
              return new Response(
                '<Error><Code>NotImplemented</Code><Message>If-None-Match unsupported</Message></Error>',
                { status: 501 }
              );
            }
            if (simulateConcurrentCreate) {
              simulateConcurrentCreate = false;
              objects.set(key, Buffer.from('winner'));
              return new Response(
                '<Error><Code>PreconditionFailed</Code><Message>Conditional conflict</Message></Error>',
                { status: 412 }
              );
            }
            if (objects.has(key)) {
              return new Response(
                '<Error><Code>PreconditionFailed</Code><Message>Already exists</Message></Error>',
                { status: 412 }
              );
            }
            objects.set(key, Buffer.from('media-bytes'));
            return new Response('<CopyObjectResult><ETag>"c1"</ETag></CopyObjectResult>', { status: 200 });
          }

          if (method === 'DELETE') {
            objects.delete(key);
            return new Response(null, { status: 204 });
          }
          return new Response(null, { status: 404 });
        },
      });

      // Concurrent 412 race even after HEAD reported absent maps to MediaObjectAlreadyExistsError
      await assert.rejects(
        () =>
          r2.commitStagedObject({
            stagingKey: '.tmp/ws_1/a1/src.part',
            storageKey: 'workspaces/ws_1/assets/a1/race.bin',
            contentType: 'video/mp4',
          }),
        MediaObjectAlreadyExistsError
      );

      // Unsupported conditional semantics fails closed with R2ConditionalUnsupportedError
      forceUnsupportedConditional = true;
      await assert.rejects(
        () =>
          r2.commitStagedObject({
            stagingKey: '.tmp/ws_1/a1/src.part',
            storageKey: 'workspaces/ws_1/assets/a1/unsupported.bin',
            contentType: 'video/mp4',
          }),
        R2ConditionalUnsupportedError
      );
      forceUnsupportedConditional = false;

      // Fresh clean destination commits atomically and prevents duplicate retry
      const cleanCommit = await r2.commitStagedObject({
        stagingKey: '.tmp/ws_1/a1/src.part',
        storageKey: 'workspaces/ws_1/assets/a1/final.bin',
        contentType: 'video/mp4',
      });
      assert.equal(cleanCommit.sizeBytes, 11);
      assert.ok(capturedHeaders.some((h) => h['if-none-match'] === '*'));
      passed++;
    }

    // 4. Clock-skew classification & boundary tests with injected clockFn (zero secret leaks)
    {
      const secret = 'sk_super_secret_clock_99';
      let clockDate = new Date('2026-12-03T12:00:00.000Z');
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-skew',
        accessKeyId: 'ak_clock_99',
        secretAccessKey: secret,
        scratchRootDir: path.join(tmpRoot, 's4'),
        clockFn: () => clockDate,
        fetchFn: async () =>
          new Response(
            `<Error><Code>RequestTimeTooSkewed</Code><Message>Diff too big Signature=deadbeef ${secret}</Message><ServerTime>2026-12-03T12:30:00Z</ServerTime><MaxAllowedSkewMilliseconds>900000</MaxAllowedSkewMilliseconds></Error>`,
            { status: 403 }
          ),
      });

      await assert.rejects(
        () => r2.head('workspaces/default/assets/skew.mp4'),
        (err: unknown) => {
          assert.ok(err instanceof R2ClockSkewError);
          assert.equal(err.serverTime, '2026-12-03T12:30:00Z');
          assert.equal(err.maxAllowedSkewMs, 900000);
          assert.ok(!err.message.includes(secret));
          assert.ok(!err.message.includes('deadbeef'));
          return true;
        }
      );

      // Invalid Date clock fails closed cleanly
      clockDate = new Date('invalid-date');
      await assert.rejects(() => r2.head('workspaces/default/assets/skew.mp4'), R2ClockSkewError);
      passed++;
    }

    // 5. Readiness check: disabled/unverified vs reachable vs auth_error vs unavailable
    {
      let probeCalls = 0;
      let mode: 'ok' | 'auth' | 'down' | 'skew' = 'ok';
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-ready',
        accessKeyId: 'ak_ready',
        secretAccessKey: 'sk_ready_secret',
        keyPrefix: 'staging',
        scratchRootDir: path.join(tmpRoot, 's5'),
        fetchFn: async () => {
          probeCalls++;
          if (mode === 'auth') return new Response('<Error><Code>AccessDenied</Code><Message>sk_ready_secret bad</Message></Error>', { status: 403 });
          if (mode === 'skew') return new Response('<Error><Code>RequestTimeTooSkewed</Code></Error>', { status: 403 });
          if (mode === 'down') return new Response('<Error><Code>ServiceUnavailable</Code></Error>', { status: 503 });
          return new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>', { status: 200 });
        },
      });

      const unverified = await r2.checkReadiness({ probeNetwork: false });
      assert.equal(unverified.state, 'CONFIGURED_UNVERIFIED');
      assert.equal(unverified.probeExecuted, false);
      assert.equal(probeCalls, 0);

      assert.equal((await r2.checkReadiness({ probeNetwork: true })).state, 'REACHABLE');
      assert.equal(probeCalls, 1);

      mode = 'auth';
      const authRes = await r2.checkReadiness({ probeNetwork: true });
      assert.equal(authRes.state, 'AUTH_ERROR');
      assert.ok(!authRes.detail?.includes('sk_ready_secret'));

      mode = 'skew';
      assert.equal((await r2.checkReadiness({ probeNetwork: true })).state, 'CLOCK_SKEWED');

      mode = 'down';
      assert.equal((await r2.checkReadiness({ probeNetwork: true })).state, 'UNAVAILABLE');
      passed++;
    }

    // 6. Total retry budget bounds wall-clock exhaustion cleanly
    {
      let calls = 0;
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-budget',
        accessKeyId: 'ak_b',
        secretAccessKey: 'sk_b',
        scratchRootDir: path.join(tmpRoot, 's6'),
        retryMaxAttempts: 5,
        retryBaseDelayMs: 50,
        retryTotalBudgetMs: 100,
        sleepFn: async (ms) => {
          assert.ok(ms <= 100);
          await new Promise((r) => setTimeout(r, 60));
        },
        fetchFn: async () => {
          calls++;
          return new Response('<Error><Code>SlowDown</Code></Error>', { status: 429 });
        },
      });

      await assert.rejects(() => r2.head('workspaces/default/assets/b.mp4'), MediaStorageTransientError);
      assert.ok(calls >= 2 && calls < 5); // Budget terminated loop before all 5 attempts
      passed++;
    }

    // 7. Large upload 5 GiB boundary enforcement + workspace isolation invariant
    {
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-cap',
        accessKeyId: 'ak_cap',
        secretAccessKey: 'sk_cap',
        scratchRootDir: path.join(tmpRoot, 's7'),
        fetchFn: async () => new Response(null, { status: 404 }),
      });

      await assert.rejects(
        () =>
          r2.putStreamToStaging({
            stagingKey: '.tmp/default/a1/huge.part',
            stream: Readable.from([]),
            maxBytes: MAX_R2_SINGLE_PUT_BYTES + 1,
          }),
        MediaUploadSizeExceededError
      );
      await assert.rejects(
        () => r2.forWorkspace('ws_1').head('workspaces/ws_2/assets/x.mp4'),
        MediaStorageSecurityError
      );
      passed++;
    }

    return {
      success: true,
      testsPassed: passed,
      totalTests: total,
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m14.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m14.js')
) {
  runVideoEditingV1M14Tests()
    .then((r) => {
      console.log('M14 R2 Hardening Tests PASSED:', JSON.stringify(r));
      process.exit(0);
    })
    .catch((err) => {
      console.error('M14 R2 Hardening Tests FAILED:', err);
      process.exit(1);
    });
}
