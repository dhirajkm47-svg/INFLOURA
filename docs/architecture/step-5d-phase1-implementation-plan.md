# INFLOURA — STEP 5D PHASE 1 IMPLEMENTATION PLAN

**Plan ID:** `INFLOURA-STEP5D-PHASE1-PLAN-001`  
**Phase:** Phase 1 — Social Account Schemas & Relational Persistence  
**Mode:** Plan Mode — Planning and Specification Only  
**Architecture Reference:** Step 5D Reconstruction Architecture Plan Revision 2.0  
**Audit References:** `INFLOURA-STEP5D-ARCHITECTURE-AUDIT-003` & `INFLOURA-STEP5D-PHASE1-PLAN-AUDIT-001`  
**Plan Revision:** 2.0 (Post-Audit Corrections Applied)  
**Status:** REVISED — READY FOR IMPLEMENTATION AUTHORIZATION  
**Date:** 2026-11-23  
**Auditor / Architect:** Antigravity Autonomous Security & Verification Agent  

---

## 1. Verified Working Baseline & Runtime Target

### 1.1 Git Status & Commit Baseline
- **Branch:** `main`
- **Exact HEAD Commit:** `9d2a7c046f4663e25fea8f40c040b3f0656eb964`  
  *Commit Description:* `feat(infloura): implement step 69 cors security remediation and fail-closed origin allowlist (2026-11-08 09:03:22 +0530)`
- **Remote Tracking Status:** `## main...origin/main [ahead 1]` (clean remote alignment).
- **Working Tree Preservation:** Exactly 78 modified tracked files (1 staged: `apps/api/src/launcher.ts`; 77 unstaged) and 37 untracked entries (representing active, passing implementations of Steps 51–57, Step 70 Outbox Fencing & Process Leases, Step 71 Deep Research, Step 72 Knowledge Vault, and this planning document). All 115 dirty entries remain untouched during planning.
- **Node.js Toolchain:** `v24.18.0` with `pnpm 11.16.0`, TypeScript `5.8.2` (strict NodeNext monorepo).
- **Database Engine & SQLite Engine:**  
  - Installed package: `better-sqlite3 13.0.3` (spec: `packages/database/package.json: ^13.0.3`)
  - Active embedded SQLite engine: **`SQLite 3.53.4`** (verified via `SELECT sqlite_version()`)
  - Database mode: SQLite WAL mode (`journal_mode = WAL`, `busy_timeout = 5000`, `synchronous = NORMAL`, `foreign_keys = ON`) with Drizzle ORM v0.39.3.
- **Root Test Harness:** `scripts/run-all-tests.ts` contains exactly 76 test suites; 1,251 / 1,251 tests passing in baseline.

---

## 2. Phase 1 Objective & Strict Scope Boundaries

The sole objective of Phase 1 is to establish the **data contracts, relational tables, composite tenant constraints, repositories, and migration harness** for social account identity, credential storage, and revocation auditing.

