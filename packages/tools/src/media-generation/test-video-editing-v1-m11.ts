import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteMediaAssetRepository,
  SqliteVideoEditingJobRepository,
  SqliteVideoEdlRepository,
  SqliteVideoProjectRepository,
  SqliteVideoQualityEvaluationRepository,
  SqliteVideoRenderOutputRepository,
  SqliteVideoRevisionProposalRepository,
  SqliteVideoScenePlanRepository,
} from '@infloura/database';
import { VideoEdlV1Schema } from '@infloura/schemas';
import {
  AudioSubtitleAnalyzer,
  ActiveUploadWriterRegistry,
  ControlledRevisionEngine,
  FfmpegFrameExtractor,
  LocalFilesystemMediaObjectStore,
  LocalScratchWorkspace,
  MediaObjectAlreadyExistsError,
  MediaStorageRangeError,
  MediaStorageSecurityError,
  MediaStorageTimeoutError,
  MediaStorageTransientError,
  MediaUploadAbortedError,
  MediaUploadSizeExceededError,
  MediaValidationRunner,
  PostRenderQualityEvaluator,
  R2ConfigurationError,
  R2MediaObjectStore,
  UploadIngestionCoordinator,
  VideoEdlCompiler,
  VideoProjectRenderService,
  createMediaObjectStoreFromConfig,
  type IFfmpegBinaryResolver,
  type ResolvedFfmpegBinaries,
} from './index.js';

function buildValidMp4Bytes(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

function buildValidPngBytes(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1080, 0);
  ihdrData.writeUInt32BE(1920, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const crc = Buffer.alloc(4);
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, crc, iend]);
}

