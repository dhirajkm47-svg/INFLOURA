import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDatabaseClient, initializeSchema, SqliteWorkspaceMembershipRepository } from '@infloura/database';
import { R2MediaObjectStore } from '@infloura/tools';
import { loadConfig } from './config/index.js';
import { createMediaRuntimeServices } from './media-runtime.js';
import { buildServer } from './server.js';
import { ApiKeyAuthenticator, SqliteWorkspaceAuthorizationService } from './security/index.js';

function buildPngBytes(): Buffer {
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

function createSimpleApiR2Fetch(): typeof fetch {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  return async (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const hdrs = new Headers(init?.headers);
    const parts = u.pathname.replace(/^\/+/, '').split('/');
    const key = parts.slice(1).map(decodeURIComponent).join('/');

    if (method === 'GET' && parts.length === 1 && u.searchParams.get('list-type') === '2') {
      const prefix = u.searchParams.get('prefix') ?? '';
      const contents = Array.from(objects.entries())
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.body.byteLength}</Size></Contents>`)
        .join('');
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`, {
        status: 200,
      });
    }
    if (method === 'PUT' && hdrs.get('x-amz-copy-source')) {
      const src = hdrs.get('x-amz-copy-source')!.replace(/^\/+/, '').split('/').slice(1).map(decodeURIComponent).join('/');
      const found = objects.get(src);
      if (!found) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
      objects.set(key, {
        body: Buffer.from(found.body),
        contentType: hdrs.get('content-type') || found.contentType,
      });
      return new Response('<CopyObjectResult><ETag>"mock"</ETag></CopyObjectResult>', { status: 200 });
    }
    if (method === 'PUT') {
      const chunks: Buffer[] = [];
      if (init?.body && typeof (init.body as any).getReader === 'function') {
        const r = (init.body as ReadableStream<Uint8Array>).getReader();
        while (true) {
          const { value, done } = await r.read();
          if (done) break;
          if (value) chunks.push(Buffer.from(value));
        }
      } else if (init?.body) {
        chunks.push(Buffer.from(init.body as any));
      }
      const body = Buffer.concat(chunks);
      const etag = crypto.createHash('md5').update(body).digest('hex');
      objects.set(key, { body, contentType: hdrs.get('content-type') || 'application/octet-stream' });
      return new Response(null, { status: 200, headers: { etag: `"${etag}"` } });
    }
    if (method === 'HEAD') {
      const found = objects.get(key);
      if (!found) return new Response(null, { status: 404 });
      return new Response(null, {
        status: 200,
        headers: { 'content-length': String(found.body.byteLength), 'content-type': found.contentType },
      });
    }
    if (method === 'GET') {
      const found = objects.get(key);
      if (!found) return new Response(null, { status: 404 });
      const range = hdrs.get('range');
      if (range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!m) return new Response(null, { status: 416 });
        const start = Number(m[1]);
        const end = m[2] ? Math.min(found.body.byteLength - 1, Number(m[2])) : found.body.byteLength - 1;
        if (start >= found.body.byteLength || end < start) return new Response(null, { status: 416 });
        const slice = found.body.subarray(start, end + 1);
        return new Response(new Uint8Array(slice), {
          status: 206,
          headers: {
            'content-type': found.contentType,
            'content-length': String(slice.byteLength),
            'content-range': `bytes ${start}-${end}/${found.body.byteLength}`,
          },
        });
      }
      return new Response(new Uint8Array(found.body), {
        status: 200,
        headers: { 'content-type': found.contentType, 'content-length': String(found.body.byteLength) },
      });
    }
    if (method === 'DELETE') {
      return new Response(null, { status: objects.delete(key) ? 204 : 404 });
    }
    return new Response(null, { status: 405 });
  };
}