```
+---------------------------------------------------------------------------------------------------+
|                               PHASE 1 IMPLEMENTATION SCOPE BOUNDARY                               |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  [IN SCOPE: PHASE 1 SCHEMAS & RELATIONAL PERSISTENCE]                                             |
|  ├── Social Account & Provider Zod Schemas (@infloura/schemas)                                    |
|  ├── Drizzle SQLite Social Relational Schemas (@infloura/database)                                |
|  ├── Composite Unique & Foreign Key Tenant Enforcement (id, workspace_id)                         |
|  ├── Permanent Revocation Reconciliation Audit Table (No Cascade Deletion)                        |
|  ├── Ephemeral OAuth States Table Schema (With is_consumed CAS Column)                            |
|  ├── ISocialAccountRepository & SqliteSocialAccountRepository Implementation                      |
|  ├── ICredentialVaultRepository & SqliteCredentialVaultRepository Implementation                  |
|  ├── DDL Migration Function: migrateSocialIntegrations(sqlite) in packages/database               |
|  ├── Canonical Initialization Registration: initializeSchema(client) in packages/database/client  |
|  ├── DDL Migration & Schema Integrity Test Suite: 9 tests (test-step5d-phase1-migration.ts)      |
|  └── Repository, Tenant Isolation & Cascading Test Suite: 12 tests (test-step5d-phase1-repo.ts)    |
|                                                                                                   |
|  -----------------------------------------------------------------------------------------------  |
|                                                                                                   |
|  [EXPLICITLY OUT OF SCOPE: DEFERRED TO SUBSEQUENT PHASES]                                         |
|  ├── AES-256-GCM Vault & Cryptographic Utilities (Deferred to Phase 2)                           |
|  ├── PKCE S256 Service & OAuth State Signing Engine (Deferred to Phase 2)                        |
|  ├── OAuthStateService Persistence & Single-Use Consumption Engine (Deferred to Phase 2)         |
|  ├── Fastify OAuth Routes /v1/social/:provider/authorize & /callback (Deferred to Phase 2)       |
|  ├── IOAuthPlatformClient & External Provider Token Exchanges (Deferred to Phase 3)              |
|  ├── ISocialCredentialResolver Runtime Decryption Engine (Deferred to Phase 3)                    |
|  ├── Token Mutation CAS & Fenced Rotation Contracts (Deferred to Phase 4)                        |
|  ├── Proactive Refresh Lease Manager & Background Daemon (Deferred to Phase 4)                   |
|  ├── Durable Revocation Worker Daemon & Reconnect Lockout Logic (Deferred to Phase 4)             |
|  └── Content Execution Adapters for YouTube & LinkedIn (Deferred to Step 6)                      |
|                                                                                                   |
+---------------------------------------------------------------------------------------------------+
```
|  ├── Durable Revocation Worker Daemon & Reconnect Lockout Logic (Deferred to Phase 4)             |
|  └── Content Execution Adapters for YouTube & LinkedIn (Deferred to Step 6)                      |
|                                                                                                   |
+---------------------------------------------------------------------------------------------------+
```

### 2.1 Execution Safety Invariants Maintained
- `INSTAGRAM_EXECUTION_ENABLED=false`
- `INSTAGRAM_EXECUTION_MODE='MOCK'`
- `INFLOURA_INSTAFLOW_PROVIDER='mock'`
- Existing Instagram execution via `InstagramExecutionAdapter` and `InstaFlowClient` remains untouched.
- Direct Meta OAuth user token custody remains excluded pending explicit product approval.
- Supported providers in Phase 1 schemas: **`YOUTUBE`** and **`LINKEDIN`**.

---

## 3. Exact Proposed Schemas & Relational Constraints

### 3.1 Domain Schemas (`packages/schemas/src/social.ts`)

```typescript
import { z } from 'zod';

export const SocialPlatformSchema = z.enum(['YOUTUBE', 'LINKEDIN']);
export type SocialPlatform = z.infer<typeof SocialPlatformSchema>;

export const SocialAccountStatusSchema = z.enum(['ACTIVE', 'DISCONNECTED', 'SUSPENDED']);
export type SocialAccountStatus = z.infer<typeof SocialAccountStatusSchema>;

export const CredentialStatusSchema = z.enum([
  'ACTIVE',
  'REFRESHING',
  'PENDING_REVOCATION',
  'REVOKED',
  'EXPIRED',
  'REFRESH_DESYNC_QUARANTINE',
]);
export type CredentialStatus = z.infer<typeof CredentialStatusSchema>;

export const RevocationOutcomeSchema = z.enum([
  'REVOCATION_COMPLETED',
  'REVOCATION_SUPERSEDED_BY_RECONNECT',
  'REVOCATION_ALREADY_REVOKED',
  'REVOCATION_PROVIDER_ERROR_QUARANTINED',
]);
export type RevocationOutcome = z.infer<typeof RevocationOutcomeSchema>;

