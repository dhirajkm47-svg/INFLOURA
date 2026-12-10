import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createDatabaseClient, initializeSchema } from './client.js';

/**
 * Step 70 Unit 5.1 Verification Suite: Outbox Schema Evolution & Migration Safety
 */
export async function runStep70Unit5MigrationTests(): Promise<{ passed: number; total: number; details: string[] }> {
  const details: string[] = [];
  let passed = 0;
  const total = 8;

  const testDir = path.resolve('./.infloura/test-step70-unit5-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const freshDbPath = path.join(testDir, `fresh-${Date.now()}.db`);
  const legacyDbPath = path.join(testDir, `legacy-${Date.now()}.db`);
  const idempotencyDbPath = path.join(testDir, `idempotency-${Date.now()}.db`);
  const ambiguityDbPath = path.join(testDir, `ambiguity-${Date.now()}.db`);
  const pendingDbPath = path.join(testDir, `pending-${Date.now()}.db`);
  const uniqDbPath = path.join(testDir, `uniq-${Date.now()}.db`);
  const fkDbPath = path.join(testDir, `fk-${Date.now()}.db`);

  try {
    // =========================================================================
    // Test 1: Fresh Database Initialization (Columns, Indexes, Tables & Triggers)
    // =========================================================================
    const freshClient = createDatabaseClient({ dbPath: freshDbPath, wal: true });
    initializeSchema(freshClient);

    const outboxColsFresh = freshClient.sqlite.prepare('PRAGMA table_info(instaflow_outbox_events)').all() as Array<{
      cid: number;
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;

    // Verify all 6 new columns on instaflow_outbox_events
    const claimTokenCol = outboxColsFresh.find((c) => c.name === 'claim_token');
    assert.ok(claimTokenCol, 'claim_token column must exist on fresh instaflow_outbox_events');
    assert.strictEqual(claimTokenCol.type.toUpperCase(), 'TEXT');
    assert.strictEqual(claimTokenCol.notnull, 0, 'claim_token must be nullable');

    const claimEpochCol = outboxColsFresh.find((c) => c.name === 'claim_epoch');
    assert.ok(claimEpochCol, 'claim_epoch column must exist on fresh instaflow_outbox_events');
    assert.strictEqual(claimEpochCol.type.toUpperCase(), 'INTEGER');
    assert.strictEqual(claimEpochCol.notnull, 1, 'claim_epoch must be NOT NULL');
    assert.strictEqual(claimEpochCol.dflt_value, '0', 'claim_epoch default must be 0');

    const ownerInstanceCol = outboxColsFresh.find((c) => c.name === 'owner_instance_id');
    assert.ok(ownerInstanceCol, 'owner_instance_id column must exist on fresh instaflow_outbox_events');
    assert.strictEqual(ownerInstanceCol.type.toUpperCase(), 'TEXT');
    assert.strictEqual(ownerInstanceCol.notnull, 1, 'owner_instance_id must be NOT NULL');
    assert.strictEqual(ownerInstanceCol.dflt_value, "''", 'owner_instance_id default must be empty string');

    const leaseExpiresCol = outboxColsFresh.find((c) => c.name === 'lease_expires_at');
    assert.ok(leaseExpiresCol, 'lease_expires_at column must exist on fresh instaflow_outbox_events');
    assert.strictEqual(leaseExpiresCol.type.toUpperCase(), 'TEXT');
    assert.strictEqual(leaseExpiresCol.notnull, 0, 'lease_expires_at must be nullable');

    const quarantinedAtCol = outboxColsFresh.find((c) => c.name === 'quarantined_at');
    assert.ok(quarantinedAtCol, 'quarantined_at column must exist on fresh instaflow_outbox_events');
    assert.strictEqual(quarantinedAtCol.type.toUpperCase(), 'TEXT');
    assert.strictEqual(quarantinedAtCol.notnull, 0, 'quarantined_at must be nullable');

    const quarantineReasonCol = outboxColsFresh.find((c) => c.name === 'quarantine_reason');
    assert.ok(quarantineReasonCol, 'quarantine_reason column must exist on fresh instaflow_outbox_events');
    assert.strictEqual(quarantineReasonCol.type.toUpperCase(), 'TEXT');
    assert.strictEqual(quarantineReasonCol.notnull, 0, 'quarantine_reason must be nullable');

    // Verify indexes on instaflow_outbox_events
    const outboxIndices = freshClient.sqlite.prepare('PRAGMA index_list(instaflow_outbox_events)').all() as Array<{ name: string }>;
    assert.ok(outboxIndices.some((idx) => idx.name === 'outbox_claim_fence_idx'), 'outbox_claim_fence_idx must exist');
    assert.ok(outboxIndices.some((idx) => idx.name === 'outbox_lease_exp_idx'), 'outbox_lease_exp_idx must exist');
    assert.ok(outboxIndices.some((idx) => idx.name === 'outbox_quarantine_idx'), 'outbox_quarantine_idx must exist');

    // Verify outbox_orphaned_receipts table and columns
    const orphanCols = freshClient.sqlite.prepare('PRAGMA table_info(outbox_orphaned_receipts)').all() as Array<{ name: string; type: string; notnull: number }>;
    assert.ok(orphanCols.length >= 10, 'outbox_orphaned_receipts must have all 10 columns');
    assert.ok(orphanCols.some((c) => c.name === 'id'), 'outbox_orphaned_receipts.id must exist');
    assert.ok(orphanCols.some((c) => c.name === 'outbox_event_id'), 'outbox_orphaned_receipts.outbox_event_id must exist');
    assert.ok(orphanCols.some((c) => c.name === 'claim_token'), 'outbox_orphaned_receipts.claim_token must exist');
    assert.ok(orphanCols.some((c) => c.name === 'claim_epoch'), 'outbox_orphaned_receipts.claim_epoch must exist');
    assert.ok(orphanCols.some((c) => c.name === 'worker_id'), 'outbox_orphaned_receipts.worker_id must exist');
    assert.ok(orphanCols.some((c) => c.name === 'process_instance_id'), 'outbox_orphaned_receipts.process_instance_id must exist');
    assert.ok(orphanCols.some((c) => c.name === 'external_reference_id'), 'outbox_orphaned_receipts.external_reference_id must exist');
    assert.ok(orphanCols.some((c) => c.name === 'correlation_id'), 'outbox_orphaned_receipts.correlation_id must exist');
    assert.ok(orphanCols.some((c) => c.name === 'receipt_payload'), 'outbox_orphaned_receipts.receipt_payload must exist');
    assert.ok(orphanCols.some((c) => c.name === 'detected_at'), 'outbox_orphaned_receipts.detected_at must exist');

    const orphanIndices = freshClient.sqlite.prepare('PRAGMA index_list(outbox_orphaned_receipts)').all() as Array<{ name: string }>;
    assert.ok(orphanIndices.some((idx) => idx.name === 'outbox_orphaned_event_idx'), 'outbox_orphaned_event_idx must exist');

    // Verify outbox_quarantine_reconciliations table and columns
    const reconCols = freshClient.sqlite.prepare('PRAGMA table_info(outbox_quarantine_reconciliations)').all() as Array<{ name: string; type: string; notnull: number }>;
    assert.ok(reconCols.length >= 12, 'outbox_quarantine_reconciliations must have all 12 columns');
    assert.ok(reconCols.some((c) => c.name === 'id'), 'outbox_quarantine_reconciliations.id must exist');
    assert.ok(reconCols.some((c) => c.name === 'outbox_event_id'), 'outbox_quarantine_reconciliations.outbox_event_id must exist');
    assert.ok(reconCols.some((c) => c.name === 'resolution_type'), 'outbox_quarantine_reconciliations.resolution_type must exist');
    assert.ok(reconCols.some((c) => c.name === 'operator_id'), 'outbox_quarantine_reconciliations.operator_id must exist');
    assert.ok(reconCols.some((c) => c.name === 'verification_method'), 'outbox_quarantine_reconciliations.verification_method must exist');
    assert.ok(reconCols.some((c) => c.name === 'verification_reference'), 'outbox_quarantine_reconciliations.verification_reference must exist');
    assert.ok(reconCols.some((c) => c.name === 'verification_evidence'), 'outbox_quarantine_reconciliations.verification_evidence must exist');
    assert.ok(reconCols.some((c) => c.name === 'verification_hash'), 'outbox_quarantine_reconciliations.verification_hash must exist');
    assert.ok(reconCols.some((c) => c.name === 'original_dispatch_correlation_id'), 'outbox_quarantine_reconciliations.original_dispatch_correlation_id must exist');
    assert.ok(reconCols.some((c) => c.name === 'original_idempotency_key'), 'outbox_quarantine_reconciliations.original_idempotency_key must exist');
    assert.ok(reconCols.some((c) => c.name === 'notes'), 'outbox_quarantine_reconciliations.notes must exist');
    assert.ok(reconCols.some((c) => c.name === 'reconciled_at'), 'outbox_quarantine_reconciliations.reconciled_at must exist');

    const reconIndices = freshClient.sqlite.prepare('PRAGMA index_list(outbox_quarantine_reconciliations)').all() as Array<{ name: string }>;
    assert.ok(reconIndices.some((idx) => idx.name === 'outbox_reconciliation_event_idx'), 'outbox_reconciliation_event_idx must exist');

    // Verify all 4 append-only triggers are created in fresh database
    const triggersFresh = freshClient.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string }>;
    assert.ok(triggersFresh.some((t) => t.name === 'outbox_orphaned_receipts_no_update'), 'outbox_orphaned_receipts_no_update trigger must exist');
    assert.ok(triggersFresh.some((t) => t.name === 'outbox_orphaned_receipts_no_delete'), 'outbox_orphaned_receipts_no_delete trigger must exist');
    assert.ok(triggersFresh.some((t) => t.name === 'outbox_quarantine_reconciliations_no_update'), 'outbox_quarantine_reconciliations_no_update trigger must exist');
    assert.ok(triggersFresh.some((t) => t.name === 'outbox_quarantine_reconciliations_no_delete'), 'outbox_quarantine_reconciliations_no_delete trigger must exist');

    freshClient.close();
    passed++;
    details.push('Test 1 Passed: Fresh database initialization creates all required columns, indexes, tables, and append-only triggers.');

    // =========================================================================
    // Test 2: Existing Database Migration Adds Missing Columns & Triggers Without Data Loss
    // =========================================================================
    const rawLegacyDb = new Database(legacyDbPath);

    // Create legacy table without Unit 5 columns
    rawLegacyDb.exec(`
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

      INSERT INTO instaflow_outbox_events VALUES (
        'evt_leg_1',
        'CAMPAIGN_CREATED',
        NULL,
        '{"campaignId":"cmp_legacy_1"}',
        'SENT',
        0,
        5,
        '2026-11-10T10:00:00Z',
        NULL,
        NULL,
        '2026-11-10T09:00:00Z',
        '2026-11-10T10:00:00Z'
      );

      INSERT INTO instaflow_outbox_events VALUES (
        'evt_leg_2',
        'CONTENT_SYNC',
        NULL,
        '{"syncId":"sync_legacy_2"}',
        'PENDING',
        1,
        5,
        '2026-11-10T11:00:00Z',
        '2026-11-10T11:05:00Z',
        'Transient network blip',
        '2026-11-10T10:50:00Z',
        '2026-11-10T11:00:00Z'
      );
    `);

    // Verify Unit 5 columns and triggers do NOT exist initially
    const preCols = rawLegacyDb.prepare('PRAGMA table_info(instaflow_outbox_events)').all() as Array<{ name: string }>;
    assert.strictEqual(preCols.some((c) => c.name === 'claim_token'), false, 'claim_token must not exist pre-migration');
    assert.strictEqual(preCols.some((c) => c.name === 'claim_epoch'), false, 'claim_epoch must not exist pre-migration');
    assert.strictEqual(preCols.some((c) => c.name === 'owner_instance_id'), false, 'owner_instance_id must not exist pre-migration');
    assert.strictEqual(preCols.some((c) => c.name === 'lease_expires_at'), false, 'lease_expires_at must not exist pre-migration');
    assert.strictEqual(preCols.some((c) => c.name === 'quarantined_at'), false, 'quarantined_at must not exist pre-migration');
    assert.strictEqual(preCols.some((c) => c.name === 'quarantine_reason'), false, 'quarantine_reason must not exist pre-migration');

    rawLegacyDb.close();

    // Run initializeSchema on legacy database
    const legacyClient = createDatabaseClient({ dbPath: legacyDbPath, wal: true });
    initializeSchema(legacyClient);

    // Verify all columns added
    const postCols = legacyClient.sqlite.prepare('PRAGMA table_info(instaflow_outbox_events)').all() as Array<{ name: string }>;
    assert.ok(postCols.some((c) => c.name === 'claim_token'), 'claim_token must be added');
    assert.ok(postCols.some((c) => c.name === 'claim_epoch'), 'claim_epoch must be added');
    assert.ok(postCols.some((c) => c.name === 'owner_instance_id'), 'owner_instance_id must be added');
    assert.ok(postCols.some((c) => c.name === 'lease_expires_at'), 'lease_expires_at must be added');
    assert.ok(postCols.some((c) => c.name === 'quarantined_at'), 'quarantined_at must be added');
    assert.ok(postCols.some((c) => c.name === 'quarantine_reason'), 'quarantine_reason must be added');

    // Verify legacy rows are 100% preserved
    const row1 = legacyClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_leg_1'").get() as any;
    assert.strictEqual(row1.status, 'SENT');
    assert.strictEqual(row1.payload, '{"campaignId":"cmp_legacy_1"}');
    assert.strictEqual(row1.claim_epoch, 0, 'claim_epoch default backfilled to 0');
    assert.strictEqual(row1.owner_instance_id, '', 'owner_instance_id default backfilled to empty string');
    assert.strictEqual(row1.claim_token, null, 'claim_token must be null');

    const row2 = legacyClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_leg_2'").get() as any;
    assert.strictEqual(row2.status, 'PENDING');
    assert.strictEqual(row2.payload, '{"syncId":"sync_legacy_2"}');
    assert.strictEqual(row2.retry_count, 1);
    assert.strictEqual(row2.next_attempt_at, '2026-11-10T11:05:00Z');
    assert.strictEqual(row2.claim_epoch, 0);
    assert.strictEqual(row2.owner_instance_id, '');
    assert.strictEqual(row2.claim_token, null);

    // Verify all 4 append-only triggers are created during legacy database migration
    const triggersLegacy = legacyClient.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string }>;
    assert.ok(triggersLegacy.some((t) => t.name === 'outbox_orphaned_receipts_no_update'), 'outbox_orphaned_receipts_no_update trigger must exist');
    assert.ok(triggersLegacy.some((t) => t.name === 'outbox_orphaned_receipts_no_delete'), 'outbox_orphaned_receipts_no_delete trigger must exist');
    assert.ok(triggersLegacy.some((t) => t.name === 'outbox_quarantine_reconciliations_no_update'), 'outbox_quarantine_reconciliations_no_update trigger must exist');
    assert.ok(triggersLegacy.some((t) => t.name === 'outbox_quarantine_reconciliations_no_delete'), 'outbox_quarantine_reconciliations_no_delete trigger must exist');

    legacyClient.close();
    passed++;
    details.push('Test 2 Passed: Existing database migration adds missing columns and triggers without any data loss or payload corruption.');

    // =========================================================================
    // Test 3: Running the Migration Twice is Safe (Idempotency & Record Preservation)
    // =========================================================================
    const idemClient = createDatabaseClient({ dbPath: idempotencyDbPath, wal: true });
    initializeSchema(idemClient);

    const testKey3 = '3'.repeat(64);
    // Insert active row with advanced claim state and valid idempotency payload
    idemClient.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, idempotency_key, payload, status, claim_token, claim_epoch, owner_instance_id, lease_expires_at, created_at, updated_at
      ) VALUES (
        'evt_idem_advanced',
        'EXECUTE_MARKETING_ACTION',
        ?,
        ?,
        'PENDING',
        'tok_advanced_99',
        14,
        'inst_prod_node_1',
        '2026-11-13T16:00:00Z',
        '2026-11-13T15:00:00Z',
        '2026-11-13T15:00:00Z'
      );
    `).run(testKey3, JSON.stringify({ actionId: 'act_adv', idempotencyKey: testKey3 }));

    // Insert diagnostic records prior to repeated migration runs
    idemClient.sqlite.prepare(`
      INSERT INTO outbox_orphaned_receipts (
        id, outbox_event_id, claim_token, claim_epoch, worker_id, process_instance_id,
        external_reference_id, correlation_id, receipt_payload, detected_at
      ) VALUES (
        'orph_idem_1', 'evt_idem_advanced', 'tok_orph_idem', 14, 'w_idem', 'inst_idem',
        'ext_ref_idem', 'corr_idem', '{"idem":true}', '2026-11-13T15:30:00Z'
      );
    `).run();

    idemClient.sqlite.prepare(`
      INSERT INTO outbox_quarantine_reconciliations (
        id, outbox_event_id, resolution_type, operator_id, verification_method,
        verification_reference, verification_evidence, verification_hash,
        original_dispatch_correlation_id, original_idempotency_key, notes, reconciled_at
      ) VALUES (
        'recon_idem_1', 'evt_idem_advanced', 'CONFIRMED_EXTERNAL_ABSENCE', 'op_idem', 'META_PAGE_AUDIT',
        'JIRA-IDEM', '{}', 'hash_idem', 'corr_idem', 'key_idem', 'Idempotent note', '2026-11-13T15:35:00Z'
      );
    `).run();

    // Re-run migration 2nd and 3rd time
    initializeSchema(idemClient);
    initializeSchema(idemClient);

    const stableRow = idemClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_idem_advanced'").get() as any;
    assert.strictEqual(stableRow.claim_token, 'tok_advanced_99', 'Re-running migration must not reset active claim_token');
    assert.strictEqual(stableRow.claim_epoch, 14, 'Re-running migration must not reset advanced claim_epoch');
    assert.strictEqual(stableRow.owner_instance_id, 'inst_prod_node_1', 'Re-running migration must not reset owner_instance_id');
    assert.strictEqual(stableRow.lease_expires_at, '2026-11-13T16:00:00Z', 'Re-running migration must not reset lease_expires_at');

    const stableOrphan = idemClient.sqlite.prepare("SELECT * FROM outbox_orphaned_receipts WHERE id = 'orph_idem_1'").get() as any;
    assert.strictEqual(stableOrphan.claim_token, 'tok_orph_idem');
    assert.strictEqual(stableOrphan.external_reference_id, 'ext_ref_idem');

    const stableRecon = idemClient.sqlite.prepare("SELECT * FROM outbox_quarantine_reconciliations WHERE id = 'recon_idem_1'").get() as any;
    assert.strictEqual(stableRecon.operator_id, 'op_idem');
    assert.strictEqual(stableRecon.resolution_type, 'CONFIRMED_EXTERNAL_ABSENCE');

    idemClient.close();
    passed++;
    details.push('Test 3 Passed: Running migration repeatedly is completely idempotent and preserves advanced tokens, epochs, and diagnostic records.');

    // =========================================================================
    // Test 4: Existing DEAD_LETTER Rows Without Explicit Ambiguity Markers & Over-broad Prefixes Remain Unchanged
    // =========================================================================
    const ambigClient = createDatabaseClient({ dbPath: ambiguityDbPath, wal: true });

    // Seed raw legacy table before migration
    ambigClient.sqlite.exec(`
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

      -- DL-1: Error log has ambiguity marker but NO dispatchState in payload -> MUST NOT migrate
      INSERT INTO instaflow_outbox_events VALUES (
        'evt_dl_no_dispatch',
        'EXECUTE_MARKETING_ACTION',
        '${'4'.repeat(64)}',
        '{"actionId":"act_no_dispatch","idempotencyKey":"${'4'.repeat(64)}"}',
        'DEAD_LETTER',
        5,
        5,
        '2026-11-01T10:00:00Z',
        NULL,
        'AMBIGUOUS_EXTERNAL_DISPATCH: socket hang up',
        '2026-11-01T09:00:00Z',
        '2026-11-01T10:00:00Z'
      );

      -- DL-2: Has dispatchState but error log is NOT ambiguous (definitive 4xx client rejection) -> MUST NOT migrate
      INSERT INTO instaflow_outbox_events VALUES (
        'evt_dl_client_error',
        'EXECUTE_MARKETING_ACTION',
        '${'5'.repeat(64)}',
        '{"actionId":"act_client_err","idempotencyKey":"${'5'.repeat(64)}","dispatchState":{"correlationId":"corr_123"}}',
        'DEAD_LETTER',
        1,
        5,
        '2026-11-01T10:00:00Z',
        NULL,
        'HTTP 400 Bad Request: Invalid image format',
        '2026-11-01T09:00:00Z',
        '2026-11-01T10:00:00Z'
      );

      -- DL-3: Has dispatchState but error log is NULL -> MUST NOT migrate
      INSERT INTO instaflow_outbox_events VALUES (
        'evt_dl_null_error',
        'EXECUTE_MARKETING_ACTION',
        '${'6'.repeat(64)}',
        '{"actionId":"act_null_err","idempotencyKey":"${'6'.repeat(64)}","dispatchState":{"correlationId":"corr_456"}}',
        'DEAD_LETTER',
        5,
        5,
        '2026-11-01T10:00:00Z',
        NULL,
        NULL,
        '2026-11-01T09:00:00Z',
        '2026-11-01T10:00:00Z'
      );

      -- DL-4: Pre-dispatch validation fatal failure -> MUST NOT migrate
      INSERT INTO instaflow_outbox_events VALUES (
        'evt_dl_validation_fatal',
        'EXECUTE_MARKETING_ACTION',
        '${'7'.repeat(64)}',
        '{"actionId":"act_fatal","idempotencyKey":"${'7'.repeat(64)}"}',
        'DEAD_LETTER',
        1,
        5,
        '2026-11-01T10:00:00Z',
        NULL,
        'FATAL_PAYLOAD_VALIDATION_ERROR: Missing target channel',
        '2026-11-01T09:00:00Z',
        '2026-11-01T10:00:00Z'
      );

      -- DL-5: Legitimate candidate for quarantine (AMBIGUOUS_EXTERNAL_DISPATCH with literal underscore)
      INSERT INTO instaflow_outbox_events VALUES (
        'evt_dl_true_ambiguous',
        'EXECUTE_MARKETING_ACTION',
        '${'8'.repeat(64)}',
        '{"actionId":"act_true_ambig","idempotencyKey":"${'8'.repeat(64)}","dispatchState":{"correlationId":"corr_true_1"}}',
        'DEAD_LETTER',
        3,
        5,
        '2026-11-01T12:00:00Z',
        NULL,
        'AMBIGUOUS_EXTERNAL_DISPATCH: ETIMEDOUT during POST /v1/channels/instagram/publish',
        '2026-11-01T11:00:00Z',
        '2026-11-01T12:00:00Z'
      );

      -- DL-6: False-positive test: AMBIGUOUSX_TIMEOUT (non-literal underscore wildcard candidate) -> MUST NOT migrate
      INSERT INTO instaflow_outbox_events VALUES (
        'evt_dl_ambig_x',
        'EXECUTE_MARKETING_ACTION',
        '${'9'.repeat(64)}',
        '{"actionId":"act_ambig_x","idempotencyKey":"${'9'.repeat(64)}","dispatchState":{"correlationId":"corr_ambig_x"}}',
        'DEAD_LETTER',
        2,
        5,
        '2026-11-01T10:00:00Z',
        NULL,
        'AMBIGUOUSX_TIMEOUT: Gateway timeout on unrelated upstream',
        '2026-11-01T09:00:00Z',
        '2026-11-01T10:00:00Z'
      );

      -- DL-7: Another legitimate candidate: AMBIGUOUS_RATE_LIMIT
      INSERT INTO instaflow_outbox_events VALUES (
        'evt_dl_ambig_rate_limit',
        'EXECUTE_MARKETING_ACTION',
        '${'a'.repeat(64)}',
        '{"actionId":"act_rate_limit","idempotencyKey":"${'a'.repeat(64)}","dispatchState":{"correlationId":"corr_rl_1"}}',
        'DEAD_LETTER',
        1,
        5,
        '2026-11-01T14:00:00Z',
        NULL,
        'AMBIGUOUS_RATE_LIMIT: 429 received at boundary without pre-dispatch proof',
        '2026-11-01T13:00:00Z',
        '2026-11-01T14:00:00Z'
      );
    `);

    // Run initializeSchema
    initializeSchema(ambigClient);

    // Verify DL 1-4 remain DEAD_LETTER
    const rowDl1 = ambigClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_dl_no_dispatch'").get() as any;
    assert.strictEqual(rowDl1.status, 'DEAD_LETTER', 'Row without dispatchState must remain DEAD_LETTER');
    assert.strictEqual(rowDl1.quarantined_at, null);
    assert.strictEqual(rowDl1.quarantine_reason, null);

    const rowDl2 = ambigClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_dl_client_error'").get() as any;
    assert.strictEqual(rowDl2.status, 'DEAD_LETTER', 'Row with definitive 400 error must remain DEAD_LETTER');
    assert.strictEqual(rowDl2.quarantined_at, null);
    assert.strictEqual(rowDl2.quarantine_reason, null);

    const rowDl3 = ambigClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_dl_null_error'").get() as any;
    assert.strictEqual(rowDl3.status, 'DEAD_LETTER', 'Row with null errorLog must remain DEAD_LETTER');
    assert.strictEqual(rowDl3.quarantined_at, null);
    assert.strictEqual(rowDl3.quarantine_reason, null);

    const rowDl4 = ambigClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_dl_validation_fatal'").get() as any;
    assert.strictEqual(rowDl4.status, 'DEAD_LETTER', 'Row with non-ambiguous fatal error must remain DEAD_LETTER');
    assert.strictEqual(rowDl4.quarantined_at, null);
    assert.strictEqual(rowDl4.quarantine_reason, null);

    // Verify DL-6 with AMBIGUOUSX_TIMEOUT strictly remains DEAD_LETTER (escaped underscore wildcard test)
    const rowDl6 = ambigClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_dl_ambig_x'").get() as any;
    assert.strictEqual(rowDl6.status, 'DEAD_LETTER', 'AMBIGUOUSX_TIMEOUT must NOT be migrated (underscore must be literal)');
    assert.strictEqual(rowDl6.quarantined_at, null);
    assert.strictEqual(rowDl6.quarantine_reason, null);

    passed++;
    details.push('Test 4 Passed: Non-ambiguous DEAD_LETTER rows and AMBIGUOUSX_TIMEOUT false-positives remain strictly unchanged.');

    // =========================================================================
    // Test 5: Only Rows Satisfying Exact Approved Legacy Ambiguity Criteria are Migrated
    // =========================================================================
    // 5.A: Verify AMBIGUOUS_EXTERNAL_DISPATCH migrated
    const rowDl5 = ambigClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_dl_true_ambiguous'").get() as any;
    assert.strictEqual(rowDl5.status, 'QUARANTINED', 'Row with dispatchState and AMBIGUOUS_EXTERNAL_DISPATCH must migrate to QUARANTINED');
    assert.strictEqual(rowDl5.quarantined_at, '2026-11-01T12:00:00Z', 'quarantined_at must preserve row updated_at timestamp');
    assert.strictEqual(rowDl5.quarantine_reason, 'LEGACY_AMBIGUOUS_DISPATCH_MIGRATION', 'quarantine_reason must record legacy migration');
    assert.strictEqual(rowDl5.retry_count, 3, 'retry_count must be preserved intact');
    assert.strictEqual(rowDl5.max_retries, 5, 'max_retries must be preserved intact');

    const parsedPayload5 = JSON.parse(rowDl5.payload);
    assert.strictEqual(parsedPayload5.actionId, 'act_true_ambig');
    assert.strictEqual(parsedPayload5.dispatchState.correlationId, 'corr_true_1');

    // 5.B: Verify AMBIGUOUS_RATE_LIMIT migrated
    const rowDl7 = ambigClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_dl_ambig_rate_limit'").get() as any;
    assert.strictEqual(rowDl7.status, 'QUARANTINED', 'Row with dispatchState and AMBIGUOUS_RATE_LIMIT must migrate to QUARANTINED');
    assert.strictEqual(rowDl7.quarantined_at, '2026-11-01T14:00:00Z');
    assert.strictEqual(rowDl7.quarantine_reason, 'LEGACY_AMBIGUOUS_DISPATCH_MIGRATION');

    const parsedPayload7 = JSON.parse(rowDl7.payload);
    assert.strictEqual(parsedPayload7.actionId, 'act_rate_limit');
    assert.strictEqual(parsedPayload7.dispatchState.correlationId, 'corr_rl_1');

    ambigClient.close();
    passed++;
    details.push('Test 5 Passed: Only rows satisfying exact literal AMBIGUOUS_ prefix criteria migrate to QUARANTINED with intact payload.');

    // =========================================================================
    // Test 6: Existing Pending Rows Retain Payload, Retry Count, and next_attempt_at
    // =========================================================================
    const pendingClient = createDatabaseClient({ dbPath: pendingDbPath, wal: true });
    pendingClient.sqlite.exec(`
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

      INSERT INTO instaflow_outbox_events VALUES (
        'evt_pend_backoff_1',
        'CAMPAIGN_CREATED',
        NULL,
        '{"campaignId":"cmp_55","backoffMetadata":{"exponentialFactor":2}}',
        'PENDING',
        3,
        5,
        '2026-11-13T10:00:00Z',
        '2026-11-13T10:15:00Z',
        'Transient rate limit',
        '2026-11-13T09:00:00Z',
        '2026-11-13T10:00:00Z'
      );
    `);

    initializeSchema(pendingClient);

    const postPendingRow = pendingClient.sqlite.prepare("SELECT * FROM instaflow_outbox_events WHERE id = 'evt_pend_backoff_1'").get() as any;
    assert.strictEqual(postPendingRow.status, 'PENDING');
    assert.strictEqual(postPendingRow.retry_count, 3, 'retry_count must not be reset');
    assert.strictEqual(postPendingRow.max_retries, 5, 'max_retries must be preserved');
    assert.strictEqual(postPendingRow.next_attempt_at, '2026-11-13T10:15:00Z', 'next_attempt_at must be preserved');
    assert.strictEqual(postPendingRow.claim_token, null, 'claim_token must be null (no synthetic active claims)');
    assert.strictEqual(postPendingRow.claim_epoch, 0, 'claim_epoch default backfilled to 0');
    assert.strictEqual(postPendingRow.owner_instance_id, '', 'owner_instance_id default backfilled to empty string');
    assert.strictEqual(postPendingRow.lease_expires_at, null, 'lease_expires_at must be null');
    assert.strictEqual(postPendingRow.quarantined_at, null);
    assert.strictEqual(postPendingRow.quarantine_reason, null);

    const parsedPendingPayload = JSON.parse(postPendingRow.payload);
    assert.strictEqual(parsedPendingPayload.campaignId, 'cmp_55');
    assert.strictEqual(parsedPendingPayload.backoffMetadata.exponentialFactor, 2);

    pendingClient.close();
    passed++;
    details.push('Test 6 Passed: Existing pending rows retain full payload, retry count, and next_attempt_at with null claim tokens.');

    // =========================================================================
    // Test 7: Existing Idempotency Uniqueness Remains Intact
    // =========================================================================
    const uniqClient = createDatabaseClient({ dbPath: uniqDbPath, wal: true });
    initializeSchema(uniqClient);

    const testKey = 'e'.repeat(64);

    // Insert first execution action
    uniqClient.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, idempotency_key, payload, status, created_at, updated_at
      ) VALUES (
        'evt_uniq_exec_1',
        'EXECUTE_MARKETING_ACTION',
        ?,
        ?,
        'PENDING',
        '2026-11-13T12:00:00Z',
        '2026-11-13T12:00:00Z'
      );
    `).run(testKey, JSON.stringify({ idempotencyKey: testKey }));

    // Attempt duplicate execution action with same idempotency key -> MUST FAIL
    assert.throws(
      () => {
        uniqClient.sqlite.prepare(`
          INSERT INTO instaflow_outbox_events (
            id, event_type, idempotency_key, payload, status, created_at, updated_at
          ) VALUES (
            'evt_uniq_exec_2',
            'EXECUTE_MARKETING_ACTION',
            ?,
            ?,
            'PENDING',
            '2026-11-13T12:01:00Z',
            '2026-11-13T12:01:00Z'
          );
        `).run(testKey, JSON.stringify({ idempotencyKey: testKey }));
      },
      (err: any) => err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/.test(err.message),
      'Must reject duplicate idempotencyKey on EXECUTE_MARKETING_ACTION'
    );

    // Non-execution events with same key are allowed by partial index
    uniqClient.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, idempotency_key, payload, status, created_at, updated_at
      ) VALUES (
        'evt_nonexec_same_key',
        'CONTENT_SYNC',
        ?,
        ?,
        'PENDING',
        '2026-11-13T12:02:00Z',
        '2026-11-13T12:02:00Z'
      );
    `).run(testKey, JSON.stringify({ sync: true }));

    // Multiple NULL idempotency keys are allowed
    uniqClient.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, idempotency_key, payload, status, created_at, updated_at
      ) VALUES (
        'evt_null_key_1',
        'REFERRAL_LINK_REGISTERED',
        NULL,
        '{}',
        'PENDING',
        '2026-11-13T12:03:00Z',
        '2026-11-13T12:03:00Z'
      );
    `).run();

    uniqClient.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, idempotency_key, payload, status, created_at, updated_at
      ) VALUES (
        'evt_null_key_2',
        'REFERRAL_LINK_REGISTERED',
        NULL,
        '{}',
        'PENDING',
        '2026-11-13T12:04:00Z',
        '2026-11-13T12:04:00Z'
      );
    `).run();

    uniqClient.close();
    passed++;
    details.push('Test 7 Passed: Existing partial unique index outbox_idempotency_key_uniq_idx remains intact and strictly enforces uniqueness.');

    // =========================================================================
    // Test 8: Foreign-Key Restrictions & Database-Level Append-Only Trigger Enforcement
    // =========================================================================
    const fkClient = createDatabaseClient({ dbPath: fkDbPath, wal: true, foreignKeys: true });
    initializeSchema(fkClient);

    const testKeyFk = 'f'.repeat(64);

    // Insert parent event
    fkClient.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, idempotency_key, payload, status, created_at, updated_at
      ) VALUES (
        'evt_parent_100',
        'EXECUTE_MARKETING_ACTION',
        ?,
        ?,
        'QUARANTINED',
        '2026-11-13T12:00:00Z',
        '2026-11-13T12:00:00Z'
      );
    `).run(testKeyFk, JSON.stringify({ actionId: 'act_100', idempotencyKey: testKeyFk }));

    // 8.A: Reject orphan insert referencing non-existent parent
    assert.throws(
      () => {
        fkClient.sqlite.prepare(`
          INSERT INTO outbox_orphaned_receipts (
            id, outbox_event_id, claim_token, claim_epoch, worker_id, process_instance_id,
            external_reference_id, correlation_id, receipt_payload, detected_at
          ) VALUES (
            'orph_fail_1', 'evt_nonexistent_999', 'tok_1', 1, 'w_1', 'inst_1', '123_456', 'corr_1', '{}', '2026-11-13T12:05:00Z'
          );
        `).run();
      },
      (err: any) => err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || /FOREIGN KEY constraint failed/.test(err.message),
      'Foreign key check must reject orphaned receipt with invalid outbox_event_id'
    );

    // 8.B: Reject reconciliation insert referencing non-existent parent
    assert.throws(
      () => {
        fkClient.sqlite.prepare(`
          INSERT INTO outbox_quarantine_reconciliations (
            id, outbox_event_id, resolution_type, operator_id, verification_method,
            verification_reference, verification_evidence, verification_hash,
            original_dispatch_correlation_id, original_idempotency_key, notes, reconciled_at
          ) VALUES (
            'recon_fail_1', 'evt_nonexistent_999', 'CONFIRMED_EXTERNAL_ABSENCE', 'op_1', 'META_PAGE_AUDIT',
            'JIRA-100', '{}', 'hash_abc', 'corr_1', 'key_1', 'Audit confirmed', '2026-11-13T12:05:00Z'
          );
        `).run();
      },
      (err: any) => err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || /FOREIGN KEY constraint failed/.test(err.message),
      'Foreign key check must reject reconciliation with invalid outbox_event_id'
    );

    // 8.C: Valid orphan receipt insertion
    fkClient.sqlite.prepare(`
      INSERT INTO outbox_orphaned_receipts (
        id, outbox_event_id, claim_token, claim_epoch, worker_id, process_instance_id,
        external_reference_id, correlation_id, receipt_payload, detected_at
      ) VALUES (
        'orph_valid_1', 'evt_parent_100', 'tok_orph_1', 2, 'worker_unit5', 'inst_worker_1',
        '17923456789012345_67890', 'corr_orph_1', '{"externalMediaId":"17923456789012345_67890"}', '2026-11-13T12:10:00Z'
      );
    `).run();

    const orphanRecord = fkClient.sqlite.prepare("SELECT * FROM outbox_orphaned_receipts WHERE id = 'orph_valid_1'").get() as any;
    assert.strictEqual(orphanRecord.outbox_event_id, 'evt_parent_100');
    assert.strictEqual(orphanRecord.external_reference_id, '17923456789012345_67890');
    assert.strictEqual(orphanRecord.claim_epoch, 2);

    // 8.D: Valid quarantine reconciliation insertion
    fkClient.sqlite.prepare(`
      INSERT INTO outbox_quarantine_reconciliations (
        id, outbox_event_id, resolution_type, operator_id, verification_method,
        verification_reference, verification_evidence, verification_hash,
        original_dispatch_correlation_id, original_idempotency_key, notes, reconciled_at
      ) VALUES (
        'recon_valid_1', 'evt_parent_100', 'CONFIRMED_EXTERNAL_ABSENCE', 'op_human_admin', 'META_PAGE_AUDIT',
        'SEC-AUDIT-449', '{"targetAccount":"infloura_dev","feedItemsCheckedCount":5}', '${'a'.repeat(64)}',
        'corr_orph_1', '${'b'.repeat(64)}', 'Confirmed absence across 5 feed items', '2026-11-13T12:15:00Z'
      );
    `).run();

    const reconRecord = fkClient.sqlite.prepare("SELECT * FROM outbox_quarantine_reconciliations WHERE id = 'recon_valid_1'").get() as any;
    assert.strictEqual(reconRecord.outbox_event_id, 'evt_parent_100');
    assert.strictEqual(reconRecord.resolution_type, 'CONFIRMED_EXTERNAL_ABSENCE');
    assert.strictEqual(reconRecord.operator_id, 'op_human_admin');
    assert.strictEqual(reconRecord.verification_method, 'META_PAGE_AUDIT');
    assert.strictEqual(reconRecord.verification_reference, 'SEC-AUDIT-449');

    // 8.E: Enforce append-only: UPDATE against outbox_orphaned_receipts must be REJECTED by trigger
    assert.throws(
      () => {
        fkClient.sqlite.prepare("UPDATE outbox_orphaned_receipts SET claim_token = 'tampered_token' WHERE id = 'orph_valid_1'").run();
      },
      (err: any) => /outbox_orphaned_receipts is append-only: updates are prohibited/.test(err.message),
      'UPDATE on outbox_orphaned_receipts must be rejected by outbox_orphaned_receipts_no_update trigger'
    );

    // 8.F: Enforce append-only: DELETE against outbox_orphaned_receipts must be REJECTED by trigger
    assert.throws(
      () => {
        fkClient.sqlite.prepare("DELETE FROM outbox_orphaned_receipts WHERE id = 'orph_valid_1'").run();
      },
      (err: any) => /outbox_orphaned_receipts is append-only: deletes are prohibited/.test(err.message),
      'DELETE on outbox_orphaned_receipts must be rejected by outbox_orphaned_receipts_no_delete trigger'
    );

    // 8.G: Enforce append-only: UPDATE against outbox_quarantine_reconciliations must be REJECTED by trigger
    assert.throws(
      () => {
        fkClient.sqlite.prepare("UPDATE outbox_quarantine_reconciliations SET notes = 'tampered notes' WHERE id = 'recon_valid_1'").run();
      },
      (err: any) => /outbox_quarantine_reconciliations is append-only: updates are prohibited/.test(err.message),
      'UPDATE on outbox_quarantine_reconciliations must be rejected by outbox_quarantine_reconciliations_no_update trigger'
    );

    // 8.H: Enforce append-only: DELETE against outbox_quarantine_reconciliations must be REJECTED by trigger
    assert.throws(
      () => {
        fkClient.sqlite.prepare("DELETE FROM outbox_quarantine_reconciliations WHERE id = 'recon_valid_1'").run();
      },
      (err: any) => /outbox_quarantine_reconciliations is append-only: deletes are prohibited/.test(err.message),
      'DELETE on outbox_quarantine_reconciliations must be rejected by outbox_quarantine_reconciliations_no_delete trigger'
    );

    // 8.I: Foreign-key restriction: cannot delete parent event while referenced by child records (ON DELETE RESTRICT)
    assert.throws(
      () => {
        fkClient.sqlite.prepare("DELETE FROM instaflow_outbox_events WHERE id = 'evt_parent_100'").run();
      },
      (err: any) => err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || /FOREIGN KEY constraint failed/.test(err.message),
      'Parent event with child diagnostic records cannot be deleted (ON DELETE RESTRICT)'
    );

    // 8.J: Verify normal parent deletion works on unreferenced outbox rows
    const testKeyUnref = 'b'.repeat(64);
    fkClient.sqlite.prepare(`
      INSERT INTO instaflow_outbox_events (
        id, event_type, idempotency_key, payload, status, created_at, updated_at
      ) VALUES (
        'evt_unreferenced_parent',
        'EXECUTE_MARKETING_ACTION',
        ?,
        ?,
        'SENT',
        '2026-11-13T12:00:00Z',
        '2026-11-13T12:00:00Z'
      );
    `).run(testKeyUnref, JSON.stringify({ actionId: 'act_unref', idempotencyKey: testKeyUnref }));

    const delUnrefResult = fkClient.sqlite.prepare("DELETE FROM instaflow_outbox_events WHERE id = 'evt_unreferenced_parent'").run();
    assert.strictEqual(delUnrefResult.changes, 1, 'Unreferenced parent deletion must succeed normally');

    fkClient.close();
    passed++;
    details.push('Test 8 Passed: Foreign-key restrictions and database-level append-only triggers strictly reject UPDATE and DELETE operations.');

  } finally {
    try {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore directory cleanup error on open file handles
    }
  }

  return { passed, total, details };
}

// Allow direct execution via tsx
if (
  process.argv[1]?.endsWith('test-step70-unit5-migration.ts') ||
  process.argv[1]?.endsWith('test-step70-unit5-migration.js')
) {
  runStep70Unit5MigrationTests()
    .then((result) => {
      console.log('\n======================================================');
      console.log('Step 70 Unit 5.1 Outbox Schema & Migration Tests PASSED:');
      console.log(`Passed: ${result.passed} / ${result.total}`);
      for (const d of result.details) {
        console.log(`• ${d}`);
      }
      console.log('======================================================\n');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 70 Unit 5.1 Outbox Schema & Migration Tests FAILED:', err);
      process.exit(1);
    });
}
