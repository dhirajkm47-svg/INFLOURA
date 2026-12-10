import { sqliteTable, text, integer, index, uniqueIndex, foreignKey } from 'drizzle-orm/sqlite-core';

export const socialAccounts = sqliteTable(
  'social_accounts',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    provider: text('provider').notNull(), // 'YOUTUBE' | 'LINKEDIN'
    providerAccountId: text('provider_account_id').notNull(),
    displayName: text('display_name').notNull(),
    status: text('status').notNull().default('ACTIVE'), // 'ACTIVE' | 'DISCONNECTED' | 'SUSPENDED'
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('social_accounts_provider_acc_uniq').on(
      table.workspaceId,
      table.provider,
      table.providerAccountId
    ),
    uniqueIndex('social_accounts_id_workspace_uniq').on(table.id, table.workspaceId),
    index('social_accounts_workspace_idx').on(table.workspaceId, table.status),
  ]
);

export type SocialAccountRow = typeof socialAccounts.$inferSelect;
export type InsertSocialAccountRow = typeof socialAccounts.$inferInsert;

export const oauthCredentials = sqliteTable(
  'oauth_credentials',
  {
    id: text('id').primaryKey(),
    socialAccountId: text('social_account_id').notNull().unique(),
    workspaceId: text('workspace_id').notNull(),
    keyVersion: integer('key_version').notNull().default(1),
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    accessTokenIv: text('access_token_iv').notNull(),
    accessTokenTag: text('access_token_tag').notNull(),
    encryptedRefreshToken: text('encrypted_refresh_token'),
    refreshTokenIv: text('refresh_token_iv'),
    refreshTokenTag: text('refresh_token_tag'),
    tokenExpiresAt: text('token_expires_at').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    version: integer('version').notNull().default(1),
    leaseToken: text('lease_token'),
    leaseEpoch: integer('lease_epoch').notNull().default(0),
    leaseExpiresAt: text('lease_expires_at'),
    revocationAttempts: integer('revocation_attempts').notNull().default(0),
    revocationNextAttemptAt: text('revocation_next_attempt_at'),
    revocationRequestedAt: text('revocation_requested_at'),
    revocationRequestedBy: text('revocation_requested_by'),
    quarantinedAt: text('quarantined_at'),
    quarantineReason: text('quarantine_reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    index('oauth_credentials_token_exp_idx').on(table.status, table.tokenExpiresAt),
    index('oauth_credentials_revocation_due_idx').on(
      table.status,
      table.revocationNextAttemptAt
    ),
    index('oauth_credentials_lease_fencing_idx').on(
      table.id,
      table.leaseToken,
      table.leaseEpoch,
      table.leaseExpiresAt
    ),
    index('oauth_credentials_workspace_idx').on(table.workspaceId),
    foreignKey({
      columns: [table.socialAccountId, table.workspaceId],
      foreignColumns: [socialAccounts.id, socialAccounts.workspaceId],
      name: 'oauth_credentials_social_account_workspace_fk',
    }).onDelete('cascade'),
  ]
);

export type OAuthCredentialRow = typeof oauthCredentials.$inferSelect;
export type InsertOAuthCredentialRow = typeof oauthCredentials.$inferInsert;

export const oauthStates = sqliteTable(
  'oauth_states',
  {
    id: text('id').primaryKey(),
    nonce: text('nonce').notNull().unique(),
    provider: text('provider').notNull(),
    workspaceId: text('workspace_id').notNull(),
    encryptedPkceVerifier: text('encrypted_pkce_verifier').notNull(),
    pkceVerifierIv: text('pkce_verifier_iv').notNull(),
    pkceVerifierTag: text('pkce_verifier_tag').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    isConsumed: integer('is_consumed').notNull().default(0),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('oauth_states_nonce_uniq').on(table.nonce),
    index('oauth_states_exp_idx').on(table.isConsumed, table.expiresAt),
    index('oauth_states_workspace_idx').on(table.workspaceId),
  ]
);

export type OAuthStateRow = typeof oauthStates.$inferSelect;
export type InsertOAuthStateRow = typeof oauthStates.$inferInsert;

export const credentialRevocationReconciliations = sqliteTable(
  'credential_revocation_reconciliations',
  {
    id: text('id').primaryKey(),
    credentialId: text('credential_id').notNull(), // Permanent logical reference; NO CASCADE DELETE
    workspaceId: text('workspace_id').notNull(),
    targetVersion: integer('target_version').notNull(),
    actualVersion: integer('actual_version').notNull(),
    outcome: text('outcome').notNull(),
    actorType: text('actor_type').notNull(), // 'HUMAN' | 'SYSTEM'
    actorId: text('actor_id').notNull(),
    details: text('details').notNull(), // JSON serialized string
    reconciledAt: text('reconciled_at').notNull(),
  },
  (table) => [
    index('cred_revocation_reconciles_cred_idx').on(table.credentialId, table.reconciledAt),
    index('cred_revocation_reconciles_workspace_idx').on(table.workspaceId),
  ]
);

export type CredentialRevocationReconciliationRow = typeof credentialRevocationReconciliations.$inferSelect;
export type InsertCredentialRevocationReconciliationRow = typeof credentialRevocationReconciliations.$inferInsert;