function createStubBinaries(): IFfmpegBinaryResolver {
  return {
    async resolveBinaries(): Promise<ResolvedFfmpegBinaries> {
      return {
        ffmpegPath: 'C:\\mock\\ffmpeg.exe',
        ffprobePath: 'C:\\mock\\ffprobe.exe',
        source: 'EXPLICIT',
      };
    },
    async checkAvailability() {
      return {
        isAvailable: true,
        binaries: {
          ffmpegPath: 'C:\\mock\\ffmpeg.exe',
          ffprobePath: 'C:\\mock\\ffprobe.exe',
          source: 'EXPLICIT',
        },
      };
    },
  };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface StoredMockR2Object {
  body: Buffer;
  contentType: string;
  metadata: Record<string, string>;
  etag: string;
  lastModified: string;
}

/**
 * Deterministic mocked R2 S3 HTTP transport verifying SigV4 headers, pagination, Range,
 * CopyObject, error sanitization, and streaming backpressure with ZERO live network calls.
 */
function createMockR2Transport(options?: { maxPageKeys?: number }) {
  const buckets = new Map<string, Map<string, StoredMockR2Object>>();
  const requests: Array<{
    method: string;
    path: string;
    query: string;
    headers: Record<string, string>;
  }> = [];

  let forceStatusError: { status: number; code: string; message: string; remaining?: number } | null = null;
  let forceMidStreamErrorKey: string | null = null;
  let forceLoopToken = false;
  let slowGetDelayMs = 0;

  const getBucket = (bucket: string) => {
    let map = buckets.get(bucket);
    if (!map) {
      map = new Map();
      buckets.set(bucket, map);
    }
    return map;
  };

  const fetchFn: typeof fetch = async (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const hdrObj: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      hdrObj[k.toLowerCase()] = v;
    });
    requests.push({ method, path: u.pathname, query: u.search, headers: hdrObj });

    // Every request must carry AWS4-HMAC-SHA256 Authorization & x-amz-date & x-amz-content-sha256
    assert.ok(hdrObj['authorization']?.startsWith('AWS4-HMAC-SHA256 Credential='));
    assert.ok(hdrObj['x-amz-date']);
    assert.ok(hdrObj['x-amz-content-sha256']);

    if (forceStatusError) {
      const { status, code, message } = forceStatusError;
      if (forceStatusError.remaining !== undefined && forceStatusError.remaining > 1) {
        forceStatusError.remaining -= 1;
      } else {
        forceStatusError = null;
      }
      return new Response(
        `<Error><Code>${escapeXml(code)}</Code><Message>${escapeXml(message)}</Message></Error>`,
        { status, headers: { 'content-type': 'application/xml' } }
      );
    }

    const parts = u.pathname.replace(/^\/+/, '').split('/');
    const bucketName = decodeURIComponent(parts[0] ?? '');
    const keyParts = parts.slice(1).map((p) => decodeURIComponent(p));
    const objectKey = keyParts.join('/');
    const bucket = getBucket(bucketName);

    // ListObjectsV2
    if (method === 'GET' && keyParts.length === 0 && u.searchParams.get('list-type') === '2') {
      const prefix = u.searchParams.get('prefix') ?? '';
      const token = u.searchParams.get('continuation-token');
      const maxKeys = Math.min(options?.maxPageKeys ?? 1000, Number(u.searchParams.get('max-keys') ?? '1000'));
      const matching = Array.from(bucket.entries())
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

      const startIdx = token ? Number(token) : 0;
      const slice = matching.slice(startIdx, startIdx + maxKeys);
      const isTruncated = startIdx + maxKeys < matching.length || forceLoopToken;
      const nextToken = forceLoopToken
        ? token || 'loop_tok_1'
        : isTruncated
          ? String(startIdx + maxKeys)
          : '';

      const contentsXml = slice
        .map(
          ([k, obj]) =>
            `<Contents><Key>${escapeXml(k)}</Key><Size>${obj.body.byteLength}</Size><LastModified>${escapeXml(
              obj.lastModified
            )}</LastModified></Contents>`
        )
        .join('');

      const xml =
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>` +
        `<IsTruncated>${isTruncated ? 'true' : 'false'}</IsTruncated>` +
        (nextToken ? `<NextContinuationToken>${escapeXml(nextToken)}</NextContinuationToken>` : '') +
        contentsXml +
        `</ListBucketResult>`;
      return new Response(xml, { status: 200, headers: { 'content-type': 'application/xml' } });
    }

    // PUT CopyObject
    if (method === 'PUT' && hdrObj['x-amz-copy-source']) {
      const rawSrc = hdrObj['x-amz-copy-source'].replace(/^\/+/, '');
      const srcParts = rawSrc.split('/');
      const srcBucket = decodeURIComponent(srcParts[0] ?? '');
      const srcKey = srcParts.slice(1).map((p) => decodeURIComponent(p)).join('/');
      const srcObj = getBucket(srcBucket).get(srcKey);
      if (!srcObj) {
        return new Response(`<Error><Code>NoSuchKey</Code><Message>Source missing</Message></Error>`, {
          status: 404,
        });
      }
      const copiedBuf = Buffer.from(srcObj.body);
      const etag = crypto.createHash('md5').update(copiedBuf).digest('hex');
      bucket.set(objectKey, {
        body: copiedBuf,
        contentType: hdrObj['content-type'] || srcObj.contentType,
        metadata: { ...srcObj.metadata },
        etag,
        lastModified: new Date().toISOString(),
      });
      return new Response(`<CopyObjectResult><ETag>"${etag}"</ETag></CopyObjectResult>`, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }

    // PUT Object (buffered or streaming)
    if (method === 'PUT') {
      const chunks: Buffer[] = [];
      if (init?.body) {
        if (Buffer.isBuffer(init.body) || init.body instanceof Uint8Array) {
          chunks.push(Buffer.from(init.body));
        } else if (typeof (init.body as any).getReader === 'function') {
          const reader = (init.body as ReadableStream<Uint8Array>).getReader();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) chunks.push(Buffer.from(value));
          }
        }
      }
      const body = Buffer.concat(chunks);
      const declaredLen = hdrObj['content-length'] !== undefined ? Number(hdrObj['content-length']) : undefined;
      if (declaredLen !== undefined && declaredLen !== body.byteLength) {
        return new Response('<Error><Code>IncompleteBody</Code><Message>Content-Length mismatch</Message></Error>', {
          status: 400,
        });
      }
      const meta: Record<string, string> = {};
      for (const [hk, hv] of Object.entries(hdrObj)) {
        if (hk.startsWith('x-amz-meta-')) {
          meta[hk.slice('x-amz-meta-'.length)] = hv;
        }
      }
      const etag = crypto.createHash('md5').update(body).digest('hex');
      bucket.set(objectKey, {
        body,
        contentType: hdrObj['content-type'] || 'application/octet-stream',
        metadata: meta,
        etag,
        lastModified: new Date().toISOString(),
      });
      return new Response(null, { status: 200, headers: { etag: `"${etag}"` } });
    }

    if (method === 'HEAD') {
      const found = bucket.get(objectKey);
      if (!found) return new Response(null, { status: 404 });
      return new Response(null, {
        status: 200,
        headers: {
          'content-length': String(found.body.byteLength),
          'content-type': found.contentType,
          etag: `"${found.etag}"`,
        },
      });
    }

    if (method === 'GET') {
      const found = bucket.get(objectKey);
      if (!found) {
        return new Response('<Error><Code>NoSuchKey</Code><Message>Not found</Message></Error>', { status: 404 });
      }
      const total = found.body.byteLength;
      let start = 0;
      let end = total - 1;
      let isPartial = false;

      if (hdrObj['range']) {
        const rm = /^bytes=(\d+)-(\d*)$/i.exec(hdrObj['range']);
        if (!rm) return new Response(null, { status: 416 });
        start = Number(rm[1]);
        end = rm[2] ? Math.min(total - 1, Number(rm[2])) : total - 1;
        if (total === 0 || start >= total || end < start) {
          return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } });
        }
        isPartial = true;
      }

      const slice = found.body.subarray(start, end + 1);
      const delay = slowGetDelayMs;
      const failMid = forceMidStreamErrorKey === objectKey;
      const sig = init?.signal;

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const half = Math.max(1, Math.floor(slice.byteLength / 2));
          if (sig?.aborted) {
            controller.error(new Error('Aborted'));
            return;
          }
          controller.enqueue(new Uint8Array(slice.subarray(0, half)));
          if (delay > 0) {
            await new Promise((r) => setTimeout(r, delay));
          }
          if (sig?.aborted) {
            controller.error(new Error('Aborted'));
            return;
          }
          if (failMid) {
            controller.error(new Error('Simulated R2 stream interruption'));
            return;
          }
          if (half < slice.byteLength) {
            controller.enqueue(new Uint8Array(slice.subarray(half)));
          }
          controller.close();
        },
      });

      return new Response(stream, {
        status: isPartial ? 206 : 200,
        headers: {
          'content-type': found.contentType,
          'content-length': String(slice.byteLength),
          ...(isPartial ? { 'content-range': `bytes ${start}-${end}/${total}` } : {}),
        },
      });
    }

    if (method === 'DELETE') {
      const existed = bucket.delete(objectKey);
      return new Response(null, { status: existed ? 204 : 404 });
    }

    return new Response(null, { status: 405 });
  };

  return {
    fetchFn,
    buckets,
    requests,
    setForceStatusError: (err: { status: number; code: string; message: string; remaining?: number } | null) => {
      forceStatusError = err;
    },
    setForceMidStreamErrorKey: (k: string | null) => {
      forceMidStreamErrorKey = k;
    },
    setSlowGetDelayMs: (ms: number) => {
      slowGetDelayMs = ms;
    },
    setForceLoopToken: (b: boolean) => {
      forceLoopToken = b;
    },
  };
}

export async function runVideoEditingV1M11Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 8;

  console.log('\nRunning AI Video Editing V1 Milestone 11 Cloudflare R2 Storage Adapter Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m11-'));

  try {
    // 1. Provider default (`local`), explicit `r2` selection, and fail-closed config/credential validation
    {
      const def = createMediaObjectStoreFromConfig({ localRootDir: path.join(tmpRoot, 'local-def') });
      assert.equal(def.provider, 'local');
      assert.ok(def.store instanceof LocalFilesystemMediaObjectStore);

      assert.throws(() => createMediaObjectStoreFromConfig({ provider: 'r2' }), R2ConfigurationError);
      assert.throws(
        () =>
          createMediaObjectStoreFromConfig({
            provider: 'r2',
            r2: { bucket: 'valid-bucket', accountId: 'acct12345678' },
          }),
        R2ConfigurationError
      );
      assert.throws(
        () =>
          createMediaObjectStoreFromConfig({
            provider: 'r2',
            r2: {
              bucket: 'Invalid_Bucket!',
              accountId: 'acct12345678',
              accessKeyId: 'ak_secret_value_1',
              secretAccessKey: 'sk_secret_value_1',
            },
          }),
        R2ConfigurationError
      );
      assert.throws(
        () =>
          createMediaObjectStoreFromConfig({
            provider: 'r2',
            r2: {
              bucket: 'infloura-media',
              endpoint: 'http://insecure.r2.example.com',
              accessKeyId: 'ak_secret_value_1',
              secretAccessKey: 'sk_secret_value_1',
            },
          }),
        R2ConfigurationError
      );
      assert.throws(
        () =>
          createMediaObjectStoreFromConfig({
            provider: 'r2',
            r2: {
              bucket: 'infloura-media',
              endpoint: 'https://user:pass@example.com',
              accessKeyId: 'ak_secret_value_1',
              secretAccessKey: 'sk_secret_value_1',
            },
          }),
        R2ConfigurationError
      );

      const selected = createMediaObjectStoreFromConfig({
        provider: 'r2',
        r2: {
          accountId: 'acct12345678',
          bucket: 'infloura-media-test',
          accessKeyId: 'ak_test_key_0001',
          secretAccessKey: 'sk_test_secret_0001',
          keyPrefix: 'env/dev',
          scratchRootDir: path.join(tmpRoot, 'r2-cfg-scratch'),
        },
      });
      assert.equal(selected.provider, 'r2');
      assert.ok(selected.store instanceof R2MediaObjectStore);
      assert.equal(selected.store.endpointUrl, 'https://acct12345678.r2.cloudflarestorage.com');
      assert.equal(selected.store.region, 'auto');
      assert.equal(selected.store.keyPrefix, 'env/dev');
      testsPassed++;
    }

    // 2. Object CRUD, Content-Type/metadata preservation, missing objects, & error secret sanitization
    {
      const mock = createMockR2Transport();
      const testSecret = 'r2_super_secret_token_999';
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-media',
        accessKeyId: 'ak_test_id_999',
        secretAccessKey: testSecret,
        keyPrefix: 'media-root',
        scratchRootDir: path.join(tmpRoot, 'scratch-crud'),
        fetchFn: mock.fetchFn,
        clockFn: () => new Date('2026-12-02T12:00:00.000Z'),
      });

      const key = 'workspaces/default/assets/video-1.mp4';
      const payload = buildValidMp4Bytes();
      const putRes = await r2.put({
        objectKey: key,
        body: payload,
        contentType: 'video/mp4',
        metadata: { workspace_tag: 'alpha' },
      });
      assert.equal(putRes.sizeBytes, payload.byteLength);
      assert.ok(putRes.etag);
      // Verify physical key in bucket uses keyPrefix cleanly
      assert.ok(mock.buckets.get('infloura-media')!.has(`media-root/${key}`));

      const head = await r2.head(key);
      assert.ok(head);
      assert.equal(head.contentType, 'video/mp4');
      assert.equal(head.sizeBytes, payload.byteLength);
      assert.equal(await r2.exists(key), true);

      const got = await r2.get(key);
      assert.ok(got);
      assert.deepEqual(got.body, payload);
      assert.equal(got.contentType, 'video/mp4');

      // Missing object returns null / false cleanly
      assert.equal(await r2.head('workspaces/default/assets/missing.mp4'), null);
      assert.equal(await r2.get('workspaces/default/assets/missing.mp4'), null);
      assert.equal(await r2.delete('workspaces/default/assets/missing.mp4'), false);
      assert.equal(await r2.exists('workspaces/default/assets/missing.mp4'), false);

      // Provider 403/500 error scrubs any leaked credentials/signatures
      mock.setForceStatusError({
        status: 403,
        code: 'SignatureDoesNotMatch',
        message: `Denied for ak_test_id_999 using ${testSecret} Signature=abcdef123456`,
      });
      await assert.rejects(
        () => r2.head(key),
        (err: unknown) => {
          assert.ok(err instanceof MediaStorageSecurityError);
          assert.ok(!err.message.includes(testSecret));
          assert.ok(!err.message.includes('ak_test_id_999'));
          assert.ok(!err.message.includes('abcdef123456'));
          return true;
        }
      );

      mock.setForceStatusError({
        status: 500,
        code: 'InternalError',
        message: 'Transient R2 backend error',
        remaining: 5,
      });
      await assert.rejects(() => r2.get(key), MediaStorageTransientError);

      assert.equal(await r2.delete(key), true);
      assert.equal(await r2.exists(key), false);
      testsPassed++;
    }

    // 3. Streaming Upload (known & unknown size), Staging Commit (no overwrite), Range Stream (206/416), & Pagination
    {
      const mock = createMockR2Transport({ maxPageKeys: 2 });
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-stream',
        accessKeyId: 'ak_stream',
        secretAccessKey: 'sk_stream',
        keyPrefix: 'tenant',
        scratchRootDir: path.join(tmpRoot, 'scratch-stream'),
        fetchFn: mock.fetchFn,
      });

      const mp4 = buildValidMp4Bytes();
      const stagingKey = '.tmp/default/asset_s1/v1_tok1.part';
      const storageKey = 'workspaces/default/assets/asset_s1/v1_tok1.bin';

      const staged = await r2.putStreamToStaging({
        stagingKey,
        stream: Readable.from([mp4.subarray(0, 12), mp4.subarray(12)]),
        maxBytes: 100_000,
        expectedBytes: mp4.byteLength,
      });
      assert.equal(staged.sizeBytes, mp4.byteLength);

      // Unknown-length stream spools safely via scratch and cleans up spool dir
      const unknownStagingKey = '.tmp/default/asset_s2/v1_tok2.part';
      const stagedUnknown = await r2.putStreamToStaging({
        stagingKey: unknownStagingKey,
        stream: Readable.from(mp4),
        maxBytes: 100_000,
      });
      assert.equal(stagedUnknown.sizeBytes, mp4.byteLength);

      // No overwrite on existing staging key
      await assert.rejects(
        () =>
          r2.putStreamToStaging({
            stagingKey,
            stream: Readable.from(mp4),
            maxBytes: 100_000,
            expectedBytes: mp4.byteLength,
          }),
        MediaObjectAlreadyExistsError
      );

      // Promote staged object -> storageKey
      const committed = await r2.commitStagedObject({
        stagingKey,
        storageKey,
        contentType: 'video/mp4',
        expectedSizeBytes: mp4.byteLength,
      });
      assert.equal(committed.sizeBytes, mp4.byteLength);
      assert.equal(await r2.exists(stagingKey), false);
      assert.equal(await r2.exists(storageKey), true);

      // No overwrite on committed key
      await assert.rejects(
        () =>
          r2.commitStagedObject({
            stagingKey: unknownStagingKey,
            storageKey,
            contentType: 'video/mp4',
          }),
        MediaObjectAlreadyExistsError
      );

      // Range 206 streaming & 416 handling
      const rangeStream = await r2.getStream({
        objectKey: storageKey,
        range: { start: 0, end: 9 },
      });
      assert.ok(rangeStream);
      assert.equal(rangeStream.rangeApplied, true);
      assert.equal(rangeStream.startOffset, 0);
      assert.equal(rangeStream.endOffset, 9);
      assert.equal(rangeStream.totalSizeBytes, mp4.byteLength);
      const chunks: Buffer[] = [];
      for await (const c of rangeStream.stream) chunks.push(Buffer.from(c));
      assert.deepEqual(Buffer.concat(chunks), mp4.subarray(0, 10));

      const hdr = await r2.readHeaderSlice(storageKey, 8);
      assert.deepEqual(hdr, mp4.subarray(0, 8));

      await assert.rejects(
        () => r2.getStream({ objectKey: storageKey, range: { start: 999999 } }),
        MediaStorageRangeError
      );

      // Pagination across multiple ListObjectsV2 pages (maxPageKeys=2)
      for (let i = 1; i <= 5; i++) {
        await r2.put({
          objectKey: `workspaces/default/assets/page_${i}.mp4`,
          body: Buffer.from(`clip-${i}`),
          contentType: 'video/mp4',
        });
      }
      const listed = await r2.listByPrefix('workspaces/default/assets');
      assert.equal(listed.length, 6); // 5 page_*.mp4 + 1 committed v1_tok1.bin
      assert.ok(listed.every((o) => o.objectKey.startsWith('workspaces/default/assets/')));

      // Repeating continuation token protection
      mock.setForceLoopToken(true);
      await assert.rejects(() => r2.listByPrefix('workspaces/default/assets'), MediaStorageTransientError);
      mock.setForceLoopToken(false);
      testsPassed++;
    }

    // 4. Workspace isolation & malformed / traversal / Windows / encoded path rejection
    {
      const mock = createMockR2Transport();
      const r2Root = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-iso',
        accessKeyId: 'ak_iso',
        secretAccessKey: 'sk_iso',
        scratchRootDir: path.join(tmpRoot, 'scratch-iso'),
        fetchFn: mock.fetchFn,
      });
      const wsA = r2Root.forWorkspace('ws_a');
      const wsB = r2Root.forWorkspace('ws_b');

      await wsA.put({
        objectKey: 'workspaces/ws_a/assets/secret.mp4',
        body: buildValidMp4Bytes(),
        contentType: 'video/mp4',
      });

      // Cross-workspace operations blocked on wsB
      await assert.rejects(() => wsB.get('workspaces/ws_a/assets/secret.mp4'), MediaStorageSecurityError);
      await assert.rejects(() => wsB.head('workspaces/ws_a/assets/secret.mp4'), MediaStorageSecurityError);
      await assert.rejects(() => wsB.delete('workspaces/ws_a/assets/secret.mp4'), MediaStorageSecurityError);
      await assert.rejects(
        () => wsB.listByPrefix('workspaces/ws_a/assets'),
        MediaStorageSecurityError
      );
      await assert.rejects(
        () =>
          wsB.put({
            objectKey: 'workspaces/ws_a/assets/hijack.mp4',
            body: Buffer.from('x'),
            contentType: 'video/mp4',
          }),
        MediaStorageSecurityError
      );
      await assert.rejects(
        () =>
          wsB.withLocalScratchCopy(
            'workspaces/ws_a/assets/secret.mp4',
            { workspaceId: 'ws_b', maxBytes: 100_000 },
            async () => 'denied'
          ),
        MediaStorageSecurityError
      );

      // Cross-workspace staging promotion blocked even on root store
      await r2Root.put({
        objectKey: '.tmp/ws_a/a1/v1.part',
        body: buildValidMp4Bytes(),
        contentType: 'application/octet-stream',
      });
      await assert.rejects(
        () =>
          r2Root.commitStagedObject({
            stagingKey: '.tmp/ws_a/a1/v1.part',
            storageKey: 'workspaces/ws_b/assets/a1/v1.bin',
            contentType: 'video/mp4',
          }),
        MediaStorageSecurityError
      );

      // Malformed / traversal / backslash / drive letter / encoded traversal keys blocked
      const badKeys = [
        '',
        '../workspaces/ws_a/a.mp4',
        'workspaces/ws_a/../ws_b/a.mp4',
        'workspaces\\ws_a\\assets\\a.mp4',
        'C:/workspaces/ws_a/assets/a.mp4',
        'workspaces/ws_a/assets/%2e%2e/b.mp4',
        'workspaces/ws_a/assets/bad\0.mp4',
        'outside/ws_a/assets/a.mp4',
      ];
      for (const bad of badKeys) {
        await assert.rejects(() => wsA.head(bad), MediaStorageSecurityError);
        await assert.rejects(
          () => wsA.put({ objectKey: bad, body: Buffer.from('x'), contentType: 'video/mp4' }),
          MediaStorageSecurityError
        );
      }
      testsPassed++;
    }

    // 5. Interrupted R2 transfers, maxBytes enforcement, abort, timeout, cooperative vs non-early scratch deletion
    {
      const scratchRoot = path.join(tmpRoot, 'scratch-lifecycle');
      const scratch = new LocalScratchWorkspace({
        scratchRootDir: scratchRoot,
        callbackAbortGraceMs: 40,
      });
      const mock = createMockR2Transport();
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-life',
        accessKeyId: 'ak_life',
        secretAccessKey: 'sk_life',
        scratchWorkspace: scratch,
        fetchFn: mock.fetchFn,
      });
      const key = 'workspaces/default/assets/life.mp4';
      const mp4 = buildValidMp4Bytes();
      await r2.put({ objectKey: key, body: mp4, contentType: 'video/mp4' });

      // Failed callback preserves R2 object & removes scratch
      let errScratchPath = '';
      await assert.rejects(
        () =>
          r2.withLocalScratchCopy(key, { workspaceId: 'default', maxBytes: 100_000 }, async (ctx) => {
            errScratchPath = ctx.filePath;
            throw new Error('cb fail');
          }),
        /cb fail/
      );
      await assert.rejects(() => fs.stat(path.dirname(errScratchPath)));
      assert.equal(await r2.exists(key), true);

      // Interrupted R2 stream download cleans partial scratch file cleanly
      mock.setForceMidStreamErrorKey(key);
      await assert.rejects(
        () => r2.withLocalScratchCopy(key, { workspaceId: 'default', maxBytes: 100_000 }, async () => 'nope')
      );
      mock.setForceMidStreamErrorKey(null);
      assert.equal((await fs.readdir(scratchRoot)).length, 0);

      // Maximum bytes violated rejects cleanly
      await assert.rejects(
        () => r2.withLocalScratchCopy(key, { workspaceId: 'default', maxBytes: 8 }, async () => 'too large'),
        MediaUploadSizeExceededError
      );

      // Cooperative abort propagates `ctx.signal` to downstream callback and cleans immediately
      let observedSignalAbort = false;
      const ac = new AbortController();
      await assert.rejects(
        () =>
          r2.withLocalScratchCopy(
            key,
            { workspaceId: 'default', maxBytes: 100_000, signal: ac.signal },
            async (ctx) => {
              return new Promise((_res, rej) => {
                ctx.signal.addEventListener('abort', () => {
                  observedSignalAbort = true;
                  rej(new Error('cooperative cancel'));
                });
                setTimeout(() => ac.abort(), 15);
              });
            }
          ),
        MediaUploadAbortedError
      );
      assert.equal(observedSignalAbort, true);
      assert.equal((await fs.readdir(scratchRoot)).length, 0);

      // CRITICAL CONCURRENCY INVARIANT: Uncooperative callback that ignores ctx.signal on timeout
      // must NOT have its scratch file deleted while still running; deferred cleanup deletes it once done!
      let finishSlowCallback!: () => void;
      const slowDone = new Promise<void>((res) => {
        finishSlowCallback = res;
      });
      let uncoopPath = '';
      await assert.rejects(
        () =>
          r2.withLocalScratchCopy(
            key,
            { workspaceId: 'default', maxBytes: 100_000, timeoutMs: 20 },
            async (ctx) => {
              uncoopPath = ctx.filePath;
              await slowDone;
              return 'finished late';
            }
          ),
        MediaStorageTimeoutError
      );

      // While callback is STILL running, scratch file MUST still exist & deferred cleanup tracked!
      const stillAlive = await fs.stat(uncoopPath);
      assert.ok(stillAlive.isFile());
      assert.equal(scratch.getActiveStats().deferredCleanupsPending, 1);

      // Finish callback and allow deferred cleanup microtasks/fs.rm to settle
      finishSlowCallback();
      for (let i = 0; i < 20 && scratch.getActiveStats().deferredCleanupsPending > 0; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(scratch.getActiveStats().deferredCleanupsPending, 0);
      assert.equal((await fs.readdir(scratchRoot)).length, 0);
      testsPassed++;
    }

    // 6. Concurrent scratch operations on R2 store
    {
      const scratchRoot = path.join(tmpRoot, 'scratch-concurrent');
      const scratch = new LocalScratchWorkspace({ scratchRootDir: scratchRoot, maxConcurrentOps: 3 });
      const mock = createMockR2Transport();
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-conc',
        accessKeyId: 'ak_conc',
        secretAccessKey: 'sk_conc',
        scratchWorkspace: scratch,
        fetchFn: mock.fetchFn,
      });

      const key = 'workspaces/default/assets/conc.mp4';
      const mp4 = buildValidMp4Bytes();
      await r2.put({ objectKey: key, body: mp4, contentType: 'video/mp4' });

      const usedPaths = new Set<string>();
      const sizes = await Promise.all(
        [1, 2, 3, 4].map(() =>
          r2.withLocalScratchCopy(key, { workspaceId: 'default', maxBytes: 100_000 }, async (ctx) => {
            usedPaths.add(ctx.filePath);
            await new Promise((r) => setTimeout(r, 20));
            return (await fs.readFile(ctx.filePath)).byteLength;
          })
        )
      );
      assert.deepEqual(sizes, [mp4.byteLength, mp4.byteLength, mp4.byteLength, mp4.byteLength]);
      assert.equal(usedPaths.size, 4);
      assert.equal((await fs.readdir(scratchRoot)).length, 0);
      testsPassed++;
    }

    // 7. All six M10 media consumers execute cleanly against R2MediaObjectStore (NO consumer rewrites!)
    {
      const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
      initializeSchema(db);
      const assetRepo = new SqliteMediaAssetRepository(db);
      const projectRepo = new SqliteVideoProjectRepository(db);
      const edlRepo = new SqliteVideoEdlRepository(db);
      const outputRepo = new SqliteVideoRenderOutputRepository(db);
      const jobRepo = new SqliteVideoEditingJobRepository(db);
      const evalRepo = new SqliteVideoQualityEvaluationRepository(db);
      const revRepo = new SqliteVideoRevisionProposalRepository(db);
      const scenePlanRepo = new SqliteVideoScenePlanRepository(db);

      const mock = createMockR2Transport();
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-e2e-r2',
        accessKeyId: 'ak_e2e',
        secretAccessKey: 'sk_e2e',
        scratchRootDir: path.join(tmpRoot, 'scratch-e2e-r2'),
        fetchFn: mock.fetchFn,
      });

      try {
        // UploadIngestionCoordinator + MediaValidationRunner
        const mp4 = buildValidMp4Bytes();
        const png = buildValidPngBytes();
        const coordinator = new UploadIngestionCoordinator({
          assetRepo,
          store: r2,
          writerRegistry: new ActiveUploadWriterRegistry(),
        });

        const initImg = await assetRepo.initiateUpload({
          workspaceId: 'default',
          mediaKind: 'IMAGE',
          originalFilename: 'r2-slide.png',
          declaredMimeType: 'image/png',
          expectedSizeBytes: png.length,
          idempotencyKey: 'idem_m11_img_1',
          requestHash: 'hash_m11_img_1',
          createdBy: 'op',
        });
        const imgAsset = await coordinator.executeUploadPut({
          assetId: initImg.asset.id,
          workspaceId: 'default',
          stream: Readable.from(png),
          actorSubject: 'op',
        });
        assert.equal(imgAsset.status, 'VALIDATED');

        const initVid = await assetRepo.initiateUpload({
          workspaceId: 'default',
          mediaKind: 'VIDEO',
          originalFilename: 'r2-clip.mp4',
          declaredMimeType: 'video/mp4',
          expectedSizeBytes: mp4.length,
          idempotencyKey: 'idem_m11_vid_1',
          requestHash: 'hash_m11_vid_1',
          createdBy: 'op',
        });
        const pendingVid = await coordinator.executeUploadPut({
          assetId: initVid.asset.id,
          workspaceId: 'default',
          stream: Readable.from(mp4),
          actorSubject: 'op',
        });
        assert.equal(pendingVid.status, 'VALIDATION_PENDING');

        const valRunner = new MediaValidationRunner({
          assetRepo,
          store: r2,
          probeFn: async (fp, opts) => {
            const b = await fs.readFile(fp);
            return {
              mediaKind: opts.mediaKind,
              containerFormat: 'mp4',
              durationMs: 6000,
              width: 1080,
              height: 1920,
              fps: 30,
              videoCodec: 'h264',
              audioCodec: 'aac',
              audioChannels: 2,
              sampleRate: 48000,
              sizeBytes: b.length,
              sha256Hex: opts.sha256Hex,
            };
          },
        });
        const validatedVid = await valRunner.validatePendingAsset(pendingVid.id, 'default', 'val');
        assert.ok(validatedVid && validatedVid.status === 'VALIDATED');

        const project = await projectRepo.createProject({
          workspaceId: 'default',
          title: 'M11 R2 Consumers Verification',
          createdBy: 'op',
        });
        await assetRepo.linkAssetToProject({
          videoProjectId: project.id,
          assetId: validatedVid.id,
          workspaceId: 'default',
          role: 'SOURCE',
          sortOrder: 0,
        });

        // VideoEdlCompiler
        const edlSpec = VideoEdlV1Schema.parse({
          schemaVersion: '1.0',
          projectId: project.id,
          workspaceId: 'default',
          edlRevision: 1,
          profile: 'REEL_9_16',
          canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, sar: '1:1' },
          safeZone: { topMarginPx: 140, bottomMarginPx: 260, leftMarginPx: 40, rightMarginPx: 120 },
          videoClips: [
            {
              id: 'clip_r2_1',
              assetId: validatedVid.id,
              sourceInFrame: 0,
              sourceOutFrame: 90,
              sourceFpsNum: 30,
              sourceFpsDen: 1,
              timelineStartFrame: 0,
              timelineEndFrame: 90,
              scaleMode: 'COVER_CENTER',
              transitionIn: { type: 'NONE', durationFrames: 0 },
              clipVolume: 1,
            },
          ],
          audioTracks: [],
          subtitles: { enabled: false },
        });
        const compiler = new VideoEdlCompiler({ assetRepo, store: r2 });
        const compiled = await compiler.compile({ edl: edlSpec, projectId: project.id, workspaceId: 'default' });
        assert.equal(compiled.inputs.length, 1);

        await edlRepo.saveRevision({
          videoProjectId: project.id,
          workspaceId: 'default',
          edl: edlSpec,
          expectedRevision: 0,
          createdBy: 'op',
        });
        await projectRepo.transitionToReady(project.id, 'default', project.version);

        // VideoProjectRenderService
        const jobReq = await jobRepo.enqueueJob({
          videoProjectId: project.id,
          workspaceId: 'default',
          idempotencyKey: 'idem_m11_rnd',
          requestHash: 'req_m11_rnd',
        });
        const claimed = await jobRepo.claimNextDueJob('m11_rnd_worker', 30_000);
        assert.ok(claimed && claimed.id === jobReq.job.id);

        const renderSvc = new VideoProjectRenderService({
          edlRepo,
          outputRepo,
          assetRepo,
          store: r2,
          binaryResolver: createStubBinaries(),
          spawnFn: (_cmd, args) => {
            const outFile = args[args.length - 1]!;
            const proc = new EventEmitter() as any;
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.kill = () => true;
            queueMicrotask(async () => {
              await fs.writeFile(outFile, mp4);
              proc.emit('exit', 0, null);
              proc.emit('close', 0, null);
            });
            return proc as ChildProcess;
          },
          probeFn: async (fp) => {
            const st = await fs.stat(fp);
            return {
              formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
              durationMs: 3000,
              sizeBytes: st.size,
              streams: [
                { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
                { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
              ],
            };
          },
          statfsFn: async () => ({ bavail: 10_000_000, bsize: 4096 }),
        });
        const rendered = await renderSvc.renderJob(claimed);
        assert.equal(rendered.status, 'COMMITTED');
        assert.equal(await r2.exists(rendered.storageKey!), true);

        // PostRenderQualityEvaluator
        const revEngine = new ControlledRevisionEngine({
          evalRepo,
          scenePlanRepo,
          edlRepo,
          assetRepo,
          revisionRepo: revRepo,
          store: r2,
        });
        const postEval = new PostRenderQualityEvaluator({
          projectRepo,
          outputRepo,
          edlRepo,
          assetRepo,
          evalRepo,
          scenePlanRepo,
          revisionEngine: revEngine,
          store: r2,
          binaryResolver: createStubBinaries(),
          ffprobeFn: async () => ({
            formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
            durationMs: 3000,
            sizeBytes: mp4.length,
            streams: [
              { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
              { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
            ],
          }),
          spawnFn: () => {
            const proc = new EventEmitter() as any;
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.kill = () => true;
            queueMicrotask(() => {
              proc.stderr.emit('data', Buffer.from('I: -14.0 LUFS\nLRA: 3.0 LU\nPeak: -1.0 dBFS\n'));
              proc.emit('exit', 0, null);
              proc.emit('close', 0, null);
            });
            return proc as ChildProcess;
          },
        });
        const evalOut = await postEval.evaluateRenderedOutput({
          projectId: project.id,
          workspaceId: 'default',
          renderOutputId: rendered.id,
          idempotencyKey: 'idem_m11_posteval',
        });
        assert.equal(evalOut.evaluation.reportJson.measuredFactsSummary.renderOutputVerified, true);

        // AudioSubtitleAnalyzer & FfmpegFrameExtractor
        const audioAnalyzer = new AudioSubtitleAnalyzer({
          assetRepo,
          store: r2,
          binaryResolver: createStubBinaries(),
          spawnFn: () => {
            const proc = new EventEmitter() as any;
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.kill = () => true;
            queueMicrotask(() => {
              proc.stderr.emit('data', Buffer.from('I: -14.2 LUFS\nLRA: 3.2 LU\nPeak: -1.1 dBFS\n'));
              proc.emit('exit', 0, null);
              proc.emit('close', 0, null);
            });
            return proc as ChildProcess;
          },
        });
        const audRep = await audioAnalyzer.analyzeAssetAudio({
          assetId: validatedVid.id,
          workspaceId: 'default',
        });
        assert.equal(audRep.integratedLufs, -14.2);

        const extractor = new FfmpegFrameExtractor({
          binaryResolver: createStubBinaries(),
          spawnFn: (_cmd, args) => {
            const outFile = args[args.length - 1]!;
            const proc = new EventEmitter() as any;
            proc.stdout = new EventEmitter();
            proc.stderr = new EventEmitter();
            proc.kill = () => true;
            queueMicrotask(async () => {
              await fs.writeFile(outFile, png);
              proc.emit('exit', 0, null);
              proc.emit('close', 0, null);
            });
            return proc as ChildProcess;
          },
        });
        const frames = await extractor.sampleFrames({
          asset: validatedVid,
          maxFrames: 1,
          maxImageBytes: 100_000,
          store: r2,
        });
        assert.equal(frames.length, 1);
        assert.equal(frames[0]!.mimeType, 'image/png');
        assert.equal((await fs.readdir(r2.scratchWorkspace.scratchRootDir)).length, 0);
        testsPassed++;
      } finally {
        db.sqlite.close();
      }
    }

    // 8. LocalFilesystemMediaObjectStore regression check (default store untouched & functional)
    {
      const localDir = path.join(tmpRoot, 'local-regression');
      const localStore = new LocalFilesystemMediaObjectStore({ rootDir: localDir });
      const mp4 = buildValidMp4Bytes();
      const k = 'workspaces/default/assets/local_ok.mp4';
      await localStore.put({ objectKey: k, body: mp4, contentType: 'video/mp4' });
      assert.equal(await localStore.exists(k), true);
      const got = await localStore.get(k);
      assert.deepEqual(got?.body, mp4);
      let isFast = false;
      await localStore.withLocalScratchCopy(k, { workspaceId: 'default', maxBytes: 100_000 }, async (ctx) => {
        isFast = ctx.isDirectLocalFastPath;
        assert.ok(ctx.signal instanceof AbortSignal);
      });
      assert.equal(isFast, true);
      testsPassed++;
    }

    console.log(`\nM11 Cloudflare R2 Storage Adapter Tests PASSED: ${testsPassed}/${totalTests}\n`);
    return {
      success: testsPassed === totalTests,
      testsPassed,
      totalTests,
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

const executedDirectly =
  process.argv[1] &&
  import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href;

if (executedDirectly) {
  runVideoEditingV1M11Tests()
    .then((res) => {
      console.log('M11 Result:', JSON.stringify(res, null, 2));
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('M11 Failed:', err);
      process.exit(1);
    });
}
