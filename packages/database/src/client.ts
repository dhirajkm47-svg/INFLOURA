import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema/index.js';
import { migrateStep72KnowledgeVault } from './repositories/knowledge-vault-trigger-validator.js';
import { migrateSocialIntegrations } from './migrations/step5d-social-migration.js';
import {
  STATIC_INSTAFLOW_BRAND_PROFILE,
  DEFAULT_INSTAFLOW_PERSONAS,
} from '@infloura/schemas';

export interface DatabaseClientOptions {
  dbPath?: string;
  wal?: boolean;
  busyTimeout?: number;
  foreignKeys?: boolean;
}

export type InflouraDatabase = BetterSQLite3Database<typeof schema>;
export type SqliteDatabase = Database.Database;
export { Database };

export interface DatabaseInstance {
  db: InflouraDatabase;
  sqlite: Database.Database;
  driverType: 'better-sqlite3';
  pragma: (sql: string) => unknown;
  exec: (sql: string) => void;
  close: () => void;
}

export const DEFAULT_DB_PATH = './.infloura/infloura.db';
export const DEFAULT_BUSY_TIMEOUT = 5000;

/**
 * Creates and configures a SQLite connection using better-sqlite3 with Drizzle ORM.
 */
export function createDatabaseClient(options?: DatabaseClientOptions): DatabaseInstance {
  const dbPath =
    options?.dbPath ||
    process.env.INFLOURA_DB_PATH ||
    process.env.DATABASE_URL ||
    DEFAULT_DB_PATH;

  const isMemory = dbPath === ':memory:';

  if (!isMemory) {
    const dir = path.dirname(path.resolve(dbPath));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const sqlite = new Database(dbPath);

  if (!isMemory && options?.wal !== false) {
    sqlite.pragma('journal_mode = WAL');
  }
  sqlite.pragma(`busy_timeout = ${options?.busyTimeout ?? DEFAULT_BUSY_TIMEOUT}`);
  sqlite.pragma('synchronous = NORMAL');
  if (options?.foreignKeys !== false) {
    sqlite.pragma('foreign_keys = ON');
  }

  const db = drizzle(sqlite, { schema });

  return {
    db,
    sqlite,
    driverType: 'better-sqlite3',
    pragma: (sql: string) => sqlite.pragma(sql),
    exec: (sql: string) => sqlite.exec(sql),
    close: () => sqlite.close(),
  };
}

export class M18bOAuthVaultMigrationError extends Error {
  constructor(
    public readonly code:
      | 'AMBIGUOUS_OAUTH_SCHEMA'
      | 'PARTIAL_MIGRATION_CONFLICT'
      | 'MIGRATION_PARITY_MISMATCH'
      | 'FOREIGN_KEY_VIOLATION',
    message: string
  ) {
    super(message);
    this.name = 'M18bOAuthVaultMigrationError';
  }
}

/**
 * Dual OAuth Vault Coexistence Migration:
 * Preserves Step 5D (`oauth_credentials`, `social_accounts`, `oauth_states`, `credential_revocation_reconciliations`)
 * untouched while cleanly migrating any legacy M18B OAuth vault tables into `oauth_vault_*`.
 */
export function migrateLegacyM18bOAuthVault(sqlite: Database.Database): void {
  // Enforce SQLite foreign keys BEFORE starting the IMMEDIATE transaction (cannot be toggled inside tx)
  sqlite.pragma('foreign_keys = ON');

  const tableExists = (tableName: string): boolean => {
    const row = sqlite
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName) as { present?: number } | undefined;
    return row?.present === 1;
  };

  const getColumns = (tableName: string): string[] => {
    if (!tableExists(tableName)) return [];
    const cols = sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
    return cols.map((c) => c.name);
  };

  const getCount = (tableName: string): number => {
    const row = sqlite.prepare(`SELECT COUNT(*) AS cnt FROM ${tableName}`).get() as { cnt: number };
    return row.cnt;
  };

  const isStep5dCredsCols = (cols: string[]): boolean => {
    const set = new Set(cols);
    return (
      set.has('social_account_id') &&
      set.has('access_token_tag') &&
      set.has('token_expires_at') &&
      set.has('version') &&
      !set.has('account_reference') &&
      !set.has('access_token_auth_tag')
    );
  };

  const isLegacyM18bCredsCols = (cols: string[]): boolean => {
    const set = new Set(cols);
    return (
      set.has('id') &&
      set.has('workspace_id') &&
      set.has('platform') &&
      set.has('account_reference') &&
      set.has('auth_type') &&
      set.has('encrypted_access_token') &&
      set.has('access_token_iv') &&
      set.has('access_token_auth_tag') &&
      set.has('expires_at') &&
      set.has('credential_version') &&
      !set.has('social_account_id')
    );
  };

  const isM18bFlowSessionCols = (cols: string[]): boolean => {
    const set = new Set(cols);
    return (
      set.has('state_token') &&
      set.has('workspace_id') &&
      set.has('principal_subject') &&
      set.has('platform') &&
      set.has('redirect_uri') &&
      set.has('expected_scopes') &&
      set.has('session_cookie_hash') &&
      set.has('expires_at')
    );
  };

  const isM18bRevocationJobCols = (cols: string[]): boolean => {
    const set = new Set(cols);
    return (
      set.has('id') &&
      set.has('credential_id') &&
      set.has('workspace_id') &&
      set.has('platform') &&
      set.has('account_reference') &&
      set.has('expected_credential_version') &&
      set.has('encrypted_token_to_revoke') &&
      set.has('token_iv') &&
      set.has('token_auth_tag') &&
      set.has('token_type')
    );
  };

  const migrateTx = sqlite.transaction(() => {
    const hasLegacyCreds = tableExists('oauth_credentials');
    const hasLegacySessions = tableExists('oauth_flow_sessions');
    const hasLegacyJobs = tableExists('oauth_revocation_jobs');

    const hasTargetCreds = tableExists('oauth_vault_credentials');
    const hasTargetSessions = tableExists('oauth_vault_flow_sessions');
    const hasTargetJobs = tableExists('oauth_vault_revocation_jobs');
    const hasAnyTarget = hasTargetCreds || hasTargetSessions || hasTargetJobs;

    const legacyCredCols = getColumns('oauth_credentials');
    const legacySessionCols = getColumns('oauth_flow_sessions');
    const legacyJobCols = getColumns('oauth_revocation_jobs');

    const isStep5dCreds = hasLegacyCreds && isStep5dCredsCols(legacyCredCols);
    const isM18bCreds = hasLegacyCreds && isLegacyM18bCredsCols(legacyCredCols);

    // 1. Reject ambiguous / corrupted table schemas fail-closed
    if (hasLegacyCreds && !isStep5dCreds && !isM18bCreds) {
      throw new M18bOAuthVaultMigrationError(
        'AMBIGUOUS_OAUTH_SCHEMA',
        'Existing table "oauth_credentials" matches neither Step 5D nor M18B schema.'
      );
    }
    if (hasLegacySessions && !isM18bFlowSessionCols(legacySessionCols)) {
      throw new M18bOAuthVaultMigrationError(
        'AMBIGUOUS_OAUTH_SCHEMA',
        'Existing table "oauth_flow_sessions" has an unrecognized schema.'
      );
    }
    if (hasLegacyJobs && !isM18bRevocationJobCols(legacyJobCols)) {
      throw new M18bOAuthVaultMigrationError(
        'AMBIGUOUS_OAUTH_SCHEMA',
        'Existing table "oauth_revocation_jobs" has an unrecognized schema.'
      );
    }
    if (hasTargetCreds && !isLegacyM18bCredsCols(getColumns('oauth_vault_credentials'))) {
      throw new M18bOAuthVaultMigrationError(
        'AMBIGUOUS_OAUTH_SCHEMA',
        'Existing table "oauth_vault_credentials" does not match expected M18B schema.'
      );
    }
    if (hasTargetSessions && !isM18bFlowSessionCols(getColumns('oauth_vault_flow_sessions'))) {
      throw new M18bOAuthVaultMigrationError(
        'AMBIGUOUS_OAUTH_SCHEMA',
        'Existing table "oauth_vault_flow_sessions" does not match expected M18B schema.'
      );
    }
    if (hasTargetJobs && !isM18bRevocationJobCols(getColumns('oauth_vault_revocation_jobs'))) {
      throw new M18bOAuthVaultMigrationError(
        'AMBIGUOUS_OAUTH_SCHEMA',
        'Existing table "oauth_vault_revocation_jobs" does not match expected M18B schema.'
      );
    }

    // 2. Reject split-brain / partial migrations fail-closed
    if (isStep5dCreds && (hasLegacySessions || hasLegacyJobs)) {
      throw new M18bOAuthVaultMigrationError(
        'PARTIAL_MIGRATION_CONFLICT',
        'Step 5D "oauth_credentials" coexists with unmigrated legacy M18B "oauth_flow_sessions" or "oauth_revocation_jobs".'
      );
    }

    const hasAnyLegacyM18b = isM18bCreds || hasLegacySessions || hasLegacyJobs;
    if (hasAnyLegacyM18b && hasAnyTarget) {
      throw new M18bOAuthVaultMigrationError(
        'PARTIAL_MIGRATION_CONFLICT',
        'Both legacy M18B OAuth tables and namespaced "oauth_vault_*" tables exist simultaneously.'
      );
    }

    if (hasLegacyJobs && !isM18bCreds && getCount('oauth_revocation_jobs') > 0) {
      throw new M18bOAuthVaultMigrationError(
        'PARTIAL_MIGRATION_CONFLICT',
        'Legacy "oauth_revocation_jobs" contains rows without a matching legacy M18B "oauth_credentials" parent table.'
      );
    }

    // 3. Create target namespaced M18B tables & indexes idempotently (preserving Step 5D untouched)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS oauth_vault_credentials (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        account_reference TEXT NOT NULL,
        account_name TEXT,
        auth_type TEXT NOT NULL,
        encrypted_access_token TEXT NOT NULL,
        access_token_iv TEXT NOT NULL,
        access_token_auth_tag TEXT NOT NULL,
        encrypted_refresh_token TEXT,
        refresh_token_iv TEXT,
        refresh_token_auth_tag TEXT,
        key_version INTEGER NOT NULL DEFAULT 1,
        expires_at TEXT NOT NULL,
        refresh_token_expires_at TEXT,
        requires_interactive_renewal INTEGER NOT NULL DEFAULT 0,
        scopes TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        credential_version INTEGER NOT NULL DEFAULT 1,
        lease_owner TEXT,
        lease_expires_at TEXT,
        lease_purpose TEXT,
        revocation_attempts INTEGER NOT NULL DEFAULT 0,
        revocation_last_error TEXT,
        terminal_retention_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_vault_flow_sessions (
        state_token TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        principal_subject TEXT NOT NULL,
        platform TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        encrypted_code_verifier TEXT,
        code_verifier_iv TEXT,
        code_verifier_auth_tag TEXT,
        key_version INTEGER NOT NULL DEFAULT 1,
        expected_scopes TEXT NOT NULL,
        session_cookie_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_vault_revocation_jobs (
        id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL REFERENCES oauth_vault_credentials(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        account_reference TEXT NOT NULL,
        expected_credential_version INTEGER NOT NULL,
        encrypted_token_to_revoke TEXT NOT NULL,
        token_iv TEXT NOT NULL,
        token_auth_tag TEXT NOT NULL,
        token_key_version INTEGER NOT NULL DEFAULT 1,
        token_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        next_retry_at TEXT NOT NULL,
        last_error TEXT,
        lease_owner TEXT,
        lease_expires_at TEXT,
        lease_token INTEGER NOT NULL DEFAULT 0,
        terminal_retention_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // Evolve existing oauth_vault_* columns if upgraded from an earlier version
    const targetCredCols = new Set(getColumns('oauth_vault_credentials'));
    if (!targetCredCols.has('lease_owner')) {
      sqlite.exec('ALTER TABLE oauth_vault_credentials ADD COLUMN lease_owner TEXT;');
    }
    if (!targetCredCols.has('lease_expires_at')) {
      sqlite.exec('ALTER TABLE oauth_vault_credentials ADD COLUMN lease_expires_at TEXT;');
    }
    if (!targetCredCols.has('lease_purpose')) {
      sqlite.exec('ALTER TABLE oauth_vault_credentials ADD COLUMN lease_purpose TEXT;');
    }
    if (!targetCredCols.has('revocation_attempts')) {
      sqlite.exec('ALTER TABLE oauth_vault_credentials ADD COLUMN revocation_attempts INTEGER NOT NULL DEFAULT 0;');
    }
    if (!targetCredCols.has('revocation_last_error')) {
      sqlite.exec('ALTER TABLE oauth_vault_credentials ADD COLUMN revocation_last_error TEXT;');
    }
    if (!targetCredCols.has('requires_interactive_renewal')) {
      sqlite.exec('ALTER TABLE oauth_vault_credentials ADD COLUMN requires_interactive_renewal INTEGER NOT NULL DEFAULT 0;');
    }
    if (!targetCredCols.has('terminal_retention_until')) {
      sqlite.exec('ALTER TABLE oauth_vault_credentials ADD COLUMN terminal_retention_until TEXT;');
    }

    const targetFlowCols = new Set(getColumns('oauth_vault_flow_sessions'));
    if (!targetFlowCols.has('key_version')) {
      sqlite.exec('ALTER TABLE oauth_vault_flow_sessions ADD COLUMN key_version INTEGER NOT NULL DEFAULT 1;');
    }

    const targetJobCols = new Set(getColumns('oauth_vault_revocation_jobs'));
    if (!targetJobCols.has('lease_token')) {
      sqlite.exec('ALTER TABLE oauth_vault_revocation_jobs ADD COLUMN lease_token INTEGER NOT NULL DEFAULT 0;');
    }
    if (!targetJobCols.has('terminal_retention_until')) {
      sqlite.exec('ALTER TABLE oauth_vault_revocation_jobs ADD COLUMN terminal_retention_until TEXT;');
    }

    sqlite.exec(`
      CREATE INDEX IF NOT EXISTS oauth_vault_creds_ws_platform_status_idx ON oauth_vault_credentials (workspace_id, platform, status);
      CREATE INDEX IF NOT EXISTS oauth_vault_creds_status_idx ON oauth_vault_credentials (status);
      CREATE INDEX IF NOT EXISTS oauth_vault_creds_expires_at_idx ON oauth_vault_credentials (expires_at);
      CREATE UNIQUE INDEX IF NOT EXISTS oauth_vault_creds_ws_platform_account_uniq_idx ON oauth_vault_credentials (workspace_id, platform, account_reference);
      CREATE INDEX IF NOT EXISTS oauth_vault_credentials_refresh_lease_idx ON oauth_vault_credentials (status, lease_expires_at);

      CREATE INDEX IF NOT EXISTS oauth_vault_sessions_workspace_idx ON oauth_vault_flow_sessions (workspace_id);
      CREATE INDEX IF NOT EXISTS oauth_vault_sessions_expires_idx ON oauth_vault_flow_sessions (expires_at);
      CREATE INDEX IF NOT EXISTS oauth_vault_sessions_principal_idx ON oauth_vault_flow_sessions (workspace_id, principal_subject);

      CREATE INDEX IF NOT EXISTS oauth_vault_rev_jobs_status_next_retry_idx ON oauth_vault_revocation_jobs (status, next_retry_at);
      CREATE INDEX IF NOT EXISTS oauth_vault_rev_jobs_ws_account_idx ON oauth_vault_revocation_jobs (workspace_id, account_reference);
      CREATE INDEX IF NOT EXISTS oauth_vault_rev_jobs_credential_idx ON oauth_vault_revocation_jobs (credential_id);
    `);

    if (!hasAnyLegacyM18b) {
      return;
    }

    // 4. Copy legacy M18B rows parent -> child, preserving ciphertext/IV/tag/keyVersion/AAD inputs verbatim
    let expectedCredCount = 0;
    let expectedSessionCount = 0;
    let expectedJobCount = 0;

    if (isM18bCreds) {
      expectedCredCount = getCount('oauth_credentials');
      const credColSet = new Set(legacyCredCols);
      sqlite.exec(`
        INSERT INTO oauth_vault_credentials (
          id, workspace_id, platform, account_reference, account_name, auth_type,
          encrypted_access_token, access_token_iv, access_token_auth_tag,
          encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
          key_version, expires_at, refresh_token_expires_at, requires_interactive_renewal,
          scopes, status, credential_version, lease_owner, lease_expires_at, lease_purpose,
          revocation_attempts, revocation_last_error, terminal_retention_until,
          created_at, updated_at
        )
        SELECT
          id,
          workspace_id,
          platform,
          account_reference,
          ${credColSet.has('account_name') ? 'account_name' : 'NULL'},
          auth_type,
          encrypted_access_token,
          access_token_iv,
          access_token_auth_tag,
          ${credColSet.has('encrypted_refresh_token') ? 'encrypted_refresh_token' : 'NULL'},
          ${credColSet.has('refresh_token_iv') ? 'refresh_token_iv' : 'NULL'},
          ${credColSet.has('refresh_token_auth_tag') ? 'refresh_token_auth_tag' : 'NULL'},
          ${credColSet.has('key_version') ? 'key_version' : '1'},
          expires_at,
          ${credColSet.has('refresh_token_expires_at') ? 'refresh_token_expires_at' : 'NULL'},
          ${credColSet.has('requires_interactive_renewal') ? 'requires_interactive_renewal' : '0'},
          scopes,
          status,
          credential_version,
          ${credColSet.has('lease_owner') ? 'lease_owner' : 'NULL'},
          ${credColSet.has('lease_expires_at') ? 'lease_expires_at' : 'NULL'},
          ${credColSet.has('lease_purpose') ? 'lease_purpose' : 'NULL'},
          ${credColSet.has('revocation_attempts') ? 'revocation_attempts' : '0'},
          ${credColSet.has('revocation_last_error') ? 'revocation_last_error' : 'NULL'},
          ${credColSet.has('terminal_retention_until') ? 'terminal_retention_until' : 'NULL'},
          created_at,
          updated_at
        FROM oauth_credentials;
      `);
    }

    if (hasLegacySessions) {
      expectedSessionCount = getCount('oauth_flow_sessions');
      const flowColSet = new Set(legacySessionCols);
      sqlite.exec(`
        INSERT INTO oauth_vault_flow_sessions (
          state_token, workspace_id, principal_subject, platform, redirect_uri,
          encrypted_code_verifier, code_verifier_iv, code_verifier_auth_tag,
          key_version, expected_scopes, session_cookie_hash, expires_at,
          consumed_at, created_at
        )
        SELECT
          state_token,
          workspace_id,
          principal_subject,
          platform,
          redirect_uri,
          ${flowColSet.has('encrypted_code_verifier') ? 'encrypted_code_verifier' : 'NULL'},
          ${flowColSet.has('code_verifier_iv') ? 'code_verifier_iv' : 'NULL'},
          ${flowColSet.has('code_verifier_auth_tag') ? 'code_verifier_auth_tag' : 'NULL'},
          ${flowColSet.has('key_version') ? 'key_version' : '1'},
          expected_scopes,
          session_cookie_hash,
          expires_at,
          ${flowColSet.has('consumed_at') ? 'consumed_at' : 'NULL'},
          created_at
        FROM oauth_flow_sessions;
      `);
    }

    if (hasLegacyJobs) {
      expectedJobCount = getCount('oauth_revocation_jobs');
      const jobColSet = new Set(legacyJobCols);
      sqlite.exec(`
        INSERT INTO oauth_vault_revocation_jobs (
          id, credential_id, workspace_id, platform, account_reference,
          expected_credential_version, encrypted_token_to_revoke, token_iv, token_auth_tag,
          token_key_version, token_type, status, attempts, max_attempts, next_retry_at,
          last_error, lease_owner, lease_expires_at, lease_token, terminal_retention_until,
          created_at, updated_at
        )
        SELECT
          id,
          credential_id,
          workspace_id,
          platform,
          account_reference,
          expected_credential_version,
          encrypted_token_to_revoke,
          token_iv,
          token_auth_tag,
          ${jobColSet.has('token_key_version') ? 'token_key_version' : '1'},
          token_type,
          status,
          attempts,
          max_attempts,
          next_retry_at,
          ${jobColSet.has('last_error') ? 'last_error' : 'NULL'},
          ${jobColSet.has('lease_owner') ? 'lease_owner' : 'NULL'},
          ${jobColSet.has('lease_expires_at') ? 'lease_expires_at' : 'NULL'},
          ${jobColSet.has('lease_token') ? 'lease_token' : '0'},
          ${jobColSet.has('terminal_retention_until') ? 'terminal_retention_until' : 'NULL'},
          created_at,
          updated_at
        FROM oauth_revocation_jobs;
      `);
    }

    // 5. Verify row-count parity, ID parity, and FK integrity BEFORE dropping legacy M18B tables
    if (getCount('oauth_vault_credentials') !== expectedCredCount) {
      throw new M18bOAuthVaultMigrationError(
        'MIGRATION_PARITY_MISMATCH',
        `Expected ${expectedCredCount} migrated rows in oauth_vault_credentials.`
      );
    }
    if (getCount('oauth_vault_flow_sessions') !== expectedSessionCount) {
      throw new M18bOAuthVaultMigrationError(
        'MIGRATION_PARITY_MISMATCH',
        `Expected ${expectedSessionCount} migrated rows in oauth_vault_flow_sessions.`
      );
    }
    if (getCount('oauth_vault_revocation_jobs') !== expectedJobCount) {
      throw new M18bOAuthVaultMigrationError(
        'MIGRATION_PARITY_MISMATCH',
        `Expected ${expectedJobCount} migrated rows in oauth_vault_revocation_jobs.`
      );
    }

    if (isM18bCreds) {
      const missingCredIds = sqlite
        .prepare('SELECT COUNT(*) AS cnt FROM (SELECT id FROM oauth_credentials EXCEPT SELECT id FROM oauth_vault_credentials)')
        .get() as { cnt: number };
      if (missingCredIds.cnt !== 0) {
        throw new M18bOAuthVaultMigrationError(
          'MIGRATION_PARITY_MISMATCH',
          'Migrated oauth_vault_credentials is missing legacy row IDs.'
        );
      }
    }
    if (hasLegacySessions) {
      const missingSessionIds = sqlite
        .prepare('SELECT COUNT(*) AS cnt FROM (SELECT state_token FROM oauth_flow_sessions EXCEPT SELECT state_token FROM oauth_vault_flow_sessions)')
        .get() as { cnt: number };
      if (missingSessionIds.cnt !== 0) {
        throw new M18bOAuthVaultMigrationError(
          'MIGRATION_PARITY_MISMATCH',
          'Migrated oauth_vault_flow_sessions is missing legacy state tokens.'
        );
      }
    }
    if (hasLegacyJobs) {
      const missingJobIds = sqlite
        .prepare('SELECT COUNT(*) AS cnt FROM (SELECT id FROM oauth_revocation_jobs EXCEPT SELECT id FROM oauth_vault_revocation_jobs)')
        .get() as { cnt: number };
      if (missingJobIds.cnt !== 0) {
        throw new M18bOAuthVaultMigrationError(
          'MIGRATION_PARITY_MISMATCH',
          'Migrated oauth_vault_revocation_jobs is missing legacy job IDs.'
        );
      }
    }

    const targetJobFkErrors = sqlite.pragma('foreign_key_check(oauth_vault_revocation_jobs)') as unknown[];
    if (targetJobFkErrors.length > 0) {
      throw new M18bOAuthVaultMigrationError(
        'FOREIGN_KEY_VIOLATION',
        `Foreign key violation detected in oauth_vault_revocation_jobs (${targetJobFkErrors.length} rows).`
      );
    }

    // 6. Drop legacy M18B tables STRICTLY child-before-parent with foreign_keys = ON
    if (hasLegacyJobs) {
      sqlite.exec('DROP TABLE oauth_revocation_jobs;');
    }
    if (hasLegacySessions) {
      sqlite.exec('DROP TABLE oauth_flow_sessions;');
    }
    if (isM18bCreds) {
      sqlite.exec('DROP TABLE oauth_credentials;');
    }
  });

  migrateTx.immediate();
}

export class DuplicateBaselineCohortError extends Error {
  constructor(
    public readonly duplicates: Array<{
      channel: string;
      cohort_key: string;
      count: number;
      ids: string;
    }>
  ) {
    const details = duplicates
      .map(
        (d) =>
          `  - Channel: ${d.channel}, CohortKey: "${d.cohort_key}", Count: ${d.count} (Row IDs: ${d.ids})`
      )
      .join('\n');
    super(
      `Cannot apply unique index 'baselines_channel_cohort_uniq_idx': pre-existing duplicate baseline cohort entries detected in table 'baseline_benchmarks'.\n` +
        `Automated merging cannot be semantically justified without operator review because metrics and sample windows differ across records.\n` +
        `Please resolve or consolidate duplicate cohort records before initializing the unique index:\n${details}`
    );
    this.name = 'DuplicateBaselineCohortError';
  }
}

export interface InvalidOutboxPayloadDiagnostic {
  id: string;
  reason:
    | 'MALFORMED_JSON'
    | 'MISSING_PAYLOAD_OBJECT'
    | 'MISSING_IDEMPOTENCY_KEY'
    | 'INVALID_IDEMPOTENCY_KEY_FORMAT'
    | 'IDEMPOTENCY_KEY_MISMATCH';
  details: string;
}

export class InvalidLegacyOutboxExecutionPayloadError extends Error {
  constructor(public readonly invalidRows: InvalidOutboxPayloadDiagnostic[]) {
    const details = invalidRows
      .map((r) => `  - Row ID: "${r.id}", Reason: ${r.reason} (${r.details})`)
      .join('\n');
    super(
      `Cannot validate/backfill outbox idempotency keys: detected ${invalidRows.length} invalid EXECUTE_MARKETING_ACTION record(s) in instaflow_outbox_events:\n${details}\n` +
      `Refusing to invent keys, mutate payloads, or silently continue with un-indexed execution records. Please inspect or archive invalid rows before reapplying migration.`
    );
    this.name = 'InvalidLegacyOutboxExecutionPayloadError';
  }
}

export class DuplicateOutboxIdempotencyKeyError extends Error {
  constructor(
    public readonly duplicates: Array<{
      idempotency_key: string;
      count: number;
      ids: string;
    }>
  ) {
    const details = duplicates
      .map((d) => `  - Key: "${d.idempotency_key}", Count: ${d.count} (Row IDs: ${d.ids})`)
      .join('\n');
    super(
      `Cannot apply unique index "outbox_idempotency_key_uniq_idx": pre-existing duplicate idempotency keys detected in instaflow_outbox_events for EXECUTE_MARKETING_ACTION:\n${details}\nRefusing to silently drop or corrupt records.`
    );
    this.name = 'DuplicateOutboxIdempotencyKeyError';
  }
}

export interface ConsolidateBaselineOptions {
  archiveTableName?: string;
}

/**
 * Idempotently and safely consolidates pre-existing duplicate baseline cohorts.
 * Archives all duplicate entries into baseline_benchmarks_history to prevent historical data loss,
 * then merges non-null metrics into the newest primary row and removes superseded rows.
 */
export function consolidateBaselineDuplicates(
  client: { sqlite: Database.Database },
  options?: ConsolidateBaselineOptions
): { consolidatedCohorts: number; archivedRows: number } {
  const archiveTable = options?.archiveTableName || 'baseline_benchmarks_history';
  const now = new Date().toISOString();

  const tx = client.sqlite.transaction(() => {
    // 1. Create history archive table if not exists
    client.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS ${archiveTable} (
        id TEXT PRIMARY KEY,
        baseline_type TEXT NOT NULL,
        channel TEXT NOT NULL,
        cohort_key TEXT NOT NULL,
        sample_count INTEGER NOT NULL,
        window_days INTEGER NOT NULL,
        metrics TEXT NOT NULL,
        calculated_at TEXT NOT NULL,
        archived_at TEXT NOT NULL,
        archive_reason TEXT NOT NULL
      );
    `);

    // 2. Find duplicate cohorts
    const duplicateCohorts = client.sqlite
      .prepare(
        `SELECT channel, cohort_key, COUNT(*) as count
         FROM baseline_benchmarks
         GROUP BY channel, cohort_key
         HAVING count > 1`
      )
      .all() as Array<{ channel: string; cohort_key: string; count: number }>;

    let archivedRows = 0;

    for (const dup of duplicateCohorts) {
      const rows = client.sqlite
        .prepare(
          `SELECT * FROM baseline_benchmarks
           WHERE channel = ? AND cohort_key = ?
           ORDER BY calculated_at DESC, id DESC`
        )
        .all(dup.channel, dup.cohort_key) as Array<{
        id: string;
        baseline_type: string;
        channel: string;
        cohort_key: string;
        sample_count: number;
        window_days: number;
        metrics: string;
        calculated_at: string;
      }>;

      const primaryRow = rows[0]!;
      const supersededRows = rows.slice(1);

      const archiveStmt = client.sqlite.prepare(`
        INSERT OR REPLACE INTO ${archiveTable} (
          id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at, archived_at, archive_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const r of rows) {
        archiveStmt.run(
          r.id,
          r.baseline_type,
          r.channel,
          r.cohort_key,
          r.sample_count,
          r.window_days,
          r.metrics,
          r.calculated_at,
          now,
          r.id === primaryRow.id ? 'ACTIVE_CONSOLIDATED_SOURCE' : 'SUPERSEDED_DUPLICATE'
        );
      }

      let primaryMetrics: Record<string, unknown> = {};
      try {
        primaryMetrics = JSON.parse(primaryRow.metrics);
      } catch {
        // Fallback to empty
      }

      let maxSampleCount = primaryRow.sample_count;
      for (const sub of supersededRows) {
        if (sub.sample_count > maxSampleCount) maxSampleCount = sub.sample_count;
        try {
          const subMetrics = JSON.parse(sub.metrics);
          for (const [k, v] of Object.entries(subMetrics)) {
            if (primaryMetrics[k] === undefined && v !== null) {
              primaryMetrics[k] = v;
            }
          }
        } catch {
          // Ignore parse errors on malformed sub-metrics
        }
      }

      client.sqlite
        .prepare(
          `UPDATE baseline_benchmarks
           SET sample_count = ?, metrics = ?
           WHERE id = ?`
        )
        .run(maxSampleCount, JSON.stringify(primaryMetrics), primaryRow.id);

      const deleteStmt = client.sqlite.prepare('DELETE FROM baseline_benchmarks WHERE id = ?');
      for (const sub of supersededRows) {
        deleteStmt.run(sub.id);
        archivedRows++;
      }
    }

    return { consolidatedCohorts: duplicateCohorts.length, archivedRows };
  });

  return tx();
}

export interface InitializeSchemaOptions {
  defaultWorkspaceMaxTotalBytes?: number | undefined;
  defaultWorkspaceMaxConcurrentUploads?: number | undefined;
}

/**
 * Ensures core tables and indexes are initialized in the target SQLite database
 */
export function initializeSchema(
  client: {
    exec: (sql: string) => void;
    sqlite?: Database.Database;
  } | Database.Database,
  options?: InitializeSchemaOptions
): void {
  const sqlite = (client as any)?.sqlite ?? (typeof (client as any)?.transaction === 'function' ? (client as any) : undefined);
  if (!sqlite || typeof sqlite.transaction !== 'function' || typeof (client as any)?.exec !== 'function') {
    throw new Error(
      'Unsupported database driver: Infloura V1 requires a better-sqlite3 Database instance for transactional schema migrations and idempotency enforcement.'
    );
  }

  client.exec(`
    CREATE TABLE IF NOT EXISTS raw_signals (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      source_url TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      metadata TEXT
    );
    CREATE INDEX IF NOT EXISTS raw_signals_captured_at_idx ON raw_signals (captured_at);
    CREATE INDEX IF NOT EXISTS raw_signals_source_type_idx ON raw_signals (source_type);

    CREATE TABLE IF NOT EXISTS trends (
      id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL REFERENCES raw_signals(id),
      status TEXT NOT NULL,
      topic TEXT NOT NULL,
      summary TEXT NOT NULL,
      keywords TEXT NOT NULL,
      keyword_velocity REAL NOT NULL,
      audience_relevance REAL NOT NULL,
      freshness_decay REAL NOT NULL,
      composite_score REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trends_status_idx ON trends (status);
    CREATE INDEX IF NOT EXISTS trends_composite_score_idx ON trends (composite_score);
    CREATE INDEX IF NOT EXISTS trends_created_at_idx ON trends (created_at);

    CREATE TABLE IF NOT EXISTS marketing_opportunities (
      id TEXT PRIMARY KEY,
      trend_id TEXT REFERENCES trends(id),
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      angle TEXT NOT NULL,
      target_audience TEXT NOT NULL,
      content_pillar TEXT NOT NULL,
      relevance REAL NOT NULL,
      instaflow_alignment REAL NOT NULL,
      virality_potential REAL NOT NULL,
      execution_feasibility REAL NOT NULL,
      composite_score REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opportunities_status_idx ON marketing_opportunities (status);
    CREATE INDEX IF NOT EXISTS opportunities_composite_score_idx ON marketing_opportunities (composite_score);
    CREATE INDEX IF NOT EXISTS opportunities_created_at_idx ON marketing_opportunities (created_at);

    CREATE TABLE IF NOT EXISTS content_drafts (
      id TEXT PRIMARY KEY,
      cycle_id TEXT,
      strategy_id TEXT,
      opportunity_id TEXT REFERENCES marketing_opportunities(id),
      platform TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT,
      hook TEXT NOT NULL,
      body TEXT NOT NULL,
      caption TEXT,
      call_to_action TEXT,
      hashtags TEXT NOT NULL,
      visual_suggestions TEXT NOT NULL,
      structured_content TEXT,
      media_asset TEXT,
      media_filename TEXT,
      payload_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS content_drafts_status_idx ON content_drafts (status);
    CREATE INDEX IF NOT EXISTS content_drafts_platform_idx ON content_drafts (platform);
    CREATE INDEX IF NOT EXISTS content_drafts_created_at_idx ON content_drafts (created_at);

    CREATE TABLE IF NOT EXISTS approval_requests (
      id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      reviewer_feedback TEXT,
      approved_by TEXT,
      approved_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS approval_requests_status_idx ON approval_requests (status);
    CREATE INDEX IF NOT EXISTS approval_requests_draft_id_idx ON approval_requests (draft_id);
    CREATE INDEX IF NOT EXISTS approval_requests_created_at_idx ON approval_requests (created_at);

    CREATE TABLE IF NOT EXISTS approval_audit_entries (
      id TEXT PRIMARY KEY,
      approval_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      actor TEXT NOT NULL,
      metadata TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS approval_audit_approval_id_idx ON approval_audit_entries (approval_id);
    CREATE INDEX IF NOT EXISTS approval_audit_created_at_idx ON approval_audit_entries (created_at);

    CREATE TABLE IF NOT EXISTS instaflow_outbox_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      claim_token TEXT,
      claim_epoch INTEGER NOT NULL DEFAULT 0,
      owner_instance_id TEXT NOT NULL DEFAULT '',
      lease_expires_at TEXT,
      quarantined_at TEXT,
      quarantine_reason TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 5,
      last_attempt_at TEXT,
      next_attempt_at TEXT,
      error_log TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outbox_status_next_attempt_idx ON instaflow_outbox_events (status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS outbox_created_at_idx ON instaflow_outbox_events (created_at);

    CREATE TABLE IF NOT EXISTS marketing_cycles (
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
      stream_epoch INTEGER NOT NULL DEFAULT 1,
      metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_cycles_state_idx ON marketing_cycles (state);
    CREATE INDEX IF NOT EXISTS marketing_cycles_current_stage_idx ON marketing_cycles (current_stage);
    CREATE INDEX IF NOT EXISTS marketing_cycles_correlation_id_idx ON marketing_cycles (correlation_id);
    CREATE INDEX IF NOT EXISTS marketing_cycles_created_at_idx ON marketing_cycles (created_at);

    CREATE TABLE IF NOT EXISTS cycle_stages (
      id TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      stage_type TEXT NOT NULL,
      sequence_order INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      idempotency_key TEXT NOT NULL,
      input_references TEXT NOT NULL,
      output_references TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      started_at TEXT,
      completed_at TEXT,
      last_heartbeat_at TEXT,
      error_name TEXT,
      error_message TEXT,
      is_retryable INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS cycle_stages_cycle_id_idx ON cycle_stages (cycle_id);
    CREATE INDEX IF NOT EXISTS cycle_stages_stage_type_idx ON cycle_stages (stage_type);
    CREATE INDEX IF NOT EXISTS cycle_stages_status_idx ON cycle_stages (status);
    CREATE INDEX IF NOT EXISTS cycle_stages_idempotency_key_idx ON cycle_stages (idempotency_key);

    CREATE TABLE IF NOT EXISTS cycle_events (
      id TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      stage_type TEXT,
      event_type TEXT NOT NULL,
      correlation_id TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cycle_events_cycle_id_idx ON cycle_events (cycle_id);
    CREATE INDEX IF NOT EXISTS cycle_events_event_type_idx ON cycle_events (event_type);
    CREATE INDEX IF NOT EXISTS cycle_events_correlation_id_idx ON cycle_events (correlation_id);
    CREATE INDEX IF NOT EXISTS cycle_events_timestamp_idx ON cycle_events (timestamp);

    CREATE TABLE IF NOT EXISTS marketing_cycle_locks (
      lock_key TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      owner_instance_id TEXT NOT NULL DEFAULT '',
      owner_process_epoch INTEGER NOT NULL DEFAULT 1,
      lock_epoch INTEGER NOT NULL DEFAULT 1,
      is_held INTEGER NOT NULL DEFAULT 0,
      acquired_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_cycle_locks_cycle_id_idx ON marketing_cycle_locks (cycle_id);
    CREATE INDEX IF NOT EXISTS marketing_cycle_locks_expires_at_idx ON marketing_cycle_locks (expires_at);

    CREATE TABLE IF NOT EXISTS marketing_schedules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      interval_ms INTEGER,
      cron_expression TEXT,
      scope TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'SCHEDULED_CRON',
      max_stage_attempts INTEGER NOT NULL DEFAULT 3,
      metadata TEXT,
      last_run_at TEXT,
      next_run_at TEXT,
      last_cycle_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_schedules_enabled_next_idx ON marketing_schedules (enabled, next_run_at);
    CREATE INDEX IF NOT EXISTS marketing_schedules_created_at_idx ON marketing_schedules (created_at);

    CREATE TABLE IF NOT EXISTS worker_heartbeats (
      worker_id TEXT PRIMARY KEY,
      worker_type TEXT NOT NULL,
      hostname TEXT NOT NULL,
      pid INTEGER NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      last_heartbeat_at TEXT NOT NULL,
      active_cycle_ids TEXT NOT NULL,
      active_jobs_count INTEGER NOT NULL DEFAULT 0,
      concurrency_limit INTEGER NOT NULL DEFAULT 2,
      metadata TEXT
    );
    CREATE INDEX IF NOT EXISTS worker_heartbeats_type_status_idx ON worker_heartbeats (worker_type, status);
    CREATE INDEX IF NOT EXISTS worker_heartbeats_last_heartbeat_idx ON worker_heartbeats (last_heartbeat_at);

    CREATE TABLE IF NOT EXISTS worker_process_leases (
      role TEXT PRIMARY KEY,
      owner_instance_id TEXT NOT NULL,
      process_id INTEGER NOT NULL,
      hostname TEXT NOT NULL,
      lease_epoch INTEGER NOT NULL DEFAULT 1,
      lease_expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS worker_process_leases_role_exp_idx ON worker_process_leases (role, lease_expires_at);

    CREATE TABLE IF NOT EXISTS marketing_learnings (
      id TEXT PRIMARY KEY,
      learning_category TEXT NOT NULL,
      scope TEXT NOT NULL,
      observation_summary TEXT NOT NULL,
      insight_statement TEXT NOT NULL,
      recommendation_statement TEXT NOT NULL,
      confidence_level TEXT NOT NULL,
      sample_size INTEGER NOT NULL,
      supporting_evaluation_ids TEXT NOT NULL,
      learning_status TEXT NOT NULL DEFAULT 'ACTIVE',
      evidence_grade TEXT,
      superseded_by_learning_id TEXT,
      contradicted_by_learning_id TEXT,
      valid_until TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_learnings_category_idx ON marketing_learnings (learning_category);
    CREATE INDEX IF NOT EXISTS marketing_learnings_status_idx ON marketing_learnings (learning_status);
    CREATE INDEX IF NOT EXISTS marketing_learnings_created_at_idx ON marketing_learnings (created_at);

    CREATE TABLE IF NOT EXISTS measurement_observations (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      action_id TEXT,
      external_reference_id TEXT,
      channel TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      metric_category TEXT NOT NULL,
      metric_value REAL,
      unit TEXT NOT NULL,
      provenance TEXT NOT NULL,
      quality_status TEXT NOT NULL DEFAULT 'VALID',
      quality_reason TEXT,
      raw_payload TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS measurement_obs_idempotency_idx ON measurement_observations (idempotency_key);
    CREATE INDEX IF NOT EXISTS measurement_obs_action_id_idx ON measurement_observations (action_id);
    CREATE INDEX IF NOT EXISTS measurement_obs_channel_metric_idx ON measurement_observations (channel, metric_name);
    CREATE INDEX IF NOT EXISTS measurement_obs_recorded_at_idx ON measurement_observations (recorded_at);

    CREATE TABLE IF NOT EXISTS performance_evaluations (
      id TEXT PRIMARY KEY,
      action_id TEXT NOT NULL,
      content_id TEXT,
      content_version INTEGER,
      strategy_id TEXT,
      opportunity_id TEXT,
      funnel_stage TEXT NOT NULL,
      primary_metric TEXT NOT NULL,
      primary_metric_value REAL,
      baseline_value REAL,
      relative_lift REAL,
      performance_grade TEXT NOT NULL,
      evidence_strength TEXT NOT NULL,
      supporting_observation_ids TEXT NOT NULL,
      evaluated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS perf_eval_action_id_idx ON performance_evaluations (action_id);
    CREATE INDEX IF NOT EXISTS perf_eval_strategy_id_idx ON performance_evaluations (strategy_id);
    CREATE INDEX IF NOT EXISTS perf_eval_grade_idx ON performance_evaluations (performance_grade);

    CREATE TABLE IF NOT EXISTS marketing_experiments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      hypothesis TEXT NOT NULL,
      primary_metric TEXT NOT NULL,
      secondary_metrics TEXT NOT NULL,
      funnel_stage TEXT NOT NULL,
      channel TEXT NOT NULL,
      minimum_sample_size INTEGER NOT NULL DEFAULT 30,
      variants TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      winner_variant_id TEXT,
      outcome_confidence TEXT NOT NULL DEFAULT 'INSUFFICIENT_DATA',
      summary TEXT NOT NULL,
      start_date TEXT,
      end_date TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS experiments_status_idx ON marketing_experiments (status);
    CREATE INDEX IF NOT EXISTS experiments_channel_idx ON marketing_experiments (channel);

    CREATE TABLE IF NOT EXISTS baseline_benchmarks (
      id TEXT PRIMARY KEY,
      baseline_type TEXT NOT NULL,
      channel TEXT NOT NULL,
      cohort_key TEXT NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 0,
      window_days INTEGER NOT NULL DEFAULT 30,
      metrics TEXT NOT NULL,
      calculated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS optimization_proposals (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL,
      target_scope TEXT NOT NULL,
      current_configuration TEXT NOT NULL,
      proposed_configuration TEXT NOT NULL,
      supporting_learning_ids TEXT NOT NULL,
      supporting_evaluation_ids TEXT NOT NULL,
      evidence_summary TEXT NOT NULL,
      rationale TEXT NOT NULL,
      expected_impact TEXT NOT NULL,
      confidence TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      approval_request_id TEXT,
      rollback_configuration TEXT NOT NULL,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opt_prop_target_type_idx ON optimization_proposals (target_type);
    CREATE INDEX IF NOT EXISTS opt_prop_status_idx ON optimization_proposals (status);
    CREATE INDEX IF NOT EXISTS opt_prop_created_at_idx ON optimization_proposals (created_at);

    CREATE TABLE IF NOT EXISTS optimization_policy_versions (
      id TEXT PRIMARY KEY,
      version_number INTEGER NOT NULL,
      target_type TEXT NOT NULL,
      scope TEXT NOT NULL,
      configuration TEXT NOT NULL,
      configuration_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      proposal_id TEXT,
      parent_version_id TEXT,
      activated_by TEXT NOT NULL,
      activated_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opt_policy_target_type_idx ON optimization_policy_versions (target_type);
    CREATE INDEX IF NOT EXISTS opt_policy_status_idx ON optimization_policy_versions (status);
    CREATE INDEX IF NOT EXISTS opt_policy_version_idx ON optimization_policy_versions (version_number);
    CREATE UNIQUE INDEX IF NOT EXISTS opt_policy_target_version_uniq_idx ON optimization_policy_versions (target_type, version_number);

    CREATE TABLE IF NOT EXISTS optimization_audit_logs (
      id TEXT PRIMARY KEY,
      policy_id TEXT,
      proposal_id TEXT,
      action_type TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      details TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opt_audit_policy_id_idx ON optimization_audit_logs (policy_id);
    CREATE INDEX IF NOT EXISTS opt_audit_proposal_id_idx ON optimization_audit_logs (proposal_id);
    CREATE INDEX IF NOT EXISTS opt_audit_timestamp_idx ON optimization_audit_logs (timestamp);

    CREATE TABLE IF NOT EXISTS attribution_records (
      id TEXT PRIMARY KEY,
      action_id TEXT,
      content_id TEXT,
      conversion_event TEXT NOT NULL,
      attribution_type TEXT NOT NULL,
      evidence_strength TEXT NOT NULL,
      attribution_model TEXT NOT NULL,
      supporting_observation_ids TEXT NOT NULL,
      conversion_timestamp TEXT NOT NULL,
      metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS attr_records_action_id_idx ON attribution_records (action_id);
    CREATE INDEX IF NOT EXISTS attr_records_content_id_idx ON attribution_records (content_id);
    CREATE INDEX IF NOT EXISTS attr_records_conversion_timestamp_idx ON attribution_records (conversion_timestamp);

    CREATE TABLE IF NOT EXISTS telemetry_observation_schedules (
      id TEXT PRIMARY KEY,
      cycle_id TEXT REFERENCES marketing_cycles(id) ON DELETE SET NULL,
      action_id TEXT NOT NULL,
      outbox_event_id TEXT NOT NULL REFERENCES instaflow_outbox_events(id) ON DELETE RESTRICT,
      channel TEXT NOT NULL,
      checkpoint_window TEXT NOT NULL,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      due_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SCHEDULED',
      lease_owner TEXT,
      lease_expires_at TEXT,
      lease_generation INTEGER NOT NULL DEFAULT 0,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      last_attempt_at TEXT,
      next_attempt_at TEXT,
      observation_ids TEXT,
      error_log TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS obs_sched_status_due_idx ON telemetry_observation_schedules (status, due_at);
    CREATE INDEX IF NOT EXISTS obs_sched_cycle_action_idx ON telemetry_observation_schedules (cycle_id, action_id);
    CREATE UNIQUE INDEX IF NOT EXISTS obs_sched_action_window_uniq_idx ON telemetry_observation_schedules (action_id, checkpoint_window);
  `);

  const initBaselineIndex = sqlite.transaction(() => {
    const duplicates = sqlite
      .prepare(
        `SELECT channel, cohort_key, COUNT(*) as count, GROUP_CONCAT(id) as ids
         FROM baseline_benchmarks
         GROUP BY channel, cohort_key
         HAVING count > 1`
      )
      .all() as Array<{ channel: string; cohort_key: string; count: number; ids: string }>;

    if (duplicates.length > 0) {
      throw new DuplicateBaselineCohortError(duplicates);
    }

    sqlite.exec(`
      DROP INDEX IF EXISTS baselines_channel_cohort_idx;
      CREATE UNIQUE INDEX IF NOT EXISTS baselines_channel_cohort_uniq_idx ON baseline_benchmarks (channel, cohort_key);
    `);
  });

  initBaselineIndex();

  // Idempotent schema evolution: ensure content_drafts has media_asset and media_filename columns + index
  try {
    const draftCols = sqlite.prepare('PRAGMA table_info(content_drafts)').all() as Array<{ name: string }>;
    if (draftCols.length > 0) {
      if (!draftCols.some((col) => col.name === 'media_asset')) {
        sqlite.exec('ALTER TABLE content_drafts ADD COLUMN media_asset TEXT;');
      }
      if (!draftCols.some((col) => col.name === 'media_filename')) {
        sqlite.exec('ALTER TABLE content_drafts ADD COLUMN media_filename TEXT;');
      }

      // Safe idempotent backfill of media_filename from existing media_asset JSON
      try {
        const rows = sqlite
          .prepare('SELECT id, media_asset FROM content_drafts WHERE media_asset IS NOT NULL AND media_filename IS NULL')
          .all() as Array<{ id: string; media_asset: string }>;
        if (rows.length > 0) {
          const updateStmt = sqlite.prepare('UPDATE content_drafts SET media_filename = ? WHERE id = ?');
          for (const r of rows) {
            let fn: string | null = null;
            try {
              const asset = JSON.parse(r.media_asset);
              if (asset && typeof asset === 'object') {
                if (typeof asset.filePath === 'string' && asset.filePath.trim().length > 0) {
                  const match = asset.filePath.trim().match(/[^\\/]+$/);
                  if (match && match[0] && match[0] !== '.' && match[0] !== '/' && match[0] !== '\\') {
                    fn = match[0];
                  }
                }
                if (!fn && typeof asset.localPreviewUrl === 'string' && asset.localPreviewUrl.trim().length > 0) {
                  const clean = asset.localPreviewUrl.trim().split('?')[0]?.split('#')[0] ?? '';
                  const match = clean.match(/[^\\/]+$/);
                  if (match && match[0] && match[0] !== '.' && match[0] !== '/' && match[0] !== '\\') {
                    fn = match[0];
                  }
                }
              }
            } catch {
              // Malformed JSON safely handled with invalid sentinel
            }
            // If valid filename, record it; if unparseable/malformed, record sentinel so it is never repeatedly scanned
            updateStmt.run(fn || '__INVALID_ASSET__', r.id);
          }
        }
      } catch {
        // Ignore backfill query errors
      }
      sqlite.exec('CREATE INDEX IF NOT EXISTS content_drafts_media_filename_idx ON content_drafts (media_filename);');

      // Idempotent P2 additive columns for multi-format cycle-linked draft persistence
      const additiveDraftColumns: Array<[string, string]> = [
        ['cycle_id', 'TEXT'],
        ['strategy_id', 'TEXT'],
        ['title', 'TEXT'],
        ['caption', 'TEXT'],
        ['structured_content', 'TEXT'],
      ];
      for (const [colName, colType] of additiveDraftColumns) {
        if (!draftCols.some((col) => col.name === colName)) {
          sqlite.exec(`ALTER TABLE content_drafts ADD COLUMN ${colName} ${colType};`);
        }
      }
      sqlite.exec('CREATE INDEX IF NOT EXISTS content_drafts_cycle_idx ON content_drafts (cycle_id);');
      sqlite.exec('CREATE INDEX IF NOT EXISTS content_drafts_strategy_idx ON content_drafts (strategy_id);');
    }
  } catch {
    // Table may not exist or columns already added
  }

  // Step 57.8: Idempotent transactional schema evolution for instaflow_outbox_events
  const outboxTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='instaflow_outbox_events'").get();
  if (outboxTableInfo) {
    const migrateOutbox = sqlite.transaction(() => {
      // Step A: Inspect columns and add idempotency_key inside transaction if missing
      const outboxCols = sqlite.prepare('PRAGMA table_info(instaflow_outbox_events)').all() as Array<{ name: string }>;
      if (!outboxCols.some((col) => col.name === 'idempotency_key')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN idempotency_key TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'max_retries')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 5;');
      }
      sqlite.exec('UPDATE instaflow_outbox_events SET max_retries = 5 WHERE max_retries IS NULL;');

      // Step B: Query ALL EXECUTE_MARKETING_ACTION rows (both non-NULL and NULL keys)
      const execRows = sqlite
        .prepare(
          "SELECT id, idempotency_key, payload FROM instaflow_outbox_events WHERE event_type = 'EXECUTE_MARKETING_ACTION'"
        )
        .all() as Array<{ id: string; idempotency_key: string | null; payload: string }>;

      const invalidRows: InvalidOutboxPayloadDiagnostic[] = [];
      const rowsToBackfill: Array<{ id: string; key: string }> = [];

      for (const row of execRows) {
        // B.1 Validate existing database column if non-NULL (strict canonical format without trimming)
        if (row.idempotency_key !== null) {
          if (typeof row.idempotency_key !== 'string' || !/^[a-f0-9]{64}$/.test(row.idempotency_key)) {
            invalidRows.push({
              id: row.id,
              reason: 'INVALID_IDEMPOTENCY_KEY_FORMAT',
              details: 'Database column idempotency_key is non-canonical (must strictly match /^[a-f0-9]{64}$/ without whitespace padding)',
            });
            continue;
          }
        }

        // B.2 Validate payload JSON
        let parsed: any;
        try {
          parsed = JSON.parse(row.payload);
        } catch {
          invalidRows.push({
            id: row.id,
            reason: 'MALFORMED_JSON',
            details: 'Payload string could not be parsed as JSON',
          });
          continue;
        }

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          invalidRows.push({
            id: row.id,
            reason: 'MISSING_PAYLOAD_OBJECT',
            details: 'Parsed payload is not an object',
          });
          continue;
        }

        const rawPayloadKey = parsed.idempotencyKey;
        if (rawPayloadKey === undefined || rawPayloadKey === null || rawPayloadKey === '') {
          invalidRows.push({
            id: row.id,
            reason: 'MISSING_IDEMPOTENCY_KEY',
            details: 'Property idempotencyKey in payload is missing, null, or empty',
          });
          continue;
        }

        if (typeof rawPayloadKey !== 'string' || !/^[a-f0-9]{64}$/.test(rawPayloadKey)) {
          invalidRows.push({
            id: row.id,
            reason: 'INVALID_IDEMPOTENCY_KEY_FORMAT',
            details: 'Property idempotencyKey in payload is non-canonical (must strictly match /^[a-f0-9]{64}$/ without whitespace padding)',
          });
          continue;
        }

        // B.3 Require exact equality between column and payload if column was already populated
        if (row.idempotency_key !== null) {
          if (row.idempotency_key !== rawPayloadKey) {
            invalidRows.push({
              id: row.id,
              reason: 'IDEMPOTENCY_KEY_MISMATCH',
              details: 'Database column idempotency_key does not exactly match payload.idempotencyKey',
            });
          }
        } else {
          rowsToBackfill.push({ id: row.id, key: rawPayloadKey });
        }
      }

      // Fail-Closed: If any legacy execution payload or key is invalid, fail closed immediately
      if (invalidRows.length > 0) {
        throw new InvalidLegacyOutboxExecutionPayloadError(invalidRows);
      }

      // Step C: Apply validated backfills for previously unpopulated rows
      if (rowsToBackfill.length > 0) {
        const updateStmt = sqlite.prepare('UPDATE instaflow_outbox_events SET idempotency_key = ? WHERE id = ?');
        for (const item of rowsToBackfill) {
          updateStmt.run(item.key, item.id);
        }
      }

      // Step D: Pre-index duplicate check across all populated non-NULL keys for EXECUTE_MARKETING_ACTION
      const duplicates = sqlite
        .prepare(
          `SELECT idempotency_key, COUNT(*) as count, GROUP_CONCAT(id) as ids
           FROM instaflow_outbox_events
           WHERE event_type = 'EXECUTE_MARKETING_ACTION' AND idempotency_key IS NOT NULL
           GROUP BY idempotency_key
           HAVING count > 1`
        )
        .all() as Array<{ idempotency_key: string; count: number; ids: string }>;

      if (duplicates.length > 0) {
        throw new DuplicateOutboxIdempotencyKeyError(duplicates);
      }

      // Step E: Create execution-scoped partial unique index atomically within the transaction
      sqlite.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS outbox_idempotency_key_uniq_idx 
        ON instaflow_outbox_events (idempotency_key) 
        WHERE event_type = 'EXECUTE_MARKETING_ACTION' AND idempotency_key IS NOT NULL;
      `);
    });

    migrateOutbox();
  }

  // Step 59 & 60: Dual OAuth Vault Coexistence Migration & M18B Namespaced Tables (versions 59..60)
  migrateLegacyM18bOAuthVault(sqlite);
  const bumpOAuthVersions = sqlite.transaction(() => {
    const v59Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v59Row || v59Row.user_version < 60) {
      sqlite.exec('PRAGMA user_version = 60;');
    }
  });
  bumpOAuthVersions.immediate();

  // Step 61: AI Video Editing V1 Milestone 1 (Workspace Memberships, Draft Ownership, Video Projects/Jobs/Events)
  const UTC_GLOB = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z';
  const migrateVideoEditingV1 = sqlite.transaction(() => {
    const now = new Date().toISOString();

    // 1. Durable Workspace Memberships
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS workspace_memberships (
        workspace_id TEXT NOT NULL,
        principal_subject TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('OWNER', 'ADMIN', 'OPERATOR', 'VIEWER')),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        PRIMARY KEY (workspace_id, principal_subject)
      );
      CREATE INDEX IF NOT EXISTS workspace_memberships_subject_idx
        ON workspace_memberships(principal_subject, is_active);
    `);

    // 2. Idempotent Bootstrap for Fixed API-Key Principals ('default' workspace only)
    const bootstrapStmt = sqlite.prepare(`
      INSERT OR IGNORE INTO workspace_memberships (
        workspace_id, principal_subject, role, is_active, created_at, updated_at
      ) VALUES
        ('default', 'admin_operator', 'ADMIN', 1, @now, @now),
        ('default', 'human_operator', 'OPERATOR', 1, @now, @now),
        ('default', 'readonly_viewer', 'VIEWER', 1, @now, @now);
    `);
    bootstrapStmt.run({ now });

    // 3. Content Drafts Workspace Ownership (backward-compatible nullable column)
    const contentDraftCols = sqlite.prepare('PRAGMA table_info(content_drafts)').all() as Array<{ name: string }>;
    if (contentDraftCols.length > 0 && !contentDraftCols.some((col) => col.name === 'workspace_id')) {
      sqlite.exec('ALTER TABLE content_drafts ADD COLUMN workspace_id TEXT;');
    }
    sqlite.exec('CREATE INDEX IF NOT EXISTS content_drafts_workspace_idx ON content_drafts(workspace_id);');

    // 4. Video Projects
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        content_draft_id TEXT REFERENCES content_drafts(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'READY', 'ARCHIVED')),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_by TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (id, workspace_id)
      );
      CREATE INDEX IF NOT EXISTS video_projects_ws_status_idx ON video_projects(workspace_id, status);
      CREATE INDEX IF NOT EXISTS video_projects_draft_idx ON video_projects(content_draft_id);
    `);

    // 5. Video Editing Jobs (composite FK + retry-counter & lease-epoch CHECK invariants)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_editing_jobs (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'QUEUED'
          CHECK (status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'FAILED', 'CANCELLED')),
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
        total_attempts INTEGER NOT NULL DEFAULT 0,
        retry_generation INTEGER NOT NULL DEFAULT 0 CHECK (retry_generation >= 0),
        lease_owner TEXT,
        lease_expires_at TEXT CHECK (lease_expires_at IS NULL OR lease_expires_at GLOB '${UTC_GLOB}'),
        lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        available_at TEXT NOT NULL CHECK (available_at GLOB '${UTC_GLOB}'),
        started_at TEXT CHECK (started_at IS NULL OR started_at GLOB '${UTC_GLOB}'),
        completed_at TEXT CHECK (completed_at IS NULL OR completed_at GLOB '${UTC_GLOB}'),
        last_error_code TEXT,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        CHECK (attempt_count <= max_attempts),
        CHECK (total_attempts >= attempt_count),
        UNIQUE (video_project_id, idempotency_key),
        UNIQUE (id, workspace_id),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS video_jobs_status_available_idx ON video_editing_jobs(status, available_at);
      CREATE INDEX IF NOT EXISTS video_jobs_status_lease_idx ON video_editing_jobs(status, lease_expires_at);
      CREATE INDEX IF NOT EXISTS video_jobs_ws_created_idx ON video_editing_jobs(workspace_id, created_at);
    `);

    // 6. Video Editing Job Audit Events
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_editing_job_events (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor_subject TEXT NOT NULL,
        retry_generation INTEGER NOT NULL CHECK (retry_generation >= 0),
        previous_status TEXT NOT NULL CHECK (previous_status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'FAILED', 'CANCELLED')),
        new_status TEXT NOT NULL CHECK (new_status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'FAILED', 'CANCELLED')),
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        FOREIGN KEY (job_id, workspace_id)
          REFERENCES video_editing_jobs(id, workspace_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS video_job_events_job_idx ON video_editing_job_events(job_id, created_at);
    `);

    // 7. Database-Level Ownership & Immutability Triggers
    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_video_projects_draft_ownership_insert
      BEFORE INSERT ON video_projects
      WHEN NEW.content_draft_id IS NOT NULL
      BEGIN
        SELECT CASE
          WHEN NOT EXISTS (
            SELECT 1 FROM content_drafts
            WHERE id = NEW.content_draft_id
              AND workspace_id IS NOT NULL
              AND workspace_id = NEW.workspace_id
          )
          THEN RAISE(ABORT, 'INVALID_DRAFT_WORKSPACE_OWNERSHIP')
        END;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_projects_draft_ownership_update
      BEFORE UPDATE OF content_draft_id, workspace_id ON video_projects
      WHEN NEW.content_draft_id IS NOT NULL
      BEGIN
        SELECT CASE
          WHEN NOT EXISTS (
            SELECT 1 FROM content_drafts
            WHERE id = NEW.content_draft_id
              AND workspace_id IS NOT NULL
              AND workspace_id = NEW.workspace_id
          )
          THEN RAISE(ABORT, 'INVALID_DRAFT_WORKSPACE_OWNERSHIP')
        END;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_projects_immutable_workspace
      BEFORE UPDATE OF workspace_id ON video_projects
      WHEN NEW.workspace_id != OLD.workspace_id
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_PROJECT_WORKSPACE_ID_IS_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_content_drafts_prevent_orphaned_project_link
      BEFORE UPDATE OF workspace_id ON content_drafts
      WHEN EXISTS (
        SELECT 1 FROM video_projects
        WHERE content_draft_id = OLD.id
          AND (NEW.workspace_id IS NULL OR NEW.workspace_id != workspace_id)
      )
      BEGIN
        SELECT RAISE(ABORT, 'CANNOT_CHANGE_DRAFT_WORKSPACE_WHILE_LINKED_TO_VIDEO_PROJECT');
      END;
    `);

    // 8. Version tracking via PRAGMA user_version = 61
    const v61Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v61Row || v61Row.user_version < 61) {
      sqlite.exec('PRAGMA user_version = 61;');
    }
  });

  migrateVideoEditingV1.immediate();

  // Step 62: AI Video Editing V1 M4.1 (Workspace Quotas, Media Assets, Project-Asset Links, Append-Only Asset Events)
  const rawMaxBytes = options?.defaultWorkspaceMaxTotalBytes ?? 262_144_000;
  const defaultMaxTotalBytes =
    Number.isInteger(rawMaxBytes) && rawMaxBytes > 0 ? rawMaxBytes : 262_144_000;
  const rawMaxConcurrent = options?.defaultWorkspaceMaxConcurrentUploads ?? 2;
  const defaultMaxConcurrentUploads =
    Number.isInteger(rawMaxConcurrent) && rawMaxConcurrent > 0 ? rawMaxConcurrent : 2;

  const migrateMediaAssetsM41 = sqlite.transaction(() => {
    const now = new Date().toISOString();

    // 1. Workspace Storage Quotas (finite limits + aggregate-checked accounting)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS workspace_storage_quotas (
        workspace_id TEXT PRIMARY KEY,
        max_total_bytes INTEGER NOT NULL CHECK (max_total_bytes > 0),
        used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
        reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
        max_concurrent_uploads INTEGER NOT NULL DEFAULT 2 CHECK (max_concurrent_uploads >= 1),
        active_uploads INTEGER NOT NULL DEFAULT 0 CHECK (active_uploads >= 0),
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        CHECK (used_bytes + reserved_bytes <= max_total_bytes),
        CHECK (active_uploads <= max_concurrent_uploads)
      );
    `);

    // 2. Idempotent Backfill for Existing Workspaces (including 'default')
    const tableExistsStmt = sqlite.prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?;`
    );
    const workspaceSources: string[] = [`SELECT 'default' AS workspace_id`];
    if (tableExistsStmt.get('workspace_memberships')) {
      workspaceSources.push(`SELECT workspace_id FROM workspace_memberships`);
    }
    if (tableExistsStmt.get('video_projects')) {
      workspaceSources.push(`SELECT workspace_id FROM video_projects`);
    }
    if (tableExistsStmt.get('oauth_credentials')) {
      workspaceSources.push(`SELECT workspace_id FROM oauth_credentials`);
    }
    if (tableExistsStmt.get('social_accounts')) {
      workspaceSources.push(`SELECT workspace_id FROM social_accounts`);
    }
    if (tableExistsStmt.get('oauth_states')) {
      workspaceSources.push(`SELECT workspace_id FROM oauth_states`);
    }
    if (tableExistsStmt.get('oauth_vault_credentials')) {
      workspaceSources.push(`SELECT workspace_id FROM oauth_vault_credentials`);
    }
    if (tableExistsStmt.get('oauth_vault_flow_sessions')) {
      workspaceSources.push(`SELECT workspace_id FROM oauth_vault_flow_sessions`);
    }
    if (tableExistsStmt.get('oauth_vault_revocation_jobs')) {
      workspaceSources.push(`SELECT workspace_id FROM oauth_vault_revocation_jobs`);
    }
    if (tableExistsStmt.get('content_drafts')) {
      workspaceSources.push(
        `SELECT workspace_id FROM content_drafts WHERE workspace_id IS NOT NULL`
      );
    }

    const backfillSql = `
      INSERT OR IGNORE INTO workspace_storage_quotas (
        workspace_id, max_total_bytes, used_bytes, reserved_bytes,
        max_concurrent_uploads, active_uploads, created_at, updated_at
      )
      SELECT DISTINCT src.workspace_id, @maxTotalBytes, 0, 0, @maxConcurrentUploads, 0, @now, @now
      FROM (${workspaceSources.join(' UNION ')}) src
      WHERE src.workspace_id IS NOT NULL AND TRIM(src.workspace_id) != '';
    `;
    sqlite.prepare(backfillSql).run({
      maxTotalBytes: defaultMaxTotalBytes,
      maxConcurrentUploads: defaultMaxConcurrentUploads,
      now,
    });

    // 3. Durable Media Assets (upload fencing, storage-state pairing, quota accounting & tombstones)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS media_assets (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'UPLOAD_INITIATED'
          CHECK (status IN (
            'UPLOAD_INITIATED',
            'UPLOAD_IN_PROGRESS',
            'UPLOAD_COMPLETED',
            'VALIDATION_PENDING',
            'VALIDATING',
            'VALIDATED',
            'REJECTED',
            'EXPIRED',
            'DELETION_REQUESTED',
            'DELETED'
          )),
        storage_state TEXT NOT NULL DEFAULT 'NONE'
          CHECK (storage_state IN ('NONE', 'STAGING', 'COMMITTED', 'DELETION_PENDING', 'DELETED')),
        media_kind TEXT NOT NULL CHECK (media_kind IN ('VIDEO', 'AUDIO', 'IMAGE')),
        original_filename TEXT NOT NULL,
        declared_mime_type TEXT NOT NULL,
        detected_mime_type TEXT,
        staging_key TEXT,
        storage_key TEXT,
        sha256_hex TEXT,
        expected_size_bytes INTEGER NOT NULL CHECK (expected_size_bytes > 0),
        actual_size_bytes INTEGER CHECK (actual_size_bytes IS NULL OR actual_size_bytes > 0),
        quota_reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK (quota_reserved_bytes >= 0),
        quota_used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (quota_used_bytes >= 0),
        upload_slot_held INTEGER NOT NULL DEFAULT 0 CHECK (upload_slot_held IN (0, 1)),
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        writer_instance_id TEXT,
        upload_attempt_token TEXT,
        upload_version INTEGER NOT NULL DEFAULT 1 CHECK (upload_version >= 1),
        active_writer_version INTEGER CHECK (active_writer_version IS NULL OR active_writer_version >= 1),
        upload_expires_at TEXT NOT NULL CHECK (upload_expires_at GLOB '${UTC_GLOB}'),
        validation_epoch INTEGER NOT NULL DEFAULT 0 CHECK (validation_epoch >= 0),
        validation_attempts INTEGER NOT NULL DEFAULT 0 CHECK (validation_attempts >= 0),
        validation_lease_expires_at TEXT CHECK (validation_lease_expires_at IS NULL OR validation_lease_expires_at GLOB '${UTC_GLOB}'),
        metadata_json TEXT,
        rejection_reason TEXT,
        object_deleted_at TEXT CHECK (object_deleted_at IS NULL OR object_deleted_at GLOB '${UTC_GLOB}'),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (workspace_id, idempotency_key),
        UNIQUE (id, workspace_id),
        FOREIGN KEY (workspace_id) REFERENCES workspace_storage_quotas(workspace_id) ON DELETE RESTRICT,
        CHECK (
          (status = 'UPLOAD_INITIATED'   AND storage_state = 'NONE'             AND quota_reserved_bytes > 0 AND quota_used_bytes = 0 AND upload_slot_held = 0) OR
          (status = 'UPLOAD_IN_PROGRESS' AND storage_state = 'STAGING'          AND quota_reserved_bytes > 0 AND quota_used_bytes = 0 AND upload_slot_held = 1) OR
          (status = 'UPLOAD_COMPLETED'   AND storage_state = 'COMMITTED'        AND quota_reserved_bytes = 0 AND quota_used_bytes > 0 AND upload_slot_held = 0) OR
          (status = 'VALIDATION_PENDING' AND storage_state = 'COMMITTED'        AND quota_reserved_bytes = 0 AND quota_used_bytes > 0 AND upload_slot_held = 0) OR
          (status = 'VALIDATING'         AND storage_state = 'COMMITTED'        AND quota_reserved_bytes = 0 AND quota_used_bytes > 0 AND upload_slot_held = 0) OR
          (status = 'VALIDATED'          AND storage_state = 'COMMITTED'        AND quota_reserved_bytes = 0 AND quota_used_bytes > 0 AND upload_slot_held = 0) OR
          (status = 'REJECTED'           AND storage_state = 'DELETION_PENDING' AND quota_reserved_bytes = 0 AND quota_used_bytes > 0 AND upload_slot_held = 0) OR
          (status = 'REJECTED'           AND storage_state = 'DELETED'          AND quota_reserved_bytes = 0 AND quota_used_bytes = 0 AND upload_slot_held = 0) OR
          (status = 'EXPIRED'            AND storage_state = 'DELETION_PENDING' AND quota_reserved_bytes > 0 AND quota_used_bytes = 0 AND upload_slot_held = 0) OR
          (status = 'EXPIRED'            AND storage_state = 'DELETED'          AND quota_reserved_bytes = 0 AND quota_used_bytes = 0 AND upload_slot_held = 0) OR
          (status = 'DELETION_REQUESTED' AND storage_state = 'DELETION_PENDING' AND upload_slot_held = 0 AND ((quota_used_bytes > 0 AND quota_reserved_bytes = 0) OR (quota_reserved_bytes > 0 AND quota_used_bytes = 0))) OR
          (status = 'DELETED'            AND storage_state = 'DELETED'          AND quota_reserved_bytes = 0 AND quota_used_bytes = 0 AND upload_slot_held = 0)
        )
      );
      CREATE INDEX IF NOT EXISTS media_assets_ws_status_idx ON media_assets(workspace_id, status);
      CREATE INDEX IF NOT EXISTS media_assets_expiry_idx ON media_assets(status, upload_expires_at);
      CREATE INDEX IF NOT EXISTS media_assets_storage_purge_idx ON media_assets(storage_state, status);
      CREATE INDEX IF NOT EXISTS media_assets_validation_lease_idx ON media_assets(status, validation_lease_expires_at);
    `);

    // 4. Project-to-Asset Links (composite workspace FKs)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_project_assets (
        video_project_id TEXT NOT NULL,
        asset_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'SOURCE'
          CHECK (role IN ('SOURCE', 'AUDIO_TRACK', 'OVERLAY_IMAGE', 'SUBTITLE_TRACK')),
        sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        PRIMARY KEY (video_project_id, asset_id),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE CASCADE,
        FOREIGN KEY (asset_id, workspace_id)
          REFERENCES media_assets(id, workspace_id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS video_project_assets_ws_proj_idx
        ON video_project_assets(workspace_id, video_project_id, sort_order);
      CREATE INDEX IF NOT EXISTS video_project_assets_ws_asset_idx
        ON video_project_assets(workspace_id, asset_id);
    `);

    // 5. Append-Only Media Asset Audit Events (ON DELETE RESTRICT + immutability triggers)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS media_asset_events (
        id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor_subject TEXT NOT NULL,
        upload_version INTEGER NOT NULL CHECK (upload_version >= 1),
        previous_status TEXT CHECK (previous_status IS NULL OR previous_status IN (
          'UPLOAD_INITIATED',
          'UPLOAD_IN_PROGRESS',
          'UPLOAD_COMPLETED',
          'VALIDATION_PENDING',
          'VALIDATING',
          'VALIDATED',
          'REJECTED',
          'EXPIRED',
          'DELETION_REQUESTED',
          'DELETED'
        )),
        new_status TEXT NOT NULL CHECK (new_status IN (
          'UPLOAD_INITIATED',
          'UPLOAD_IN_PROGRESS',
          'UPLOAD_COMPLETED',
          'VALIDATION_PENDING',
          'VALIDATING',
          'VALIDATED',
          'REJECTED',
          'EXPIRED',
          'DELETION_REQUESTED',
          'DELETED'
        )),
        previous_storage_state TEXT CHECK (previous_storage_state IS NULL OR previous_storage_state IN (
          'NONE', 'STAGING', 'COMMITTED', 'DELETION_PENDING', 'DELETED'
        )),
        new_storage_state TEXT NOT NULL CHECK (new_storage_state IN (
          'NONE', 'STAGING', 'COMMITTED', 'DELETION_PENDING', 'DELETED'
        )),
        details_json TEXT,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        FOREIGN KEY (asset_id, workspace_id)
          REFERENCES media_assets(id, workspace_id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS media_asset_events_ws_asset_idx
        ON media_asset_events(workspace_id, asset_id, created_at);
    `);

    // 6. Database-Level Immutability, Tombstone, Quota-Parity & Link Triggers
    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_workspace_storage_quotas_init_zero
      BEFORE INSERT ON workspace_storage_quotas
      WHEN NEW.used_bytes != 0 OR NEW.reserved_bytes != 0 OR NEW.active_uploads != 0
      BEGIN
        SELECT RAISE(ABORT, 'WORKSPACE_QUOTA_INITIAL_COUNTERS_MUST_BE_ZERO');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_workspace_storage_quotas_parity_guard
      BEFORE UPDATE OF reserved_bytes, used_bytes, active_uploads ON workspace_storage_quotas
      WHEN NEW.reserved_bytes != (
          SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id
        )
        OR NEW.used_bytes != (
          SELECT COALESCE(SUM(quota_used_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id
        )
        OR NEW.active_uploads != (
          SELECT COALESCE(SUM(upload_slot_held), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id
        )
      BEGIN
        SELECT RAISE(ABORT, 'WORKSPACE_QUOTA_AGGREGATE_PARITY_VIOLATION');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_media_assets_immutable_workspace
      BEFORE UPDATE OF workspace_id ON media_assets
      WHEN NEW.workspace_id != OLD.workspace_id
      BEGIN
        SELECT RAISE(ABORT, 'MEDIA_ASSET_WORKSPACE_ID_IS_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_media_assets_prevent_hard_delete
      BEFORE DELETE ON media_assets
      BEGIN
        SELECT RAISE(ABORT, 'MEDIA_ASSETS_CANNOT_BE_HARD_DELETED');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_media_assets_deleted_terminal
      BEFORE UPDATE ON media_assets
      WHEN OLD.status = 'DELETED'
        AND (
          NEW.status != 'DELETED'
          OR NEW.storage_state != 'DELETED'
          OR NEW.quota_reserved_bytes != 0
          OR NEW.quota_used_bytes != 0
          OR NEW.upload_slot_held != 0
        )
      BEGIN
        SELECT RAISE(ABORT, 'DELETED_MEDIA_ASSET_IS_TERMINAL');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_media_asset_events_immutable_update
      BEFORE UPDATE ON media_asset_events
      BEGIN
        SELECT RAISE(ABORT, 'MEDIA_ASSET_EVENTS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_media_asset_events_immutable_delete
      BEFORE DELETE ON media_asset_events
      BEGIN
        SELECT RAISE(ABORT, 'MEDIA_ASSET_EVENTS_CANNOT_BE_DELETED');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_project_assets_link_guard_insert
      BEFORE INSERT ON video_project_assets
      BEGIN
        SELECT CASE
          WHEN NOT EXISTS (
            SELECT 1 FROM video_projects vp
            WHERE vp.id = NEW.video_project_id
              AND vp.workspace_id = NEW.workspace_id
              AND vp.status != 'ARCHIVED'
          )
          THEN RAISE(ABORT, 'INVALID_OR_ARCHIVED_VIDEO_PROJECT_FOR_ASSET_LINK')
          WHEN NOT EXISTS (
            SELECT 1 FROM media_assets ma
            WHERE ma.id = NEW.asset_id
              AND ma.workspace_id = NEW.workspace_id
              AND ma.status = 'VALIDATED'
              AND ma.storage_state = 'COMMITTED'
          )
          THEN RAISE(ABORT, 'MEDIA_ASSET_MUST_BE_VALIDATED_TO_LINK')
        END;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_project_assets_link_guard_update
      BEFORE UPDATE OF video_project_id, asset_id, workspace_id ON video_project_assets
      BEGIN
        SELECT CASE
          WHEN NOT EXISTS (
            SELECT 1 FROM video_projects vp
            WHERE vp.id = NEW.video_project_id
              AND vp.workspace_id = NEW.workspace_id
              AND vp.status != 'ARCHIVED'
          )
          THEN RAISE(ABORT, 'INVALID_OR_ARCHIVED_VIDEO_PROJECT_FOR_ASSET_LINK')
          WHEN NOT EXISTS (
            SELECT 1 FROM media_assets ma
            WHERE ma.id = NEW.asset_id
              AND ma.workspace_id = NEW.workspace_id
              AND ma.status = 'VALIDATED'
              AND ma.storage_state = 'COMMITTED'
          )
          THEN RAISE(ABORT, 'MEDIA_ASSET_MUST_BE_VALIDATED_TO_LINK')
        END;
      END;
    `);

    // 7. Version tracking via PRAGMA user_version = 62
    const v62Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v62Row || v62Row.user_version < 62) {
      sqlite.exec('PRAGMA user_version = 62;');
    }
  });

  migrateMediaAssetsM41.immediate();

  // Step 63: AI Video Editing V1 M4.2 (Asset-Level Quota Sync Triggers preventing direct-SQL drift)
  const migrateMediaAssetsQuotaParityM42 = sqlite.transaction(() => {
    const now = new Date().toISOString();

    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_media_assets_sync_quota_after_insert
      AFTER INSERT ON media_assets
      BEGIN
        UPDATE workspace_storage_quotas
        SET reserved_bytes = (
              SELECT COALESCE(SUM(quota_reserved_bytes), 0)
              FROM media_assets
              WHERE workspace_id = NEW.workspace_id
            ),
            used_bytes = (
              SELECT COALESCE(SUM(quota_used_bytes), 0)
              FROM media_assets
              WHERE workspace_id = NEW.workspace_id
            ),
            active_uploads = (
              SELECT COALESCE(SUM(upload_slot_held), 0)
              FROM media_assets
              WHERE workspace_id = NEW.workspace_id
            ),
            updated_at = NEW.updated_at
        WHERE workspace_id = NEW.workspace_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_media_assets_sync_quota_after_update
      AFTER UPDATE OF quota_reserved_bytes, quota_used_bytes, upload_slot_held, workspace_id ON media_assets
      BEGIN
        UPDATE workspace_storage_quotas
        SET reserved_bytes = (
              SELECT COALESCE(SUM(quota_reserved_bytes), 0)
              FROM media_assets
              WHERE workspace_id = NEW.workspace_id
            ),
            used_bytes = (
              SELECT COALESCE(SUM(quota_used_bytes), 0)
              FROM media_assets
              WHERE workspace_id = NEW.workspace_id
            ),
            active_uploads = (
              SELECT COALESCE(SUM(upload_slot_held), 0)
              FROM media_assets
              WHERE workspace_id = NEW.workspace_id
            ),
            updated_at = NEW.updated_at
        WHERE workspace_id = NEW.workspace_id;
      END;
    `);

    // Non-destructive reconciliation for any pre-existing v62 workspace quota drift
    sqlite
      .prepare(
        `UPDATE workspace_storage_quotas
         SET reserved_bytes = (
               SELECT COALESCE(SUM(quota_reserved_bytes), 0)
               FROM media_assets ma
               WHERE ma.workspace_id = workspace_storage_quotas.workspace_id
             ),
             used_bytes = (
               SELECT COALESCE(SUM(quota_used_bytes), 0)
               FROM media_assets ma
               WHERE ma.workspace_id = workspace_storage_quotas.workspace_id
             ),
             active_uploads = (
               SELECT COALESCE(SUM(upload_slot_held), 0)
               FROM media_assets ma
               WHERE ma.workspace_id = workspace_storage_quotas.workspace_id
             ),
             updated_at = @now
         WHERE reserved_bytes != (
                 SELECT COALESCE(SUM(quota_reserved_bytes), 0)
                 FROM media_assets ma
                 WHERE ma.workspace_id = workspace_storage_quotas.workspace_id
               )
            OR used_bytes != (
                 SELECT COALESCE(SUM(quota_used_bytes), 0)
                 FROM media_assets ma
                 WHERE ma.workspace_id = workspace_storage_quotas.workspace_id
               )
            OR active_uploads != (
                 SELECT COALESCE(SUM(upload_slot_held), 0)
                 FROM media_assets ma
                 WHERE ma.workspace_id = workspace_storage_quotas.workspace_id
               );`
      )
      .run({ now });

    const v63Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v63Row || v63Row.user_version < 63) {
      sqlite.exec('PRAGMA user_version = 63;');
    }
  });

  migrateMediaAssetsQuotaParityM42.immediate();

  // Step 64: AI Video Editing V1 M5.1 (EDL Revisions, Render Outputs & Combined Quota Parity)
  const migrateVideoEdlAndRenderOutputsM51 = sqlite.transaction(() => {
    const now = new Date().toISOString();

    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_project_edls (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        is_current INTEGER NOT NULL CHECK (is_current IN (0, 1)),
        edl_json TEXT NOT NULL,
        edl_hash TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        UNIQUE (video_project_id, revision),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS video_project_edls_one_current_idx
        ON video_project_edls(video_project_id)
        WHERE is_current = 1;

      CREATE INDEX IF NOT EXISTS video_project_edls_ws_proj_idx
        ON video_project_edls(workspace_id, video_project_id, revision DESC);

      CREATE TRIGGER IF NOT EXISTS trg_video_project_edls_immutable_content
      BEFORE UPDATE OF id, video_project_id, workspace_id, revision, edl_json, edl_hash, created_by, created_at
      ON video_project_edls
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_PROJECT_EDL_REVISIONS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_project_edls_prevent_delete
      BEFORE DELETE ON video_project_edls
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_PROJECT_EDL_REVISIONS_CANNOT_BE_DELETED');
      END;

      CREATE TABLE IF NOT EXISTS video_render_outputs (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        video_editing_job_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        edl_revision INTEGER NOT NULL CHECK (edl_revision >= 1),
        compiler_version TEXT NOT NULL,
        compiler_plan_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('STAGING', 'COMMITTED', 'DELETION_PENDING', 'DELETED', 'FAILED')),
        storage_key TEXT,
        staging_key TEXT,
        lease_epoch INTEGER NOT NULL CHECK (lease_epoch >= 0),
        attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
        quota_reserved_bytes INTEGER NOT NULL CHECK (quota_reserved_bytes >= 0),
        quota_used_bytes INTEGER NOT NULL CHECK (quota_used_bytes >= 0),
        file_size_bytes INTEGER CHECK (file_size_bytes IS NULL OR file_size_bytes > 0),
        sha256_hex TEXT,
        duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms > 0),
        width INTEGER CHECK (width IS NULL OR width > 0),
        height INTEGER CHECK (height IS NULL OR height > 0),
        fps REAL CHECK (fps IS NULL OR fps > 0),
        video_codec TEXT,
        audio_codec TEXT,
        object_deleted_at TEXT CHECK (object_deleted_at IS NULL OR object_deleted_at GLOB '${UTC_GLOB}'),
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (video_editing_job_id, lease_epoch, attempt_number),
        FOREIGN KEY (workspace_id)
          REFERENCES workspace_storage_quotas(workspace_id) ON DELETE RESTRICT,
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT,
        FOREIGN KEY (video_editing_job_id, workspace_id)
          REFERENCES video_editing_jobs(id, workspace_id) ON DELETE RESTRICT,
        CHECK (
          (status = 'STAGING' AND quota_reserved_bytes > 0 AND quota_used_bytes = 0)
          OR (status = 'COMMITTED' AND quota_reserved_bytes = 0 AND quota_used_bytes > 0)
          OR (status = 'DELETION_PENDING' AND ((quota_reserved_bytes > 0 AND quota_used_bytes = 0) OR (quota_used_bytes > 0 AND quota_reserved_bytes = 0)))
          OR (status IN ('DELETED', 'FAILED') AND quota_reserved_bytes = 0 AND quota_used_bytes = 0)
        )
      );

      CREATE INDEX IF NOT EXISTS video_render_outputs_ws_proj_idx
        ON video_render_outputs(workspace_id, video_project_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS video_render_outputs_job_idx
        ON video_render_outputs(video_editing_job_id, workspace_id);

      CREATE INDEX IF NOT EXISTS video_render_outputs_purge_idx
        ON video_render_outputs(status, updated_at);

      CREATE TRIGGER IF NOT EXISTS trg_video_render_outputs_prevent_hard_delete
      BEFORE DELETE ON video_render_outputs
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_RENDER_OUTPUTS_CANNOT_BE_HARD_DELETED');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_render_outputs_deleted_terminal
      BEFORE UPDATE ON video_render_outputs
      WHEN OLD.status = 'DELETED'
        AND (
          NEW.status != 'DELETED'
          OR NEW.quota_reserved_bytes != 0
          OR NEW.quota_used_bytes != 0
        )
      BEGIN
        SELECT RAISE(ABORT, 'DELETED_VIDEO_RENDER_OUTPUT_IS_TERMINAL');
      END;

      -- Update quota parity guard and sync triggers to combine media_assets + video_render_outputs
      DROP TRIGGER IF EXISTS trg_workspace_storage_quotas_parity_guard;
      CREATE TRIGGER trg_workspace_storage_quotas_parity_guard
      BEFORE UPDATE OF reserved_bytes, used_bytes, active_uploads ON workspace_storage_quotas
      WHEN NEW.reserved_bytes != (
          (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
          + (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
        )
        OR NEW.used_bytes != (
          (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
          + (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
        )
        OR NEW.active_uploads != (
          SELECT COALESCE(SUM(upload_slot_held), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id
        )
      BEGIN
        SELECT RAISE(ABORT, 'WORKSPACE_QUOTA_AGGREGATE_PARITY_VIOLATION');
      END;

      DROP TRIGGER IF EXISTS trg_media_assets_sync_quota_after_insert;
      CREATE TRIGGER trg_media_assets_sync_quota_after_insert
      AFTER INSERT ON media_assets
      BEGIN
        UPDATE workspace_storage_quotas
        SET reserved_bytes = (
              (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            used_bytes = (
              (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            active_uploads = (
              SELECT COALESCE(SUM(upload_slot_held), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id
            ),
            updated_at = NEW.updated_at
        WHERE workspace_id = NEW.workspace_id;
      END;

      DROP TRIGGER IF EXISTS trg_media_assets_sync_quota_after_update;
      CREATE TRIGGER trg_media_assets_sync_quota_after_update
      AFTER UPDATE OF quota_reserved_bytes, quota_used_bytes, upload_slot_held, workspace_id ON media_assets
      BEGIN
        UPDATE workspace_storage_quotas
        SET reserved_bytes = (
              (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            used_bytes = (
              (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            active_uploads = (
              SELECT COALESCE(SUM(upload_slot_held), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id
            ),
            updated_at = NEW.updated_at
        WHERE workspace_id = NEW.workspace_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_render_outputs_sync_quota_after_insert
      AFTER INSERT ON video_render_outputs
      BEGIN
        UPDATE workspace_storage_quotas
        SET reserved_bytes = (
              (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            used_bytes = (
              (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            updated_at = NEW.updated_at
        WHERE workspace_id = NEW.workspace_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_render_outputs_sync_quota_after_update
      AFTER UPDATE OF quota_reserved_bytes, quota_used_bytes, workspace_id ON video_render_outputs
      BEGIN
        UPDATE workspace_storage_quotas
        SET reserved_bytes = (
              (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_reserved_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            used_bytes = (
              (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM media_assets WHERE workspace_id = NEW.workspace_id)
              + (SELECT COALESCE(SUM(quota_used_bytes), 0) FROM video_render_outputs WHERE workspace_id = NEW.workspace_id)
            ),
            updated_at = NEW.updated_at
        WHERE workspace_id = NEW.workspace_id;
      END;
    `);

    const v64Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v64Row || v64Row.user_version < 64) {
      sqlite.exec('PRAGMA user_version = 64;');
    }
    void now;
  });

  migrateVideoEdlAndRenderOutputsM51.immediate();

  // Step 65: AI Video Editing V1 M6.1 (AI Scene Planning Jobs & Immutable Scene Plans)
  const migrateVideoAiScenePlanningM61 = sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_ai_planning_jobs (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'COMPLETED', 'FAILED', 'CANCELLED')),
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        brief_json TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        model_id TEXT,
        provider_name TEXT,
        correlation_id TEXT NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
        total_attempts INTEGER NOT NULL DEFAULT 0 CHECK (total_attempts >= 0),
        retry_generation INTEGER NOT NULL DEFAULT 0 CHECK (retry_generation >= 0),
        lease_owner TEXT,
        lease_expires_at TEXT CHECK (lease_expires_at IS NULL OR lease_expires_at GLOB '${UTC_GLOB}'),
        lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        available_at TEXT NOT NULL CHECK (available_at GLOB '${UTC_GLOB}'),
        started_at TEXT CHECK (started_at IS NULL OR started_at GLOB '${UTC_GLOB}'),
        completed_at TEXT CHECK (completed_at IS NULL OR completed_at GLOB '${UTC_GLOB}'),
        token_usage_json TEXT,
        last_error_code TEXT,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (id, workspace_id),
        UNIQUE (workspace_id, idempotency_key),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_ai_planning_jobs_claim_idx
        ON video_ai_planning_jobs(status, available_at, created_at);

      CREATE INDEX IF NOT EXISTS video_ai_planning_jobs_ws_proj_idx
        ON video_ai_planning_jobs(workspace_id, video_project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS video_ai_planning_job_events (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor_subject TEXT NOT NULL,
        retry_generation INTEGER NOT NULL CHECK (retry_generation >= 0),
        previous_status TEXT NOT NULL,
        new_status TEXT NOT NULL,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        FOREIGN KEY (job_id, workspace_id)
          REFERENCES video_ai_planning_jobs(id, workspace_id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_ai_planning_job_events_ws_job_idx
        ON video_ai_planning_job_events(workspace_id, job_id, created_at);

      CREATE TRIGGER IF NOT EXISTS trg_video_ai_planning_job_events_immutable_update
      BEFORE UPDATE ON video_ai_planning_job_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_AI_PLANNING_JOB_EVENTS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_ai_planning_job_events_immutable_delete
      BEFORE DELETE ON video_ai_planning_job_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_AI_PLANNING_JOB_EVENTS_CANNOT_BE_DELETED');
      END;

      CREATE TABLE IF NOT EXISTS video_scene_plans (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        planning_job_id TEXT NOT NULL,
        plan_revision INTEGER NOT NULL CHECK (plan_revision >= 1),
        status TEXT NOT NULL CHECK (status IN ('PROPOSED', 'ACCEPTED', 'REJECTED', 'SUPERSEDED')),
        prompt_version TEXT NOT NULL,
        model_id TEXT,
        scene_plan_json TEXT NOT NULL,
        plan_hash TEXT NOT NULL,
        accepted_edl_revision INTEGER CHECK (accepted_edl_revision IS NULL OR accepted_edl_revision >= 1),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (video_project_id, plan_revision),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT,
        FOREIGN KEY (planning_job_id, workspace_id)
          REFERENCES video_ai_planning_jobs(id, workspace_id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_scene_plans_ws_proj_idx
        ON video_scene_plans(workspace_id, video_project_id, plan_revision DESC);

      CREATE TRIGGER IF NOT EXISTS trg_video_scene_plans_immutable_content
      BEFORE UPDATE OF id, video_project_id, workspace_id, planning_job_id, plan_revision, prompt_version, model_id, scene_plan_json, plan_hash, created_by, created_at
      ON video_scene_plans
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_SCENE_PLAN_REVISIONS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_scene_plans_prevent_delete
      BEFORE DELETE ON video_scene_plans
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_SCENE_PLANS_CANNOT_BE_DELETED');
      END;
    `);

    const v65Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v65Row || v65Row.user_version < 65) {
      sqlite.exec('PRAGMA user_version = 65;');
    }
  });

  migrateVideoAiScenePlanningM61.immediate();

  // Step 66: AI Video Editing V1 M6.7 (Human Review Workflow & Append-Only Audit History)
  const migrateScenePlanHumanReviewM67 = sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_scene_plan_reviews (
        id TEXT PRIMARY KEY,
        scene_plan_id TEXT NOT NULL,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        workflow_status TEXT NOT NULL CHECK (workflow_status IN (
          'AI_PROPOSAL_GENERATED',
          'HUMAN_REVIEW_REQUIRED',
          'PROPOSAL_EDITED',
          'PROPOSAL_ACCEPTED',
          'PROPOSAL_REJECTED',
          'EDL_CANDIDATE_GENERATED',
          'EDL_VALIDATION_PASSED',
          'EDL_VALIDATION_FAILED',
          'EDL_APPROVED'
        )),
        candidate_edl_json TEXT,
        candidate_edl_hash TEXT,
        validation_errors_json TEXT,
        approved_edl_revision INTEGER CHECK (approved_edl_revision IS NULL OR approved_edl_revision >= 1),
        reviewed_by TEXT,
        decision_notes TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (scene_plan_id, workspace_id),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT,
        FOREIGN KEY (scene_plan_id)
          REFERENCES video_scene_plans(id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_scene_plan_reviews_ws_proj_idx
        ON video_scene_plan_reviews(workspace_id, video_project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS video_scene_plan_audit_events (
        id TEXT PRIMARY KEY,
        scene_plan_id TEXT NOT NULL,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor_subject TEXT NOT NULL,
        plan_revision INTEGER NOT NULL CHECK (plan_revision >= 1),
        previous_workflow_status TEXT,
        new_workflow_status TEXT NOT NULL,
        details_json TEXT,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_scene_plan_audit_ws_plan_idx
        ON video_scene_plan_audit_events(workspace_id, scene_plan_id, created_at);

      CREATE TRIGGER IF NOT EXISTS trg_video_scene_plan_audit_immutable_update
      BEFORE UPDATE ON video_scene_plan_audit_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_SCENE_PLAN_AUDIT_EVENTS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_scene_plan_audit_immutable_delete
      BEFORE DELETE ON video_scene_plan_audit_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_SCENE_PLAN_AUDIT_EVENTS_CANNOT_BE_DELETED');
      END;
    `);

    const v66Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v66Row || v66Row.user_version < 66) {
      sqlite.exec('PRAGMA user_version = 66;');
    }
  });

  migrateScenePlanHumanReviewM67.immediate();

  // Step 67: AI Video Editing V1 M6.8 (Immutable Intelligent Video Quality Evaluations)
  const migrateVideoQualityEvaluationsM68 = sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_quality_evaluations (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        idempotency_key TEXT,
        request_hash TEXT NOT NULL,
        target_kind TEXT NOT NULL CHECK (target_kind IN ('SCENE_PLAN', 'EDL', 'RENDER_OUTPUT')),
        target_id TEXT NOT NULL,
        report_revision INTEGER NOT NULL CHECK (report_revision >= 1),
        overall_score REAL NOT NULL CHECK (overall_score >= 0 AND overall_score <= 100),
        report_json TEXT NOT NULL,
        report_hash TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        UNIQUE (video_project_id, report_revision),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS video_quality_evals_ws_idem_uniq
        ON video_quality_evaluations(workspace_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE INDEX IF NOT EXISTS video_quality_evals_ws_proj_rev_idx
        ON video_quality_evaluations(workspace_id, video_project_id, report_revision DESC);

      CREATE TRIGGER IF NOT EXISTS trg_video_quality_evals_prevent_update
      BEFORE UPDATE ON video_quality_evaluations
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_QUALITY_EVALUATIONS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_quality_evals_prevent_delete
      BEFORE DELETE ON video_quality_evaluations
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_QUALITY_EVALUATIONS_CANNOT_BE_DELETED');
      END;
    `);

    const v67Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v67Row || v67Row.user_version < 67) {
      sqlite.exec('PRAGMA user_version = 67;');
    }
  });

  migrateVideoQualityEvaluationsM68.immediate();

  // Step 68: AI Video Editing V1 M6.9 (Controlled Revision Proposals & Audit Trail)
  const migrateVideoRevisionProposalsM69 = sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_revision_proposals (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        evaluation_id TEXT NOT NULL,
        base_scene_plan_id TEXT NOT NULL,
        base_scene_plan_revision INTEGER NOT NULL CHECK (base_scene_plan_revision >= 1),
        base_edl_revision INTEGER NOT NULL CHECK (base_edl_revision >= 0),
        cycle_key TEXT NOT NULL,
        attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
        max_attempts_per_cycle INTEGER NOT NULL CHECK (max_attempts_per_cycle >= 1 AND max_attempts_per_cycle <= 10),
        idempotency_key TEXT,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'PROPOSED',
          'VALIDATED',
          'VALIDATION_FAILED',
          'APPROVED',
          'REJECTED',
          'CANCELLED'
        )),
        operations_json TEXT NOT NULL,
        before_after_diff_json TEXT NOT NULL,
        proposed_scene_plan_json TEXT NOT NULL,
        candidate_edl_json TEXT,
        candidate_edl_hash TEXT,
        validation_errors_json TEXT,
        approved_edl_revision INTEGER CHECK (approved_edl_revision IS NULL OR approved_edl_revision >= 1),
        approved_scene_plan_revision INTEGER CHECK (approved_scene_plan_revision IS NULL OR approved_scene_plan_revision >= 1),
        decided_by TEXT,
        decision_notes TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (video_project_id, cycle_key, attempt_number),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT,
        FOREIGN KEY (evaluation_id)
          REFERENCES video_quality_evaluations(id) ON DELETE RESTRICT,
        FOREIGN KEY (base_scene_plan_id)
          REFERENCES video_scene_plans(id) ON DELETE RESTRICT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS video_rev_props_ws_idem_uniq
        ON video_revision_proposals(workspace_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE INDEX IF NOT EXISTS video_rev_props_ws_proj_idx
        ON video_revision_proposals(workspace_id, video_project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS video_revision_proposal_events (
        id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor_subject TEXT NOT NULL,
        previous_status TEXT,
        new_status TEXT NOT NULL,
        details_json TEXT,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT,
        FOREIGN KEY (proposal_id)
          REFERENCES video_revision_proposals(id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_rev_prop_events_ws_prop_idx
        ON video_revision_proposal_events(workspace_id, proposal_id, created_at);

      CREATE TRIGGER IF NOT EXISTS trg_video_rev_prop_events_immutable_update
      BEFORE UPDATE ON video_revision_proposal_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_REVISION_PROPOSAL_EVENTS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_rev_prop_events_immutable_delete
      BEFORE DELETE ON video_revision_proposal_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_REVISION_PROPOSAL_EVENTS_CANNOT_BE_DELETED');
      END;
    `);

    const v68Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v68Row || v68Row.user_version < 68) {
      sqlite.exec('PRAGMA user_version = 68;');
    }
  });

  migrateVideoRevisionProposalsM69.immediate();

  // Step 69: AI Video Editing V1 M6.12 (Durable Intelligent Editing Orchestrator Workflows)
  const migrateVideoIntelligentWorkflowsM612 = sqlite.transaction(() => {
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS video_intelligent_editing_workflows (
        id TEXT PRIMARY KEY,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'BRIEF_VALIDATED',
          'CONTENT_ANALYZED',
          'ASSETS_ANALYZED',
          'PLANNING_QUEUED',
          'PLANNING_COMPLETED',
          'CANDIDATE_EDL_VALIDATED',
          'QUALITY_EVALUATED',
          'REVISION_PROPOSED',
          'AWAITING_HUMAN_REVIEW',
          'HUMAN_APPROVED',
          'HUMAN_REJECTED',
          'RENDER_AUTHORIZED',
          'RETRY_WAIT',
          'FAILED',
          'CANCELLED'
        )),
        input_json TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        planning_job_id TEXT,
        scene_plan_id TEXT,
        scene_plan_revision INTEGER CHECK (scene_plan_revision IS NULL OR scene_plan_revision >= 1),
        quality_evaluation_id TEXT,
        revision_proposal_id TEXT,
        approved_edl_revision INTEGER CHECK (approved_edl_revision IS NULL OR approved_edl_revision >= 1),
        render_job_id TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1 AND max_attempts <= 10),
        retry_generation INTEGER NOT NULL DEFAULT 0 CHECK (retry_generation >= 0),
        lease_owner TEXT,
        lease_expires_at TEXT CHECK (lease_expires_at IS NULL OR lease_expires_at GLOB '${UTC_GLOB}'),
        lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        available_at TEXT NOT NULL CHECK (available_at GLOB '${UTC_GLOB}'),
        last_error_code TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        updated_at TEXT NOT NULL CHECK (updated_at GLOB '${UTC_GLOB}'),
        UNIQUE (workspace_id, idempotency_key),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_int_wf_due_idx
        ON video_intelligent_editing_workflows(status, available_at);

      CREATE INDEX IF NOT EXISTS video_int_wf_ws_proj_idx
        ON video_intelligent_editing_workflows(workspace_id, video_project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS video_intelligent_editing_workflow_events (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        video_project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor_subject TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        previous_status TEXT,
        new_status TEXT NOT NULL,
        lease_epoch INTEGER NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
        details_json TEXT,
        created_at TEXT NOT NULL CHECK (created_at GLOB '${UTC_GLOB}'),
        FOREIGN KEY (video_project_id, workspace_id)
          REFERENCES video_projects(id, workspace_id) ON DELETE RESTRICT,
        FOREIGN KEY (workflow_id)
          REFERENCES video_intelligent_editing_workflows(id) ON DELETE RESTRICT
      );

      CREATE INDEX IF NOT EXISTS video_int_wf_events_ws_wf_idx
        ON video_intelligent_editing_workflow_events(workspace_id, workflow_id, created_at);

      CREATE TRIGGER IF NOT EXISTS trg_video_int_wf_events_immutable_update
      BEFORE UPDATE ON video_intelligent_editing_workflow_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_INTELLIGENT_WORKFLOW_EVENTS_ARE_IMMUTABLE');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_video_int_wf_events_immutable_delete
      BEFORE DELETE ON video_intelligent_editing_workflow_events
      BEGIN
        SELECT RAISE(ABORT, 'VIDEO_INTELLIGENT_WORKFLOW_EVENTS_CANNOT_BE_DELETED');
      END;
    `);

    const v69Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v69Row || v69Row.user_version < 69) {
      sqlite.exec('PRAGMA user_version = 69;');
    }
  });

  migrateVideoIntelligentWorkflowsM612.immediate();

  // Step 70: Idempotent transactional schema evolution & backfills for distributed fencing
  const migrateStep70 = sqlite.transaction(() => {
    // 1. worker_process_leases: lease_epoch
    const leaseTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='worker_process_leases'").get();
    if (leaseTableInfo) {
      const leaseCols = sqlite.prepare('PRAGMA table_info(worker_process_leases)').all() as Array<{ name: string }>;
      if (!leaseCols.some((col) => col.name === 'lease_epoch')) {
        sqlite.exec('ALTER TABLE worker_process_leases ADD COLUMN lease_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      sqlite.exec('UPDATE worker_process_leases SET lease_epoch = 1 WHERE lease_epoch IS NULL;');
    }

    // 2. marketing_cycles: stream_epoch
    const cycleTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='marketing_cycles'").get();
    if (cycleTableInfo) {
      const cycleCols = sqlite.prepare('PRAGMA table_info(marketing_cycles)').all() as Array<{ name: string }>;
      if (!cycleCols.some((col) => col.name === 'stream_epoch')) {
        sqlite.exec('ALTER TABLE marketing_cycles ADD COLUMN stream_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      sqlite.exec('UPDATE marketing_cycles SET stream_epoch = 1 WHERE stream_epoch IS NULL;');
    }

    // 3. marketing_cycle_locks: owner_instance_id, owner_process_epoch, lock_epoch, is_held
    const lockTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='marketing_cycle_locks'").get();
    if (lockTableInfo) {
      const lockCols = sqlite.prepare('PRAGMA table_info(marketing_cycle_locks)').all() as Array<{ name: string }>;
      if (!lockCols.some((col) => col.name === 'owner_instance_id')) {
        sqlite.exec("ALTER TABLE marketing_cycle_locks ADD COLUMN owner_instance_id TEXT NOT NULL DEFAULT '';");
      }
      if (!lockCols.some((col) => col.name === 'owner_process_epoch')) {
        sqlite.exec('ALTER TABLE marketing_cycle_locks ADD COLUMN owner_process_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      if (!lockCols.some((col) => col.name === 'lock_epoch')) {
        sqlite.exec('ALTER TABLE marketing_cycle_locks ADD COLUMN lock_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      if (!lockCols.some((col) => col.name === 'is_held')) {
        sqlite.exec('ALTER TABLE marketing_cycle_locks ADD COLUMN is_held INTEGER NOT NULL DEFAULT 0;');
      }

      sqlite.exec(`
        UPDATE marketing_cycle_locks
        SET owner_instance_id = COALESCE(owner_instance_id, ''),
            owner_process_epoch = COALESCE(owner_process_epoch, 1),
            lock_epoch = COALESCE(lock_epoch, 1),
            is_held = CASE
              WHEN owner_instance_id IS NULL OR owner_instance_id = '' THEN 0
              ELSE COALESCE(is_held, 0)
            END;
      `);

      sqlite.exec('CREATE INDEX IF NOT EXISTS marketing_cycle_locks_held_exp_idx ON marketing_cycle_locks (is_held, expires_at);');
    }
  });

  migrateStep70();
  migrateStep70Unit5(sqlite);
  {
    const v70Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v70Row || v70Row.user_version < 70) {
      sqlite.exec('PRAGMA user_version = 70;');
    }
  }

  // Step 71: Hermes Brand Memory & Audience Personas
  migrateHermesUnit2BrandMemory(sqlite);
  {
    const v71Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v71Row || v71Row.user_version < 71) {
      sqlite.exec('PRAGMA user_version = 71;');
    }
  }

  // Step 72: Knowledge Vault & FTS5 Triggers
  migrateStep72KnowledgeVault(sqlite);
  {
    const v72Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v72Row || v72Row.user_version < 72) {
      sqlite.exec('PRAGMA user_version = 72;');
    }
  }

  // Step 73: Step 5D Social Integrations Vault & Final Unified Dual-OAuth Validation
  migrateSocialIntegrations(sqlite);
  migrateSocialIntegrationsPhase4(sqlite);
  {
    const fkErrors = sqlite.pragma('foreign_key_check') as unknown[];
    if (fkErrors.length > 0) {
      throw new M18bOAuthVaultMigrationError(
        'FOREIGN_KEY_VIOLATION',
        `Schema initialization failed final PRAGMA foreign_key_check (${fkErrors.length} violations).`
      );
    }
    const reqTables = [
      'oauth_vault_credentials',
      'oauth_vault_flow_sessions',
      'oauth_vault_revocation_jobs',
      'social_accounts',
      'oauth_credentials',
      'oauth_states',
      'credential_revocation_reconciliations',
    ];
    for (const tbl of reqTables) {
      const exists = sqlite
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tbl) as { ok?: number } | undefined;
      if (exists?.ok !== 1) {
        throw new M18bOAuthVaultMigrationError(
          'MIGRATION_PARITY_MISMATCH',
          `Final schema validation failed: required table "${tbl}" is missing.`
        );
      }
    }
    const v73Row = sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    if (!v73Row || v73Row.user_version < 73) {
      sqlite.exec('PRAGMA user_version = 73;');
    }
  }
}

/**
 * Step 5D Phase 4: Idempotent transactional additive schema evolution for durable revocation retries,
 * backoff scheduling, actor attribution, and quarantine diagnostics.
 * Preserves Phase 1 migrateSocialIntegrations() completely untouched.
 */
export function migrateSocialIntegrationsPhase4(sqlite: Database.Database): void {
  const migrateTx = sqlite.transaction(() => {
    const credTableInfo = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='oauth_credentials'")
      .get();

    if (!credTableInfo) {
      return;
    }

    const credCols = sqlite
      .prepare('PRAGMA table_info(oauth_credentials)')
      .all() as Array<{ name: string }>;

    if (!credCols.some((col) => col.name === 'revocation_attempts')) {
      sqlite.exec(
        'ALTER TABLE oauth_credentials ADD COLUMN revocation_attempts INTEGER NOT NULL DEFAULT 0;'
      );
    }
    if (!credCols.some((col) => col.name === 'revocation_next_attempt_at')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN revocation_next_attempt_at TEXT;');
    }
    if (!credCols.some((col) => col.name === 'revocation_requested_at')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN revocation_requested_at TEXT;');
    }
    if (!credCols.some((col) => col.name === 'revocation_requested_by')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN revocation_requested_by TEXT;');
    }
    if (!credCols.some((col) => col.name === 'quarantined_at')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN quarantined_at TEXT;');
    }
    if (!credCols.some((col) => col.name === 'quarantine_reason')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN quarantine_reason TEXT;');
    }

    // Safe idempotent legacy backfill
    sqlite.exec(`
      UPDATE oauth_credentials
      SET revocation_attempts = COALESCE(revocation_attempts, 0)
      WHERE revocation_attempts IS NULL;
    `);

    sqlite.exec(`
      CREATE INDEX IF NOT EXISTS oauth_credentials_revocation_due_idx
        ON oauth_credentials(status, revocation_next_attempt_at);
    `);
  });

  migrateTx.immediate();
}

/**
 * Step 70 Unit 5.1: Idempotent transactional schema evolution & migration for outbox claim fencing & quarantine.
 */
export function migrateStep70Unit5(sqlite: Database.Database): void {
  const migrateTx = sqlite.transaction(() => {
    // 1. instaflow_outbox_events column additions & index creation
    const outboxTableInfo = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='instaflow_outbox_events'")
      .get();

    if (outboxTableInfo) {
      const outboxCols = sqlite
        .prepare('PRAGMA table_info(instaflow_outbox_events)')
        .all() as Array<{ name: string }>;

      if (!outboxCols.some((col) => col.name === 'claim_token')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN claim_token TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'claim_epoch')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN claim_epoch INTEGER NOT NULL DEFAULT 0;');
      }
      if (!outboxCols.some((col) => col.name === 'owner_instance_id')) {
        sqlite.exec("ALTER TABLE instaflow_outbox_events ADD COLUMN owner_instance_id TEXT NOT NULL DEFAULT '';");
      }
      if (!outboxCols.some((col) => col.name === 'lease_expires_at')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN lease_expires_at TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'quarantined_at')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN quarantined_at TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'quarantine_reason')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN quarantine_reason TEXT;');
      }

      // Safe Backfills:
      // Ensure defaults on any existing rows without modifying active claim state
      sqlite.exec(`
        UPDATE instaflow_outbox_events
        SET claim_epoch = COALESCE(claim_epoch, 0),
            owner_instance_id = COALESCE(owner_instance_id, '')
        WHERE claim_epoch IS NULL OR owner_instance_id IS NULL;
      `);

      // Approved legacy ambiguity migration:
      // ONLY rows with status = 'DEAD_LETTER' AND dispatchState IS NOT NULL AND error_log LIKE 'AMBIGUOUS\_%' ESCAPE '\'
      // are transitioned to 'QUARANTINED'.
      // Ambiguity is NEVER inferred from dispatchState alone.
      sqlite.exec(`
        UPDATE instaflow_outbox_events
        SET status = 'QUARANTINED',
            quarantined_at = COALESCE(quarantined_at, updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            quarantine_reason = COALESCE(quarantine_reason, 'LEGACY_AMBIGUOUS_DISPATCH_MIGRATION')
        WHERE status = 'DEAD_LETTER'
          AND json_extract(payload, '$.dispatchState') IS NOT NULL
          AND error_log LIKE 'AMBIGUOUS\\_%' ESCAPE '\\';
      `);

      // Idempotent index creation
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS outbox_claim_fence_idx 
          ON instaflow_outbox_events (id, claim_token, claim_epoch);
        CREATE INDEX IF NOT EXISTS outbox_lease_exp_idx 
          ON instaflow_outbox_events (lease_expires_at);
        CREATE INDEX IF NOT EXISTS outbox_quarantine_idx 
          ON instaflow_outbox_events (quarantined_at);
      `);
    }

    // 2. outbox_orphaned_receipts table creation, indexes & append-only triggers
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS outbox_orphaned_receipts (
        id TEXT PRIMARY KEY,
        outbox_event_id TEXT NOT NULL REFERENCES instaflow_outbox_events(id) ON DELETE RESTRICT,
        claim_token TEXT NOT NULL,
        claim_epoch INTEGER NOT NULL,
        worker_id TEXT NOT NULL,
        process_instance_id TEXT NOT NULL,
        external_reference_id TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        receipt_payload TEXT NOT NULL,
        detected_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS outbox_orphaned_event_idx 
        ON outbox_orphaned_receipts (outbox_event_id);

      CREATE TRIGGER IF NOT EXISTS outbox_orphaned_receipts_no_update
      BEFORE UPDATE ON outbox_orphaned_receipts
      BEGIN
        SELECT RAISE(ABORT, 'outbox_orphaned_receipts is append-only: updates are prohibited');
      END;

      CREATE TRIGGER IF NOT EXISTS outbox_orphaned_receipts_no_delete
      BEFORE DELETE ON outbox_orphaned_receipts
      BEGIN
        SELECT RAISE(ABORT, 'outbox_orphaned_receipts is append-only: deletes are prohibited');
      END;
    `);

    // 3. outbox_quarantine_reconciliations table creation, indexes & append-only triggers
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS outbox_quarantine_reconciliations (
        id TEXT PRIMARY KEY,
        outbox_event_id TEXT NOT NULL REFERENCES instaflow_outbox_events(id) ON DELETE RESTRICT,
        resolution_type TEXT NOT NULL,
        operator_id TEXT NOT NULL,
        verification_method TEXT NOT NULL,
        verification_reference TEXT NOT NULL,
        verification_evidence TEXT NOT NULL,
        verification_hash TEXT NOT NULL,
        original_dispatch_correlation_id TEXT NOT NULL,
        original_idempotency_key TEXT NOT NULL,
        notes TEXT NOT NULL,
        reconciled_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS outbox_reconciliation_event_idx 
        ON outbox_quarantine_reconciliations (outbox_event_id);

      CREATE TRIGGER IF NOT EXISTS outbox_quarantine_reconciliations_no_update
      BEFORE UPDATE ON outbox_quarantine_reconciliations
      BEGIN
        SELECT RAISE(ABORT, 'outbox_quarantine_reconciliations is append-only: updates are prohibited');
      END;

      CREATE TRIGGER IF NOT EXISTS outbox_quarantine_reconciliations_no_delete
      BEFORE DELETE ON outbox_quarantine_reconciliations
      BEGIN
        SELECT RAISE(ABORT, 'outbox_quarantine_reconciliations is append-only: deletes are prohibited');
      END;
    `);
  });

  migrateTx();
}

