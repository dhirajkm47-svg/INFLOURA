import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  type OAuthCredentialRecord,
  type InsertCredentialInput,
  type CredentialStatus,
  type RevocationReconciliationRecord,
  type InsertRevocationReconciliationInput,
  type SocialPlatform,
  type SocialAccountStatus,
  type SocialAccountSummary,
  type QuarantineReasonCode,
  QuarantineReasonCodeSchema,
  OAuthCredentialRecordSchema,
  RevocationReconciliationRecordSchema,
  SocialAccountSummarySchema,
} from '@infloura/schemas';
import type {
  ICredentialVaultRepository,
  FencedRefreshLeaseRef,
  RefreshLeaseAcquisitionResult,
  CommitRefreshedTokensInput,
  CommitRefreshedTokensResult,
  MarkRefreshDesyncQuarantineInput,
  RevocationLeaseAcquisitionResult,
  CompleteRevocationInput,
  ScheduleRevocationRetryInput,
  InitiateRevocationResult,
  RearmRevocationResult,
} from '../interfaces/social.interface.js';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';

function isTransientSqliteBusyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return (
    typeof code === 'string' &&
    (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'))
  );
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runImmediateWithBusyRetry<T>(
  sqlite: Database.Database,
  fn: () => T
): Promise<T> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return sqlite.transaction(fn).immediate();
    } catch (err: unknown) {
      if (!isTransientSqliteBusyError(err) || attempt === maxAttempts - 1) {
        throw err;
      }
      const backoffMs = 25 + attempt * 40 + Math.floor(Math.random() * 25);
      await sleepMs(backoffMs);
    }
  }
  throw new Error('Unreachable SQLITE_BUSY retry state');
}

export class SqliteCredentialVaultRepository implements ICredentialVaultRepository {
  private readonly sqlite: Database.Database;

  constructor(dbOrInstance: InflouraDatabase | DatabaseInstance | Database.Database) {
    if ('sqlite' in dbOrInstance && 'db' in dbOrInstance) {
      this.sqlite = dbOrInstance.sqlite;
    } else if (typeof (dbOrInstance as any).prepare === 'function') {
      this.sqlite = dbOrInstance as Database.Database;
    } else {
      this.sqlite = (dbOrInstance as any).$client;
    }
  }

  public async insertCredential(input: InsertCredentialInput): Promise<OAuthCredentialRecord> {
    const id = input.id ?? `crd_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const version = 1;
    const leaseEpoch = 0;

    const stmt = this.sqlite.prepare(`
      INSERT INTO oauth_credentials (
        id, social_account_id, workspace_id, key_version,
        encrypted_access_token, access_token_iv, access_token_tag,
        encrypted_refresh_token, refresh_token_iv, refresh_token_tag,
        token_expires_at, status, version, lease_token, lease_epoch, lease_expires_at,
        created_at, updated_at, revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      id,
      input.socialAccountId,
      input.workspaceId,
      input.keyVersion ?? 1,
      input.encryptedAccessToken,
      input.accessTokenIv,
      input.accessTokenTag,
      input.encryptedRefreshToken ?? null,
      input.refreshTokenIv ?? null,
      input.refreshTokenTag ?? null,
      input.tokenExpiresAt,
      input.status ?? 'ACTIVE',
      version,
      null, // lease_token
      leaseEpoch,
      null, // lease_expires_at
      nowIso,
      nowIso,
      null // revoked_at
    );

    const record = await this.getById(id, input.workspaceId);
    if (!record) {
      throw new Error(`Failed to retrieve newly inserted credential: ${id}`);
    }
    return record;
  }

  public async getBySocialAccountId(
    socialAccountId: string,
    workspaceId: string
  ): Promise<OAuthCredentialRecord | null> {
    const row = this.sqlite
      .prepare(
        'SELECT * FROM oauth_credentials WHERE social_account_id = ? AND workspace_id = ?'
      )
      .get(socialAccountId, workspaceId);

    if (!row) return null;
    return this.mapCredentialRow(row);
  }

  public async getById(id: string, workspaceId: string): Promise<OAuthCredentialRecord | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM oauth_credentials WHERE id = ? AND workspace_id = ?')
      .get(id, workspaceId);

