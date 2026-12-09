import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  DatabaseBackupService,
  DatabaseDurabilityError,
  checkpointDatabaseSafely,
  inspectDatabaseDurability,
  DEFAULT_REQUIRED_CORE_TABLES,
} from './index.js';

export async function runDatabaseDurabilityM13Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const rootTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m13-db-'));
  let passed = 0;
  const total = 7;

  try {
    const activeDbPath = path.join(rootTmp, 'active.sqlite');
    const backupDir = path.join(rootTmp, 'backups');
    const dbInstance = createDatabaseClient({ dbPath: activeDbPath, wal: true });
    initializeSchema(dbInstance);

    try {
      // Seed real rows & foreign-key chain (raw_signals -> trends)
      const now = new Date('2026-12-03T10:00:00.000Z').toISOString();
      dbInstance.sqlite
        .prepare(
          `INSERT INTO raw_signals (id, source_type, source_url, title, content, captured_at, metadata)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run('sig_m13_1', 'RSS', 'https://example.com', 'M13 Test Signal', 'Payload', now, '{"ok":true}');

      // 1. inspectDatabaseDurability reports live WAL mode and schema v69
      const snap = inspectDatabaseDurability(dbInstance.sqlite);
      assert.equal(snap.open, true);
      assert.equal(snap.journalMode, 'wal');
      assert.equal(snap.walEnabled, true);
      assert.equal(snap.schemaVersion, 69);
      assert.equal(snap.durabilityPosture, 'PERSISTENT_FILE');
      assert.ok(snap.tableCount >= DEFAULT_REQUIRED_CORE_TABLES.length);
      passed++;

      // 2. Non-WAL DB accurately reports walEnabled: false (never hardcoded true)
      const nonWalPath = path.join(rootTmp, 'nonwal.sqlite');
      const nonWal = createDatabaseClient({ dbPath: nonWalPath, wal: false });
      try {
        nonWal.sqlite.pragma('journal_mode = DELETE');
        const nonWalSnap = inspectDatabaseDurability(nonWal.sqlite);
        assert.equal(nonWalSnap.journalMode, 'delete');
        assert.equal(nonWalSnap.walEnabled, false);

        const skipCkpt = checkpointDatabaseSafely(nonWal.sqlite, { mode: 'TRUNCATE' });
        assert.equal(skipCkpt.executed, false);
        assert.equal(skipCkpt.skippedReason, 'JOURNAL_MODE_DELETE');
      } finally {
        nonWal.close();
      }
      passed++;

      // 3. Create consistent backup using SQLite online backup API + checksum & integrity metadata
      let tick = 0;
      const service = new DatabaseBackupService({
        sqlite: dbInstance.sqlite,
        backupDir,
        retentionCount: 2,
        minExpectedSchemaVersion: 69,
        clockFn: () => new Date(Date.UTC(2026, 11, 3, 10, 0, tick++)),
      });

      const first = await service.createBackup({ label: 'initial' });
      assert.ok(fsSync.existsSync(first.backupPath));
      assert.ok(fsSync.existsSync(first.metadataPath));
      assert.equal(first.metadata.schemaVersion, 69);
      assert.equal(first.metadata.integrityVerified, true);
      assert.equal(first.metadata.foreignKeysVerified, true);
      assert.equal(first.metadata.remainingPages, 0);
      assert.equal(first.metadata.checksumSha256.length, 64);
      passed++;

      // 4. Isolated restore verification leaves active DB untouched & catches tampering
      const activeBeforeSignalCount = (
        dbInstance.sqlite.prepare('SELECT COUNT(*) AS cnt FROM raw_signals').get() as { cnt: number }
      ).cnt;
      assert.equal(activeBeforeSignalCount, 1);

      const verified = await service.verifyAndStageRestore({
        backupPath: first.backupPath,
        requiredTables: DEFAULT_REQUIRED_CORE_TABLES,
      });
      assert.equal(verified.valid, true);
      assert.equal(verified.integrityResult, 'ok');
      assert.equal(verified.foreignKeyViolationsCount, 0);
      assert.equal(verified.schemaVersion, 69);

      // Corrupt copy and verify checksum failure
      const corruptPath = path.join(backupDir, 'corrupt-copy.sqlite');
      const corruptMetaPath = `${corruptPath}.meta.json`;
      await fs.copyFile(first.backupPath, corruptPath);
      await fs.copyFile(first.metadataPath, corruptMetaPath);
      const buf = await fs.readFile(corruptPath);
      buf[buf.length - 1] = buf[buf.length - 1]! ^ 0xff;
      await fs.writeFile(corruptPath, buf);

      await assert.rejects(
        () => service.verifyAndStageRestore({ backupPath: corruptPath }),
        (err: unknown) => err instanceof DatabaseDurabilityError && err.code === 'CHECKSUM_MISMATCH'
      );
      await fs.unlink(corruptPath);
      await fs.unlink(corruptMetaPath);
      passed++;

      // 5. Explicit restore refuses active/open target and succeeds safely against isolated stopped target
      await assert.rejects(
        () =>
          service.restoreBackupExplicit({
            backupPath: first.backupPath,
            targetDbPath: activeDbPath,
            confirmTargetStopped: true,
            allowOverwriteExisting: true,
          }),
        (err: unknown) => err instanceof DatabaseDurabilityError && err.code === 'UNSAFE_RESTORE_TARGET'
      );

      const stoppedTarget = path.join(rootTmp, 'stopped-target.sqlite');
      await fs.writeFile(stoppedTarget, 'stale-old-db');
      const restoreRes = await service.restoreBackupExplicit({
        backupPath: first.backupPath,
        targetDbPath: stoppedTarget,
        confirmTargetStopped: true,
        allowOverwriteExisting: true,
        requiredTables: DEFAULT_REQUIRED_CORE_TABLES,
      });
      assert.ok(restoreRes.previousBackupCopyPath && fsSync.existsSync(restoreRes.previousBackupCopyPath));
      const restoredClient = createDatabaseClient({ dbPath: stoppedTarget, wal: false });
      try {
        const restoredRow = restoredClient.sqlite
          .prepare('SELECT title FROM raw_signals WHERE id = ?')
          .get('sig_m13_1') as { title: string } | undefined;
        assert.equal(restoredRow?.title, 'M13 Test Signal');
      } finally {
        restoredClient.close();
      }
      passed++;

      // 6. WAL checkpoint safety (skips inside transaction, succeeds outside) & incomplete backup cleanup
      dbInstance.sqlite.exec('BEGIN IMMEDIATE');
      const txCkpt = checkpointDatabaseSafely(dbInstance.sqlite, { mode: 'TRUNCATE' });
      assert.equal(txCkpt.executed, false);
      assert.equal(txCkpt.skippedReason, 'ACTIVE_TRANSACTION');
      dbInstance.sqlite.exec('ROLLBACK');

      const cleanCkpt = checkpointDatabaseSafely(dbInstance.sqlite, { mode: 'TRUNCATE' });
      assert.equal(cleanCkpt.executed, true);
      assert.equal(cleanCkpt.journalMode, 'wal');

      // Incomplete aborted backup cleans staging files and throws
      const ac = new AbortController();
      ac.abort();
      await assert.rejects(
        () => service.createBackup({ label: 'aborted', signal: ac.signal }),
        (err: unknown) => err instanceof DatabaseDurabilityError && err.code === 'BACKUP_TIMEOUT'
      );
      const leftoverTmps = (await fs.readdir(backupDir)).filter((f) => f.endsWith('.tmp'));
      assert.equal(leftoverTmps.length, 0);
      passed++;

      // 7. Backup retention policy preserves newest N snapshots & prunes oldest
      await service.createBackup({ label: 'second', applyRetention: false });
      await service.createBackup({ label: 'third', applyRetention: true, retentionCount: 2 });
      const remaining = await service.listBackups();
      assert.equal(remaining.length, 2);
      assert.equal(remaining[0]!.metadata.label, 'third');
      assert.equal(remaining[1]!.metadata.label, 'second');
      passed++;
    } finally {
      if (dbInstance.sqlite.open) {
        dbInstance.close();
      }
    }

    return {
      success: true,
      testsPassed: passed,
      totalTests: total,
    };
  } finally {
    await fs.rm(rootTmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (
  process.argv[1]?.endsWith('test-durability-m13.ts') ||
  process.argv[1]?.endsWith('test-durability-m13.js')
) {
  runDatabaseDurabilityM13Tests()
    .then((r) => {
      console.log('M13 Database Durability Tests PASSED:', JSON.stringify(r));
      process.exit(0);
    })
    .catch((err) => {
      console.error('M13 Database Durability Tests FAILED:', err);
      process.exit(1);
    });
}