export const AuditActorTypeSchema = z.enum(['HUMAN', 'SYSTEM']);
export type AuditActorType = z.infer<typeof AuditActorTypeSchema>;

export const SocialAccountSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  provider: SocialPlatformSchema,
  providerAccountId: z.string().min(1),
  displayName: z.string().min(1),
  status: SocialAccountStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SocialAccount = z.infer<typeof SocialAccountSchema>;

export const CreateSocialAccountInputSchema = SocialAccountSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  id: z.string().optional(),
});
export type CreateSocialAccountInput = z.infer<typeof CreateSocialAccountInputSchema>;

export const UpdateSocialAccountInputSchema = z.object({
  displayName: z.string().min(1).optional(),
  status: SocialAccountStatusSchema.optional(),
});
export type UpdateSocialAccountInput = z.infer<typeof UpdateSocialAccountInputSchema>;

export const OAuthCredentialRecordSchema = z.object({
  id: z.string().min(1),
  socialAccountId: z.string().min(1),
  workspaceId: z.string().min(1),
  keyVersion: z.number().int().positive(),
  encryptedAccessToken: z.string().min(1),
  accessTokenIv: z.string().min(1),
  accessTokenTag: z.string().min(1),
  encryptedRefreshToken: z.string().nullable().optional(),
  refreshTokenIv: z.string().nullable().optional(),
  refreshTokenTag: z.string().nullable().optional(),
  tokenExpiresAt: z.string().datetime(),
  status: CredentialStatusSchema,
  version: z.number().int().positive(),
  leaseToken: z.string().nullable().optional(),
  leaseEpoch: z.number().int().nonnegative(),
  leaseExpiresAt: z.string().datetime().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable().optional(),
});
export type OAuthCredentialRecord = z.infer<typeof OAuthCredentialRecordSchema>;

export const InsertCredentialInputSchema = OAuthCredentialRecordSchema.omit({
  id: true,
  version: true,
  leaseToken: true,
  leaseEpoch: true,
  leaseExpiresAt: true,
  createdAt: true,
  updatedAt: true,
  revokedAt: true,
}).extend({
  id: z.string().optional(),
});
export type InsertCredentialInput = z.infer<typeof InsertCredentialInputSchema>;

