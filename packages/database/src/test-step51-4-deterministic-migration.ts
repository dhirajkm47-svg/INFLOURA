import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  initializeSchema,
  DuplicateBaselineCohortError,
  consolidateBaselineDuplicates,
} from './client.js';

/**
 * Step 51.4 Deterministic Baseline Tie-Breaker Regression Suite
 */
export async function runStep51_4Tests(): Promise<{ passed: number; total: number; details: string[] }> {
  const details: string[] = [];
  let passed = 0;
  const total = 4;

  const testDir = path.resolve('./.infloura/test-step51-4-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const testDbPath = path.join(testDir, `tie-breaker-${Date.now()}.db`);
  const rawDb = new Database(testDbPath);

  try {
    // Setup baseline table without unique index
    rawDb.exec(`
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

    // =========================================================================
    // Test 1: Identical calculated_at tie-breaker uses id DESC deterministically
    // =========================================================================
    const sharedTimestamp = '2026-10-10T12:00:00.000Z';

    // Insert lower id first, higher id second
    rawDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_alpha', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'TIE_COHORT_1', 15, 30, JSON.stringify({ metricA: 1 }), sharedTimestamp);

    rawDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_omega', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'TIE_COHORT_1', 25, 30, JSON.stringify({ metricB: 2 }), sharedTimestamp);

    const clientWrapper = { sqlite: rawDb };
    const res1 = consolidateBaselineDuplicates(clientWrapper);
    assert.strictEqual(res1.consolidatedCohorts, 1);
    assert.strictEqual(res1.archivedRows, 1);

    const active1: any = rawDb.prepare('SELECT * FROM baseline_benchmarks WHERE cohort_key = ?').get('TIE_COHORT_1');
    assert.strictEqual(
      active1.id,
      'base_omega',
      'Tie with identical calculated_at must deterministically select base_omega (id DESC)'
    );

    passed++;
    details.push('Test 1 Passed: Identical calculated_at tie breaks deterministically to base_omega using id DESC.');
    console.log('✓ Test 1: Identical calculated_at tie-breaker determinism verified');

    // =========================================================================
    // Test 2: Inverted physical insertion order yields the same deterministic winner
    // =========================================================================
    // Insert higher id first, lower id second
    rawDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_zulu', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'TIE_COHORT_2', 30, 30, JSON.stringify({ metricZ: 9 }), sharedTimestamp);

    rawDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_bravo', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'TIE_COHORT_2', 10, 30, JSON.stringify({ metricB: 5 }), sharedTimestamp);

    const res2 = consolidateBaselineDuplicates(clientWrapper);
    assert.strictEqual(res2.consolidatedCohorts, 1);
    assert.strictEqual(res2.archivedRows, 1);

    const active2: any = rawDb.prepare('SELECT * FROM baseline_benchmarks WHERE cohort_key = ?').get('TIE_COHORT_2');
    assert.strictEqual(
      active2.id,
      'base_zulu',
      'Inverted insertion order still selects base_zulu deterministically'
    );

    passed++;
    details.push('Test 2 Passed: Inverted insertion order consistently selects higher lexicographical ID deterministically.');
    console.log('✓ Test 2: Physical insert order independence verified');

    // =========================================================================
    // Test 3: Safe diagnostic behavior of initializeSchema() is preserved
    // =========================================================================
    // Insert a new unmerged duplicate cohort
    rawDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_dup_x1', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'UNCONSOLIDATED_COHORT', 10, 30, '{}', sharedTimestamp);

    rawDb.prepare(`
      INSERT INTO baseline_benchmarks (id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('base_dup_x2', 'FORMAT_SPECIFIC', 'INSTAGRAM', 'UNCONSOLIDATED_COHORT', 20, 30, '{}', sharedTimestamp);

    let diagnosticCaught = false;
    try {
      initializeSchema({ exec: (sql) => rawDb.exec(sql), sqlite: rawDb });
    } catch (err: any) {
      if (err instanceof DuplicateBaselineCohortError) {
        diagnosticCaught = true;
      }
    }
    assert.ok(
      diagnosticCaught,
      'initializeSchema() must NOT automatically consolidate; must fail safely with DuplicateBaselineCohortError'
    );

    passed++;
    details.push('Test 3 Passed: initializeSchema() preserves safe diagnostic failure and refuses automatic consolidation.');
    console.log('✓ Test 3: Diagnostic failure protection preserved');

    // =========================================================================
    // Test 4: Schema initialization succeeds after manual consolidation
    // =========================================================================
    consolidateBaselineDuplicates(clientWrapper);
    initializeSchema({ exec: (sql) => rawDb.exec(sql), sqlite: rawDb });

    const uniqIndex: any = rawDb.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'baselines_channel_cohort_uniq_idx'`
    ).get();
    assert.ok(uniqIndex, 'Unique index created successfully after consolidation');

    passed++;
    details.push('Test 4 Passed: Schema initialization succeeds cleanly after consolidation.');
    console.log('✓ Test 4: Post-consolidation schema initialization verified');

    return { passed, total, details };
  } finally {
    rawDb.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const wal = `${testDbPath}-wal`;
      const shm = `${testDbPath}-shm`;
      if (fs.existsSync(wal)) fs.unlinkSync(wal);
      if (fs.existsSync(shm)) fs.unlinkSync(shm);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir, { recursive: true });
    } catch {
      // Ignore cleanup error
    }
  }
}

// Direct execution
if (
  process.argv[1]?.endsWith('test-step51-4-deterministic-migration.ts') ||
  process.argv[1]?.endsWith('test-step51-4-deterministic-migration.js')
) {
  runStep51_4Tests()
    .then((result) => {
      console.log('\n======================================================');
      console.log('Step 51.4 Deterministic Migration Tests PASSED:');
      console.log(`Passed: ${result.passed} / ${result.total}`);
      result.details.forEach((d) => console.log(`• ${d}`));
      console.log('======================================================');
      process.exit(0);
    })
    .catch((err) => {
      console.error('\nStep 51.4 Tests FAILED:', err);
      process.exit(1);
    });
}
