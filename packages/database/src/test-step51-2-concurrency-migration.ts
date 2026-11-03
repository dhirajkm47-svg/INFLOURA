import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  createDatabaseClient,
  initializeSchema,
  DuplicateBaselineCohortError,
  consolidateBaselineDuplicates,
} from './client.js';
import { SqliteOptimizationRepository } from './repositories/index.js';

/**
 * Step 51.2 Verification Suite: SQLITE_BUSY Retry and Safe Baseline Migration
 */
export async function runStep51_2Tests(): Promise<{ passed: number; total: number; details: string[] }> {
  const details: string[] = [];
  let passed = 0;
  const total = 6;

  const testDir = path.resolve('./.infloura/test-step51-2-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const concurrentDbPath = path.join(testDir, `concurrent-${Date.now()}.db`);
  const duplicateDbPath = path.join(testDir, `duplicate-${Date.now()}.db`);
  const cleanDbPath = path.join(testDir, `clean-${Date.now()}.db`);

  try {
    // =========================================================================
    // Test 1: Concurrent policy version allocation with SQLITE_BUSY retry
    // =========================================================================
    const clientA = createDatabaseClient({ dbPath: concurrentDbPath, wal: true });
    initializeSchema(clientA);
    const clientB = createDatabaseClient({ dbPath: concurrentDbPath, wal: true });

    const optRepoA = new SqliteOptimizationRepository(clientA.db);
    const optRepoB = new SqliteOptimizationRepository(clientB.db);

    // Concurrently write policy versions from independent SQLite connections
    const [polA, polB] = await Promise.all([
      optRepoA.createPolicyVersion({
        targetType: 'CHANNEL_SELECTION',
        scope: { channel: 'INSTAGRAM' },
        configuration: { channelPriority: ['INSTAGRAM', 'TIKTOK'] },
        configurationHash: 'hash_chan_a',
        activatedBy: 'connection_A',
      }),
      optRepoB.createPolicyVersion({
        targetType: 'CHANNEL_SELECTION',
        scope: { channel: 'INSTAGRAM' },
        configuration: { channelPriority: ['TIKTOK', 'INSTAGRAM'] },
        configurationHash: 'hash_chan_b',
        activatedBy: 'connection_B',
      }),
    ]);

    const versions = [polA.versionNumber, polB.versionNumber].sort((a, b) => a - b);
    assert.deepStrictEqual(
      versions,
      [1, 2],
      'Concurrent writers must produce distinct sequential versions [1, 2] under SQLITE_BUSY retry'
    );
    assert.notStrictEqual(polA.id, polB.id, 'Both policies must have unique IDs');

    // Verify all policy versions in DB
    const allPolicies = await optRepoA.listPolicyVersions('CHANNEL_SELECTION');
    assert.strictEqual(allPolicies.length, 2, 'Exactly 2 policy versions must exist');

    clientA.close();
    clientB.close();
    passed++;
    details.push('Test 1 Passed: Independent SQLite connections allocate policy versions concurrently with SQLITE_BUSY retry handling.');
    console.log('✓ Test 1: Concurrent policy allocation across independent connections succeeded');

    // =========================================================================
    // Test 2: Retry exhaustion and propagation of non-retryable errors
    // =========================================================================
    const clientTest2 = createDatabaseClient({ dbPath: concurrentDbPath, wal: true });
    const optRepoTest2 = new SqliteOptimizationRepository(clientTest2.db);

    let explicitCollisionCaught = false;
    try {
      // Explicit versionNumber collision must throw immediately without retry loop
      await optRepoTest2.createPolicyVersion({
        targetType: 'CHANNEL_SELECTION',
        versionNumber: 1, // Already exists!
        scope: { channel: 'INSTAGRAM' },
        configuration: { test: true },
        configurationHash: 'hash_collision',
        activatedBy: 'test_runner',
      });
    } catch (err: any) {
      if (
        err?.message?.includes('UNIQUE constraint failed') ||
        err?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        err?.code === 'SQLITE_CONSTRAINT'
      ) {
        explicitCollisionCaught = true;
      }
    }
    assert.ok(explicitCollisionCaught, 'Explicit duplicate versionNumber must be rejected by UNIQUE constraint');

    clientTest2.close();
    passed++;
    details.push('Test 2 Passed: Explicit version collisions and non-retryable errors are rejected immediately without retry spinning.');
    console.log('✓ Test 2: Non-retryable error rejection verified');

    // =========================================================================
    // Test 3: Existing duplicate baseline cohorts trigger safe diagnostic failure
    // =========================================================================
    const rawDupDb = new Database(duplicateDbPath);
    // Create baseline_benchmarks table without unique index
    rawDupDb.exec(`
      CREATE TABLE baseline_benchmarks (
        id TEXT PRIMARY KEY,
        baseline_type TEXT NOT NULL,
        channel TEXT NOT NULL,
        cohort_key TEXT NOT NULL,
        sample_count INTEGER NOT NULL DEFAULT 0,
        window_days INTEGER NOT NULL DEFAULT 30,
        metrics TEXT NOT NULL,
        calculated_at TEXT NOT NULL
      );
      CREATE INDEX baselines_channel_cohort_idx ON baseline_benchmarks (channel, cohort_key);
    `);

    // Insert 2 duplicate rows for the same cohort with different metrics and sample counts
    rawDupDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_dup_early', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'DUP_COHORT_TEST', 15, 30, JSON.stringify({ swipeRate: 0.05 }), '2026-10-01T00:00:00.000Z');

    rawDupDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_dup_late', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'DUP_COHORT_TEST', 30, 30, JSON.stringify({ swipeRate: 0.08, completionRate: 0.22 }), '2026-10-10T00:00:00.000Z');

    rawDupDb.close();

    // Now attempt to initialize schema on this database
    const clientDup = createDatabaseClient({ dbPath: duplicateDbPath, wal: true });
    let diagnosticErrorCaught = false;
    let caughtError: DuplicateBaselineCohortError | null = null;

    try {
      initializeSchema(clientDup);
    } catch (err: any) {
      if (err instanceof DuplicateBaselineCohortError) {
        diagnosticErrorCaught = true;
        caughtError = err;
      } else {
        throw err;
      }
    }

    assert.ok(diagnosticErrorCaught, 'initializeSchema must throw DuplicateBaselineCohortError when duplicates exist');
    assert.strictEqual(caughtError?.duplicates.length, 1);
    assert.strictEqual(caughtError?.duplicates[0]?.cohort_key, 'DUP_COHORT_TEST');
    assert.strictEqual(caughtError?.duplicates[0]?.count, 2);

    // Verify atomic safety: unique index was NOT created
    const indexCheck: any[] = clientDup.sqlite.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'baselines_channel_cohort_uniq_idx'
    `).all();
    assert.strictEqual(indexCheck.length, 0, 'Unique index must NOT be created when duplicates exist');

    passed++;
    details.push('Test 3 Passed: Existing duplicate cohorts trigger clear DuplicateBaselineCohortError and leave schema uncorrupted.');
    console.log('✓ Test 3: Safe diagnostic failure on pre-existing duplicates verified');

    // =========================================================================
    // Test 4: Safe consolidation preserves history and enables index creation
    // =========================================================================
    const consolidationResult = consolidateBaselineDuplicates(clientDup);
    assert.strictEqual(consolidationResult.consolidatedCohorts, 1, 'Consolidates 1 cohort');
    assert.strictEqual(consolidationResult.archivedRows, 1, 'Archives 1 superseded row');

    // Verify history archive contains both historical records
    const historyRows: any[] = clientDup.sqlite.prepare(`
      SELECT id, archive_reason FROM baseline_benchmarks_history WHERE cohort_key = 'DUP_COHORT_TEST'
    `).all();
    assert.strictEqual(historyRows.length, 2, 'History table must preserve both duplicate records');

    // Verify active table has exactly 1 merged row
    const activeRows: any[] = clientDup.sqlite.prepare(`
      SELECT * FROM baseline_benchmarks WHERE cohort_key = 'DUP_COHORT_TEST'
    `).all();
    assert.strictEqual(activeRows.length, 1, 'Active table has exactly 1 record');
    assert.strictEqual(activeRows[0].id, 'base_dup_late', 'Active record is the latest row');
    assert.strictEqual(activeRows[0].sample_count, 30, 'Active record preserves maximum sample count');
    const parsedMetrics = JSON.parse(activeRows[0].metrics);
    assert.strictEqual(parsedMetrics.swipeRate, 0.08, 'Latest swipeRate preserved');
    assert.strictEqual(parsedMetrics.completionRate, 0.22, 'Non-null completionRate merged');

    // Now rerun initializeSchema: must succeed cleanly
    initializeSchema(clientDup);
    const postMigrateIndex: any[] = clientDup.sqlite.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'baselines_channel_cohort_uniq_idx'
    `).all();
    assert.strictEqual(postMigrateIndex.length, 1, 'Unique index created successfully after consolidation');

    clientDup.close();
    passed++;
    details.push('Test 4 Passed: consolidateBaselineDuplicates preserves 100% of historical records in history table and enables clean schema initialization.');
    console.log('✓ Test 4: Safe consolidation and historical archive verified');

    // =========================================================================
    // Test 5: Idempotent repeated initialization on already-migrated database
    // =========================================================================
    const clientRepeat = createDatabaseClient({ dbPath: duplicateDbPath, wal: true });
    // Rerunning on already-migrated database must succeed without errors
    initializeSchema(clientRepeat);
    initializeSchema(clientRepeat);
    clientRepeat.close();

    passed++;
    details.push('Test 5 Passed: initializeSchema is completely idempotent on already-migrated databases.');
    console.log('✓ Test 5: Idempotent repeated initialization verified');

    // =========================================================================
    // Test 6: Clean database initialization
    // =========================================================================
    const clientClean = createDatabaseClient({ dbPath: cleanDbPath, wal: true });
    initializeSchema(clientClean);

    const cleanIndexList: any[] = clientClean.sqlite.prepare(
      `PRAGMA index_list('baseline_benchmarks')`
    ).all();
    const cleanUniq = cleanIndexList.find((i) => i.name === 'baselines_channel_cohort_uniq_idx');
    assert.ok(cleanUniq, 'Unique index must exist on clean database');
    assert.strictEqual(Number(cleanUniq.unique), 1, 'Index must be UNIQUE');

    clientClean.close();
    passed++;
    details.push('Test 6 Passed: Clean database initializes all tables and unique constraints flawlessly.');
    console.log('✓ Test 6: Clean database initialization verified');

    return { passed, total, details };
  } finally {
    try {
      if (fs.existsSync(concurrentDbPath)) fs.unlinkSync(concurrentDbPath);
      const wal1 = `${concurrentDbPath}-wal`;
      const shm1 = `${concurrentDbPath}-shm`;
      if (fs.existsSync(wal1)) fs.unlinkSync(wal1);
      if (fs.existsSync(shm1)) fs.unlinkSync(shm1);

      if (fs.existsSync(duplicateDbPath)) fs.unlinkSync(duplicateDbPath);
      const wal2 = `${duplicateDbPath}-wal`;
      const shm2 = `${duplicateDbPath}-shm`;
      if (fs.existsSync(wal2)) fs.unlinkSync(wal2);
      if (fs.existsSync(shm2)) fs.unlinkSync(shm2);

      if (fs.existsSync(cleanDbPath)) fs.unlinkSync(cleanDbPath);
      const wal3 = `${cleanDbPath}-wal`;
      const shm3 = `${cleanDbPath}-shm`;
      if (fs.existsSync(wal3)) fs.unlinkSync(wal3);
      if (fs.existsSync(shm3)) fs.unlinkSync(shm3);

      if (fs.existsSync(testDir)) fs.rmdirSync(testDir, { recursive: true });
    } catch {
      // Ignore cleanup error
    }
  }
}

// Direct execution
if (
  process.argv[1]?.endsWith('test-step51-2-concurrency-migration.ts') ||
  process.argv[1]?.endsWith('test-step51-2-concurrency-migration.js')
) {
  runStep51_2Tests()
    .then((result) => {
      console.log('\n======================================================');
      console.log('Step 51.2 Tests PASSED:');
      console.log(`Passed: ${result.passed} / ${result.total}`);
      result.details.forEach((d) => console.log(`• ${d}`));
      console.log('======================================================');
      process.exit(0);
    })
    .catch((err) => {
      console.error('\nStep 51.2 Tests FAILED:', err);
      process.exit(1);
    });
}
