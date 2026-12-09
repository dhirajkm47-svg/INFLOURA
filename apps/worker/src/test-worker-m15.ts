import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { R2MediaObjectStore, RENDER_FREE_STAGING_VALIDATION_LIMITS } from '@infloura/tools';
import { createStandaloneWorker, loadWorkerConfig } from './index.js';

export async function runWorkerM15Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-worker-m15-'));
  let passed = 0;
  const total = 3;

  try {
    // 1. Worker config defaults keep VideoEditing, AiScenePlanning, MediaMaintenance, and Execution OFF
    const defCfg = loadWorkerConfig({ NODE_ENV: 'test' });
    assert.equal(defCfg.VIDEO_EDITING_WORKER_ENABLED, false);
    assert.equal(defCfg.AI_SCENE_PLANNING_WORKER_ENABLED, false);
    assert.equal(defCfg.WORKER_MEDIA_MAINTENANCE_ENABLED, false);
    assert.equal(defCfg.INSTAGRAM_EXECUTION_ENABLED, false);
    assert.equal(defCfg.INSTAGRAM_EXECUTION_MODE, 'MOCK');
    assert.equal(defCfg.INFLOURA_INSTAFLOW_PROVIDER, 'mock');

    // R2 config fails closed if missing bucket/keys
    assert.throws(
      () =>
        loadWorkerConfig({
          NODE_ENV: 'test',
          INFLOURA_MEDIA_STORAGE_PROVIDER: 'r2',
          INFLOURA_R2_BUCKET: '',
        }),
      /INFLOURA_R2_BUCKET/
    );
    passed++;

    // 2. Standalone worker uses configured managedMediaDir, R2 provider & limitsProfile identically to API
    const customMediaDir = path.join(tmpRoot, 'custom-media');
    const customScratchDir = path.join(tmpRoot, 'custom-scratch');
    const dbPath = path.join(tmpRoot, 'worker-parity.sqlite');
    const db = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(db);

    const worker = await createStandaloneWorker({
      dbInstance: db,
      r2FetchFn: async () => new Response(null, { status: 200 }),
      config: {
        NODE_ENV: 'test',
        INFLOURA_MANAGED_MEDIA_DIR: customMediaDir,
        INFLOURA_MEDIA_LIMITS_PROFILE: 'render_free',
        INFLOURA_MEDIA_STORAGE_PROVIDER: 'r2',
        INFLOURA_R2_ACCOUNT_ID: 'acct12345678',
        INFLOURA_R2_BUCKET: 'infloura-worker-parity',
        INFLOURA_R2_ACCESS_KEY_ID: 'ak_w1',
        INFLOURA_R2_SECRET_ACCESS_KEY: 'sk_w1',
        INFLOURA_R2_SCRATCH_DIR: customScratchDir,
      },
    });

    try {
      assert.equal(worker.mediaRuntime.managedMediaDir, path.resolve(customMediaDir));
      assert.equal(worker.mediaRuntime.storageProvider, 'r2');
      assert.ok(worker.mediaRuntime.store instanceof R2MediaObjectStore);
      assert.equal(worker.mediaRuntime.store.scratchWorkspace.scratchRootDir, path.resolve(customScratchDir));
      assert.equal(worker.mediaRuntime.limits.maxVideoBytes, RENDER_FREE_STAGING_VALIDATION_LIMITS.maxVideoBytes);
      assert.equal(worker.videoEditingWorker.enabled, false);
      assert.equal(worker.videoEditingWorker.getStatus().isRunning, false);
      assert.equal(worker.aiScenePlanningWorker.enabled, false);
      passed++;

      // 3. Opt-in standalone worker lifecycle starts cleanly and shuts down without error
      await worker.start();
      assert.equal(worker.status, 'RUNNING');
      await worker.stop('TEST');
      assert.equal(worker.status, 'STOPPED');
      passed++;
    } finally {
      if (worker.status === 'RUNNING') {
        await worker.stop('CLEANUP').catch(() => undefined);
      }
      if (db.sqlite.open) {
        db.close();
      }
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

if (process.argv[1]?.endsWith('test-worker-m15.ts') || process.argv[1]?.endsWith('test-worker-m15.js')) {
  runWorkerM15Tests()
    .then((r) => {
      console.log('Worker M15 Parity Tests PASSED:', JSON.stringify(r));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Worker M15 Parity Tests FAILED:', err);
      process.exit(1);
    });
}
