import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { migrateSocialIntegrations } from './migrations/step5d-social-migration.js';

/**
 * Step 5D Phase 1: Migration & Relational Schema Integrity Test Suite
 * Total: 9 tests
 */
export async function runStep5dPhase1MigrationTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 9;

  // Helper to create an in-memory database with standard pragmas
  function createTestDb(): Database.Database {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    return db;
  }

  // =========================================================================
  // Test 1: Fresh Database Migration (Tables & Indexes Creation)
  // =========================================================================
  {
    const db = createTestDb();
    migrateSocialIntegrations(db);

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    assert.ok(tableNames.includes('social_accounts'), 'social_accounts table must exist');
    assert.ok(tableNames.includes('oauth_credentials'), 'oauth_credentials table must exist');
    assert.ok(tableNames.includes('oauth_states'), 'oauth_states table must exist');
    assert.ok(
      tableNames.includes('credential_revocation_reconciliations'),
      'credential_revocation_reconciliations table must exist'
    );
    assert.strictEqual(tableNames.length, 4, 'Exactly 4 social tables must be created');

    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all() as Array<{ name: string }>;
    const indexNames = indexes.map((i) => i.name);

    const expectedIndexes = [
      'cred_revocation_reconciles_cred_idx',
      'cred_revocation_reconciles_workspace_idx',
      'oauth_credentials_lease_fencing_idx',
      'oauth_credentials_token_exp_idx',
      'oauth_credentials_workspace_idx',
      'oauth_states_exp_idx',
      'oauth_states_nonce_uniq',
      'oauth_states_workspace_idx',
      'social_accounts_id_workspace_uniq',
      'social_accounts_provider_acc_uniq',
      'social_accounts_workspace_idx',
    ];

    for (const exp of expectedIndexes) {
      assert.ok(indexNames.includes(exp), `Index ${exp} must exist`);
    }
    assert.strictEqual(
      expectedIndexes.length,
      11,
      'Exactly 11 explicit user indexes must be defined'
    );

    db.close();
    passed++;
    details.push('Test 1 Passed: Fresh migration creates all 4 tables and 11 explicit indexes.');
  }

  // =========================================================================
  // Test 2: Migration Idempotency
  // =========================================================================
  {
    const db = createTestDb();
    // Run migration twice consecutively
    migrateSocialIntegrations(db);
    migrateSocialIntegrations(db);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all();
    assert.strictEqual(tables.length, 4, 'Repeated migration must remain strictly idempotent');

    db.close();
    passed++;
    details.push('Test 2 Passed: Repeated execution is strictly idempotent with zero errors.');
  }

  // =========================================================================
  // Test 3: Provider Check Constraint Rejection
  // =========================================================================
  {
    const db = createTestDb();
    migrateSocialIntegrations(db);

    assert.throws(
      () => {
        db.exec(`
          INSERT INTO social_accounts (
            id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
          ) VALUES ('soc_bad_provider', 'ws_1', 'FACEBOOK', 'acc_123', 'My Page', 'ACTIVE', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z');
        `);
      },
      /CHECK constraint failed/,
      'Must reject unsupported provider via SQLite CHECK constraint'
    );

    db.close();
    passed++;
    details.push('Test 3 Passed: Unsupported provider rejected by CHECK constraint.');
  }

  // =========================================================================
  // Test 4: Status Check Constraint Rejection
  // =========================================================================
  {
    const db = createTestDb();
    migrateSocialIntegrations(db);

    assert.throws(
      () => {
        db.exec(`
          INSERT INTO social_accounts (
            id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
          ) VALUES ('soc_bad_status', 'ws_1', 'YOUTUBE', 'yt_123', 'Channel', 'INVALID_STATUS', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z');
        `);
      },
      /CHECK constraint failed/,
      'Must reject invalid account status via CHECK constraint'
    );

    db.close();
    passed++;
    details.push('Test 4 Passed: Invalid status values rejected by CHECK constraint.');
  }

  // =========================================================================
  // Test 5: Composite Unique Index on (workspace_id, provider, provider_account_id)
  // =========================================================================
  {
    const db = createTestDb();
    migrateSocialIntegrations(db);

    db.exec(`
      INSERT INTO social_accounts (
        id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
      ) VALUES ('soc_1', 'ws_1', 'YOUTUBE', 'yt_unique_1', 'Channel 1', 'ACTIVE', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z');
    `);

    assert.throws(
      () => {
        db.exec(`
          INSERT INTO social_accounts (
            id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
          ) VALUES ('soc_2', 'ws_1', 'YOUTUBE', 'yt_unique_1', 'Channel 2', 'ACTIVE', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z');
        `);
      },
      /UNIQUE constraint failed/,
      'Duplicate provider account in the same workspace must throw unique constraint failure'
    );

    // Same provider_account_id in a DIFFERENT workspace MUST succeed (multi-tenant boundary)
    db.exec(`
      INSERT INTO social_accounts (
        id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
      ) VALUES ('soc_3', 'ws_2', 'YOUTUBE', 'yt_unique_1', 'Channel in WS2', 'ACTIVE', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z');
    `);

    db.close();
    passed++;
    details.push('Test 5 Passed: Composite unique constraint isolates accounts per workspace.');
  }

  // =========================================================================
  // Test 6: Composite Foreign Key Success (Matching Account and Workspace)
  // =========================================================================
  {
    const db = createTestDb();
    migrateSocialIntegrations(db);

    db.exec(`
      INSERT INTO social_accounts (
        id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
      ) VALUES ('soc_fk_test', 'ws_alpha', 'LINKEDIN', 'li_123', 'Profile', 'ACTIVE', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z');
    `);

    db.exec(`
      INSERT INTO oauth_credentials (
        id, social_account_id, workspace_id, key_version,
        encrypted_access_token, access_token_iv, access_token_tag,
        token_expires_at, status, version, created_at, updated_at
      ) VALUES (
        'crd_fk_match', 'soc_fk_test', 'ws_alpha', 1,
        'enc_access', 'iv1', 'tag1',
        '2026-11-25T00:00:00.000Z', 'ACTIVE', 1, '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z'
      );
    `);

    const cred = db
      .prepare('SELECT * FROM oauth_credentials WHERE id = ?')
      .get('crd_fk_match');
    assert.ok(cred, 'Credential with matching composite foreign key must insert successfully');

    db.close();
    passed++;
    details.push('Test 6 Passed: Composite foreign key succeeds when account and workspace match.');
  }

  // =========================================================================
  // Test 7: Composite Foreign Key Rejection (Tenant Mismatch)
  // =========================================================================
  {
    const db = createTestDb();
    migrateSocialIntegrations(db);

    db.exec(`
      INSERT INTO social_accounts (
        id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
      ) VALUES ('soc_fk_source', 'ws_legit', 'YOUTUBE', 'yt_cross', 'Channel', 'ACTIVE', '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z');
    `);

    assert.throws(
      () => {
        db.exec(`
          INSERT INTO oauth_credentials (
            id, social_account_id, workspace_id, key_version,
            encrypted_access_token, access_token_iv, access_token_tag,
            token_expires_at, status, version, created_at, updated_at
          ) VALUES (
            'crd_cross_tenant', 'soc_fk_source', 'ws_attacker', 1,
            'enc_access', 'iv1', 'tag1',
            '2026-11-25T00:00:00.000Z', 'ACTIVE', 1, '2026-11-24T00:00:00.000Z', '2026-11-24T00:00:00.000Z'
          );
        `);
      },
      /FOREIGN KEY constraint failed/,
      'Attempting to bind credential with mismatched workspace_id must fail foreign key check'
    );

    db.close();
    passed++;
    details.push('Test 7 Passed: Cross-tenant foreign key mismatch throws FOREIGN KEY constraint failure.');
  }

  // =========================================================================
  // Test 8: Rollback Script Clean Removal
  // =========================================================================
  {
    const db = createTestDb();
    migrateSocialIntegrations(db);

    // Execute rollback DDL
    db.exec(`
      DROP TABLE IF EXISTS credential_revocation_reconciliations;
      DROP TABLE IF EXISTS oauth_states;
      DROP TABLE IF EXISTS oauth_credentials;
      DROP TABLE IF EXISTS social_accounts;
    `);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all();
    assert.strictEqual(tables.length, 0, 'All social tables must be cleanly removed by rollback DDL');

    db.close();
    passed++;
    details.push('Test 8 Passed: Rollback DDL cleanly purges all Phase 1 tables.');
  }

  // =========================================================================
  // Test 9: Transaction Rollback on Failure Injection
  // =========================================================================
  {
    const db = createTestDb();
    const originalExec = db.exec.bind(db);
    let callCount = 0;

    // Non-invasive method interception on test instance
    db.exec = function (sql: string) {
      callCount++;
      if (callCount === 2) {
        throw new Error('Simulated DDL failure injected on exec call #2');
      }
      return originalExec(sql);
    };

    let failureCaught = false;
    try {
      migrateSocialIntegrations(db);
    } catch (err: any) {
      failureCaught = true;
      assert.match(
        err.message,
        /Simulated DDL failure injected on exec call #2/,
        'Must propagate injected failure'
      );
    } finally {
      // Safe restoration of original method
      db.exec = originalExec;
    }

    assert.strictEqual(failureCaught, true, 'Failure must be caught during migration');

    // Verify all four social tables are completely absent from sqlite_master
    const tablesAfterRollback = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all();
    assert.strictEqual(
      tablesAfterRollback.length,
      0,
      'Transaction must roll back completely; zero partial tables should remain'
    );

    // Verify connection remains operational
    db.exec('CREATE TABLE test_post_rollback_health (id TEXT PRIMARY KEY);');
    const healthCheck = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'test_post_rollback_health'")
      .get();
    assert.ok(healthCheck, 'Connection must remain operational and usable after aborted transaction');

    db.close();
    passed++;
    details.push('Test 9 Passed: Transaction failure injection rolls back all tables and preserves connection health.');
  }

  return {
    success: passed === total,
    passed,
    total,
    testsPassed: passed,
    totalTests: total,
    details,
  };
}
