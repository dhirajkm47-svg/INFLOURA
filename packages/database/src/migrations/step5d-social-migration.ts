import type Database from 'better-sqlite3';

/**
 * Step 5D Phase 1: Idempotent transactional schema migration for Social Account identity,
 * OAuth credential vaulting, ephemeral OAuth states, and permanent revocation reconciliations.
 */
export function migrateSocialIntegrations(sqlite: Database.Database): void {
  sqlite.transaction(() => {
    // 1. Social Accounts Table & Indexes
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS social_accounts (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        provider TEXT NOT NULL CHECK(provider IN ('YOUTUBE', 'LINKEDIN')),
        provider_account_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'DISCONNECTED', 'SUSPENDED')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS social_accounts_provider_acc_uniq 
        ON social_accounts(workspace_id, provider, provider_account_id);
      CREATE UNIQUE INDEX IF NOT EXISTS social_accounts_id_workspace_uniq 
        ON social_accounts(id, workspace_id);
      CREATE INDEX IF NOT EXISTS social_accounts_workspace_idx 
        ON social_accounts(workspace_id, status);
    `);

    // 2. OAuth Credentials Table & Indexes (With Composite FK)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS oauth_credentials (
        id TEXT PRIMARY KEY,
        social_account_id TEXT NOT NULL UNIQUE,
        workspace_id TEXT NOT NULL,
        key_version INTEGER NOT NULL DEFAULT 1,
        encrypted_access_token TEXT NOT NULL,
        access_token_iv TEXT NOT NULL,
        access_token_tag TEXT NOT NULL,
        encrypted_refresh_token TEXT,
        refresh_token_iv TEXT,
        refresh_token_tag TEXT,
        token_expires_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE' 
          CHECK(status IN ('ACTIVE', 'REFRESHING', 'PENDING_REVOCATION', 'REVOKED', 'EXPIRED', 'REFRESH_DESYNC_QUARANTINE')),
        version INTEGER NOT NULL DEFAULT 1,
        lease_token TEXT,
        lease_epoch INTEGER NOT NULL DEFAULT 0,
        lease_expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revoked_at TEXT,
        FOREIGN KEY (social_account_id, workspace_id) 
          REFERENCES social_accounts(id, workspace_id) 
          ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS oauth_credentials_token_exp_idx 
        ON oauth_credentials(status, token_expires_at);
      CREATE INDEX IF NOT EXISTS oauth_credentials_lease_fencing_idx 
        ON oauth_credentials(id, lease_token, lease_epoch, lease_expires_at);
      CREATE INDEX IF NOT EXISTS oauth_credentials_workspace_idx 
        ON oauth_credentials(workspace_id);
    `);

    // 3. Ephemeral OAuth States Table & Indexes
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS oauth_states (
        id TEXT PRIMARY KEY,
        nonce TEXT NOT NULL UNIQUE,
        provider TEXT NOT NULL CHECK(provider IN ('YOUTUBE', 'LINKEDIN')),
        workspace_id TEXT NOT NULL,
        encrypted_pkce_verifier TEXT NOT NULL,
        pkce_verifier_iv TEXT NOT NULL,
        pkce_verifier_tag TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        is_consumed INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS oauth_states_nonce_uniq ON oauth_states(nonce);
      CREATE INDEX IF NOT EXISTS oauth_states_exp_idx ON oauth_states(is_consumed, expires_at);
      CREATE INDEX IF NOT EXISTS oauth_states_workspace_idx ON oauth_states(workspace_id);
    `);

    // 4. Permanent Revocation Reconciliation Audit Table (No Cascade Delete)
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS credential_revocation_reconciliations (
        id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        target_version INTEGER NOT NULL,
        actual_version INTEGER NOT NULL,
        outcome TEXT NOT NULL CHECK(outcome IN (
          'REVOCATION_COMPLETED',
          'REVOCATION_SUPERSEDED_BY_RECONNECT',
          'REVOCATION_ALREADY_REVOKED',
          'REVOCATION_PROVIDER_ERROR_QUARANTINED'
        )),
        actor_type TEXT NOT NULL CHECK(actor_type IN ('HUMAN', 'SYSTEM')),
        actor_id TEXT NOT NULL,
        details TEXT NOT NULL,
        reconciled_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS cred_revocation_reconciles_cred_idx 
        ON credential_revocation_reconciliations(credential_id, reconciled_at);
      CREATE INDEX IF NOT EXISTS cred_revocation_reconciles_workspace_idx 
        ON credential_revocation_reconciliations(workspace_id);
    `);
  })();
}
