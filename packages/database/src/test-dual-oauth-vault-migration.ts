import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  createDatabaseClient,
  initializeSchema,
  migrateLegacyM18bOAuthVault,
  M18bOAuthVaultMigrationError,
} from './client.js';
import { migrateSocialIntegrations } from './migrations/step5d-social-migration.js';

function getTables(sqlite: Database.Database): Set<string> {
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function getCols(sqlite: Database.Database, table: string): Set<string> {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

export async function runDualOAuthVaultMigrationTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  const total = 8;
  console.log('\nRunning Dual OAuth Vault 8-State Migration Test Suite...\n');

  // 1. Fresh DB creates both Step 5D tables and namespaced M18B tables at PRAGMA user_version = 73
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);
    const tables = getTables(db.sqlite);
    for (const required of [
      'social_accounts',
      'oauth_credentials',
      'oauth_states',
      'credential_revocation_reconciliations',
      'oauth_vault_credentials',
      'oauth_vault_flow_sessions',
      'oauth_vault_revocation_jobs',
    ]) {
      assert.ok(tables.has(required), `Fresh DB missing table: ${required}`);
    }
    const ver = (db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    assert.strictEqual(ver, 73);
    assert.strictEqual((db.sqlite.pragma('foreign_key_check') as unknown[]).length, 0);
    db.close();
    passed++;
    console.log('  [PASS] 1. Fresh DB creates coexistence schema at PRAGMA user_version = 73');
  }

  // 2. Step 5D-only DB preserves Step 5D rows & adds oauth_vault_* cleanly
  {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    migrateSocialIntegrations(sqlite);
    const now = new Date().toISOString();
    sqlite.exec(`
      INSERT INTO social_accounts (id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at)
      VALUES ('sa_1', 'ws_step5d', 'YOUTUBE', 'UC_STEP5D', 'Step5D YT', 'ACTIVE', '${now}', '${now}');
      INSERT INTO oauth_credentials (
        id, social_account_id, workspace_id, key_version, encrypted_access_token, access_token_iv, access_token_tag,
        encrypted_refresh_token, refresh_token_iv, refresh_token_tag, token_expires_at, status, version, created_at, updated_at
      ) VALUES (
        'cred_step5d_1', 'sa_1', 'ws_step5d', 1, 'enc_acc_5d', 'iv_acc_5d', 'tag_acc_5d',
        'enc_ref_5d', 'iv_ref_5d', 'tag_ref_5d', '${now}', 'ACTIVE', 1, '${now}', '${now}'
      );
    `);

    initializeSchema(sqlite);
    const step5dRow = sqlite.prepare('SELECT id, encrypted_access_token, access_token_tag FROM oauth_credentials WHERE id = ?').get('cred_step5d_1') as any;
    assert.strictEqual(step5dRow?.encrypted_access_token, 'enc_acc_5d');
    assert.strictEqual(step5dRow?.access_token_tag, 'tag_acc_5d');
    assert.ok(getCols(sqlite, 'oauth_credentials').has('social_account_id'));
    assert.ok(getCols(sqlite, 'oauth_vault_credentials').has('account_reference'));
    const quotas = sqlite.prepare('SELECT workspace_id FROM workspace_storage_quotas WHERE workspace_id = ?').get('ws_step5d') as any;
    assert.strictEqual(quotas?.workspace_id, 'ws_step5d');
    sqlite.close();
    passed++;
    console.log('  [PASS] 2. Step 5D-only DB preserves Step 5D schema/rows & seeds workspace quota');
  }

  // 3. Legacy M18B-only DB (v60 + parent->child rows with FK ON) migrates atomically & drops legacy child->parent
  {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const now = new Date().toISOString();
    sqlite.exec(`
      CREATE TABLE oauth_credentials (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account_reference TEXT NOT NULL,
        account_name TEXT, auth_type TEXT NOT NULL, encrypted_access_token TEXT NOT NULL, access_token_iv TEXT NOT NULL,
        access_token_auth_tag TEXT NOT NULL, encrypted_refresh_token TEXT, refresh_token_iv TEXT, refresh_token_auth_tag TEXT,
        key_version INTEGER NOT NULL DEFAULT 1, expires_at TEXT NOT NULL, refresh_token_expires_at TEXT,
        requires_interactive_renewal INTEGER NOT NULL DEFAULT 0, scopes TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE',
        credential_version INTEGER NOT NULL DEFAULT 1, lease_owner TEXT, lease_expires_at TEXT, lease_purpose TEXT,
        revocation_attempts INTEGER NOT NULL DEFAULT 0, revocation_last_error TEXT, terminal_retention_until TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE oauth_flow_sessions (
        state_token TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, principal_subject TEXT NOT NULL, platform TEXT NOT NULL,
        redirect_uri TEXT NOT NULL, encrypted_code_verifier TEXT, code_verifier_iv TEXT, code_verifier_auth_tag TEXT,
        key_version INTEGER NOT NULL DEFAULT 1, expected_scopes TEXT NOT NULL, session_cookie_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL, consumed_at TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE oauth_revocation_jobs (
        id TEXT PRIMARY KEY, credential_id TEXT NOT NULL REFERENCES oauth_credentials(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account_reference TEXT NOT NULL,
        expected_credential_version INTEGER NOT NULL, encrypted_token_to_revoke TEXT NOT NULL, token_iv TEXT NOT NULL,
        token_auth_tag TEXT NOT NULL, token_key_version INTEGER NOT NULL DEFAULT 1, token_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING', attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5,
        next_retry_at TEXT NOT NULL, last_error TEXT, lease_owner TEXT, lease_expires_at TEXT, lease_token INTEGER NOT NULL DEFAULT 0,
        terminal_retention_until TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO oauth_credentials (
        id, workspace_id, platform, account_reference, account_name, auth_type,
        encrypted_access_token, access_token_iv, access_token_auth_tag, key_version,
        expires_at, scopes, status, credential_version, created_at, updated_at
      ) VALUES (
        'cred_m18b_1', 'ws_m18b', 'INSTAGRAM_BUSINESS', 'ig_123', 'IG Creator', 'OAUTH_2_CODE',
        'cipher_ig', 'iv_ig', 'tag_ig', 2, '${now}', '["instagram_business_basic"]', 'ACTIVE', 3, '${now}', '${now}'
      );
      INSERT INTO oauth_flow_sessions (
        state_token, workspace_id, principal_subject, platform, redirect_uri, encrypted_code_verifier,
        code_verifier_iv, code_verifier_auth_tag, key_version, expected_scopes, session_cookie_hash, expires_at, created_at
      ) VALUES (
        'st_tok_1', 'ws_m18b', 'admin_1', 'YOUTUBE', 'http://localhost/cb', 'pkce_c', 'pkce_iv', 'pkce_tag', 1,
        '["youtube.readonly"]', 'cookie_hash_1', '${now}', '${now}'
      );
      INSERT INTO oauth_revocation_jobs (
        id, credential_id, workspace_id, platform, account_reference, expected_credential_version,
        encrypted_token_to_revoke, token_iv, token_auth_tag, token_key_version, token_type,
        status, attempts, max_attempts, next_retry_at, created_at, updated_at
      ) VALUES (
        'rev_m18b_1', 'cred_m18b_1', 'ws_m18b', 'INSTAGRAM_BUSINESS', 'ig_123', 3,
        'rev_c', 'rev_iv', 'rev_tag', 2, 'ACCESS_TOKEN', 'PENDING', 1, 5, '${now}', '${now}', '${now}'
      );
      PRAGMA user_version = 60;
    `);

    initializeSchema(sqlite);
    const tables = getTables(sqlite);
    assert.ok(tables.has('oauth_vault_credentials'));
    assert.ok(tables.has('oauth_vault_flow_sessions'));
    assert.ok(tables.has('oauth_vault_revocation_jobs'));
    assert.ok(tables.has('oauth_credentials'), 'Step 5D oauth_credentials must be created after legacy drop');
    assert.ok(!tables.has('oauth_flow_sessions'), 'Legacy oauth_flow_sessions must be dropped');
    assert.ok(!tables.has('oauth_revocation_jobs'), 'Legacy oauth_revocation_jobs must be dropped');
    assert.ok(getCols(sqlite, 'oauth_credentials').has('social_account_id'), 'oauth_credentials now belongs to Step 5D');

    const migratedCred = sqlite.prepare('SELECT * FROM oauth_vault_credentials WHERE id = ?').get('cred_m18b_1') as any;
    const migratedJob = sqlite.prepare('SELECT * FROM oauth_vault_revocation_jobs WHERE id = ?').get('rev_m18b_1') as any;
    const migratedSession = sqlite.prepare('SELECT * FROM oauth_vault_flow_sessions WHERE state_token = ?').get('st_tok_1') as any;
    assert.strictEqual(migratedCred.key_version, 2);
    assert.strictEqual(migratedCred.credential_version, 3);
    assert.strictEqual(migratedJob.credential_id, 'cred_m18b_1');
    assert.strictEqual(migratedSession.encrypted_code_verifier, 'pkce_c');
    assert.strictEqual((sqlite.pragma('foreign_key_check') as unknown[]).length, 0);
    sqlite.close();
    passed++;
    console.log('  [PASS] 3. Legacy M18B DB migrates parent->child and drops child->parent with FK ON');
  }

  // 4. Legacy M18B pre-Step-60 DB (missing optional evolved columns) upgrades cleanly with row parity
  {
    const sqlite = new Database(':memory:');
    const now = new Date().toISOString();
    sqlite.exec(`
      CREATE TABLE oauth_credentials (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account_reference TEXT NOT NULL,
        account_name TEXT, auth_type TEXT NOT NULL, encrypted_access_token TEXT NOT NULL, access_token_iv TEXT NOT NULL,
        access_token_auth_tag TEXT NOT NULL, encrypted_refresh_token TEXT, refresh_token_iv TEXT, refresh_token_auth_tag TEXT,
        key_version INTEGER NOT NULL DEFAULT 1, expires_at TEXT NOT NULL, refresh_token_expires_at TEXT,
        scopes TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', credential_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO oauth_credentials (
        id, workspace_id, platform, account_reference, auth_type,
        encrypted_access_token, access_token_iv, access_token_auth_tag,
        expires_at, scopes, created_at, updated_at
      ) VALUES (
        'cred_v58', 'ws_v58', 'LINKEDIN', 'urn:li:person:v58', 'OAUTH_2_CODE',
        'c58', 'i58', 't58', '${now}', '["openid"]', '${now}', '${now}'
      );
      PRAGMA user_version = 58;
    `);
    initializeSchema(sqlite);
    const row = sqlite.prepare('SELECT * FROM oauth_vault_credentials WHERE id = ?').get('cred_v58') as any;
    assert.strictEqual(row.encrypted_access_token, 'c58');
    assert.strictEqual(row.revocation_attempts, 0);
    assert.strictEqual(row.requires_interactive_renewal, 0);
    sqlite.close();
    passed++;
    console.log('  [PASS] 4. Pre-Step-60 legacy M18B DB upgrades missing columns & preserves rows');
  }

  // 5. Already-Dual-Vault DB is strictly idempotent
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);
    const now = new Date().toISOString();
    db.sqlite.exec(`
      INSERT INTO oauth_vault_credentials (
        id, workspace_id, platform, account_reference, auth_type, encrypted_access_token, access_token_iv,
        access_token_auth_tag, expires_at, scopes, created_at, updated_at
      ) VALUES ('c_idem', 'ws_idem', 'YOUTUBE', 'UC_IDEM', 'OAUTH_2_CODE', 'enc', 'iv', 'tag', '${now}', '[]', '${now}', '${now}');
    `);
    initializeSchema(db);
    const cnt = (db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM oauth_vault_credentials').get() as { cnt: number }).cnt;
    assert.strictEqual(cnt, 1);
    assert.strictEqual((db.sqlite.pragma('user_version', { simple: true }) as number), 73);
    db.close();
    passed++;
    console.log('  [PASS] 5. Already-Dual-Vault re-initialization is strictly idempotent');
  }

  // 6. Existing M18B + Video v69 DB advances monotonically from user_version 69 -> 73 preserving records
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);
    db.sqlite.exec('PRAGMA user_version = 69;');
    initializeSchema(db);
    const ver = db.sqlite.pragma('user_version', { simple: true }) as number;
    assert.strictEqual(ver, 73);
    db.close();
    passed++;
    console.log('  [PASS] 6. Post-Video v69 DB upgrades monotonically to user_version = 73');
  }

  // 7. Partial migration split-brain fails closed with PARTIAL_MIGRATION_CONFLICT and rolls back
  {
    const sqlite = new Database(':memory:');
    const now = new Date().toISOString();
    sqlite.exec(`
      CREATE TABLE oauth_credentials (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account_reference TEXT NOT NULL,
        auth_type TEXT NOT NULL, encrypted_access_token TEXT NOT NULL, access_token_iv TEXT NOT NULL,
        access_token_auth_tag TEXT NOT NULL, key_version INTEGER NOT NULL DEFAULT 1, expires_at TEXT NOT NULL,
        scopes TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', credential_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE oauth_vault_credentials (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account_reference TEXT NOT NULL,
        auth_type TEXT NOT NULL, encrypted_access_token TEXT NOT NULL, access_token_iv TEXT NOT NULL,
        access_token_auth_tag TEXT NOT NULL, key_version INTEGER NOT NULL DEFAULT 1, expires_at TEXT NOT NULL,
        scopes TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE', credential_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO oauth_credentials VALUES ('c1', 'ws', 'YOUTUBE', 'UC1', 'OAUTH_2_CODE', 'e', 'i', 't', 1, '${now}', '[]', 'ACTIVE', 1, '${now}', '${now}');
    `);

    assert.throws(
      () => migrateLegacyM18bOAuthVault(sqlite),
      (err: unknown) => err instanceof M18bOAuthVaultMigrationError && err.code === 'PARTIAL_MIGRATION_CONFLICT'
    );
    const cnt = (sqlite.prepare('SELECT COUNT(*) AS cnt FROM oauth_credentials').get() as { cnt: number }).cnt;
    assert.strictEqual(cnt, 1, 'Original rows must remain untouched on fail-closed abort');
    sqlite.close();
    passed++;
    console.log('  [PASS] 7. Partial migration state fails closed cleanly without data loss');
  }

  // 8. Ambiguous / unrecognized oauth_credentials schema fails closed with AMBIGUOUS_OAUTH_SCHEMA
  {
    const sqlite = new Database(':memory:');
    sqlite.exec('CREATE TABLE oauth_credentials (id TEXT PRIMARY KEY, mystery_col TEXT);');
    assert.throws(
      () => migrateLegacyM18bOAuthVault(sqlite),
      (err: unknown) => err instanceof M18bOAuthVaultMigrationError && err.code === 'AMBIGUOUS_OAUTH_SCHEMA'
    );
    sqlite.close();
    passed++;
    console.log('  [PASS] 8. Unrecognized oauth_credentials schema fails closed with AMBIGUOUS_OAUTH_SCHEMA');
  }

  console.log(`\nDual OAuth Vault 8-State Migration Suite Passed: ${passed}/${total}\n`);
  return { success: passed === total, passed, total, testsPassed: passed, totalTests: total };
}

if (process.argv[1]?.endsWith('test-dual-oauth-vault-migration.ts')) {
  runDualOAuthVaultMigrationTests()
    .then((res) => {
      if (!res.success) process.exit(1);
      process.exit(0);
    })
    .catch((err) => {
      console.error('Dual OAuth migration test failed:', err);
      process.exit(1);
    });
}