    if (!row) return null;
    return this.mapCredentialRow(row);
  }

  public async updateStatus(
    id: string,
    workspaceId: string,
    status: CredentialStatus,
    expectedVersion: number
  ): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const revokedAt = status === 'REVOKED' ? nowIso : null;

    const stmt = this.sqlite.prepare(`
      UPDATE oauth_credentials 
      SET status = ?, 
          version = version + 1, 
          updated_at = ?,
          revoked_at = COALESCE(?, revoked_at)
      WHERE id = ? AND workspace_id = ? AND version = ?
    `);

    const info = stmt.run(status, nowIso, revokedAt, id, workspaceId, expectedVersion);
    return info.changes > 0;
  }

  public async deleteCredential(id: string, workspaceId: string): Promise<boolean> {
    const info = this.sqlite
      .prepare('DELETE FROM oauth_credentials WHERE id = ? AND workspace_id = ?')
      .run(id, workspaceId);

    return info.changes > 0;
  }

  // ---------------------------------------------------------------------------
  // Revocation Reconciliations (Permanent Audit Trail)
  // ---------------------------------------------------------------------------

  public async inscribeRevocationReconciliation(
    input: InsertRevocationReconciliationInput
  ): Promise<RevocationReconciliationRecord> {
    const id = input.id ?? `rec_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const detailsJson = JSON.stringify(input.details);

    const stmt = this.sqlite.prepare(`
      INSERT INTO credential_revocation_reconciliations (
        id, credential_id, workspace_id, target_version, actual_version,
        outcome, actor_type, actor_id, details, reconciled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      id,
      input.credentialId,
      input.workspaceId,
      input.targetVersion,
      input.actualVersion,
      input.outcome,
      input.actorType,
      input.actorId,
      detailsJson,
      nowIso
    );

    const row = this.sqlite
      .prepare(
        'SELECT * FROM credential_revocation_reconciliations WHERE id = ? AND workspace_id = ?'
      )
      .get(id, input.workspaceId);

    if (!row) {
      throw new Error(`Failed to retrieve newly inscribed reconciliation: ${id}`);
    }
    return this.mapReconciliationRow(row);
  }

  public async listRevocationReconciliations(
    workspaceId: string,
    credentialId?: string
  ): Promise<RevocationReconciliationRecord[]> {
    let sql = 'SELECT * FROM credential_revocation_reconciliations WHERE workspace_id = ?';
    const params: unknown[] = [workspaceId];

    if (credentialId) {
      sql += ' AND credential_id = ?';
      params.push(credentialId);
    }

    sql += ' ORDER BY reconciled_at DESC';

    const rows = this.sqlite.prepare(sql).all(...params);
    return rows.map((r) => this.mapReconciliationRow(r));
  }

  // ---------------------------------------------------------------------------
  // Phase 4 Lifecycle, Fenced Refresh, Revocation & Account Summaries
  // ---------------------------------------------------------------------------

  public async listDueForRefresh(params: {
    refreshBeforeIso: string;
    nowIso?: string | undefined;
    limit?: number | undefined;
  }): Promise<Array<{ credential: OAuthCredentialRecord; provider: SocialPlatform }>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const limit = Math.max(1, Math.min(params.limit ?? 25, 100));

    const rows = this.sqlite
      .prepare(
        `SELECT c.*, a.provider as account_provider
         FROM oauth_credentials c
         JOIN social_accounts a ON a.id = c.social_account_id AND a.workspace_id = c.workspace_id
         WHERE a.status = 'ACTIVE'
           AND c.encrypted_refresh_token IS NOT NULL
           AND (
             (c.status = 'ACTIVE' AND c.token_expires_at <= ?)
             OR (c.status = 'REFRESHING' AND c.lease_expires_at <= ?)
           )
         ORDER BY c.token_expires_at ASC
         LIMIT ?`
      )
      .all(params.refreshBeforeIso, nowIso, limit) as Array<any>;

    return rows.map((r) => ({
      credential: this.mapCredentialRow(r),
      provider: r.account_provider as SocialPlatform,
    }));
  }

  public async sweepExpiredRefreshlessCredentials(params?: {
    nowIso?: string | undefined;
    limit?: number | undefined;
  }): Promise<number> {
    const nowIso = params?.nowIso ?? new Date().toISOString();
    const limit = Math.max(1, Math.min(params?.limit ?? 50, 200));

    return runImmediateWithBusyRetry(this.sqlite, () => {
      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET status = 'EXPIRED',
               quarantined_at = ?,
               quarantine_reason = 'OAUTH_INVALID_GRANT_REAUTH_REQUIRED',
               version = version + 1,
               updated_at = ?
           WHERE id IN (
             SELECT id FROM oauth_credentials
             WHERE status = 'ACTIVE'
               AND encrypted_refresh_token IS NULL
               AND token_expires_at <= ?
             LIMIT ?
           )`
        )
        .run(nowIso, nowIso, nowIso, limit);

      return info.changes;
    });
  }

  public async acquireRefreshLease(params: {
    credentialId: string;
    workspaceId: string;
    leaseDurationMs: number;
    nowMs?: number | undefined;
  }): Promise<RefreshLeaseAcquisitionResult> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowMs = params.nowMs ?? Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const leaseExpiresAt = new Date(nowMs + params.leaseDurationMs).toISOString();
      const leaseToken = `rfl_${crypto.randomUUID()}`;

      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET status = 'REFRESHING',
               lease_token = ?,
               lease_epoch = lease_epoch + 1,
               lease_expires_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND encrypted_refresh_token IS NOT NULL
             AND (
               status = 'ACTIVE'
               OR (status = 'REFRESHING' AND lease_expires_at <= ?)
             )`
        )
        .run(leaseToken, leaseExpiresAt, nowIso, params.credentialId, params.workspaceId, nowIso);

      if (info.changes === 0) {
        const current = this.sqlite
          .prepare('SELECT id, encrypted_refresh_token FROM oauth_credentials WHERE id = ? AND workspace_id = ?')
          .get(params.credentialId, params.workspaceId) as { id: string; encrypted_refresh_token: string | null } | undefined;
        if (!current) {
          return { acquired: false, reason: 'NOT_FOUND' };
        }
        if (!current.encrypted_refresh_token) {
          return { acquired: false, reason: 'NO_REFRESH_TOKEN' };
        }
        return { acquired: false, reason: 'NOT_ELIGIBLE_OR_ALREADY_LEASED' };
      }

      const row = this.sqlite
        .prepare(
          `SELECT c.*, a.provider as account_provider
           FROM oauth_credentials c
           JOIN social_accounts a ON a.id = c.social_account_id AND a.workspace_id = c.workspace_id
           WHERE c.id = ? AND c.workspace_id = ?`
        )
        .get(params.credentialId, params.workspaceId) as any;

      const credential = this.mapCredentialRow(row);
      return {
        acquired: true,
        credential,
        provider: row.account_provider as SocialPlatform,
        leaseToken,
        leaseEpoch: credential.leaseEpoch,
        version: credential.version,
        leaseExpiresAt,
      };
    });
  }

  public async commitRefreshedTokens(
    input: CommitRefreshedTokensInput
  ): Promise<CommitRefreshedTokensResult> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();

      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET key_version = ?,
               encrypted_access_token = ?,
               access_token_iv = ?,
               access_token_tag = ?,
               encrypted_refresh_token = COALESCE(?, encrypted_refresh_token),
               refresh_token_iv = COALESCE(?, refresh_token_iv),
               refresh_token_tag = COALESCE(?, refresh_token_tag),
               token_expires_at = ?,
               status = 'ACTIVE',
               version = version + 1,
               lease_token = NULL,
               lease_expires_at = NULL,
               quarantined_at = NULL,
               quarantine_reason = NULL,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND status = 'REFRESHING'
             AND lease_token = ?
             AND lease_epoch = ?
             AND version = ?
             AND lease_expires_at > ?`
        )
        .run(
          input.keyVersion,
          input.encryptedAccessToken,
          input.accessTokenIv,
          input.accessTokenTag,
          input.encryptedRefreshToken ?? null,
          input.refreshTokenIv ?? null,
          input.refreshTokenTag ?? null,
          input.tokenExpiresAt,
          nowIso,
          input.credentialId,
          input.workspaceId,
          input.heldLeaseToken,
          input.expectedLeaseEpoch,
          input.expectedVersion,
          nowIso
        );

      if (info.changes === 1) {
        const updatedRow = this.sqlite
          .prepare('SELECT * FROM oauth_credentials WHERE id = ? AND workspace_id = ?')
          .get(input.credentialId, input.workspaceId);
        return { committed: true, credential: this.mapCredentialRow(updatedRow) };
      }

      const current = this.sqlite
        .prepare(
          'SELECT status, lease_token, lease_epoch, version FROM oauth_credentials WHERE id = ? AND workspace_id = ?'
        )
        .get(input.credentialId, input.workspaceId) as
        | { status: CredentialStatus; lease_token: string | null; lease_epoch: number; version: number }
        | undefined;

      if (!current) {
        return { committed: false, reason: 'SUPERSEDED_BY_RECONNECT' };
      }
      if (current.status === 'PENDING_REVOCATION' || current.status === 'REVOKED') {
        return { committed: false, reason: 'SUPERSEDED_BY_REVOCATION' };
      }
      if (
        current.lease_epoch > input.expectedLeaseEpoch ||
        current.lease_token !== input.heldLeaseToken ||
        current.version !== input.expectedVersion ||
        current.status !== 'REFRESHING'
      ) {
        return { committed: false, reason: 'STALE_WORKER_SUPERSEDED_BY_SUCCESSOR' };
      }
      return { committed: false, reason: 'LEASE_EXPIRED_UNCLAIMED' };
    });
  }

  public async markRefreshDesyncQuarantine(
    input: MarkRefreshDesyncQuarantineInput
  ): Promise<{ transitioned: boolean }> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date().toISOString();
      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET status = 'REFRESH_DESYNC_QUARANTINE',
               lease_token = NULL,
               lease_expires_at = NULL,
               quarantined_at = ?,
               quarantine_reason = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND status = 'REFRESHING'
             AND lease_token = ?
             AND lease_epoch = ?
             AND version = ?`
        )
        .run(
          nowIso,
          input.quarantineReason,
          nowIso,
          input.credentialId,
          input.workspaceId,
          input.heldLeaseToken,
          input.expectedLeaseEpoch,
          input.expectedVersion
        );

      return { transitioned: info.changes > 0 };
    });
  }

  public async releaseRefreshLeaseToActive(
    input: FencedRefreshLeaseRef
  ): Promise<{ released: boolean }> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date().toISOString();
      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET status = 'ACTIVE',
               lease_token = NULL,
               lease_expires_at = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND status = 'REFRESHING'
             AND lease_token = ?
             AND lease_epoch = ?
             AND version = ?`
        )
        .run(
          nowIso,
          input.credentialId,
          input.workspaceId,
          input.heldLeaseToken,
          input.expectedLeaseEpoch,
          input.expectedVersion
        );

      return { released: info.changes > 0 };
    });
  }

  public async markCredentialExpiredOnInvalidGrant(
    input: FencedRefreshLeaseRef
  ): Promise<{ transitioned: boolean }> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date().toISOString();
      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET status = 'EXPIRED',
               lease_token = NULL,
               lease_expires_at = NULL,
               quarantined_at = ?,
               quarantine_reason = 'OAUTH_INVALID_GRANT_REAUTH_REQUIRED',
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND status = 'REFRESHING'
             AND lease_token = ?
             AND lease_epoch = ?
             AND version = ?`
        )
        .run(
          nowIso,
          nowIso,
          input.credentialId,
          input.workspaceId,
          input.heldLeaseToken,
          input.expectedLeaseEpoch,
          input.expectedVersion
        );

      return { transitioned: info.changes > 0 };
    });
  }

  public async initiateRevocation(input: {
    accountId: string;
    workspaceId: string;
    actorId: string;
  }): Promise<InitiateRevocationResult> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date().toISOString();
      const account = this.sqlite
        .prepare('SELECT id, provider, status FROM social_accounts WHERE id = ? AND workspace_id = ?')
        .get(input.accountId, input.workspaceId) as
        | { id: string; provider: SocialPlatform; status: SocialAccountStatus }
        | undefined;

      if (!account) {
        return { state: 'ACCOUNT_NOT_FOUND' };
      }

      const cred = this.sqlite
        .prepare(
          'SELECT id, status, version FROM oauth_credentials WHERE social_account_id = ? AND workspace_id = ?'
        )
        .get(account.id, input.workspaceId) as
        | { id: string; status: CredentialStatus; version: number }
        | undefined;

      if (account.status !== 'DISCONNECTED') {
        this.sqlite
          .prepare('UPDATE social_accounts SET status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?')
          .run('DISCONNECTED', nowIso, account.id, input.workspaceId);
      }

      if (!cred) {
        return { state: 'NO_CREDENTIAL', provider: account.provider };
      }

      if (cred.status === 'REVOKED') {
        return { state: 'ALREADY_REVOKED', credentialId: cred.id, provider: account.provider };
      }

      if (cred.status === 'PENDING_REVOCATION') {
        return { state: 'PENDING_REVOCATION', credentialId: cred.id, provider: account.provider };
      }

      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET status = 'PENDING_REVOCATION',
               lease_token = NULL,
               lease_expires_at = NULL,
               revocation_attempts = 0,
               revocation_next_attempt_at = ?,
               revocation_requested_at = ?,
               revocation_requested_by = ?,
               quarantined_at = NULL,
               quarantine_reason = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND workspace_id = ? AND version = ?`
        )
        .run(nowIso, nowIso, input.actorId, nowIso, cred.id, input.workspaceId, cred.version);

      if (info.changes === 0) {
        throw new Error(`Concurrent mutation prevented initiating revocation for credential ${cred.id}.`);
      }

      return {
        state: 'INITIATED',
        credentialId: cred.id,
        provider: account.provider,
        targetVersion: cred.version + 1,
      };
    });
  }

  public async rearmRevocationRetry(input: {
    accountId: string;
    workspaceId: string;
  }): Promise<RearmRevocationResult> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date().toISOString();
      const account = this.sqlite
        .prepare('SELECT id, provider FROM social_accounts WHERE id = ? AND workspace_id = ?')
        .get(input.accountId, input.workspaceId) as
        | { id: string; provider: SocialPlatform }
        | undefined;

      if (!account) {
        return { rearmed: false, reason: 'ACCOUNT_NOT_FOUND' };
      }

      const cred = this.sqlite
        .prepare(
          'SELECT id, status, version FROM oauth_credentials WHERE social_account_id = ? AND workspace_id = ?'
        )
        .get(account.id, input.workspaceId) as
        | { id: string; status: CredentialStatus; version: number }
        | undefined;

      if (!cred) {
        return { rearmed: false, reason: 'CREDENTIAL_NOT_FOUND' };
      }
      if (cred.status !== 'PENDING_REVOCATION') {
        return { rearmed: false, reason: 'NOT_PENDING_REVOCATION' };
      }

      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET revocation_attempts = 0,
               revocation_next_attempt_at = ?,
               quarantined_at = NULL,
               quarantine_reason = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ? AND workspace_id = ? AND status = 'PENDING_REVOCATION' AND version = ?`
        )
        .run(nowIso, nowIso, cred.id, input.workspaceId, cred.version);

      if (info.changes === 0) {
        return { rearmed: false, reason: 'NOT_PENDING_REVOCATION' };
      }

      return {
        rearmed: true,
        credentialId: cred.id,
        provider: account.provider,
        version: cred.version + 1,
      };
    });
  }

  public async listDueForRevocation(params: {
    nowIso?: string | undefined;
    maxAttempts: number;
    limit?: number | undefined;
  }): Promise<Array<{ credential: OAuthCredentialRecord; provider: SocialPlatform }>> {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const limit = Math.max(1, Math.min(params.limit ?? 25, 100));

    const rows = this.sqlite
      .prepare(
        `SELECT c.*, a.provider as account_provider
         FROM oauth_credentials c
         JOIN social_accounts a ON a.id = c.social_account_id AND a.workspace_id = c.workspace_id
         WHERE c.status = 'PENDING_REVOCATION'
           AND COALESCE(c.revocation_attempts, 0) < ?
           AND c.revocation_next_attempt_at IS NOT NULL
           AND c.revocation_next_attempt_at <= ?
           AND (c.lease_token IS NULL OR c.lease_expires_at <= ?)
         ORDER BY c.revocation_next_attempt_at ASC
         LIMIT ?`
      )
      .all(params.maxAttempts, nowIso, nowIso, limit) as Array<any>;

    return rows.map((r) => ({
      credential: this.mapCredentialRow(r),
      provider: r.account_provider as SocialPlatform,
    }));
  }

  public async acquireRevocationLease(params: {
    credentialId: string;
    workspaceId: string;
    leaseDurationMs: number;
    maxAttempts: number;
    nowMs?: number | undefined;
  }): Promise<RevocationLeaseAcquisitionResult> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowMs = params.nowMs ?? Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const leaseExpiresAt = new Date(nowMs + params.leaseDurationMs).toISOString();
      const leaseToken = `rvk_${crypto.randomUUID()}`;

      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET lease_token = ?,
               lease_epoch = lease_epoch + 1,
               lease_expires_at = ?,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND status = 'PENDING_REVOCATION'
             AND COALESCE(revocation_attempts, 0) < ?
             AND (revocation_next_attempt_at IS NULL OR revocation_next_attempt_at <= ?)
             AND (lease_token IS NULL OR lease_expires_at <= ?)`
        )
        .run(
          leaseToken,
          leaseExpiresAt,
          nowIso,
          params.credentialId,
          params.workspaceId,
          params.maxAttempts,
          nowIso,
          nowIso
        );

      if (info.changes === 0) {
        const exists = this.sqlite
          .prepare('SELECT id FROM oauth_credentials WHERE id = ? AND workspace_id = ?')
          .get(params.credentialId, params.workspaceId);
        return {
          acquired: false,
          reason: exists ? 'NOT_ELIGIBLE_OR_ALREADY_LEASED' : 'NOT_FOUND',
        };
      }

      const row = this.sqlite
        .prepare(
          `SELECT c.*, a.provider as account_provider
           FROM oauth_credentials c
           JOIN social_accounts a ON a.id = c.social_account_id AND a.workspace_id = c.workspace_id
           WHERE c.id = ? AND c.workspace_id = ?`
        )
        .get(params.credentialId, params.workspaceId) as any;

      const credential = this.mapCredentialRow(row);
      return {
        acquired: true,
        credential,
        provider: row.account_provider as SocialPlatform,
        leaseToken,
        leaseEpoch: credential.leaseEpoch,
        version: credential.version,
        leaseExpiresAt,
      };
    });
  }

  public async completeRevocationCAS(
    input: CompleteRevocationInput
  ): Promise<{ finalized: boolean }> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();

      const existingMeta = this.sqlite
        .prepare(
          'SELECT revocation_requested_by, revocation_attempts FROM oauth_credentials WHERE id = ? AND workspace_id = ?'
        )
        .get(input.credentialId, input.workspaceId) as
        | { revocation_requested_by?: string | null; revocation_attempts?: number }
        | undefined;

      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET status = 'REVOKED',
               revoked_at = ?,
               encrypted_access_token = 'REVOKED',
               access_token_iv = 'REVOKED',
               access_token_tag = 'REVOKED',
               encrypted_refresh_token = NULL,
               refresh_token_iv = NULL,
               refresh_token_tag = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               quarantined_at = NULL,
               quarantine_reason = NULL,
               revocation_next_attempt_at = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND status = 'PENDING_REVOCATION'
             AND lease_token = ?
             AND lease_epoch = ?
             AND version = ?
             AND lease_expires_at > ?`
        )
        .run(
          nowIso,
          nowIso,
          input.credentialId,
          input.workspaceId,
          input.heldLeaseToken,
          input.expectedLeaseEpoch,
          input.expectedVersion,
          nowIso
        );

      if (info.changes === 0) {
        return { finalized: false };
      }

      const outcome =
        input.providerStatus === 'ALREADY_INVALID_OR_REVOKED'
          ? 'REVOCATION_ALREADY_REVOKED'
          : 'REVOCATION_COMPLETED';

      const detailsJson = JSON.stringify({
        providerRevocationSupported: input.providerRevocationSupported,
        remoteRevoked: input.remoteRevoked,
        tokenRemainsActiveUntilExpiry: input.tokenRemainsActiveUntilExpiry,
        status: input.providerStatus,
        requestedBy: existingMeta?.revocation_requested_by ?? 'UNKNOWN',
        attempts: existingMeta?.revocation_attempts ?? 0,
      });

      this.sqlite
        .prepare(
          `INSERT INTO credential_revocation_reconciliations (
             id, credential_id, workspace_id, target_version, actual_version,
             outcome, actor_type, actor_id, details, reconciled_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'SYSTEM', 'SYSTEM:worker:revocation_daemon', ?, ?)`
        )
        .run(
          `rec_${crypto.randomUUID()}`,
          input.credentialId,
          input.workspaceId,
          input.expectedVersion,
          input.expectedVersion + 1,
          outcome,
          detailsJson,
          nowIso
        );

      return { finalized: true };
    });
  }

  public async scheduleRevocationRetryOrExhaust(
    input: ScheduleRevocationRetryInput
  ): Promise<{ updated: boolean; exhausted: boolean }> {
    return runImmediateWithBusyRetry(this.sqlite, () => {
      const nowIso = new Date().toISOString();
      const quarantinedAt = input.exhausted ? nowIso : null;

      const info = this.sqlite
        .prepare(
          `UPDATE oauth_credentials
           SET revocation_attempts = COALESCE(revocation_attempts, 0) + 1,
               revocation_next_attempt_at = ?,
               quarantined_at = ?,
               quarantine_reason = ?,
               lease_token = NULL,
               lease_expires_at = NULL,
               version = version + 1,
               updated_at = ?
           WHERE id = ?
             AND workspace_id = ?
             AND status = 'PENDING_REVOCATION'
             AND lease_token = ?
             AND lease_epoch = ?
             AND version = ?`
        )
        .run(
          input.exhausted ? null : input.nextAttemptAt,
          quarantinedAt,
          input.quarantineReasonCode,
          nowIso,
          input.credentialId,
          input.workspaceId,
          input.heldLeaseToken,
          input.expectedLeaseEpoch,
          input.expectedVersion
        );

      if (info.changes === 0) {
        return { updated: false, exhausted: false };
      }

      if (input.exhausted) {
        const meta = this.sqlite
          .prepare(
            'SELECT revocation_requested_by, revocation_attempts FROM oauth_credentials WHERE id = ? AND workspace_id = ?'
          )
          .get(input.credentialId, input.workspaceId) as
          | { revocation_requested_by?: string | null; revocation_attempts?: number }
          | undefined;

        const detailsJson = JSON.stringify({
          providerRevocationSupported: input.providerRevocationSupported,
          remoteRevoked: false,
          reasonCode: input.quarantineReasonCode ?? 'REVOCATION_RETRY_EXHAUSTED',
          errorCode: input.errorCodeSummary,
          requestedBy: meta?.revocation_requested_by ?? 'UNKNOWN',
          attempts: meta?.revocation_attempts ?? 0,
        });

        this.sqlite
          .prepare(
            `INSERT INTO credential_revocation_reconciliations (
               id, credential_id, workspace_id, target_version, actual_version,
               outcome, actor_type, actor_id, details, reconciled_at
             ) VALUES (?, ?, ?, ?, ?, 'REVOCATION_PROVIDER_ERROR_QUARANTINED', 'SYSTEM', 'SYSTEM:worker:revocation_daemon', ?, ?)`
          )
          .run(
            `rec_${crypto.randomUUID()}`,
            input.credentialId,
            input.workspaceId,
            input.expectedVersion,
            input.expectedVersion + 1,
            detailsJson,
            nowIso
          );
      }

      return { updated: true, exhausted: input.exhausted };
    });
  }

  public async listAccountSummariesByWorkspace(
    workspaceId: string,
    filters?: { provider?: SocialPlatform | undefined; status?: SocialAccountStatus | undefined }
  ): Promise<SocialAccountSummary[]> {
    let sql = `
      SELECT
        a.id as account_id,
        a.workspace_id,
        a.provider,
        a.provider_account_id,
        a.display_name,
        a.status as account_status,
        a.created_at,
        a.updated_at,
        c.id as credential_id,
        c.status as credential_status,
        c.token_expires_at,
        c.revoked_at,
        c.quarantine_reason,
        c.revocation_attempts,
        (
          SELECT r.details
          FROM credential_revocation_reconciliations r
          WHERE r.credential_id = c.id AND r.workspace_id = c.workspace_id
          ORDER BY r.reconciled_at DESC
          LIMIT 1
        ) as latest_reconcile_details
      FROM social_accounts a
      LEFT JOIN oauth_credentials c
        ON c.social_account_id = a.id AND c.workspace_id = a.workspace_id
      WHERE a.workspace_id = ?
    `;
    const params: unknown[] = [workspaceId];

    if (filters?.provider) {
      sql += ' AND a.provider = ?';
      params.push(filters.provider);
    }
    if (filters?.status) {
      sql += ' AND a.status = ?';
      params.push(filters.status);
    }

    sql += ' ORDER BY a.created_at DESC';

    const rows = this.sqlite.prepare(sql).all(...params) as Array<any>;

    return rows.map((row) => {
      const provider = row.provider as SocialPlatform;
      const credStatus = (row.credential_status ?? null) as CredentialStatus | null;
      const providerRevocationSupported = provider === 'YOUTUBE';

      let remoteRevoked = false;
      if (credStatus === 'REVOKED') {
        if (typeof row.latest_reconcile_details === 'string') {
          try {
            const parsedDetails = JSON.parse(row.latest_reconcile_details) as {
              remoteRevoked?: unknown;
            };
            remoteRevoked = parsedDetails.remoteRevoked === true;
          } catch {
            remoteRevoked = false;
          }
        }
      }

      const parsedQuarantine = QuarantineReasonCodeSchema.safeParse(row.quarantine_reason);
      const quarantineReasonCode: QuarantineReasonCode | null = parsedQuarantine.success
        ? parsedQuarantine.data
        : null;

      const requiresReauth =
        credStatus === 'EXPIRED' ||
        credStatus === 'REFRESH_DESYNC_QUARANTINE' ||
        credStatus === 'REVOKED' ||
        credStatus === null;

      return SocialAccountSummarySchema.parse({
        accountId: row.account_id,
        workspaceId: row.workspace_id,
        provider,
        providerAccountId: row.provider_account_id,
        displayName: row.display_name,
        accountStatus: row.account_status,
        credentialId: row.credential_id ?? null,
        credentialStatus: credStatus,
        tokenExpiresAt: row.token_expires_at ?? null,
        revokedAt: row.revoked_at ?? null,
        requiresReauth,
        revocationPending: credStatus === 'PENDING_REVOCATION',
        providerRevocationSupported,
        remoteRevoked,
        quarantineReasonCode,
        revocationAttempts: typeof row.revocation_attempts === 'number' ? row.revocation_attempts : 0,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    });
  }

  private mapCredentialRow(row: any): OAuthCredentialRecord {
    return OAuthCredentialRecordSchema.parse({
      id: row.id,
      socialAccountId: row.social_account_id,
      workspaceId: row.workspace_id,
      keyVersion: row.key_version,
      encryptedAccessToken: row.encrypted_access_token,
      accessTokenIv: row.access_token_iv,
      accessTokenTag: row.access_token_tag,
      encryptedRefreshToken: row.encrypted_refresh_token ?? null,
      refreshTokenIv: row.refresh_token_iv ?? null,
      refreshTokenTag: row.refresh_token_tag ?? null,
      tokenExpiresAt: row.token_expires_at,
      status: row.status,
      version: row.version,
      leaseToken: row.lease_token ?? null,
      leaseEpoch: row.lease_epoch,
      leaseExpiresAt: row.lease_expires_at ?? null,
      revocationAttempts:
        typeof row.revocation_attempts === 'number' ? row.revocation_attempts : undefined,
      revocationNextAttemptAt:
        row.revocation_next_attempt_at !== undefined ? (row.revocation_next_attempt_at ?? null) : undefined,
      revocationRequestedAt:
        row.revocation_requested_at !== undefined ? (row.revocation_requested_at ?? null) : undefined,
      revocationRequestedBy:
        row.revocation_requested_by !== undefined ? (row.revocation_requested_by ?? null) : undefined,
      quarantinedAt:
        row.quarantined_at !== undefined ? (row.quarantined_at ?? null) : undefined,
      quarantineReason:
        row.quarantine_reason !== undefined
          ? (QuarantineReasonCodeSchema.safeParse(row.quarantine_reason).success
              ? (row.quarantine_reason as QuarantineReasonCode)
              : null)
          : undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      revokedAt: row.revoked_at ?? null,
    });
  }

  private mapReconciliationRow(row: any): RevocationReconciliationRecord {
    let details: Record<string, unknown> = {};
    if (typeof row.details === 'string') {
      try {
        details = JSON.parse(row.details);
      } catch {
        details = { raw: row.details };
      }
    } else if (typeof row.details === 'object' && row.details !== null) {
      details = row.details;
    }

    return RevocationReconciliationRecordSchema.parse({
      id: row.id,
      credentialId: row.credential_id,
      workspaceId: row.workspace_id,
      targetVersion: row.target_version,
      actualVersion: row.actual_version,
      outcome: row.outcome,
      actorType: row.actor_type,
      actorId: row.actor_id,
      details,
      reconciledAt: row.reconciled_at,
    });
  }
}