export const OAuthStateRecordSchema = z.object({
  id: z.string().min(1),
  nonce: z.string().min(1),
  provider: SocialPlatformSchema,
  workspaceId: z.string().min(1),
  encryptedPkceVerifier: z.string().min(1),
  pkceVerifierIv: z.string().min(1),
  pkceVerifierTag: z.string().min(1),
  redirectUri: z.string().url(),
  isConsumed: z.number().int().min(0).max(1),
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type OAuthStateRecord = z.infer<typeof OAuthStateRecordSchema>;

export const RevocationReconciliationRecordSchema = z.object({
  id: z.string().min(1),
  credentialId: z.string().min(1),
  workspaceId: z.string().min(1),
  targetVersion: z.number().int().positive(),
  actualVersion: z.number().int().positive(),
  outcome: RevocationOutcomeSchema,
  actorType: AuditActorTypeSchema,
  actorId: z.string().min(1),
  details: z.record(z.string(), z.unknown()),
  reconciledAt: z.string().datetime(),
});
export type RevocationReconciliationRecord = z.infer<typeof RevocationReconciliationRecordSchema>;

export const InsertRevocationReconciliationInputSchema = RevocationReconciliationRecordSchema.omit({
  id: true,
  reconciledAt: true,
}).extend({
  id: z.string().optional(),
});
export type InsertRevocationReconciliationInput = z.infer<typeof InsertRevocationReconciliationInputSchema>;
```

### 3.2 Drizzle ORM Relational Schema (`packages/database/src/schema/social.ts`)

```typescript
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
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    index('oauth_credentials_token_exp_idx').on(table.status, table.tokenExpiresAt),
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
```

---

## 4. Repository Interfaces & Implementations

### 4.1 Interface Definitions (`packages/database/src/interfaces/social.interface.ts`)

```typescript
import type {
  SocialAccount,
  CreateSocialAccountInput,
  UpdateSocialAccountInput,
  OAuthCredentialRecord,
  InsertCredentialInput,
  CredentialStatus,
  OAuthStateRecord,
  RevocationReconciliationRecord,
  InsertRevocationReconciliationInput,
} from '@infloura/schemas';

export interface ListSocialAccountsOptions {
  status?: string;
  provider?: string;
  limit?: number;
  offset?: number;
}

export interface ISocialAccountRepository {
  createAccount(input: CreateSocialAccountInput): Promise<SocialAccount>;
  getById(id: string, workspaceId: string): Promise<SocialAccount | null>;
  getByProviderAccountId(
    provider: string,
    providerAccountId: string,
    workspaceId: string
  ): Promise<SocialAccount | null>;
  listByWorkspace(
    workspaceId: string,
    options?: ListSocialAccountsOptions
  ): Promise<SocialAccount[]>;
  updateAccount(
    id: string,
    workspaceId: string,
    updates: UpdateSocialAccountInput
  ): Promise<SocialAccount>;
  deleteAccount(id: string, workspaceId: string): Promise<boolean>;
}

export interface ICredentialVaultRepository {
  insertCredential(input: InsertCredentialInput): Promise<OAuthCredentialRecord>;
  getBySocialAccountId(
    socialAccountId: string,
    workspaceId: string
  ): Promise<OAuthCredentialRecord | null>;
  getById(id: string, workspaceId: string): Promise<OAuthCredentialRecord | null>;
  updateStatus(
    id: string,
    workspaceId: string,
    status: CredentialStatus,
    expectedVersion: number
  ): Promise<boolean>;
  deleteCredential(id: string, workspaceId: string): Promise<boolean>;

  // Revocation Reconciliations (Permanent Audit Log)
  inscribeRevocationReconciliation(
    input: InsertRevocationReconciliationInput
  ): Promise<RevocationReconciliationRecord>;
  listRevocationReconciliations(
    workspaceId: string,
    credentialId?: string
  ): Promise<RevocationReconciliationRecord[]>;
}
```

### 4.2 Concrete Repository Specifications
1. **`SqliteSocialAccountRepository` (`packages/database/src/repositories/social-account.repository.ts`):**
   - Bound to `DatabaseInstance` holding `better-sqlite3` and Drizzle client.
   - Enforces `WHERE workspace_id = :workspaceId` on every query without exception.
   - Generates IDs with `soc_` prefix (`soc_${crypto.randomUUID()}`).
   - Timestamps generated synchronously inside transactions via `new Date().toISOString()`.
2. **`SqliteCredentialVaultRepository` (`packages/database/src/repositories/credential-vault.repository.ts`):**
   - Generates IDs with `crd_` prefix (`crd_${crypto.randomUUID()}`).
   - Asserts `workspace_id` scoping on every retrieval and mutation.
   - Enforces optimistic version verification in `updateStatus`:
     ```sql
     UPDATE oauth_credentials 
     SET status = :status, version = version + 1, updated_at = :nowIso
     WHERE id = :id AND workspace_id = :workspaceId AND version = :expectedVersion;
     ```
   - Inscribes reconciliations with `rec_` prefix (`rec_${crypto.randomUUID()}`) into `credential_revocation_reconciliations`.

### 4.3 Explicit Deferral of Token Mutation & Lease Fencing to Phase 4

Phase 1 provides the foundational credential persistence contracts (`insertCredential`, `getById`, `getBySocialAccountId`, `deleteCredential`) and optimistic concurrency state updates (`updateStatus`).

**Token Rotation & Encrypted Payload Mutation are Strictly Deferred to Phase 4:**
- **No Incomplete Mutation API in Phase 1:** Phase 1 intentionally does NOT introduce an incomplete `updateTokens` method. An API that merely accepts caller-supplied tokens or an optional caller-supplied lease token would fail to enforce distributed lease fencing invariants.
- **Phase 4 Fencing Contract:** When Phase 4 implements the proactive refresh lease manager daemon (`CredentialRefreshLeaseManager`), it must define an atomic token mutation contract incorporating:
  1. **Authoritative Timestamping:** Token expiry and timestamps must be validated against authoritative server/system clock time to reject clock-drift vulnerabilities.
  2. **Lease Token & Epoch Fencing:** Token updates must assert an active, held lease token (`lease_token = :leaseToken`), matching epoch (`lease_epoch = :leaseEpoch`), and unexpired lease deadline (`lease_expires_at > :nowIso`). A caller-supplied optional lease token alone is strictly insufficient fencing.
  3. **Credential Version CAS:** Mutation must atomically increment version (`version = version + 1 WHERE version = :expectedVersion`).
  4. **Finding A Quarantine Invariant:** If provider-side refresh succeeds but local database token mutation encounters a fencing rejection or unrecoverable error, the daemon must immediately transition the credential to `REFRESH_DESYNC_QUARANTINE` to prevent silent token leakage or split-brain rotation states.
- **Zero Phase 4 Implementation in Phase 1:** None of these lease management, daemon worker, or fenced token rotation mechanisms are implemented in Phase 1.

### 4.4 OAuth State Persistence Ownership & Atomic Consumption Boundary

Phase 1 creates the `oauth_states` relational table schema, DDL definition, and domain Zod schema (`OAuthStateRecordSchema`).

**Phase 2 Ownership & Atomic Single-Use Consumption Contract:**
- **No Premature Repository in Phase 1:** Phase 1 does NOT introduce a standalone `IOAuthStateRepository` interface. Introducing a repository interface in Phase 1 would create redundant abstraction layers before the Phase 2 PKCE engine exists.
- **Phase 2 Ownership:** `OAuthStateService` in Phase 2 owns all runtime persistence operations for `oauth_states` (state nonce issuance, PKCE verifier encryption/decryption, lifetime pruning, and callback verification).
- **Atomic Single-Use State Consumption:** In Phase 2, `OAuthStateService` will consume OAuth states via an atomic compare-and-swap update equivalent to:
  ```sql
  UPDATE oauth_states 
  SET is_consumed = 1 
  WHERE nonce = :nonce AND is_consumed = 0 AND expires_at > :nowIso;
  ```
  The service must verify that exactly one eligible record was updated (`changes === 1`). If zero rows are affected, the state is either nonexistent, expired, or previously consumed (replay attack), and the OAuth callback must fail-closed immediately.

---

## 5. DDL Migration & Canonical Initialization Strategy

### 5.1 Migration Implementation (`packages/database/src/migrations/step5d-social-migration.ts`)
The migration is encapsulated in a standalone idempotent function matching the Step 70 and Step 72 patterns:

```typescript
import type Database from 'better-sqlite3';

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
```

### 5.2 Canonical Database Initialization Registration (`packages/database/src/client.ts`)

To ensure that the social integrations schema is automatically available across all runtime execution paths without requiring manual migration invocations, `migrateSocialIntegrations` must be registered in the canonical `initializeSchema(client)` function in `packages/database/src/client.ts`.

**Verified Initialization Sequence & Placement:**
Currently, `initializeSchema` executes the following sequence:
1. `client.exec(...)`: Creates foundational core tables (`raw_signals`, `trends`, `marketing_opportunities`, `content_drafts`, `approvals`, `instaflow_outbox_events`, `marketing_cycles`, `marketing_cycle_locks`, `worker_process_leases`, etc.).
2. `migrateStep70()`: Idempotently migrates lease epoch, stream epoch, and cycle lock fencing columns.
3. `migrateStep70Unit5(sqlite)`: Idempotently migrates outbox claim tokens and fencing triggers.
4. `migrateHermesUnit2BrandMemory(sqlite)`: Idempotently creates brand memory and persona tables.
5. `migrateStep72KnowledgeVault(sqlite)`: Idempotently creates FTS5 knowledge vault tables and synchronization triggers.
6. **New Step 5D Phase 1 Placement:** At the conclusion of `initializeSchema`, invoke:
   ```typescript
   migrateSocialIntegrations(sqlite);
   ```

**Architectural & Invariant Guarantees:**
- **Preserved Migration Order:** Invoking `migrateSocialIntegrations(sqlite)` after Step 72 preserves the chronological and logical migration sequence, ensuring all core system tables exist before social integration tables are mounted.
- **Connection Reuse:** Uses the existing SQLite connection instance (`sqlite`) already resolved and validated at the beginning of `initializeSchema`, requiring zero additional connection lifecycles or pragma re-configurations.
- **Comprehensive Runtime Coverage:** Normal API startup (`apps/api/src/launcher.ts`), standalone background worker startup (`apps/worker/src/index.ts`), and repository test runs (`packages/database/src/test-repositories.ts`) all route through `initializeSchema(client)`. Wiring the migration here ensures all production and test environments receive the social schema automatically.
- **Single Source of Truth (No Duplication):** The migration is executed exclusively within `initializeSchema(client)` (plus dedicated offline migration unit tests). It is not duplicated across other entry points.
- **Strict Idempotency:** Because `migrateSocialIntegrations` uses `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` inside an atomic transaction, repeated calls across restarts or re-initializations are completely safe no-ops.

### 5.3 Rollback & Recovery Strategy
- Rollback DDL:
  ```sql
  DROP TABLE IF EXISTS credential_revocation_reconciliations;
  DROP TABLE IF EXISTS oauth_states;
  DROP TABLE IF EXISTS oauth_credentials;
  DROP TABLE IF EXISTS social_accounts;
  ```
- Because Phase 1 introduces brand new tables with zero changes to existing core tables (`instaflow_outbox_events`, `worker_process_leases`, `marketing_cycles`), rollback of Phase 1 involves only dropping the newly introduced tables without disturbing existing schema or application state.

---

## 6. Test Suites & Verification Plan

Phase 1 implementation will be validated through two dedicated deterministic offline test suites (total: 21 tests):

### 6.1 Migration & DDL Integrity Suite (`packages/database/src/test-step5d-phase1-migration.ts`)
Total: 9 tests.
1. **Fresh Migration Test:** Runs `migrateSocialIntegrations` on a fresh SQLite database and verifies all 4 tables and 10 indexes exist.
2. **Idempotency Test:** Executes `migrateSocialIntegrations` twice consecutively; verifies zero errors.
3. **Provider Check Constraint Test:** Attempting to insert an account with `provider = 'INVALID'` throws SQLite check constraint violation.
4. **Status Check Constraint Test:** Inserting invalid account or credential status throws check constraint violation.
5. **Composite Unique Index Test:** Inserting duplicate `(workspace_id, provider, provider_account_id)` throws unique constraint violation.
6. **Composite Foreign Key Test (Success):** Inserting credential matching `social_account.id` AND `social_account.workspace_id` succeeds.
7. **Composite Foreign Key Rejection (Tenant Mismatch):** Inserting credential with valid `social_account_id` but *mismatched* `workspace_id` throws SQLite foreign key violation.
8. **Rollback Script Test:** Executes rollback DDL and confirms clean schema removal.
9. **Migration Transaction Rollback on Failure Injection:** Deliberately injects a statement failure midway through migration using non-invasive test-level method interception (`sqlite.exec`) without any production test hooks; verifies that:
   - The `sqlite.transaction` wrapper aborts and rolls back completely.
   - All four social tables (`social_accounts`, `oauth_credentials`, `oauth_states`, `credential_revocation_reconciliations`) are completely absent from `sqlite_master` after rollback.
   - Zero partial schema artifacts remain in the database.
   - The test database connection remains fully operational and usable immediately after the aborted transaction (verified by creating and querying an independent test table).

### 6.2 Repositories & Tenant Isolation Suite (`packages/database/src/test-step5d-phase1-repository.ts`)
Total: 12 tests.
1. **Account CRUD:** Creates, retrieves, updates, and lists social accounts.
2. **Tenant Isolation (Accounts):** Workspace A cannot retrieve or list accounts belonging to Workspace B.
3. **Duplicate Account Prevention:** Creating duplicate provider account in same workspace throws duplicate error.
4. **Credential Insertion & Retrieval:** Successfully stores encrypted token metadata and retrieves by account ID.
5. **Tenant Isolation (Credentials):** Workspace A cannot query or mutate credentials of Workspace B.
6. **Optimistic Version CAS Update:** `updateStatus` succeeds when `expectedVersion` matches; increments `version`.
7. **CAS Mismatch Rejection:** `updateStatus` returns `false` (zero rows updated) when `expectedVersion` does not match.
8. **Cascading Credential Deletion:** Deleting a `social_account` cascades to automatically delete its associated `oauth_credentials` record.
9. **Permanent Audit Retention:** Deleting an `oauth_credentials` record leaves all related `credential_revocation_reconciliations` rows intact.
10. **System Actor Reconciliation:** Inscribing reconciliation with `actor_type = 'SYSTEM'` and `actor_id = 'SYSTEM:worker:revocation_daemon'` succeeds.
11. **Human Actor Reconciliation:** Inscribing reconciliation with `actor_type = 'HUMAN'` and `actor_id = 'usr_operator_123'` succeeds.
12. **Secret-Free Diagnostic Inspection:** Asserts `details` column parses valid JSON containing zero plaintext secrets.

---

## 7. Working-Tree Protection & File Collision Plan

### 7.1 Existing Dirty Files Inventory (78 Tracked, 37 Untracked)
The working tree contains 78 modified tracked files (1 staged: `apps/api/src/launcher.ts`; 77 unstaged) and 37 untracked entries from Steps 51–57, Step 70, Step 71, Step 72, and this planning document.
**Zero existing files may be reset, formatted, or cleaned.**

### 7.2 File Footprint for Phase 1

```
+---------------------------------------------------------------------------------------------------+
|                               PHASE 1 FILE FOOTPRINT BREAKDOWN                                    |
+---------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  [NEW FILES TO CREATE] (8 files)                                                                  |
|  ├── packages/schemas/src/social.ts                                                               |
|  ├── packages/database/src/schema/social.ts                                                       |
|  ├── packages/database/src/interfaces/social.interface.ts                                         |
|  ├── packages/database/src/repositories/social-account.repository.ts                             |
|  ├── packages/database/src/repositories/credential-vault.repository.ts                           |
|  ├── packages/database/src/migrations/step5d-social-migration.ts                                 |
|  ├── packages/database/src/test-step5d-phase1-migration.ts (9 tests)                               |
|  └── packages/database/src/test-step5d-phase1-repository.ts (12 tests)                             |
|                                                                                                   |
|  [EXISTING BARREL FILES TO MODIFY (APPEND-ONLY)] (5 files)                                        |
|  ├── packages/schemas/src/index.ts          -> Append: export * from './social.js';               |
|  ├── packages/database/src/schema/index.ts   -> Append: export * from './social.js';               |
|  ├── packages/database/src/interfaces/index.ts -> Append: export * from './social.interface.js';    |
|  ├── packages/database/src/repositories/index.ts -> Append: export * from './social-account...';  |
|  └── packages/database/src/index.ts         -> Append: export { migrateSocialIntegrations }...    |
|                                                                                                   |
|  [CANONICAL INITIALIZATION TO MODIFY (SEMANTIC INSERTION)] (1 file)                               |
|  └── packages/database/src/client.ts        -> Import & call migrateSocialIntegrations(sqlite)     |
|                                                in initializeSchema(client) after Step 72          |
|                                                                                                   |
|  [TEST RUNNER TO MODIFY (APPEND-ONLY)] (1 file)                                                   |
|  └── scripts/run-all-tests.ts               -> Register Phase 1 test suites at end of list        |
|                                                                                                   |
+---------------------------------------------------------------------------------------------------+
```

### 7.3 Collision Prevention Rules
1. In all 5 modified barrel files, modifications are strictly **append-only at the bottom of the file**.
2. In `packages/database/src/client.ts`, add the import from `./migrations/step5d-social-migration.js` and insert `migrateSocialIntegrations(sqlite);` at the end of `initializeSchema` after `migrateStep72KnowledgeVault(sqlite);`. Never reorder or alter existing lines.
3. In `scripts/run-all-tests.ts`, append the 2 new Phase 1 test suite definitions at the end of the `suites` array.
4. Never format or lint the entire file.
5. No exports or imports from Steps 51–57 or Steps 70–72 may be removed or rearranged.

---

## 8. Exact Acceptance Criteria for Phase 1

1. **Compilation Cleanliness:** `pnpm -r run build` or `tsc -b` passes with zero errors across `@infloura/schemas` and `@infloura/database`.
2. **Migration Success:** `runStep5dPhase1MigrationTests()` executes **9/9 tests passed** (including transaction failure-injection rollback).
3. **Composite Foreign Key Enforced:** Direct SQLite query inserting mismatched `workspace_id` into `oauth_credentials` fails with foreign key violation.
4. **Repository & Isolation Success:** `runStep5dPhase1RepositoryTests()` executes **12/12 tests passed**.
5. **Cascading Deletion Verified:** Deleting `social_accounts` deletes `oauth_credentials`.
6. **Audit Retention Verified:** Deleting `oauth_credentials` retains all `credential_revocation_reconciliations` rows.
7. **Canonical Database Initialization Verified:** Calling `initializeSchema(instance)` in `packages/database/src/client.ts` automatically creates all 4 social tables on fresh databases.
8. **Regression Invariant:** All existing 76 test suites in `scripts/run-all-tests.ts` continue to pass without regression; total test assertions advance from 1,251 to **1,272 tests** across **78 test suites**.
9. **Working Tree Cleanliness:** Pre-existing 78 modified files and 37 untracked files remain intact.

---

## 9. Unresolved Decisions & Assumptions

1. **Instagram Direct Meta OAuth Custody:** Confirmed deferred. Phase 1 schema supports only `'YOUTUBE'` and `'LINKEDIN'`. Instagram remains on the InstaFlow M2M client.
2. **Encrypted Token Columns:** In Phase 1, repository tests insert synthetic encrypted ciphertext, IV, and tag strings. The actual runtime encryption vault (`Aes256GcmVault`) is implemented in Phase 2.
3. **Token Mutation & Refresh Lease Fencing:** Confirmed deferred to Phase 4. Phase 1 provides credential persistence and status CAS only.
4. **OAuth State Lifecycle:** Confirmed owned by Phase 2 `OAuthStateService` with atomic single-use conditional CAS consumption.
5. **₹0 Incremental Cost Target:** Maintained. SQLite WAL, local disk storage, zero cloud dependencies.

---

## 10. Final Report Summary

- **Task ID:** `INFLOURA-STEP5D-PHASE1-PLAN-001`
- **Revision:** Revision 2.0 (Post-Audit Corrections Applied)
- **Verified Baseline:** Branch `main` at `9d2a7c0`, 78 modified tracked files, 37 untracked files.
- **Inspected Files:** `packages/database/src/client.ts`, `packages/database/src/schema/*`, `packages/database/src/repositories/*`, `packages/schemas/src/*`.
- **Proposed Footprint:** 8 new files, 6 modified package files, 1 test runner registration (total 7 modified files during implementation).
- **Test Invariants:** 21 new tests (9 migration + 12 repository) added to the monorepo test suite (advancing to 1,272 tests across 78 suites).
- **Final Verdict:** **`READY FOR IMPLEMENTATION AUTHORIZATION`**
