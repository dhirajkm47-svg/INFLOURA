import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  DatabaseBackupService,
  SqliteMediaAssetRepository,
  SqliteVideoRenderOutputRepository,
} from '@infloura/database';
import {
  ActiveUploadWriterRegistry,
  MediaAssetReconciler,
  MediaStorageSecurityError,
  R2MediaObjectStore,
  ScheduledBackupService,
  type IReconcilableMediaObjectStore,
} from '@infloura/tools';
import { createUnifiedLauncher } from './launcher.js';
import { buildServer } from './server.js';
import { createMediaRuntimeServices } from './media-runtime.js';
import { loadConfig } from './config/index.js';

export async function runVideoEditingV1M16Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m16-'));
  let passed = 0;
  const total = 6;

  try {
    // 1. Unified Launcher readiness reports live DB pragmas, disabled workers, and default disabled scheduler
    {
      const dbPath = path.join(tmpRoot, 'ready-wal.sqlite');
      const mediaDir = path.join(tmpRoot, 'media-wal');
      const backupDir = path.join(tmpRoot, 'backups-wal');
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: dbPath,
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: mediaDir,
          INFLOURA_MEDIA_LIMITS_PROFILE: 'render_free',
          INFLOURA_MEDIA_STORAGE_PROVIDER: 'local',
          INFLOURA_DB_BACKUP_DIR: backupDir,
          INFLOURA_R2_READINESS_PROBE: false,
          INFLOURA_BACKUP_R2_UPLOAD_ENABLED: false,
          INFLOURA_BACKUP_NAMESPACE: 'default',
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_POLL_INTERVAL_MS: 5000,
          WORKER_SHUTDOWN_TIMEOUT_MS: 1000,
        },
      });
      await launcher.start();
      try {
        // Public unauthenticated call remains sanitized
        const pubRes = await launcher.server.inject({ method: 'GET', url: '/health/readiness' });
        assert.equal(pubRes.statusCode, 200);
        const pubBody = pubRes.json();
        assert.equal(pubBody.status, 'READY');
        assert.equal(pubBody.checks.storage, undefined);
        assert.equal(pubBody.checks.scratch, undefined);
        assert.equal(pubBody.checks.processLease, undefined);

        // Authenticated health:read call exposes all M16 component diagnostics cleanly
        const authRes = await launcher.server.inject({
          method: 'GET',
          url: '/health/readiness',
          headers: {
            'x-dev-subject': 'operator@local',
            'x-dev-scopes': 'health:read',
          },
        });
        assert.equal(authRes.statusCode, 200);
        const body = authRes.json();
        assert.equal(body.status, 'READY');
        assert.equal(body.checks.database.status, 'OK');
        assert.equal(body.checks.database.journalMode, 'wal');
        assert.equal(body.checks.database.walEnabled, true);
        assert.ok(body.checks.database.schemaVersion >= 69);
        assert.equal(body.checks.database.durabilityPosture, 'PERSISTENT_FILE');
        assert.equal(body.checks.database.backupCapability, 'HEALTHY');
        assert.equal(body.checks.storage.status, 'HEALTHY');
        assert.equal(body.checks.storage.provider, 'local');
        assert.equal(body.checks.videoWorker.enabled, false);
        assert.equal(body.checks.videoWorker.status, 'DISABLED');
        assert.equal(body.checks.aiPlanningWorker.enabled, false);
        assert.equal(body.checks.aiPlanningWorker.status, 'DISABLED');
        assert.equal(body.checks.processLease.status, 'HEALTHY');
        assert.equal(body.checks.processLease.leaseHeld, true);
        assert.equal(body.checks.backupScheduler.enabled, false);
        assert.equal(body.checks.backupScheduler.status, 'DISABLED');
        assert.ok(['HEALTHY', 'UNAVAILABLE'].includes(body.checks.ffmpeg.status));
        assert.ok(['HEALTHY', 'UNAVAILABLE'].includes(body.checks.ffprobe.status));
        assert.equal(body.checks.scratch.status, 'HEALTHY');
      } finally {
        await launcher.stop('M16_TEST');
        if (launcher.dbInstance.sqlite.open) launcher.dbInstance.close();
      }
      passed++;
    }

    // 2. Non-WAL DB dynamically reports walEnabled: false, and R2 probe distinguishes NOT_CHECKED vs REACHABLE vs UNAVAILABLE
    {
      const nonWalDbPath = path.join(tmpRoot, 'nonwal.sqlite');
      const db = createDatabaseClient({ dbPath: nonWalDbPath, wal: false });
      db.sqlite.pragma('journal_mode = DELETE');
      initializeSchema(db);

      let probeCount = 0;
      let probeOk = true;
      const cfg = loadConfig({
        PORT: 4000,
        NODE_ENV: 'test',
        INFLOURA_DB_PATH: nonWalDbPath,
        LOG_LEVEL: 'silent',
        INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpRoot, 'r2-local-dir'),
        INFLOURA_MEDIA_STORAGE_PROVIDER: 'r2',
        INFLOURA_R2_ACCOUNT_ID: 'acct12345678',
        INFLOURA_R2_BUCKET: 'infloura-m16-ready',
        INFLOURA_R2_ACCESS_KEY_ID: 'ak_ready_m16',
        INFLOURA_R2_SECRET_ACCESS_KEY: 'sk_ready_m16_secret',
        INFLOURA_R2_SCRATCH_DIR: path.join(tmpRoot, 'r2-scratch-ready'),
      });
      const rt = await createMediaRuntimeServices({
        config: cfg,
        dbInstance: db,
        r2FetchFn: async () => {
          probeCount++;
          return probeOk
            ? new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>', { status: 200 })
            : new Response('<Error><Code>ServiceUnavailable</Code></Error>', { status: 503 });
        },
      });

      // Unprobed R2 reports NOT_CHECKED & executes zero network requests
      const appUnprobed = await buildServer({
        config: cfg,
        dbInstance: db,
        mediaRuntime: rt,
        probeR2Network: false,
        logger: false,
      });
      await appUnprobed.ready();
      probeCount = 0; // Reset startup reconciler list counts before readiness probe check
      const resUnprobed = await appUnprobed.inject({
        method: 'GET',
        url: '/health/readiness',
        headers: { 'x-dev-subject': 'op', 'x-dev-scopes': 'health:read' },
      });
      const b1 = resUnprobed.json();
      assert.equal(b1.checks.database.journalMode, 'delete');
      assert.equal(b1.checks.database.walEnabled, false);
      assert.equal(b1.checks.storage.status, 'NOT_CHECKED');
      assert.equal(b1.checks.storage.probeExecuted, false);
      assert.equal(probeCount, 0);
      await appUnprobed.close();

      // Probed R2 -> HEALTHY on 200, UNAVAILABLE on 503 (never leaking secret key)
      const appProbed = await buildServer({
        config: cfg,
        dbInstance: db,
        mediaRuntime: rt,
        probeR2Network: true,
        logger: false,
      });
      await appProbed.ready();
      probeCount = 0;
      const b2 = (
        await appProbed.inject({
          method: 'GET',
          url: '/health/readiness',
          headers: { 'x-dev-subject': 'op', 'x-dev-scopes': 'health:read' },
        })
      ).json();
      assert.equal(b2.checks.storage.status, 'HEALTHY');
      assert.equal(b2.checks.storage.probeExecuted, true);
      assert.equal(probeCount, 1);

      probeOk = false;
      const b3 = (
        await appProbed.inject({
          method: 'GET',
          url: '/health/readiness',
          headers: { 'x-dev-subject': 'op', 'x-dev-scopes': 'health:read' },
        })
      ).json();
      assert.equal(b3.checks.storage.status, 'UNAVAILABLE');
      assert.ok(!String(b3.checks.storage.detail ?? '').includes('sk_ready_m16_secret'));
      await appProbed.close();
      db.close();
      passed++;
    }

    // 3. ScheduledBackupService: disabled by default, mocked R2 backup upload verification & failure safety
    {
      const dbPath = path.join(tmpRoot, 'sched.sqlite');
      const backupDir = path.join(tmpRoot, 'sched-backups');
      const db = createDatabaseClient({ dbPath, wal: true });
      initializeSchema(db);
      const backupService = new DatabaseBackupService({
        sqlite: db.sqlite,
        backupDir,
        retentionCount: 2,
        minExpectedSchemaVersion: 69,
      });

      const uploadedObjects = new Map<string, { body: Buffer; headers: Record<string, string> }>();
      let failHeadVerification = false;
      const r2Root = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-bk-bucket',
        accessKeyId: 'ak_bk',
        secretAccessKey: 'sk_bk_secret',
        scratchRootDir: path.join(tmpRoot, 'bk-scratch'),
        retryMaxAttempts: 1,
        fetchFn: async (input, init) => {
          const url = new URL(typeof input === 'string' ? input : input.toString());
          const key = url.pathname.replace(/^\/infloura-bk-bucket\//, '');
          const method = (init?.method ?? 'GET').toUpperCase();
          const hdrs: Record<string, string> = {};
          new Headers(init?.headers).forEach((v, k) => {
            hdrs[k.toLowerCase()] = v;
          });

          if (method === 'PUT') {
            const chunks: Buffer[] = [];
            if (init?.body && typeof (init.body as any).getReader === 'function') {
              const reader = (init.body as ReadableStream<Uint8Array>).getReader();
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) chunks.push(Buffer.from(value));
              }
            }
            const buf = Buffer.concat(chunks);
            uploadedObjects.set(key, { body: buf, headers: hdrs });
            return new Response(null, { status: 200, headers: { etag: '"bk-etag"' } });
          }

          if (method === 'HEAD') {
            if (failHeadVerification) {
              return new Response(null, { status: 404 });
            }
            const existing = uploadedObjects.get(key);
            return existing
              ? new Response(null, {
                  status: 200,
                  headers: { 'content-length': String(existing.body.byteLength), etag: '"bk-etag"' },
                })
              : new Response(null, { status: 404 });
          }

          return new Response(null, { status: 404 });
        },
      });

      // Disabled scheduler refuses background interval and starts cleanly as disabled
      const disabledSched = new ScheduledBackupService({
        backupService,
        enabled: false,
      });
      assert.equal(disabledSched.getStatus().enabled, false);
      assert.equal(disabledSched.getStatus().state, 'DISABLED');
      disabledSched.start();
      assert.equal(disabledSched.getStatus().state, 'DISABLED');

      // Tenant-pinned R2 store strictly forbidden from system database backups!
      assert.throws(
        () =>
          new ScheduledBackupService({
            backupService,
            enabled: true,
            r2Store: r2Root.forWorkspace('tenant_a'),
            uploadToR2: true,
          }),
        MediaStorageSecurityError
      );

      // Failed R2 HEAD verification leaves status ERROR and NEVER deletes local snapshot
      failHeadVerification = true;
      const sched = new ScheduledBackupService({
        backupService,
        enabled: true,
        retentionCount: 1,
        backupNamespace: 'staging_single',
        r2Store: r2Root,
        uploadToR2: true,
      });
      await assert.rejects(() => sched.runOnce());
      assert.equal(sched.getStatus().state, 'ERROR');
      assert.equal(sched.getStatus().runsFailed, 1);
      assert.ok(sched.getStatus().lastError);
      const localAfterErr = await backupService.listBackups();
      assert.equal(localAfterErr.length, 1);

      // Healthy verified upload populates `_system/db-backups/staging_single/...` & enforces retention
      failHeadVerification = false;
      const runOk = await sched.runOnce();
      assert.ok(runOk.uploadedBackupKey?.startsWith('_system/db-backups/staging_single/infloura-db-'));
      assert.ok(runOk.uploadedMetadataKey?.endsWith('.meta.json'));
      assert.ok((runOk.verifiedRestoreSchemaVersion ?? 0) >= 69);
      assert.equal(sched.getStatus().state, 'IDLE');
      assert.equal(sched.getStatus().runsSucceeded, 1);
      assert.equal((await backupService.listBackups()).length, 1); // retention=1 pruned first run after success!
      assert.ok(fsSync.existsSync(runOk.backup.backupPath));
      await sched.stop();
      db.close();
      passed++;
    }

    // 4. Tenant store cannot invoke putSystemBackupArtifact directly
    {
      const r2 = new R2MediaObjectStore({
        accountId: 'acct12345678',
        bucket: 'infloura-iso',
        accessKeyId: 'ak_iso',
        secretAccessKey: 'sk_iso',
        fetchFn: async () => new Response(null, { status: 200 }),
      });
      await assert.rejects(
        () =>
          r2.forWorkspace('ws_tenant').putSystemBackupArtifact({
            backupKey: '_system/db-backups/default/x.sqlite',
            filePath: path.join(tmpRoot, 'missing'),
            expectedSizeBytes: 1,
            expectedSha256Hex: 'a'.repeat(64),
          }),
        MediaStorageSecurityError
      );
      passed++;
    }

    // 5. MediaAssetReconciler single-flight concurrency lock & conservative dryRun/age behavior
    {
      const db = createDatabaseClient({ dbPath: path.join(tmpRoot, 'rec.sqlite'), wal: true });
      initializeSchema(db);
      const assetRepo = new SqliteMediaAssetRepository(db);
      const outputRepo = new SqliteVideoRenderOutputRepository(db);
      const writerRegistry = new ActiveUploadWriterRegistry();

      let deletedCalls = 0;
      let holdListResolve!: () => void;
      let listStartedResolve!: () => void;
      const listStarted = new Promise<void>((r) => {
        listStartedResolve = r;
      });
      const holdList = new Promise<void>((r) => {
        holdListResolve = r;
      });
      let firstList = true;
      const freshMtimeMs = Date.now() - 10_000; // Only 10s old (< 300s default guard)

      const mockStore = {
        listByPrefix: async (prefix: string) => {
          if (prefix === '.tmp' && firstList) {
            firstList = false;
            listStartedResolve();
            await holdList;
          }
          if (prefix === '.tmp') {
            return [{ objectKey: '.tmp/ws_1/a1/recent.part', sizeBytes: 100, mtimeMs: freshMtimeMs }];
          }
          return [];
        },
        delete: async () => {
          deletedCalls++;
          return true;
        },
        exists: async () => false,
      } as unknown as IReconcilableMediaObjectStore;

      const reconciler = new MediaAssetReconciler({
        assetRepo,
        outputRepo,
        store: mockStore,
        writerRegistry,
      });

      const run1Promise = reconciler.runStartupReconciliation({ dryRun: true });
      await listStarted;
      assert.equal(reconciler.isRunning(), true);
      const run2 = await reconciler.runStartupReconciliation();
      assert.equal(run2.skippedConcurrent, true);

      holdListResolve();
      const run1 = await run1Promise;
      assert.equal(reconciler.isRunning(), false);
      assert.equal(run1.orphansScanned, 1);
      assert.equal(run1.orphansDeleted, 0); // Both dryRun and <5m conservative threshold protect uncertain object
      assert.equal(deletedCalls, 0);

      // Even without dryRun, fresh (<300s) unknown object is NOT deleted by default
      const runFresh = await reconciler.runStartupReconciliation();
      assert.equal(runFresh.orphansDeleted, 0);
      assert.equal(deletedCalls, 0);
      db.close();
      passed++;
    }

    // 6. Lease fencing transitions /health/readiness to 503 NOT_READY with processLease=UNAVAILABLE
    {
      const dbPath = path.join(tmpRoot, 'fenced.sqlite');
      const launcher = await createUnifiedLauncher({
        apiConfig: {
          PORT: 0,
          HOST: '127.0.0.1',
          NODE_ENV: 'test',
          INFLOURA_DB_PATH: dbPath,
          LOG_LEVEL: 'silent',
          INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpRoot, 'fenced-media'),
        },
        workerConfig: {
          NODE_ENV: 'test',
          WORKER_POLL_INTERVAL_MS: 5000,
          WORKER_SHUTDOWN_TIMEOUT_MS: 500,
        },
      });
      await launcher.start();
      try {
        launcher.processLeaseManager.isFenced = true;
        const fencedRes = await launcher.server.inject({
          method: 'GET',
          url: '/health/readiness',
          headers: { 'x-dev-subject': 'op', 'x-dev-scopes': 'health:read' },
        });
        assert.equal(fencedRes.statusCode, 503);
        const body = fencedRes.json();
        assert.equal(body.status, 'NOT_READY');
        assert.equal(body.checks.processLease.status, 'UNAVAILABLE');
        assert.equal(body.checks.processLease.fenced, true);
      } finally {
        launcher.processLeaseManager.isFenced = false;
        await launcher.stop('M16_FENCED_TEST');
        if (launcher.dbInstance.sqlite.open) launcher.dbInstance.close();
      }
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
  process.argv[1]?.endsWith('test-video-editing-v1-m16.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m16.js')
) {
  runVideoEditingV1M16Tests()
    .then((r) => {
      console.log('M16 Observability & Backup Tests PASSED:', JSON.stringify(r));
      process.exit(0);
    })
    .catch((err) => {
      console.error('M16 Observability & Backup Tests FAILED:', err);
      process.exit(1);
    });
}