/**
 * Hermes Unit 2: Idempotent transactional migration and seeding for Brand Profiles & Audience Personas.
 */
export function migrateHermesUnit2BrandMemory(sqlite: Database.Database): void {
  const migrateTx = sqlite.transaction(() => {
    // 1. Table: brand_profiles
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS brand_profiles (
        id TEXT PRIMARY KEY,
        brand_name TEXT NOT NULL,
        primary_value_prop TEXT NOT NULL,
        tone TEXT NOT NULL DEFAULT 'EMPOWERING_PRACTICAL',
        target_reading_grade_level INTEGER NOT NULL DEFAULT 7,
        style_guidelines TEXT NOT NULL,
        forbidden_words TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS brand_profiles_default_uniq_idx
      ON brand_profiles (is_default)
      WHERE is_default = 1;

      CREATE TABLE IF NOT EXISTS audience_personas (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
        audience_key TEXT NOT NULL,
        persona_name TEXT NOT NULL,
        pain_points TEXT NOT NULL,
        primary_goals TEXT NOT NULL,
        tone_preference TEXT NOT NULL DEFAULT 'EMPOWERING_PRACTICAL',
        common_objections TEXT NOT NULL,
        exclusions TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS audience_personas_brand_audience_uniq_idx
      ON audience_personas (brand_id, audience_key);

      CREATE INDEX IF NOT EXISTS audience_personas_brand_idx
      ON audience_personas (brand_id);
    `);

    // 2. Idempotent Seeding: Default Brand Profile
    const existingDefault = sqlite
      .prepare('SELECT id FROM brand_profiles WHERE is_default = 1 LIMIT 1')
      .get() as { id: string } | undefined;

    if (!existingDefault) {
      const p = STATIC_INSTAFLOW_BRAND_PROFILE;
      const insertBrandStmt = sqlite.prepare(`
        INSERT INTO brand_profiles (
          id, brand_name, primary_value_prop, tone, target_reading_grade_level,
          style_guidelines, forbidden_words, is_default, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET is_default = 1
      `);
      insertBrandStmt.run(
        p.id,
        p.brandName,
        p.primaryValueProp,
        p.tone,
        p.targetReadingGradeLevel,
        JSON.stringify(p.styleGuidelines),
        JSON.stringify(p.forbiddenWords),
        p.createdAt || new Date().toISOString(),
        p.updatedAt || new Date().toISOString()
      );
    }

    // 3. Idempotent / Partial-Seed Recovery: Audience Personas
    const defaultBrandId = existingDefault ? existingDefault.id : STATIC_INSTAFLOW_BRAND_PROFILE.id;
    const insertPersonaStmt = sqlite.prepare(`
      INSERT INTO audience_personas (
        id, brand_id, audience_key, persona_name, pain_points,
        primary_goals, tone_preference, common_objections, exclusions,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(brand_id, audience_key) DO NOTHING
    `);

    for (const persona of DEFAULT_INSTAFLOW_PERSONAS) {
      insertPersonaStmt.run(
        persona.id,
        defaultBrandId,
        persona.audienceKey,
        persona.personaName,
        JSON.stringify(persona.painPoints),
        JSON.stringify(persona.primaryGoals),
        persona.tonePreference,
        JSON.stringify(persona.commonObjections),
        JSON.stringify(persona.exclusions),
        persona.createdAt || new Date().toISOString(),
        persona.updatedAt || new Date().toISOString()
      );
    }
  });

  migrateTx.immediate();
}