export async function runVideoEditingV1M11ApiTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 2;

  console.log('\nRunning AI Video Editing V1 Milestone 11 R2 API Configuration & HTTP Streaming Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m11-api-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  try {
    // 1. EnvConfig defaults to `local` and fails closed when `r2` lacks required credentials
    {
      const defCfg = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
      assert.equal(defCfg.INFLOURA_MEDIA_STORAGE_PROVIDER ?? 'local', 'local');

      assert.throws(
        () =>
          loadConfig({
            NODE_ENV: 'test',
            LOG_LEVEL: 'silent',
            INFLOURA_MEDIA_STORAGE_PROVIDER: 'r2',
          }),
        /INFLOURA_R2_BUCKET/
      );
      testsPassed++;
    }

    // 2. Fastify API wired with explicit `INFLOURA_MEDIA_STORAGE_PROVIDER=r2` serves upload + 206 Range cleanly
    {
      const r2Config = loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        INFLOURA_MANAGED_MEDIA_DIR: tmpRoot,
        INFLOURA_MEDIA_STORAGE_PROVIDER: 'r2',
        INFLOURA_R2_ACCOUNT_ID: 'acct12345678',
        INFLOURA_R2_BUCKET: 'infloura-api-test',
        INFLOURA_R2_ACCESS_KEY_ID: 'ak_api_test_1',
        INFLOURA_R2_SECRET_ACCESS_KEY: 'sk_api_test_secret_1',
      });
      const rt = await createMediaRuntimeServices({
        config: r2Config,
        dbInstance: db,
        r2FetchFn: createSimpleApiR2Fetch(),
      });
      assert.equal(rt.storageProvider, 'r2');
      assert.ok(rt.store instanceof R2MediaObjectStore);

      const adminKey = 'm11_admin_secret_key_12345';
      const opKey = 'm11_op_secret_key_123456';
      const roKey = 'm11_ro_secret_key_123456';
      const membershipRepo = new SqliteWorkspaceMembershipRepository(db);
      const app = await buildServer({
        config: r2Config,
        dbInstance: db,
        autoInitSchema: false,
        mediaRuntime: rt,
        authenticator: new ApiKeyAuthenticator({ adminKey, operatorKey: opKey, readOnlyKey: roKey }),
        workspaceAuthService: new SqliteWorkspaceAuthorizationService(membershipRepo, { nodeEnv: 'production' }),
      });
      await app.ready();

      try {
        const png = buildPngBytes();
        const initRes = await app.inject({
          method: 'POST',
          url: '/v1/media-assets/uploads',
          headers: {
            authorization: `Bearer ${opKey}`,
            'x-workspace-id': 'default',
            'idempotency-key': 'idem_m11_api_up_1',
          },
          payload: {
            mediaKind: 'IMAGE',
            originalFilename: 'r2-api.png',
            declaredMimeType: 'image/png',
            expectedSizeBytes: png.length,
          },
        });
        assert.equal(initRes.statusCode, 201);
        const assetId = initRes.json().data.asset.id as string;

        const putRes = await app.inject({
          method: 'PUT',
          url: `/v1/media-assets/uploads/${assetId}/content`,
          headers: {
            authorization: `Bearer ${opKey}`,
            'x-workspace-id': 'default',
            'content-type': 'application/octet-stream',
          },
          payload: png,
        });
        assert.equal(putRes.statusCode, 200);
        assert.equal(putRes.json().data.status, 'VALIDATED');

        const rangeRes = await app.inject({
          method: 'GET',
          url: `/v1/media-assets/${assetId}/content`,
          headers: {
            authorization: `Bearer ${roKey}`,
            'x-workspace-id': 'default',
            range: 'bytes=0-7',
          },
        });
        assert.equal(rangeRes.statusCode, 206);
        assert.deepEqual(rangeRes.rawPayload, png.subarray(0, 8));
        testsPassed++;
      } finally {
        await app.close();
      }
    }

    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    db.sqlite.close();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

const executedDirectly =
  process.argv[1] &&
  import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href;

if (executedDirectly) {
  runVideoEditingV1M11ApiTests()
    .then((res) => {
      console.log('M11 API Result:', JSON.stringify(res, null, 2));
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('M11 API Failed:', err);
      process.exit(1);
    });
}
