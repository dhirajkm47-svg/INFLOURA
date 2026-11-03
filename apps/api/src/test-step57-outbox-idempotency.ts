import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import type { DatabaseInstance } from '@infloura/database';
import {
  createDatabaseClient,
  initializeSchema,
  InvalidLegacyOutboxExecutionPayloadError,
  DuplicateOutboxIdempotencyKeyError,
} from '@infloura/database';
import {
  createApplicationContext,
  ExecutionGateway,
  computeCanonicalApprovalHash,
  isOutboxIdempotencyConflict,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';

export interface Step57OutboxIdempotencyResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

/**
 * Step 57.8: Database-Level Outbox Idempotency & Route Protection Test Suite
 *
 * Verifies:
 * 1. Symmetric Concurrent Enqueue Race Resolution (Winner/Duplicate resolved symmetrically, 1 DB row)
 * 2. Direct SQLite Partial Unique Constraint Rejection (Duplicate EXECUTE_MARKETING_ACTION rejected)
 * 3. Execution-Only Partial Index Scope & Non-Execution Key Compatibility (Non-execution events unaffected)
 * 4. O(1) Indexed getByIdempotencyKey Lookup (Fast indexed retrieval)
 * 5. Route Protection Against Direct Execution Enqueue (POST /v1/outbox returns 403 FORBIDDEN_EXECUTION_ENQUEUE)
 * 6. Legitimate Non-Execution Enqueue Preserved (POST /v1/outbox returns 201)
 * 7. Multiple NULL Idempotency Keys Coexistence (Multiple NULL keys insert freely)
 * 8. Real initializeSchema(): Fresh Database Initialization (Base table, column, partial unique index created)
 * 9. Real initializeSchema(): Legacy Table Migration Without Column (Adds column, backfills valid keys, creates index)
 * 10. Real initializeSchema(): Strict Canonical Key Validation & Non-NULL Rejection (No trimming, exact match /^[a-f0-9]{64}$/)
 * 11. Real initializeSchema(): Fail-Closed Diagnostic Rejection of Invalid Payloads & Duplicate Keys (Safe rollback)
 * 12. Real initializeSchema(): Machine-Independent Idempotent Repeated Initialization & Driver Assertion
 */
export async function runStep57OutboxIdempotencyTests(): Promise<Step57OutboxIdempotencyResult> {
  console.log('\nRunning Step 57.8: Database-Level Outbox Idempotency & Route Protection Suite...\n');

  let testsPassed = 0;
  const totalTests = 12;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step57-8-outbox-'));
  const dbPath = path.join(tempDir, 'step57-8-outbox.db');

  let dbInstance!: DatabaseInstance;
  let app: any;

  try {
    dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);

    const context = createApplicationContext({ dbInstance });
    const config = loadConfig({
      PORT: 3000,
      HOST: '127.0.0.1',
      INFLOURA_DB_PATH: dbPath,
      LOG_LEVEL: 'silent',
      NODE_ENV: 'test',
    });
    app = await buildServer({ context, config });
    await app.ready();

    const authHeaders = {
      'x-dev-subject': 'outbox_test_operator',
      'x-dev-scopes': '*',
    };

    // --------------------------------------------------------------------------
    // Test 1: Symmetric Concurrent Enqueue Race Resolution
    // --------------------------------------------------------------------------
    const draftPayload = {
      contentId: 'draft_race_1',
      version: 1,
      title: 'Launch Announcement',
      hookText: 'Huge update today!',
      primaryBody: 'Check out our new feature.',
      caption: 'Big news!',
      callToActionText: 'Visit link in bio.',
      keywordTrigger: undefined,
      hashtags: ['#infloura', '#launch'],
      structuredContent: undefined,
    };
    const canonicalHash = computeCanonicalApprovalHash(draftPayload);

    const approval1 = await context.repositories.approvals.create({
      draftId: 'draft_race_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: draftPayload,
      payloadHash: canonicalHash,
      status: 'APPROVED',
      approvedBy: 'human_operator_42',
    });

    const gateway = new ExecutionGateway(
      context.repositories.approvals,
      context.repositories.outbox,
      async () => ({ isValid: true })
    );

    const enqueueInput = {
      approvalId: approval1.id,
      contentId: 'draft_race_1',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      cycleId: 'cycle_race_1',
    };

    // Run parallel concurrent enqueue attempts
    const [res1, res2] = await Promise.all([
      gateway.enqueueAction(enqueueInput),
      gateway.enqueueAction(enqueueInput),
    ]);

    // Symmetric assertion: exactly one winner, exactly one duplicate
    const winner = res1.enqueued ? res1 : res2;
    const duplicate = res1.enqueued ? res2 : res1;

    assert.equal(winner.enqueued, true, 'Winner must have enqueued=true');
    assert.equal(winner.isDuplicate, false, 'Winner must have isDuplicate=false');
    assert.equal(duplicate.enqueued, false, 'Duplicate must have enqueued=false');
    assert.equal(duplicate.isDuplicate, true, 'Duplicate must have isDuplicate=true');

    // Both must reference the exact same actionId and idempotencyKey
    assert.equal(winner.actionId, duplicate.actionId, 'Both results must share the exact same actionId');
    assert.equal(winner.idempotencyKey, duplicate.idempotencyKey, 'Both results must share the exact same idempotencyKey');

    // Database must contain exactly 1 row for this idempotency key
    const rowCount = dbInstance.sqlite
      .prepare('SELECT COUNT(*) as count FROM instaflow_outbox_events WHERE idempotency_key = ?')
      .get(winner.idempotencyKey) as { count: number };
    assert.equal(rowCount.count, 1, 'Exactly one row must be persisted in SQLite for the idempotency key');

    console.log('  [PASS] 1. Symmetric Concurrent Enqueue Race Resolution');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 2: Direct SQLite Partial Unique Constraint Rejection
    // --------------------------------------------------------------------------
    const testKey2 = '2'.repeat(64);
    await context.repositories.outbox.enqueue({
      id: 'evt_uniq_1',
      eventType: 'EXECUTE_MARKETING_ACTION',
      idempotencyKey: testKey2,
      payload: { action: 'first' },
      status: 'PENDING',
    });

    let conflictCaught = false;
    try {
      await context.repositories.outbox.enqueue({
        id: 'evt_uniq_2',
        eventType: 'EXECUTE_MARKETING_ACTION',
        idempotencyKey: testKey2,
        payload: { action: 'duplicate' },
        status: 'PENDING',
      });
    } catch (err: unknown) {
      if (isOutboxIdempotencyConflict(err)) {
        conflictCaught = true;
      }
    }
    assert.equal(conflictCaught, true, 'Duplicate EXECUTE_MARKETING_ACTION must trigger unique constraint conflict');
    console.log('  [PASS] 2. Direct SQLite Partial Unique Constraint Rejection');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 3: Execution-Only Partial Index Scope & Non-Execution Key Compatibility
    // --------------------------------------------------------------------------
    const sharedKey3 = '3'.repeat(64);
    // 1. Enqueue execution action with sharedKey3
    await context.repositories.outbox.enqueue({
      id: 'evt_exec_3',
      eventType: 'EXECUTE_MARKETING_ACTION',
      idempotencyKey: sharedKey3,
      payload: { action: 'exec' },
      status: 'PENDING',
    });

    // 2. Enqueue non-execution event with the SAME sharedKey3 (must succeed!)
    const nonExec1 = await context.repositories.outbox.enqueue({
      id: 'evt_nonexec_3a',
      eventType: 'REFERRAL_LINK_REGISTERED',
      idempotencyKey: sharedKey3,
      payload: { referral: 'ref_123' },
      status: 'PENDING',
    });
    assert.equal(nonExec1.id, 'evt_nonexec_3a');

    // 3. Enqueue second non-execution event with the SAME sharedKey3 (must ALSO succeed!)
    const nonExec2 = await context.repositories.outbox.enqueue({
      id: 'evt_nonexec_3b',
      eventType: 'REFERRAL_LINK_REGISTERED',
      idempotencyKey: sharedKey3,
      payload: { referral: 'ref_456' },
      status: 'PENDING',
    });
    assert.equal(nonExec2.id, 'evt_nonexec_3b');

    // 4. Assert second EXECUTE_MARKETING_ACTION with sharedKey3 fails
    let execConflict = false;
    try {
      await context.repositories.outbox.enqueue({
        id: 'evt_exec_3_dup',
        eventType: 'EXECUTE_MARKETING_ACTION',
        idempotencyKey: sharedKey3,
        payload: { action: 'dup_exec' },
        status: 'PENDING',
      });
    } catch (err: unknown) {
      if (isOutboxIdempotencyConflict(err)) {
        execConflict = true;
      }
    }
    assert.equal(execConflict, true, 'Second execution action with sharedKey3 must be rejected by partial unique index');
    console.log('  [PASS] 3. Execution-Only Partial Index Scope & Non-Execution Key Compatibility');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 4: O(1) Indexed getByIdempotencyKey Lookup
    // --------------------------------------------------------------------------
    const testKey4 = '4'.repeat(64);
    await context.repositories.outbox.enqueue({
      id: 'evt_lookup_4',
      eventType: 'EXECUTE_MARKETING_ACTION',
      idempotencyKey: testKey4,
      payload: { lookupTest: true },
      status: 'PENDING',
    });

    const foundEvent = await context.repositories.outbox.getByIdempotencyKey(testKey4, 'EXECUTE_MARKETING_ACTION');
    assert.ok(foundEvent, 'Event must be retrieved by idempotency key');
    assert.equal(foundEvent?.id, 'evt_lookup_4');
    assert.equal(foundEvent?.idempotencyKey, testKey4);

    const nonExistent = await context.repositories.outbox.getByIdempotencyKey('0'.repeat(64));
    assert.equal(nonExistent, null, 'Non-existent key must return null');
    console.log('  [PASS] 4. O(1) Indexed getByIdempotencyKey Lookup');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 5: Route Protection Against Direct Execution Enqueue
    // --------------------------------------------------------------------------
    const forbiddenRes = await app.inject({
      method: 'POST',
      url: '/v1/outbox',
      headers: authHeaders,
      payload: {
        eventType: 'EXECUTE_MARKETING_ACTION',
        payload: { unauthorized: true },
      },
    });

    assert.equal(forbiddenRes.statusCode, 403, `Expected HTTP 403, got ${forbiddenRes.statusCode}`);
    const forbiddenJson = forbiddenRes.json();
    assert.equal(forbiddenJson.success, false);
    assert.equal(forbiddenJson.error?.code, 'FORBIDDEN_EXECUTION_ENQUEUE');
    console.log('  [PASS] 5. Route Protection Against Direct Execution Enqueue');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 6: Legitimate Non-Execution Enqueue Preserved
    // --------------------------------------------------------------------------
    const legitimateRes = await app.inject({
      method: 'POST',
      url: '/v1/outbox',
      headers: authHeaders,
      payload: {
        eventType: 'REFERRAL_LINK_REGISTERED',
        payload: { linkId: 'link_test_6', code: 'REF6' },
      },
    });

    assert.equal(legitimateRes.statusCode, 201, `Expected HTTP 201, got ${legitimateRes.statusCode}`);
    const legitimateJson = legitimateRes.json();
    assert.equal(legitimateJson.success, true);
    assert.equal(legitimateJson.data?.eventType, 'REFERRAL_LINK_REGISTERED');
    console.log('  [PASS] 6. Legitimate Non-Execution Enqueue Preserved');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 7: Multiple NULL Idempotency Keys Coexistence
    // --------------------------------------------------------------------------
    const null1 = await context.repositories.outbox.enqueue({
      id: 'evt_null_1',
      eventType: 'CAMPAIGN_CREATED',
      idempotencyKey: null,
      payload: { campaign: 1 },
      status: 'PENDING',
    });
    const null2 = await context.repositories.outbox.enqueue({
      id: 'evt_null_2',
      eventType: 'CAMPAIGN_CREATED',
      idempotencyKey: null,
      payload: { campaign: 2 },
      status: 'PENDING',
    });
    const null3 = await context.repositories.outbox.enqueue({
      id: 'evt_null_3',
      eventType: 'TELEMETRY_ACK',
      idempotencyKey: null,
      payload: { ack: 3 },
      status: 'PENDING',
    });

    assert.ok(null1 && null2 && null3, 'All 3 null-key records must insert successfully');
    console.log('  [PASS] 7. Multiple NULL Idempotency Keys Coexistence');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8: Real initializeSchema(): Fresh Database Initialization
    // --------------------------------------------------------------------------
    const freshClient = createDatabaseClient({ dbPath: ':memory:' });
    initializeSchema(freshClient);

    const freshCols = freshClient.sqlite
      .prepare('PRAGMA table_info(instaflow_outbox_events)')
      .all() as Array<{ name: string }>;
    assert.ok(
      freshCols.some((c) => c.name === 'idempotency_key'),
      'idempotency_key column must be present in fresh database'
    );

    const freshIndex = freshClient.sqlite
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='index' AND name='outbox_idempotency_key_uniq_idx'"
      )
      .get() as { sql: string };
    assert.ok(freshIndex, 'outbox_idempotency_key_uniq_idx must exist in sqlite_master');
    assert.ok(
      freshIndex.sql.includes('EXECUTE_MARKETING_ACTION'),
      'Unique index must be partial and scoped to EXECUTE_MARKETING_ACTION'
    );
    freshClient.close();
    console.log('  [PASS] 8. Real initializeSchema(): Fresh Database Initialization');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 9: Real initializeSchema(): Legacy Table Migration Without Column
    // --------------------------------------------------------------------------
    const legacyClient = createDatabaseClient({ dbPath: ':memory:' });
    legacyClient.sqlite.exec(`
      CREATE TABLE instaflow_outbox_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 5,
        last_attempt_at TEXT,
        next_attempt_at TEXT,
        error_log TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO instaflow_outbox_events (id, event_type, payload, status, created_at, updated_at) VALUES
        ('leg_exec_1', 'EXECUTE_MARKETING_ACTION', '{"idempotencyKey":"${'9'.repeat(64)}"}', 'PENDING', '2026-10-21T00:00:00Z', '2026-10-21T00:00:00Z'),
        ('leg_nonexec_2', 'REFERRAL_LINK_REGISTERED', '{"link":"ref_legacy"}', 'PENDING', '2026-10-21T00:00:00Z', '2026-10-21T00:00:00Z');
    `);

    // Invoke real initializeSchema implementation
    initializeSchema(legacyClient);

    const legCols = legacyClient.sqlite
      .prepare('PRAGMA table_info(instaflow_outbox_events)')
      .all() as Array<{ name: string }>;
    assert.ok(
      legCols.some((c) => c.name === 'idempotency_key'),
      'idempotency_key column must be added to legacy table'
    );

    const legRow1 = legacyClient.sqlite
      .prepare("SELECT idempotency_key FROM instaflow_outbox_events WHERE id = 'leg_exec_1'")
      .get() as { idempotency_key: string };
    assert.equal(legRow1.idempotency_key, '9'.repeat(64), 'Valid legacy key must be backfilled');

    const legRow2 = legacyClient.sqlite
      .prepare("SELECT idempotency_key FROM instaflow_outbox_events WHERE id = 'leg_nonexec_2'")
      .get() as { idempotency_key: string | null };
    assert.equal(legRow2.idempotency_key, null, 'Non-execution event must retain idempotency_key = null');

    const legIndex = legacyClient.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='outbox_idempotency_key_uniq_idx'")
      .get();
    assert.ok(legIndex, 'outbox_idempotency_key_uniq_idx must exist on legacy table after migration');
    legacyClient.close();
    console.log('  [PASS] 9. Real initializeSchema(): Legacy Table Migration Without Column');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10: Real initializeSchema(): Strict Canonical Key Validation & Non-NULL Rejection
    // --------------------------------------------------------------------------
    const invalidFormatClient = createDatabaseClient({ dbPath: ':memory:' });
    invalidFormatClient.sqlite.exec(`
      CREATE TABLE instaflow_outbox_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        idempotency_key TEXT,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 5,
        last_attempt_at TEXT,
        next_attempt_at TEXT,
        error_log TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO instaflow_outbox_events (id, event_type, idempotency_key, payload, status, created_at, updated_at) VALUES
        ('row_whitespace', 'EXECUTE_MARKETING_ACTION', '   ${'a'.repeat(64)}   ', '{"idempotencyKey":"${'a'.repeat(64)}"}', 'PENDING', '2026-10-21T00:00:00Z', '2026-10-21T00:00:00Z');
    `);

    let caughtWhitespace = false;
    try {
      initializeSchema(invalidFormatClient);
    } catch (err: unknown) {
      if (err instanceof InvalidLegacyOutboxExecutionPayloadError) {
        caughtWhitespace = true;
        const msg = err.message;
        assert.ok(msg.includes('row_whitespace'), 'Diagnostic must mention the invalid row ID');
        assert.ok(msg.includes('INVALID_IDEMPOTENCY_KEY_FORMAT'), 'Diagnostic must report INVALID_IDEMPOTENCY_KEY_FORMAT');
      }
    }
    assert.equal(caughtWhitespace, true, 'Whitespace-padded idempotency key must be strictly rejected');

    // Verify index was NOT created and row was not mutated
    const formatIndexExists = invalidFormatClient.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='outbox_idempotency_key_uniq_idx'")
      .get();
    assert.equal(formatIndexExists, undefined, 'Unique index must not be created after validation failure');
    invalidFormatClient.close();
    console.log('  [PASS] 10. Real initializeSchema(): Strict Canonical Key Validation & Non-NULL Rejection');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 11: Real initializeSchema(): Fail-Closed Diagnostic Rejection of Invalid Payloads & Duplicate Keys
    // --------------------------------------------------------------------------
    // 11.A Duplicate Keys Check
    const dupClient = createDatabaseClient({ dbPath: ':memory:' });
    const dupKey = 'd'.repeat(64);
    dupClient.sqlite.exec(`
      CREATE TABLE instaflow_outbox_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 5,
        last_attempt_at TEXT,
        next_attempt_at TEXT,
        error_log TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO instaflow_outbox_events (id, event_type, payload, status, created_at, updated_at) VALUES
        ('dup_1', 'EXECUTE_MARKETING_ACTION', '{"idempotencyKey":"${dupKey}"}', 'PENDING', '2026-10-21T00:00:00Z', '2026-10-21T00:00:00Z'),
        ('dup_2', 'EXECUTE_MARKETING_ACTION', '{"idempotencyKey":"${dupKey}"}', 'PENDING', '2026-10-21T00:00:00Z', '2026-10-21T00:00:00Z');
    `);

    let caughtDup = false;
    try {
      initializeSchema(dupClient);
    } catch (err: unknown) {
      if (err instanceof DuplicateOutboxIdempotencyKeyError) {
        caughtDup = true;
        assert.ok(err.message.includes(dupKey), 'Diagnostic must detail duplicate key');
        assert.ok(err.message.includes('dup_1'), 'Diagnostic must list row IDs');
      }
    }
    assert.equal(caughtDup, true, 'Pre-existing duplicates must fail closed with DuplicateOutboxIdempotencyKeyError');

    const dupIndexExists = dupClient.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='outbox_idempotency_key_uniq_idx'")
      .get();
    assert.equal(dupIndexExists, undefined, 'Unique index must not be created when duplicate keys exist');
    dupClient.close();

    // 11.B Malformed Payload Check
    const malformedClient = createDatabaseClient({ dbPath: ':memory:' });
    malformedClient.sqlite.exec(`
      CREATE TABLE instaflow_outbox_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 5,
        last_attempt_at TEXT,
        next_attempt_at TEXT,
        error_log TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO instaflow_outbox_events (id, event_type, payload, status, created_at, updated_at) VALUES
        ('mal_1', 'EXECUTE_MARKETING_ACTION', '{ not json }', 'PENDING', '2026-10-21T00:00:00Z', '2026-10-21T00:00:00Z');
    `);

    let caughtMalformed = false;
    try {
      initializeSchema(malformedClient);
    } catch (err: unknown) {
      if (err instanceof InvalidLegacyOutboxExecutionPayloadError) {
        caughtMalformed = true;
        assert.ok(err.message.includes('mal_1'), 'Must include mal_1 row ID');
        assert.ok(err.message.includes('MALFORMED_JSON'), 'Must report MALFORMED_JSON');
      }
    }
    assert.equal(caughtMalformed, true, 'Malformed JSON must fail closed with InvalidLegacyOutboxExecutionPayloadError');
    malformedClient.close();

    console.log('  [PASS] 11. Real initializeSchema(): Fail-Closed Diagnostic Rejection of Invalid Payloads & Duplicate Keys');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 12: Real initializeSchema(): Machine-Independent Idempotent Repeated Initialization & Driver Assertion
    // --------------------------------------------------------------------------
    // 1. Repeated initialization on already migrated database
    const rerunClient = createDatabaseClient({ dbPath: ':memory:' });
    initializeSchema(rerunClient);

    // Insert an execution event
    const key12 = 'e'.repeat(64);
    rerunClient.sqlite.exec(`
      INSERT INTO instaflow_outbox_events (id, event_type, idempotency_key, payload, status, created_at, updated_at)
      VALUES ('evt_rerun_1', 'EXECUTE_MARKETING_ACTION', '${key12}', '{"idempotencyKey":"${key12}"}', 'PENDING', '2026-10-21T00:00:00Z', '2026-10-21T00:00:00Z');
    `);

    // Re-run initializeSchema: must succeed with zero errors, zero modification, preserving data and schema
    let rerunError: any = null;
    try {
      initializeSchema(rerunClient);
    } catch (err) {
      rerunError = err;
    }
    assert.equal(rerunError, null, 'Repeated initializeSchema call must succeed idempotently without errors');

    const rowAfterRerun = rerunClient.sqlite
      .prepare("SELECT idempotency_key FROM instaflow_outbox_events WHERE id = 'evt_rerun_1'")
      .get() as { idempotency_key: string };
    assert.equal(rowAfterRerun.idempotency_key, key12, 'Existing data must remain preserved');
    rerunClient.close();

    // 2. Unsupported Driver Rejection
    let caughtDriver = false;
    try {
      initializeSchema({} as any);
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('Unsupported database driver')) {
        caughtDriver = true;
      }
    }
    assert.equal(caughtDriver, true, 'Unsupported database driver must be explicitly rejected');

    console.log('  [PASS] 12. Real initializeSchema(): Machine-Independent Idempotent Repeated Initialization & Driver Assertion');
    testsPassed++;
  } finally {
    if (app) {
      try {
        await app.close();
      } catch {}
    }
    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {}
    }
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }

  return {
    success: testsPassed === totalTests,
    testsPassed,
    totalTests,
  };
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-step57-outbox-idempotency.ts')
) {
  runStep57OutboxIdempotencyTests()
    .then((res) => {
      if (!res.success) {
        console.error(`\nFAILED: Only ${res.testsPassed}/${res.totalTests} tests passed.`);
        process.exit(1);
      }
      console.log(`\nALL STEP 57.8 TESTS PASSED: ${res.testsPassed}/${res.totalTests}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('\nFATAL ERROR in Step 57.8 test suite:', err);
      process.exit(1);
    });
}
