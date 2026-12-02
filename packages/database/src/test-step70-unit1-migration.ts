import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createDatabaseClient, initializeSchema } from './client.js';

/**
 * Step 70 Unit 1 Verification Suite: Schema Migration & Backfills
 */
export async function runStep70Unit1Tests(): Promise<{ passed: number; total: number; details: string[] }> {
  const details: string[] = [];
  let passed = 0;
  const total = 6;

  const testDir = path.resolve('./.infloura/test-step70-unit1-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const freshDbPath = path.join(testDir, `fresh-${Date.now()}.db`);
  const legacyDbPath = path.join(testDir, `legacy-${Date.now()}.db`);
  const idempotencyDbPath = path.join(testDir, `idempotency-${Date.now()}.db`);

  try {
    // =========================================================================
    // Test 1: Fresh Database Initialization
    // =========================================================================
    const freshClient = createDatabaseClient({ dbPath: freshDbPath, wal: true });
    initializeSchema(freshClient);

    const leaseColsFresh = freshClient.sqlite.prepare("PRAGMA table_info(worker_process_leases)").all() as Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    const leaseEpochCol = leaseColsFresh.find((c) => c.name === 'lease_epoch');
    assert.ok(leaseEpochCol, 'lease_epoch column must exist in fresh worker_process_leases');
    assert.strictEqual(leaseEpochCol.type.toUpperCase(), 'INTEGER', 'lease_epoch must be INTEGER');
    assert.strictEqual(leaseEpochCol.notnull, 1, 'lease_epoch must be NOT NULL');

    const cycleColsFresh = freshClient.sqlite.prepare("PRAGMA table_info(marketing_cycles)").all() as Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    const streamEpochCol = cycleColsFresh.find((c) => c.name === 'stream_epoch');
    assert.ok(streamEpochCol, 'stream_epoch column must exist in fresh marketing_cycles');
    assert.strictEqual(streamEpochCol.type.toUpperCase(), 'INTEGER', 'stream_epoch must be INTEGER');
    assert.strictEqual(streamEpochCol.notnull, 1, 'stream_epoch must be NOT NULL');

    const lockColsFresh = freshClient.sqlite.prepare("PRAGMA table_info(marketing_cycle_locks)").all() as Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    const ownerInstanceCol = lockColsFresh.find((c) => c.name === 'owner_instance_id');
    const ownerProcessEpochCol = lockColsFresh.find((c) => c.name === 'owner_process_epoch');
    const lockEpochCol = lockColsFresh.find((c) => c.name === 'lock_epoch');
    const isHeldCol = lockColsFresh.find((c) => c.name === 'is_held');

    assert.ok(ownerInstanceCol, 'owner_instance_id must exist in fresh marketing_cycle_locks');
    assert.strictEqual(ownerInstanceCol.type.toUpperCase(), 'TEXT', 'owner_instance_id must be TEXT');
    assert.strictEqual(ownerInstanceCol.notnull, 1, 'owner_instance_id must be NOT NULL');

    assert.ok(ownerProcessEpochCol, 'owner_process_epoch must exist in fresh marketing_cycle_locks');
    assert.strictEqual(ownerProcessEpochCol.type.toUpperCase(), 'INTEGER', 'owner_process_epoch must be INTEGER');
    assert.strictEqual(ownerProcessEpochCol.notnull, 1, 'owner_process_epoch must be NOT NULL');

    assert.ok(lockEpochCol, 'lock_epoch must exist in fresh marketing_cycle_locks');
    assert.strictEqual(lockEpochCol.type.toUpperCase(), 'INTEGER', 'lock_epoch must be INTEGER');
    assert.strictEqual(lockEpochCol.notnull, 1, 'lock_epoch must be NOT NULL');

    assert.ok(isHeldCol, 'is_held must exist in fresh marketing_cycle_locks');
    assert.strictEqual(isHeldCol.type.toUpperCase(), 'INTEGER', 'is_held must be INTEGER');
    assert.strictEqual(isHeldCol.notnull, 1, 'is_held must be NOT NULL');

    const lockIndices = freshClient.sqlite.prepare("PRAGMA index_list(marketing_cycle_locks)").all() as Array<{ name: string }>;
    assert.ok(lockIndices.some((idx) => idx.name === 'marketing_cycle_locks_held_exp_idx'), 'marketing_cycle_locks_held_exp_idx must exist');

    freshClient.close();
    passed++;
    details.push('Test 1 Passed: Fresh database initialization creates all 6 Step 70 columns and indices with correct types and constraints.');

    // =========================================================================
    // Test 2: Migration of Legacy Pre-Step 70 Schema (Column Additions)
    // =========================================================================
    const rawLegacyDb = new Database(legacyDbPath);

    // Create tables using strictly pre-Step 70 schemas (without Step 70 columns)
    rawLegacyDb.exec(`
      CREATE TABLE worker_process_leases (
        role TEXT PRIMARY KEY,
        owner_instance_id TEXT NOT NULL,
        process_id INTEGER NOT NULL,
        hostname TEXT NOT NULL,
        lease_expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE marketing_cycles (
        id TEXT PRIMARY KEY,
        trigger_type TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'CREATED',
        current_stage TEXT NOT NULL DEFAULT 'RESEARCH',
        active_policy_version_id TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        research_signal_ids TEXT NOT NULL,
        trend_signal_ids TEXT NOT NULL,
        opportunity_ids TEXT NOT NULL,
        strategy_plan_id TEXT,
        generated_content_draft_ids TEXT NOT NULL,
        approval_request_ids TEXT NOT NULL,
        outbox_message_ids TEXT NOT NULL,
        observation_ids TEXT NOT NULL,
        evaluation_ids TEXT NOT NULL,
        learning_ids TEXT NOT NULL,
        proposal_ids TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        paused_at TEXT,
        failure_reason TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        metadata TEXT NOT NULL
      );

      CREATE TABLE marketing_cycle_locks (
        lock_key TEXT PRIMARY KEY,
        cycle_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `);

    // Verify none of the Step 70 columns exist yet
    const preLeaseCols = rawLegacyDb.prepare("PRAGMA table_info(worker_process_leases)").all() as Array<{ name: string }>;
    assert.strictEqual(preLeaseCols.some((c) => c.name === 'lease_epoch'), false, 'pre-migration lease_epoch must not exist');

    const preCycleCols = rawLegacyDb.prepare("PRAGMA table_info(marketing_cycles)").all() as Array<{ name: string }>;
    assert.strictEqual(preCycleCols.some((c) => c.name === 'stream_epoch'), false, 'pre-migration stream_epoch must not exist');

    const preLockCols = rawLegacyDb.prepare("PRAGMA table_info(marketing_cycle_locks)").all() as Array<{ name: string }>;
    assert.strictEqual(preLockCols.some((c) => c.name === 'owner_instance_id'), false, 'pre-migration owner_instance_id must not exist');
    assert.strictEqual(preLockCols.some((c) => c.name === 'is_held'), false, 'pre-migration is_held must not exist');

    rawLegacyDb.close();

    // Now run initializeSchema on the legacy database to trigger Step 70 migration
    const legacyClient = createDatabaseClient({ dbPath: legacyDbPath, wal: true });
    initializeSchema(legacyClient);

    // Verify all columns have been added
    const postLeaseCols = legacyClient.sqlite.prepare("PRAGMA table_info(worker_process_leases)").all() as Array<{ name: string }>;
    assert.ok(postLeaseCols.some((c) => c.name === 'lease_epoch'), 'lease_epoch must be added to worker_process_leases');

    const postCycleCols = legacyClient.sqlite.prepare("PRAGMA table_info(marketing_cycles)").all() as Array<{ name: string }>;
    assert.ok(postCycleCols.some((c) => c.name === 'stream_epoch'), 'stream_epoch must be added to marketing_cycles');

    const postLockCols = legacyClient.sqlite.prepare("PRAGMA table_info(marketing_cycle_locks)").all() as Array<{ name: string }>;
    assert.ok(postLockCols.some((c) => c.name === 'owner_instance_id'), 'owner_instance_id must be added to marketing_cycle_locks');
    assert.ok(postLockCols.some((c) => c.name === 'owner_process_epoch'), 'owner_process_epoch must be added to marketing_cycle_locks');
    assert.ok(postLockCols.some((c) => c.name === 'lock_epoch'), 'lock_epoch must be added to marketing_cycle_locks');
    assert.ok(postLockCols.some((c) => c.name === 'is_held'), 'is_held must be added to marketing_cycle_locks');

    legacyClient.close();
    passed++;
    details.push('Test 2 Passed: Step 70 migration successfully evolves pre-existing database tables and adds all required fencing columns.');

    // =========================================================================
    // Test 3: Existing Row and Business Data Preservation
    // =========================================================================
    const dataDbPath = path.join(testDir, `data-preservation-${Date.now()}.db`);
    const rawDataDb = new Database(dataDbPath);

    // Create pre-migration tables
    rawDataDb.exec(`
      CREATE TABLE worker_process_leases (
        role TEXT PRIMARY KEY,
        owner_instance_id TEXT NOT NULL,
        process_id INTEGER NOT NULL,
        hostname TEXT NOT NULL,
        lease_expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE marketing_cycles (
        id TEXT PRIMARY KEY,
        trigger_type TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'CREATED',
        current_stage TEXT NOT NULL DEFAULT 'RESEARCH',
        active_policy_version_id TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        research_signal_ids TEXT NOT NULL,
        trend_signal_ids TEXT NOT NULL,
        opportunity_ids TEXT NOT NULL,
        strategy_plan_id TEXT,
        generated_content_draft_ids TEXT NOT NULL,
        approval_request_ids TEXT NOT NULL,
        outbox_message_ids TEXT NOT NULL,
        observation_ids TEXT NOT NULL,
        evaluation_ids TEXT NOT NULL,
        learning_ids TEXT NOT NULL,
        proposal_ids TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        paused_at TEXT,
        failure_reason TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        metadata TEXT NOT NULL
      );

      INSERT INTO worker_process_leases VALUES (
        'MARKETING_ORCHESTRATOR',
        'inst_legacy_99',
        54321,
        'prod-host-1',
        '2026-11-10T12:00:00.000Z',
        '2026-11-10T10:00:00.000Z',
        '2026-11-10T10:00:00.000Z'
      );

      INSERT INTO marketing_cycles VALUES (
        'cyc_legacy_100',
        'SCHEDULED_CRON',
        'corr_legacy_100',
        '{"channel":"INSTAGRAM","targetAudience":"FOUNDERS"}',
        'RUNNING',
        'CONTENT_GENERATION',
        'pol_v1',
        'idem_legacy_100',
        '["sig_1","sig_2"]',
        '["trd_1"]',
        '["opp_1"]',
        'strat_plan_1',
        '["draft_1"]',
        '["appr_1"]',
        '["outbox_1"]',
        '[]',
        '[]',
        '[]',
        '[]',
        '2026-11-10T09:00:00.000Z',
        '2026-11-10T09:01:00.000Z',
        NULL,
        NULL,
        NULL,
        2,
        '{"experimentId":"exp_123"}'
      );
    `);
    rawDataDb.close();

    const dataClient = createDatabaseClient({ dbPath: dataDbPath, wal: true });
    initializeSchema(dataClient);

    // Verify worker_process_leases row is preserved intact with backfilled lease_epoch = 1
    const postLeaseRow = dataClient.sqlite.prepare("SELECT * FROM worker_process_leases WHERE role = 'MARKETING_ORCHESTRATOR'").get() as any;
    assert.strictEqual(postLeaseRow.owner_instance_id, 'inst_legacy_99');
    assert.strictEqual(postLeaseRow.process_id, 54321);
    assert.strictEqual(postLeaseRow.hostname, 'prod-host-1');
    assert.strictEqual(postLeaseRow.lease_expires_at, '2026-11-10T12:00:00.000Z');
    assert.strictEqual(postLeaseRow.lease_epoch, 1, 'lease_epoch must be backfilled to 1');

    // Verify marketing_cycles row is preserved intact with backfilled stream_epoch = 1
    const postCycleRow = dataClient.sqlite.prepare("SELECT * FROM marketing_cycles WHERE id = 'cyc_legacy_100'").get() as any;
    assert.strictEqual(postCycleRow.correlation_id, 'corr_legacy_100');
    assert.strictEqual(postCycleRow.state, 'RUNNING');
    assert.strictEqual(postCycleRow.current_stage, 'CONTENT_GENERATION');
    assert.strictEqual(postCycleRow.retry_count, 2);
    assert.strictEqual(postCycleRow.metadata, '{"experimentId":"exp_123"}');
    assert.strictEqual(postCycleRow.stream_epoch, 1, 'stream_epoch must be backfilled to 1');

    dataClient.close();
    passed++;
    details.push('Test 3 Passed: 100% of existing rows and business metadata preserved intact across migration.');

    // =========================================================================
    // Test 4: Legacy Ownerless Locks Marked Unheld (Never Treated as Held)
    // =========================================================================
    const lockDbPath = path.join(testDir, `lock-safety-${Date.now()}.db`);
    const rawLockDb = new Database(lockDbPath);

    rawLockDb.exec(`
      CREATE TABLE marketing_cycle_locks (
        lock_key TEXT PRIMARY KEY,
        cycle_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      -- Lock 1: Unexpired lock from legacy pre-fencing runtime (expires far in future)
      INSERT INTO marketing_cycle_locks VALUES (
        'lock_scope_GLOBAL_ALL',
        'cyc_legacy_active',
        '2026-11-10T10:00:00.000Z',
        '2099-01-01T00:00:00.000Z'
      );

      -- Lock 2: Expired lock from legacy pre-fencing runtime
      INSERT INTO marketing_cycle_locks VALUES (
        'lock_scope_FOUNDERS_INSTAGRAM',
        'cyc_legacy_expired',
        '2026-11-01T10:00:00.000Z',
        '2026-11-01T10:05:00.000Z'
      );
    `);
    rawLockDb.close();

    const lockClient = createDatabaseClient({ dbPath: lockDbPath, wal: true });
    initializeSchema(lockClient);

    const lock1 = lockClient.sqlite.prepare("SELECT * FROM marketing_cycle_locks WHERE lock_key = 'lock_scope_GLOBAL_ALL'").get() as any;
    const lock2 = lockClient.sqlite.prepare("SELECT * FROM marketing_cycle_locks WHERE lock_key = 'lock_scope_FOUNDERS_INSTAGRAM'").get() as any;

    // Both legacy locks must have owner_instance_id = '' (NEVER fabricate owner identity)
    assert.strictEqual(lock1.owner_instance_id, '', 'Legacy lock must not have fabricated owner');
    assert.strictEqual(lock2.owner_instance_id, '', 'Legacy lock must not have fabricated owner');

    // Both legacy locks must be unheld (is_held = 0), preventing fenced workers from mistaking them for valid ownership
    assert.strictEqual(lock1.is_held, 0, 'Legacy unexpired lock without verifiable owner must be marked is_held = 0');
    assert.strictEqual(lock2.is_held, 0, 'Legacy expired lock without verifiable owner must be marked is_held = 0');

    // Generations must be initialized to 1
    assert.strictEqual(lock1.lock_epoch, 1, 'lock_epoch must be initialized to 1');
    assert.strictEqual(lock1.owner_process_epoch, 1, 'owner_process_epoch must be initialized to 1');
    assert.strictEqual(lock2.lock_epoch, 1, 'lock_epoch must be initialized to 1');
    assert.strictEqual(lock2.owner_process_epoch, 1, 'owner_process_epoch must be initialized to 1');

    lockClient.close();
    passed++;
    details.push('Test 4 Passed: Legacy ownerless locks are safely backfilled with is_held = 0 and owner_instance_id = ""; never treated as held.');

    // =========================================================================
    // Test 5: Monotonic Generation Defaults Correctness
    // =========================================================================
    const genDbPath = path.join(testDir, `gen-defaults-${Date.now()}.db`);
    const genClient = createDatabaseClient({ dbPath: genDbPath, wal: true });
    initializeSchema(genClient);

    // Insert row relying on default values
    genClient.sqlite.prepare(`
      INSERT INTO worker_process_leases (role, owner_instance_id, process_id, hostname, lease_expires_at, created_at, updated_at)
      VALUES ('EXECUTION_WORKER', 'inst_gen_test', 9999, 'host_gen', '2026-11-10T12:00:00Z', '2026-11-10T10:00:00Z', '2026-11-10T10:00:00Z')
    `).run();

    const insertedLease = genClient.sqlite.prepare("SELECT lease_epoch FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'").get() as any;
    assert.strictEqual(insertedLease.lease_epoch, 1, 'lease_epoch default must be 1');

    genClient.sqlite.prepare(`
      INSERT INTO marketing_cycles (
        id, trigger_type, correlation_id, scope, idempotency_key, research_signal_ids, trend_signal_ids,
        opportunity_ids, generated_content_draft_ids, approval_request_ids, outbox_message_ids,
        observation_ids, evaluation_ids, learning_ids, proposal_ids, created_at, metadata
      ) VALUES (
        'cyc_default_gen', 'MANUAL_TRIGGER', 'corr_default_gen', '{}', 'idem_default_gen',
        '[]', '[]', '[]', '[]', '[]', '[]', '[]', '[]', '[]', '[]', '2026-11-10T10:00:00Z', '{}'
      )
    `).run();

    const insertedCycle = genClient.sqlite.prepare("SELECT stream_epoch FROM marketing_cycles WHERE id = 'cyc_default_gen'").get() as any;
    assert.strictEqual(insertedCycle.stream_epoch, 1, 'stream_epoch default must be 1');

    genClient.sqlite.prepare(`
      INSERT INTO marketing_cycle_locks (lock_key, cycle_id, acquired_at, expires_at)
      VALUES ('lock_default_gen', 'cyc_default_gen', '2026-11-10T10:00:00Z', '2026-11-10T10:05:00Z')
    `).run();

    const insertedLock = genClient.sqlite.prepare("SELECT owner_instance_id, owner_process_epoch, lock_epoch, is_held FROM marketing_cycle_locks WHERE lock_key = 'lock_default_gen'").get() as any;
    assert.strictEqual(insertedLock.owner_instance_id, '', 'owner_instance_id default must be empty string');
    assert.strictEqual(insertedLock.owner_process_epoch, 1, 'owner_process_epoch default must be 1');
    assert.strictEqual(insertedLock.lock_epoch, 1, 'lock_epoch default must be 1');
    assert.strictEqual(insertedLock.is_held, 0, 'is_held default must be 0');

    genClient.close();
    passed++;
    details.push('Test 5 Passed: Default values for lease_epoch (1), stream_epoch (1), lock_epoch (1), owner_process_epoch (1), and is_held (0) operate correctly.');

    // =========================================================================
    // Test 6: Re-Running Migration Idempotency (Repeatable Execution)
    // =========================================================================
    const idemClient = createDatabaseClient({ dbPath: idempotencyDbPath, wal: true });
    
    // Run 1: First schema initialization
    initializeSchema(idemClient);

    // Insert active test data
    idemClient.sqlite.prepare(`
      INSERT INTO worker_process_leases (role, owner_instance_id, process_id, hostname, lease_epoch, lease_expires_at, created_at, updated_at)
      VALUES ('ORCHESTRATOR', 'inst_idem_1', 1111, 'host_idem', 5, '2026-11-10T12:00:00Z', '2026-11-10T10:00:00Z', '2026-11-10T10:00:00Z')
    `).run();

    idemClient.sqlite.prepare(`
      INSERT INTO marketing_cycle_locks (lock_key, cycle_id, owner_instance_id, owner_process_epoch, lock_epoch, is_held, acquired_at, expires_at)
      VALUES ('lock_idem_test', 'cyc_idem_1', 'inst_idem_1', 5, 8, 1, '2026-11-10T10:00:00Z', '2026-11-10T10:05:00Z')
    `).run();

    // Run 2: Re-run migration on populated database
    initializeSchema(idemClient);

    // Run 3: Third re-run to guarantee complete stability
    initializeSchema(idemClient);

    // Verify existing higher epochs (lease_epoch = 5, lock_epoch = 8, is_held = 1) were NOT overwritten or reset
    const stableLease = idemClient.sqlite.prepare("SELECT lease_epoch FROM worker_process_leases WHERE role = 'ORCHESTRATOR'").get() as any;
    assert.strictEqual(stableLease.lease_epoch, 5, 'Re-running migration must not reset lease_epoch');

    const stableLock = idemClient.sqlite.prepare("SELECT lock_epoch, is_held, owner_instance_id FROM marketing_cycle_locks WHERE lock_key = 'lock_idem_test'").get() as any;
    assert.strictEqual(stableLock.lock_epoch, 8, 'Re-running migration must not reset lock_epoch');
    assert.strictEqual(stableLock.is_held, 1, 'Re-running migration must not reset is_held for verifiable owners');
    assert.strictEqual(stableLock.owner_instance_id, 'inst_idem_1', 'owner_instance_id preserved');

    idemClient.close();
    passed++;
    details.push('Test 6 Passed: Repeated migration execution is completely idempotent and preserves existing active epoch history.');

  } finally {
    // Cleanup temporary test databases
    try {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup error on open file handles
    }
  }

  return { passed, total, details };
}

// Allow direct execution via tsx
if (
  process.argv[1]?.endsWith('test-step70-unit1-migration.ts') ||
  process.argv[1]?.endsWith('test-step70-unit1-migration.js')
) {
  runStep70Unit1Tests()
    .then((result) => {
      console.log('\n======================================================');
      console.log('Step 70 Unit 1 Migration Tests PASSED:');
      console.log(`Passed: ${result.passed} / ${result.total}`);
      for (const d of result.details) {
        console.log(`• ${d}`);
      }
      console.log('======================================================\n');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 70 Unit 1 Migration Tests FAILED:', err);
      process.exit(1);
    });
}
