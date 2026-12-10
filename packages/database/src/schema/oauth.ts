import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Controlled Taxonomy of Supported OAuth Providers
 */
export const OAuthPlatformSchema = [
  'YOUTUBE',
  'LINKEDIN',
  'INSTAGRAM_BUSINESS',
  'INSTAGRAM_FACEBOOK_LEGACY',
] as const;
export type OAuthPlatform = typeof OAuthPlatformSchema[number];

/**
 * Credential Lifecycle Status
 */
export const OAuthCredentialStatusSchema = [
  'ACTIVE',
  'EXPIRED',
  'REVOCATION_PENDING',
  'REVOKED',
  'REVOCATION_FAILED_TERMINAL',
  'DISCONNECTED_LOCAL',
] as const;
export type OAuthCredentialStatus = typeof OAuthCredentialStatusSchema[number];

/**
 * OAuth Credentials Vault Table
 * Encrypted-at-rest access tokens and refresh tokens with AAD binding and optimistic lease fencing
 */
export const oauthVaultCredentials = sqliteTable(
  'oauth_vault_credentials',
  {
    id: text('id').primaryKey(), // "creds_" + uuidv4
    workspaceId: text('workspace_id').notNull(),
    platform: text('platform').$type<OAuthPlatform>().notNull(),
    accountReference: text('account_reference').notNull(),
    accountName: text('account_name'),
    authType: text('auth_type').$type<'OAUTH_2_CODE' | 'OAUTH_2_EXCHANGE'>().notNull(),

    // Encrypted Access Token
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    accessTokenIv: text('access_token_iv').notNull(),
    accessTokenAuthTag: text('access_token_auth_tag').notNull(),

    // Encrypted Refresh Token (Nullable for LinkedIn standard and Instagram)
    encryptedRefreshToken: text('encrypted_refresh_token'),
    refreshTokenIv: text('refresh_token_iv'),
    refreshTokenAuthTag: text('refresh_token_auth_tag'),

    // Cryptographic Key Version
    keyVersion: integer('key_version').notNull().default(1),

    // Expiry & Renewal Invariants
    expiresAt: text('expires_at').notNull(),
    refreshTokenExpiresAt: text('refresh_token_expires_at'),
    requiresInteractiveRenewal: integer('requires_interactive_renewal', { mode: 'boolean' })
      .notNull()
      .default(false),

    // Scopes
    scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),

    // Status & Optimistic Concurrency Fencing
    status: text('status').$type<OAuthCredentialStatus>().notNull().default('ACTIVE'),
    credentialVersion: integer('credential_version').notNull().default(1),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: text('lease_expires_at'),
    leasePurpose: text('lease_purpose').$type<'REFRESH' | 'REVOCATION'>(),

    // Revocation & Terminal Retention
    revocationAttempts: integer('revocation_attempts').notNull().default(0),
    revocationLastError: text('revocation_last_error'),
    terminalRetentionUntil: text('terminal_retention_until'),

    // Audit Timestamps
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('oauth_vault_creds_ws_platform_status_idx').on(table.workspaceId, table.platform, table.status),
    index('oauth_vault_creds_status_idx').on(table.status),
    index('oauth_vault_creds_expires_at_idx').on(table.expiresAt),
    uniqueIndex('oauth_vault_creds_ws_platform_account_uniq_idx').on(
      table.workspaceId,
      table.platform,
      table.accountReference
    ),
  ]
);

export type OAuthVaultCredentialRow = typeof oauthVaultCredentials.$inferSelect;
export type InsertOAuthVaultCredentialRow = typeof oauthVaultCredentials.$inferInsert;

/**
 * Ephemeral In-Flight OAuth Authorization Sessions Table
 * Stores encrypted PKCE verifiers at rest and enforces single-use atomic consumption
 */
export const oauthVaultFlowSessions = sqliteTable(
  'oauth_vault_flow_sessions',
  {
    stateToken: text('state_token').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    principalSubject: text('principal_subject').notNull(),
    platform: text('platform').notNull(),
    redirectUri: text('redirect_uri').notNull(),

    // Encrypted PKCE Verifier at Rest (Nullable for non-PKCE flows like LinkedIn/Instagram)
    encryptedCodeVerifier: text('encrypted_code_verifier'),
    codeVerifierIv: text('code_verifier_iv'),
    codeVerifierAuthTag: text('code_verifier_auth_tag'),
    keyVersion: integer('key_version').notNull().default(1),

    expectedScopes: text('expected_scopes', { mode: 'json' }).$type<string[]>().notNull(),
    sessionCookieHash: text('session_cookie_hash').notNull(),
    expiresAt: text('expires_at').notNull(),
    consumedAt: text('consumed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('oauth_vault_sessions_workspace_idx').on(table.workspaceId),
    index('oauth_vault_sessions_expires_idx').on(table.expiresAt),
    index('oauth_vault_sessions_principal_idx').on(table.workspaceId, table.principalSubject),
  ]
);

export type OAuthVaultFlowSessionRow = typeof oauthVaultFlowSessions.$inferSelect;
export type InsertOAuthVaultFlowSessionRow = typeof oauthVaultFlowSessions.$inferInsert;

/**
 * Revocation Job Status Taxonomy
 */
export const OAuthRevocationJobStatusSchema = [
  'PENDING',
  'CLAIMED',
  'COMPLETED',
  'FAILED_TERMINAL',
] as const;
export type OAuthRevocationJobStatus = typeof OAuthRevocationJobStatusSchema[number];

/**
 * OAuth Revocation Jobs Queue Table
 * Durable background task queue for remote provider token revocation
 */
export const oauthVaultRevocationJobs = sqliteTable(
  'oauth_vault_revocation_jobs',
  {
    id: text('id').primaryKey(), // "revjob_" + uuidv4
    credentialId: text('credential_id')
      .notNull()
      .references(() => oauthVaultCredentials.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').notNull(),
    platform: text('platform').$type<OAuthPlatform>().notNull(),
    accountReference: text('account_reference').notNull(),
    expectedCredentialVersion: integer('expected_credential_version').notNull(),

    // Encrypted Snapshot of Token to Revoke
    encryptedTokenToRevoke: text('encrypted_token_to_revoke').notNull(),
    tokenIv: text('token_iv').notNull(),
    tokenAuthTag: text('token_auth_tag').notNull(),
    tokenKeyVersion: integer('token_key_version').notNull().default(1),
    tokenType: text('token_type').$type<'REFRESH_TOKEN' | 'ACCESS_TOKEN'>().notNull(),

    status: text('status').$type<OAuthRevocationJobStatus>().notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextRetryAt: text('next_retry_at').notNull(),
    lastError: text('last_error'),

    leaseOwner: text('lease_owner'),
    leaseExpiresAt: text('lease_expires_at'),
    leaseToken: integer('lease_token').notNull().default(0),
    terminalRetentionUntil: text('terminal_retention_until'),

    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('oauth_vault_rev_jobs_status_next_retry_idx').on(table.status, table.nextRetryAt),
    index('oauth_vault_rev_jobs_ws_account_idx').on(table.workspaceId, table.accountReference),
    index('oauth_vault_rev_jobs_credential_idx').on(table.credentialId),
  ]
);

export type OAuthVaultRevocationJobRow = typeof oauthVaultRevocationJobs.$inferSelect;
export type InsertOAuthVaultRevocationJobRow = typeof oauthVaultRevocationJobs.$inferInsert;

