import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  DatabaseBackupService,
  DEFAULT_REQUIRED_CORE_TABLES,
} from '@infloura/database';
import {
  BackupRecoveryError,
  BackupRecoveryService,
  DatabaseProcessLeaseManager,
  MediaStorageSecurityError,
  R2MediaObjectStore,
  validateR2ListPrefix,
  validateR2ObjectKey,
  validateSystemBackupKey,
  validateSystemBackupPrefix,
} from '@infloura/tools';
import { runDbRecoveryCli } from './cli/db-recovery.js';

function createMockR2Bucket() {
  const objects = new Map<string, { body: Buffer; contentType: string; metadata: Record<string, string>; mtimeMs: number }>();
  let forceGetErrorStatus: number | null = null;
  let clockTick = 0;

  const store = new R2MediaObjectStore({
    accountId: 'acct12345678',
    bucket: 'infloura-r2-recovery-test',
    accessKeyId: 'AK_TEST_RECOVERY_12345',
    secretAccessKey: 'SK_TOP_SECRET_DO_NOT_LEAK_67890',
    keyPrefix: 'env_prefix',
    retryMaxAttempts: 2,
    retryBaseDelayMs: 5,
    retryMaxDelayMs: 10,
    fetchFn: async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method ?? 'GET').toUpperCase();
      const bucketPrefix = '/infloura-r2-recovery-test/';
      const rawPathKey = url.pathname.startsWith(bucketPrefix)
        ? decodeURIComponent(url.pathname.slice(bucketPrefix.length))
        : '';

      const hdrs: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        hdrs[k.toLowerCase()] = v;
      });

      if (method === 'GET' && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') ?? '';
        const matching = Array.from(objects.entries())
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        const contentsXml = matching
          .map(
            ([k, v]) =>
              `<Contents><Key>${k}</Key><Size>${v.body.byteLength}</Size><LastModified>${new Date(
                v.mtimeMs
              ).toISOString()}</LastModified></Contents>`
          )
          .join('');
        return new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated>${contentsXml}</ListBucketResult>`,
          { status: 200, headers: { 'content-type': 'application/xml' } }
        );
      }

      if (method === 'PUT') {
        const chunks: Buffer[] = [];
        if (init?.body && typeof (init.body as any).getReader === 'function') {
          const reader = (init.body as ReadableStream<Uint8Array>).getReader();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) chunks.push(Buffer.from(value));
          }
        } else if (init?.body) {
          chunks.push(Buffer.from(init.body as Uint8Array));
        }
        const buf = Buffer.concat(chunks);
        objects.set(rawPathKey, {
          body: buf,
          contentType: hdrs['content-type'] ?? 'application/octet-stream',
          metadata: hdrs,
          mtimeMs: Date.UTC(2026, 11, 6, 10, 0, ++clockTick),
        });
        return new Response(null, { status: 200, headers: { etag: '"etag-mock-1"' } });
      }

      if (method === 'HEAD') {
        const obj = objects.get(rawPathKey);
        return obj
          ? new Response(null, {
              status: 200,
              headers: {
                'content-length': String(obj.body.byteLength),
                'content-type': obj.contentType,
                etag: '"etag-mock-1"',
              },
            })
          : new Response(null, { status: 404 });
      }

      if (method === 'GET') {
        if (forceGetErrorStatus !== null) {
          return new Response(
            `<Error><Code>InternalError</Code><Message>Upstream R2 failed for SK_TOP_SECRET_DO_NOT_LEAK_67890 ?X-Amz-Signature=deadbeef</Message></Error>`,
            { status: forceGetErrorStatus }
          );
        }
        const obj = objects.get(rawPathKey);
        if (!obj) {
          return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
        }
        return new Response(new Uint8Array(obj.body), {
          status: 200,
          headers: {
            'content-length': String(obj.body.byteLength),
            'content-type': obj.contentType,
            etag: '"etag-mock-1"',
          },
        });
      }

      return new Response(null, { status: 404 });
    },
  });

  return {
    store,
    objects,
    setForceGetErrorStatus: (status: number | null) => {
      forceGetErrorStatus = status;
    },
  };
}

export async function runVideoEditingV1M18bR2Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m18b-r2-'));
  let passed = 0;
  const total = 10;

  try {
    // 1. Seed a real WAL database & verified backup, upload to mocked R2 under `_system/db-backups/`
    const activeDbPath = path.join(tmpRoot, 'active.sqlite');
    const sourceBackupDir = path.join(tmpRoot, 'source-backups');
    const db = createDatabaseClient({ dbPath: activeDbPath, wal: true });
    initializeSchema(db);

    const now = '2026-12-06T08:00:00.000Z';
    db.sqlite
      .prepare(
        `INSERT INTO raw_signals (id, source_type, source_url, title, content, captured_at, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run('sig_r2_1', 'RSS', 'https://example.com/r2', 'Original Live Row', 'Keep untouched', now, '{}');

    const backupSvc = new DatabaseBackupService({
      sqlite: db.sqlite,
      backupDir: sourceBackupDir,
      minExpectedSchemaVersion: 69,
    });
    const createdBackup = await backupSvc.createBackup({ label: 'm18b_r2' });

    const r2Mock = createMockR2Bucket();
    const ns = 'staging_r2';
    const remoteDbKey = `_system/db-backups/${ns}/${createdBackup.metadata.backupFileName}`;
    const remoteMetaKey = `${remoteDbKey}.meta.json`;

    await r2Mock.store.putSystemBackupArtifact({
      backupKey: remoteDbKey,
      filePath: createdBackup.backupPath,
      expectedSizeBytes: createdBackup.metadata.sizeBytes,
      expectedSha256Hex: createdBackup.metadata.checksumSha256,
      contentType: 'application/x-sqlite3',
    });
    const metaBytes = await fs.readFile(createdBackup.metadataPath);
    const metaSha = crypto.createHash('sha256').update(metaBytes).digest('hex');
    await r2Mock.store.putSystemBackupArtifact({
      backupKey: remoteMetaKey,
      filePath: createdBackup.metadataPath,
      expectedSizeBytes: metaBytes.byteLength,
      expectedSha256Hex: metaSha,
      contentType: 'application/json',
    });

    // Also place an orphan `.sqlite` object (without .meta.json) and an unexpected extension object in the mock bucket
    r2Mock.objects.set(`env_prefix/_system/db-backups/${ns}/orphan-no-meta.sqlite`, {
      body: Buffer.from('orphan'),
      contentType: 'application/x-sqlite3',
      metadata: {},
      mtimeMs: Date.now() - 60_000,
    });
    r2Mock.objects.set(`env_prefix/_system/db-backups/${ns}/ignore-me.sh`, {
      body: Buffer.from('echo hi'),
      contentType: 'text/plain',
      metadata: {},
      mtimeMs: Date.now() - 60_000,
    });

    // Test 1: Operator-only discovery succeeds & pairs `.sqlite` + `.meta.json` cleanly, while flagging incomplete pairs
    {
      const svc = new BackupRecoveryService({ backupDir: sourceBackupDir, r2Store: r2Mock.store });
      const eligibleOnly = await svc.discoverBackups({ source: 'r2', namespace: ns });
      assert.equal(eligibleOnly.r2.length, 1);
      assert.equal(eligibleOnly.r2[0]!.objectKey, remoteDbKey);
      assert.equal(eligibleOnly.r2[0]!.metadataKey, remoteMetaKey);
      assert.equal(eligibleOnly.r2[0]!.eligible, true);

      const withIneligible = await svc.discoverBackups({
        source: 'r2',
        namespace: ns,
        includeIneligible: true,
      });
      assert.equal(withIneligible.r2.length, 2);
      const orphan = withIneligible.r2.find((b) => b.fileName === 'orphan-no-meta.sqlite');
      assert.equal(orphan?.eligible, false);
      assert.ok(orphan?.ineligibleReasons.includes('MISSING_METADATA_SIDECAR'));
      assert.equal(withIneligible.r2.some((b) => b.fileName.endsWith('.sh')), false);
      passed++;
    }

    // Test 2: Tenant-facing prefix isolation remains strictly intact & unauthorized `_system` / malformed paths fail closed
    {
      const tenantStore = r2Mock.store.forWorkspace('tenant_ws_1');
      assert.throws(() => validateR2ObjectKey(remoteDbKey), MediaStorageSecurityError);
      assert.throws(() => validateR2ListPrefix('_system/db-backups'), MediaStorageSecurityError);
      await assert.rejects(() => tenantStore.get(remoteDbKey), MediaStorageSecurityError);
      await assert.rejects(() => tenantStore.listByPrefix('_system/db-backups'), MediaStorageSecurityError);
      await assert.rejects(() => tenantStore.listSystemBackupArtifacts({ namespace: ns }), MediaStorageSecurityError);
      await assert.rejects(
        () =>
          tenantStore.getSystemBackupArtifact({
            backupKey: remoteDbKey,
            destFilePath: path.join(tmpRoot, 'tenant-steal.sqlite'),
          }),
        MediaStorageSecurityError
      );

      // Malformed keys, traversal, non-`_system/db-backups/` prefixes all rejected
      for (const badPrefix of [
        '',
        '_system',
        '_system/secrets',
        'workspaces/ws1',
        '../_system/db-backups',
        '_system/db-backups/%2e%2e/workspaces',
        '_system/db-backups/bad\\ns',
        '_system/db-backups/ns/extra/segment',
      ]) {
        assert.throws(() => validateSystemBackupPrefix({ prefix: badPrefix }), MediaStorageSecurityError);
      }

      for (const badKey of [
        '',
        'workspaces/ws1/assets/a.sqlite',
        '_system/other/default/a.sqlite',
        '_system/db-backups/default/../other/a.sqlite',
        '_system/db-backups/default/a.sqlite%00',
        '_system/db-backups/default/sub/a.sqlite',
        '_system/db-backups/default/script.sh',
      ]) {
        assert.throws(() => validateSystemBackupKey(badKey), MediaStorageSecurityError);
      }

      const svc = new BackupRecoveryService({ r2Store: r2Mock.store });
      await assert.rejects(
        () => svc.discoverBackups({ source: 'r2', prefix: '_system/other' }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'STORAGE_ERROR'
      );
      passed++;
    }

    // Test 3: Retrieve selected backup cleanly from R2 without overwriting existing files
    const downloadDir = path.join(tmpRoot, 'downloaded-backups');
    {
      const svc = new BackupRecoveryService({ backupDir: sourceBackupDir, r2Store: r2Mock.store });
      const retrieved = await svc.retrieveSystemBackup({
        backupKey: remoteDbKey,
        downloadDir,
      });
      assert.equal(retrieved.backupKey, remoteDbKey);
      assert.equal(retrieved.verifiedDownloadSha256, createdBackup.metadata.checksumSha256);
      assert.ok(fsSync.existsSync(retrieved.backupPath));
      assert.ok(fsSync.existsSync(retrieved.metadataPath));

      // Re-retrieving into the same downloadDir refuses overwrite
      await assert.rejects(
        () => svc.retrieveSystemBackup({ backupKey: remoteDbKey, downloadDir }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'ARTIFACT_EXISTS'
      );
      passed++;
    }

    // Test 4: Missing R2 objects (404), retrieval errors, and secret/URL sanitization
    {
      const errDownloadDir = path.join(tmpRoot, 'err-downloads');
      const svc = new BackupRecoveryService({ r2Store: r2Mock.store });

      // Missing object (404) leaves no leftover files
      await assert.rejects(
        () =>
          svc.retrieveSystemBackup({
            backupKey: `_system/db-backups/${ns}/does-not-exist.sqlite`,
            downloadDir: errDownloadDir,
          }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'BACKUP_NOT_FOUND'
      );

      // Upstream HTTP 500 redacts R2 secret and query signatures, leaving no partial files
      r2Mock.setForceGetErrorStatus(500);
      let caughtMsg = '';
      try {
        await svc.retrieveSystemBackup({
          backupKey: remoteDbKey,
          downloadDir: errDownloadDir,
        });
        assert.fail('Expected HTTP 500 retrieval failure');
      } catch (err: unknown) {
        assert.ok(err instanceof BackupRecoveryError);
        caughtMsg = err.message;
      } finally {
        r2Mock.setForceGetErrorStatus(null);
      }
      assert.ok(!caughtMsg.includes('SK_TOP_SECRET_DO_NOT_LEAK_67890'));
      assert.ok(!caughtMsg.includes('AK_TEST_RECOVERY_12345'));
      assert.ok(!caughtMsg.includes('deadbeef'));
      assert.equal(
        fsSync.existsSync(path.join(errDownloadDir, createdBackup.metadata.backupFileName)),
        false
      );
      passed++;
    }

    // Test 5: Corrupt SQLite file & checksum mismatch fail verification cleanly without staging artifacts
    {
      const svc = new BackupRecoveryService({ backupDir: downloadDir });
      const stageDir = path.join(tmpRoot, 'stage-corrupt');

      // 5a. Checksum mismatch on altered SQLite copy
      const badSumPath = path.join(tmpRoot, 'bad-checksum.sqlite');
      await fs.copyFile(createdBackup.backupPath, badSumPath);
      const raw = await fs.readFile(badSumPath);
      raw[raw.length - 1] = raw[raw.length - 1]! ^ 0xff;
      await fs.writeFile(badSumPath, raw);
      await fs.copyFile(createdBackup.metadataPath, `${badSumPath}.meta.json`);

      await assert.rejects(
        () => svc.verifyLocalBackup({ backupPath: badSumPath }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'VERIFICATION_FAILED'
      );
      await assert.rejects(
        () =>
          svc.stageBackupForRestore({
            backupPath: badSumPath,
            stageDir,
            confirmRestoreIntent: true,
          }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'VERIFICATION_FAILED'
      );
      assert.equal(fsSync.existsSync(stageDir), false, 'Failed verification must never create staging directory');

      // 5b. Non-SQLite garbage bytes WITH matching forged metadata checksum/size still fails PRAGMA integrity_check!
      const forgedPath = path.join(tmpRoot, 'forged-garbage.sqlite');
      const garbage = Buffer.from('NOT_A_VALID_SQLITE_DATABASE_HEADER_AND_PAGES');
      await fs.writeFile(forgedPath, garbage);
      const forgedMeta = {
        ...createdBackup.metadata,
        backupFileName: 'forged-garbage.sqlite',
        sizeBytes: garbage.byteLength,
        checksumSha256: crypto.createHash('sha256').update(garbage).digest('hex'),
      };
      await fs.writeFile(`${forgedPath}.meta.json`, JSON.stringify(forgedMeta));

      await assert.rejects(
        () => svc.verifyLocalBackup({ backupPath: forgedPath }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'VERIFICATION_FAILED'
      );
      passed++;
    }

    // Test 6: Foreign-key violation inside SQLite backup (with valid checksum) fails verification & blocks staging
    {
      const fkBadPath = path.join(tmpRoot, 'fk-violation.sqlite');
      const fkDb = createDatabaseClient({ dbPath: fkBadPath, wal: false });
      initializeSchema(fkDb);
      // Force foreign_keys OFF temporarily and insert orphan child row in `trends` referencing missing `signal_id`
      fkDb.sqlite.pragma('foreign_keys = OFF');
      fkDb.sqlite
        .prepare(
          `INSERT INTO trends (
             id, signal_id, status, topic, summary, keywords,
             keyword_velocity, audience_relevance, freshness_decay, composite_score, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'trend_orphan_fk',
          'missing_sig_id',
          'ACTIVE',
          'Orphan Topic',
          'Broken FK',
          '["broken"]',
          0.9,
          0.9,
          0.9,
          0.9,
          now,
          now
        );
      fkDb.close();

      const fkBuf = await fs.readFile(fkBadPath);
      const fkMeta = {
        ...createdBackup.metadata,
        backupFileName: 'fk-violation.sqlite',
        sizeBytes: fkBuf.byteLength,
        checksumSha256: crypto.createHash('sha256').update(fkBuf).digest('hex'),
      };
      await fs.writeFile(`${fkBadPath}.meta.json`, JSON.stringify(fkMeta));

      const svc = new BackupRecoveryService({ backupDir: tmpRoot });
      await assert.rejects(
        () => svc.verifyLocalBackup({ backupPath: fkBadPath }),
        (err: unknown) =>
          err instanceof BackupRecoveryError &&
          err.code === 'VERIFICATION_FAILED' &&
          err.details?.causeCode === 'FOREIGN_KEY_CHECK_FAILED'
      );

      const fkStageDir = path.join(tmpRoot, 'fk-stage');
      await assert.rejects(
        () =>
          svc.stageBackupForRestore({
            backupPath: fkBadPath,
            stageDir: fkStageDir,
            confirmRestoreIntent: true,
          }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'VERIFICATION_FAILED'
      );
      assert.equal(fsSync.existsSync(fkStageDir), false);
      passed++;
    }

    // Test 7: Lease conflicts (open DB + active unexpired process lease) block restore staging
    {
      const downloadedPath = path.join(downloadDir, createdBackup.metadata.backupFileName);
      const svc = new BackupRecoveryService({ backupDir: downloadDir });
      const stageConflictDir = path.join(tmpRoot, 'stage-lease-conflict');

      // 7a. Open active writer connection blocks staging
      await assert.rejects(
        () =>
          svc.stageBackupForRestore({
            backupPath: downloadedPath,
            stageDir: stageConflictDir,
            confirmRestoreIntent: true,
            targetDbPath: activeDbPath,
            activeSqlite: db.sqlite,
          }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'LEASE_CONFLICT'
      );

      // 7b. Active unexpired row in worker_process_leases blocks staging even when activeSqlite isn't passed
      const leaseMgr = new DatabaseProcessLeaseManager(db.sqlite, {
        role: 'EXECUTION_WORKER',
        leaseDurationMs: 60_000,
      });
      await leaseMgr.acquire();

      await assert.rejects(
        () =>
          svc.stageBackupForRestore({
            backupPath: downloadedPath,
            stageDir: stageConflictDir,
            confirmRestoreIntent: true,
            targetDbPath: activeDbPath,
          }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'LEASE_CONFLICT'
      );

      // Missing confirmRestoreIntent fails closed BEFORE staging
      await leaseMgr.release();
      await assert.rejects(
        () =>
          svc.stageBackupForRestore({
            backupPath: downloadedPath,
            stageDir: stageConflictDir,
            confirmRestoreIntent: false,
            targetDbPath: activeDbPath,
          }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'RESTORE_INTENT_REQUIRED'
      );
      passed++;
    }

    // Test 8: Explicit restore staging succeeds safely after lease release, never overwrites, and keeps active DB untouched
    {
      // Mutate active DB with a new marker row so we can prove staging NEVER overwrote active.sqlite!
      db.sqlite
        .prepare(
          `INSERT INTO raw_signals (id, source_type, source_url, title, content, captured_at, metadata)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run('sig_after_backup', 'RSS', 'https://example.com/after', 'Post-Backup Row', 'Must survive untouched', now, '{}');

      // Close writer DB cleanly for realistic offline-target staging test, or verify count via inspect
      db.close();

      const downloadedPath = path.join(downloadDir, createdBackup.metadata.backupFileName);
      const svc = new BackupRecoveryService({ backupDir: downloadDir });
      const stageDir = path.join(tmpRoot, 'stage-success');

      const staged = await svc.stageBackupForRestore({
        backupPath: downloadedPath,
        stageDir,
        stageId: 'stage_01',
        targetDbPath: activeDbPath,
        confirmRestoreIntent: true,
        requiredTables: DEFAULT_REQUIRED_CORE_TABLES,
      });

      assert.equal(staged.manifest.readyForExplicitRestore, true);
      assert.equal(staged.manifest.integrityResult, 'ok');
      assert.equal(staged.manifest.foreignKeyViolationsCount, 0);
      assert.equal(staged.manifest.leaseCheck.checked, true);
      assert.equal(staged.manifest.leaseCheck.safe, true);
      assert.ok(fsSync.existsSync(staged.stagedDbPath));
      assert.ok(fsSync.existsSync(staged.stagedMetadataPath));
      assert.ok(fsSync.existsSync(staged.manifestPath));

      // Repeat staging to same stageId refuses overwrite (`ARTIFACT_EXISTS`)
      await assert.rejects(
        () =>
          svc.stageBackupForRestore({
            backupPath: downloadedPath,
            stageDir,
            stageId: 'stage_01',
            targetDbPath: activeDbPath,
            confirmRestoreIntent: true,
          }),
        (err: unknown) => err instanceof BackupRecoveryError && err.code === 'ARTIFACT_EXISTS'
      );

      // Passing distinct stageId repeats cleanly
      const staged2 = await svc.stageBackupForRestore({
        backupPath: downloadedPath,
        stageDir,
        stageId: 'stage_02',
        targetDbPath: activeDbPath,
        confirmRestoreIntent: true,
      });
      assert.notEqual(staged2.stagedDbPath, staged.stagedDbPath);

      // Verify active database still has BOTH rows (untouched!)
      const verifyActive = createDatabaseClient({ dbPath: activeDbPath, wal: true });
      const countRow = verifyActive.sqlite
        .prepare('SELECT COUNT(*) AS cnt FROM raw_signals')
        .get() as { cnt: number };
      assert.equal(countRow.cnt, 2, 'Active DB must remain completely untouched by backup recovery operations');
      verifyActive.close();
      passed++;
    }

    // Test 9: Operator CLI `list`, `retrieve`, `verify`, `stage` end-to-end with mocked R2 and local files
    {
      const cliDownloads = path.join(tmpRoot, 'cli-downloads');
      const cliStage = path.join(tmpRoot, 'cli-stage');
      let outBuf: string[] = [];
      let errBuf: string[] = [];

      assert.equal(
        await runDbRecoveryCli(['--help'], {
          stdout: (s) => outBuf.push(s),
          stderr: (s) => errBuf.push(s),
        }),
        0
      );

      outBuf = [];
      errBuf = [];
      const listCode = await runDbRecoveryCli(['list', '--source', 'r2', '--namespace', ns], {
        r2Store: r2Mock.store,
        stdout: (s) => outBuf.push(s),
        stderr: (s) => errBuf.push(s),
      });
      assert.equal(listCode, 0);
      const listJson = JSON.parse(outBuf.join('\n'));
      assert.equal(listJson.ok, true);
      assert.equal(listJson.r2.length, 1);

      outBuf = [];
      const retrieveCode = await runDbRecoveryCli(
        ['retrieve', '--key', remoteDbKey, '--download-dir', cliDownloads],
        {
          r2Store: r2Mock.store,
          stdout: (s) => outBuf.push(s),
          stderr: (s) => errBuf.push(s),
        }
      );
      assert.equal(retrieveCode, 0);
      const retrieveJson = JSON.parse(outBuf.join('\n'));
      assert.equal(retrieveJson.ok, true);
      const retrievedFile = retrieveJson.result.backupPath as string;

      outBuf = [];
      const verifyCode = await runDbRecoveryCli(['verify', '--backup', retrievedFile], {
        stdout: (s) => outBuf.push(s),
        stderr: (s) => errBuf.push(s),
      });
      assert.equal(verifyCode, 0);
      const verifyJson = JSON.parse(outBuf.join('\n'));
      assert.equal(verifyJson.result.valid, true);

      // Staging via CLI without --confirm-restore-intent fails with exit code 1 & RESTORE_INTENT_REQUIRED
      errBuf = [];
      const stageRejected = await runDbRecoveryCli(
        ['stage', '--backup', retrievedFile, '--stage-dir', cliStage, '--target-db', activeDbPath],
        {
          stdout: (s) => outBuf.push(s),
          stderr: (s) => errBuf.push(s),
        }
      );
      assert.equal(stageRejected, 1);
      assert.equal(JSON.parse(errBuf.join('\n')).error.code, 'RESTORE_INTENT_REQUIRED');

      // Staging via CLI WITH --confirm-restore-intent succeeds
      outBuf = [];
      const stageOk = await runDbRecoveryCli(
        [
          'stage',
          '--backup',
          retrievedFile,
          '--stage-dir',
          cliStage,
          '--stage-id',
          'cli_slot_1',
          '--target-db',
          activeDbPath,
          '--confirm-restore-intent',
        ],
        {
          stdout: (s) => outBuf.push(s),
          stderr: (s) => errBuf.push(s),
        }
      );
      assert.equal(stageOk, 0);
      const stageJson = JSON.parse(outBuf.join('\n'));
      assert.equal(stageJson.result.manifest.readyForExplicitRestore, true);
      passed++;
    }

    // Test 10: CLI fails closed when R2 source requested without credentials (no secret leakage)
    {
      const errLines: string[] = [];
      const code = await runDbRecoveryCli(['list', '--source', 'r2'], {
        env: { NODE_ENV: 'production' },
        stderr: (s) => errLines.push(s),
      });
      assert.equal(code, 1);
      const errJson = JSON.parse(errLines.join('\n'));
      assert.equal(errJson.ok, false);
      assert.equal(errJson.error.code, 'STORAGE_ERROR');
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
  process.argv[1]?.endsWith('test-video-editing-v1-m18b-r2.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m18b-r2.js')
) {
  runVideoEditingV1M18bR2Tests()
    .then((r) => {
      console.log('M18B-R2 Backup Recovery Tooling Tests PASSED:', JSON.stringify(r));
      process.exit(0);
    })
    .catch((err) => {
      console.error('M18B-R2 Backup Recovery Tooling Tests FAILED:', err);
      process.exit(1);
    });
}
