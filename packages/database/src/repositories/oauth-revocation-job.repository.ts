import crypto from 'node:crypto';
import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  IOAuthRevocationJobRepository,
  EnqueueRevocationJobParams,
  RevocationCompletionResult,
} from '../interfaces/oauth-revocation-job.interface.js';
import type { ClockFn } from '../interfaces/oauth-credential.interface.js';
import type { OAuthVaultRevocationJobRow } from '../schema/oauth.js';

export class RevocationLeaseFencedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RevocationLeaseFencedError';
  }
}

export interface OAuthRevocationJobRepositoryOptions {
  clock?: ClockFn;
}

export class SqliteOAuthRevocationJobRepository implements IOAuthRevocationJobRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: ClockFn;

  constructor(
    instanceOrDb: DatabaseInstance | SqliteDatabase,
    options?: OAuthRevocationJobRepositoryOptions
  ) {
    if ('sqlite' in instanceOrDb) {
      this.sqlite = instanceOrDb.sqlite;
    } else {
      this.sqlite = instanceOrDb;
    }
    this.clock = options?.clock ?? (() => new Date().toISOString());
  }

  async enqueueJob(params: EnqueueRevocationJobParams): Promise<OAuthVaultRevocationJobRow> {
    const rawDb = this.sqlite;
    const id = params.id || `revjob_${crypto.randomUUID()}`;
    const attempts = params.attempts ?? 0;
    const maxAttempts = params.maxAttempts ?? 5;

    const tx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const nextRetryAt = params.nextRetryAt || lockAcquiredNow;

      const insertStmt = rawDb.prepare(`
        INSERT INTO oauth_vault_revocation_jobs (
          id, credential_id, workspace_id, platform, account_reference,
          expected_credential_version, encrypted_token_to_revoke, token_iv, token_auth_tag,
          token_key_version, token_type, status, attempts, max_attempts, next_retry_at,
          last_error, lease_owner, lease_expires_at, lease_token, terminal_retention_until,
          created_at, updated_at
        ) VALUES (
          @id, @credentialId, @workspaceId, @platform, @accountReference,
          @expectedCredentialVersion, @encryptedTokenToRevoke, @tokenIv, @tokenAuthTag,
          @tokenKeyVersion, @tokenType, 'PENDING', @attempts, @maxAttempts, @nextRetryAt,
          NULL, NULL, NULL, 0, NULL,
          @now, @now
        );
      `);

      insertStmt.run({
        id,
        credentialId: params.credentialId,
        workspaceId: params.workspaceId,
        platform: params.platform,
        accountReference: params.accountReference,
        expectedCredentialVersion: params.expectedCredentialVersion,
        encryptedTokenToRevoke: params.encryptedTokenToRevoke,
        tokenIv: params.tokenIv,
        tokenAuthTag: params.tokenAuthTag,
        tokenKeyVersion: params.tokenKeyVersion,
        tokenType: params.tokenType,
        attempts,
        maxAttempts,
        nextRetryAt,
        now: lockAcquiredNow,
      });

      const selectStmt = rawDb.prepare('SELECT * FROM oauth_vault_revocation_jobs WHERE id = ?');
      const row = selectStmt.get(id) as any;
      return this.mapJobRow(row);
    });

    return tx.immediate();
  }

  async claimNextDueJob(
    workerId: string,
    leaseDurationMs = 60_000
  ): Promise<OAuthVaultRevocationJobRow | null> {
    const rawDb = this.sqlite;
    const claimTx = rawDb.transaction((): OAuthVaultRevocationJobRow | null => {
      const lockAcquiredNow = this.clock();
      const leaseExpiresAt = new Date(new Date(lockAcquiredNow).getTime() + leaseDurationMs).toISOString();

      // Find one due candidate (PENDING or CLAIMED with expired lease)
      const findStmt = rawDb.prepare(`
        SELECT id FROM oauth_vault_revocation_jobs
        WHERE (status = 'PENDING' OR (status = 'CLAIMED' AND lease_expires_at <= @lockAcquiredNow))
          AND next_retry_at <= @lockAcquiredNow
        ORDER BY next_retry_at ASC
        LIMIT 1;
      `);

      const candidate = findStmt.get({ lockAcquiredNow }) as { id: string } | undefined;
      if (!candidate) return null;

      // Claim it atomically with incremented lease_token
      const updateStmt = rawDb.prepare(`
        UPDATE oauth_vault_revocation_jobs
        SET
          status = 'CLAIMED',
          lease_owner = @workerId,
          lease_expires_at = @leaseExpiresAt,
          lease_token = lease_token + 1,
          updated_at = @lockAcquiredNow
        WHERE id = @jobId
          AND (status = 'PENDING' OR (status = 'CLAIMED' AND lease_expires_at <= @lockAcquiredNow))
          AND next_retry_at <= @lockAcquiredNow;
      `);

      const res = updateStmt.run({
        jobId: candidate.id,
        workerId,
        leaseExpiresAt,
        lockAcquiredNow,
      });

      if (res.changes !== 1) return null;

      const row = rawDb.prepare('SELECT * FROM oauth_vault_revocation_jobs WHERE id = ?').get(candidate.id) as any;
      return this.mapJobRow(row);
    });

    return claimTx.immediate();
  }

  async completeJobAtomic(
    job: OAuthVaultRevocationJobRow,
    workerId: string
  ): Promise<RevocationCompletionResult> {
    const rawDb = this.sqlite;
    const completeTx = rawDb.transaction((): RevocationCompletionResult => {
      // 1. Lock is acquired: generate fresh timestamp strictly inside callback via repository clock
      const lockAcquiredNow = this.clock();

      // 2. Fenced Job Completion & Immediate Token Snapshot Scrubbing
      const completeJobStmt = rawDb.prepare(`
        UPDATE oauth_vault_revocation_jobs
        SET
          status = 'COMPLETED',
          encrypted_token_to_revoke = '',
          token_iv = '',
          token_auth_tag = '',
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = @lockAcquiredNow
        WHERE id = @jobId
          AND status = 'CLAIMED'
          AND lease_owner = @workerId
          AND lease_token = @leaseToken
          AND lease_expires_at > @lockAcquiredNow;
      `);

      const jobRes = completeJobStmt.run({
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        lockAcquiredNow,
      });

      if (jobRes.changes !== 1) {
        throw new RevocationLeaseFencedError(
          `Revocation job ${job.id} lease expired or stolen during completion.`
        );
      }

      // 3. Query Current Credential State for Explicit Outcome Resolution
      const credRow = rawDb.prepare(`
        SELECT id, status, credential_version
        FROM oauth_vault_credentials
        WHERE id = @credentialId
      `).get({ credentialId: job.credentialId }) as { id: string; status: string; credential_version: number } | undefined;

      // OUTCOME 1: Matching Pending Credential
      if (credRow && credRow.status === 'REVOCATION_PENDING' && credRow.credential_version === job.expectedCredentialVersion) {
        rawDb.prepare(`
          UPDATE oauth_vault_credentials
          SET
            status = 'REVOKED',
            encrypted_access_token = '',
            access_token_iv = '',
            access_token_auth_tag = '',
            encrypted_refresh_token = NULL,
            refresh_token_iv = NULL,
            refresh_token_auth_tag = NULL,
            credential_version = credential_version + 1,
            lease_owner = NULL,
            lease_expires_at = NULL,
            lease_purpose = NULL,
            updated_at = @lockAcquiredNow
          WHERE id = @credentialId
            AND credential_version = @expectedCredentialVersion
            AND status = 'REVOCATION_PENDING';
        `).run({
          credentialId: job.credentialId,
          expectedCredentialVersion: job.expectedCredentialVersion,
          lockAcquiredNow,
        });

        return {
          outcome: 'CREDENTIAL_REVOKED_AND_SCRUBBED',
          jobId: job.id,
          credentialId: job.credentialId,
        };
      }

      // OUTCOME 2: Reconnected or Active Credential (ANY version relation: >, ==, <)
      if (credRow && credRow.status === 'ACTIVE') {
        const reconnectNote = credRow.credential_version > job.expectedCredentialVersion
          ? `RECONNECTED_PRESERVED_ACTIVE_VERSION_${credRow.credential_version}`
          : `ACTIVE_CREDENTIAL_PRESERVED_VERSION_${credRow.credential_version}_EXPECTED_${job.expectedCredentialVersion}`;

        rawDb.prepare(`
          UPDATE oauth_vault_revocation_jobs
          SET last_error = @reconnectNote, updated_at = @lockAcquiredNow
          WHERE id = @jobId;
        `).run({
          jobId: job.id,
          reconnectNote,
          lockAcquiredNow,
        });

        // INVARIANT: oauth_vault_credentials is NEVER modified. Zero columns touched.
        return {
          outcome: 'RECONNECTED_PRESERVED_JOB_COMPLETED',
          jobId: job.id,
          credentialId: job.credentialId,
          details: {
            activeVersion: credRow.credential_version,
            expectedVersion: job.expectedCredentialVersion,
          },
        };
      }

      // OUTCOME 3: Unexpected Version Mismatch while still Pending
      if (credRow && credRow.status === 'REVOCATION_PENDING' && credRow.credential_version !== job.expectedCredentialVersion) {
        const errorMsg = `RECONCILIATION_VERSION_MISMATCH: expected ${job.expectedCredentialVersion}, found ${credRow.credential_version}`;

        // Authoritative 30-day terminal retention window derived strictly from write-lock acquisition:
        const retentionUntil = new Date(
          new Date(lockAcquiredNow).getTime() + 30 * 86_400_000
        ).toISOString();

        rawDb.prepare(`
          UPDATE oauth_vault_credentials
          SET
            status = 'REVOCATION_FAILED_TERMINAL',
            encrypted_access_token = '',
            access_token_iv = '',
            access_token_auth_tag = '',
            encrypted_refresh_token = NULL,
            refresh_token_iv = NULL,
            refresh_token_auth_tag = NULL,
            terminal_retention_until = @retentionUntil,
            revocation_last_error = @errorMsg,
            credential_version = credential_version + 1,
            lease_owner = NULL,
            lease_expires_at = NULL,
            lease_purpose = NULL,
            updated_at = @lockAcquiredNow
          WHERE id = @credentialId
            AND status = 'REVOCATION_PENDING';
        `).run({
          credentialId: job.credentialId,
          errorMsg,
          retentionUntil,
          lockAcquiredNow,
        });

        rawDb.prepare(`
          UPDATE oauth_vault_revocation_jobs
          SET last_error = @errorMsg,
              terminal_retention_until = @retentionUntil,
              updated_at = @lockAcquiredNow
          WHERE id = @jobId;
        `).run({ jobId: job.id, errorMsg, retentionUntil, lockAcquiredNow });

        return {
          outcome: 'RECONCILIATION_VERSION_MISMATCH_TERMINATED',
          jobId: job.id,
          credentialId: job.credentialId,
          details: {
            expectedVersion: job.expectedCredentialVersion,
            foundVersion: credRow.credential_version,
            terminalRetentionUntil: retentionUntil,
          },
        };
      }

      // OUTCOME 4: Missing Credential or Unexpected Non-Active Status
      const foundStatus = credRow?.status ?? 'NOT_FOUND';
      const orphanNote = `RECONCILIATION_ORPHANED_CREDENTIAL_STATUS_${foundStatus}`;

      rawDb.prepare(`
        UPDATE oauth_vault_revocation_jobs
        SET last_error = @orphanNote, updated_at = @lockAcquiredNow
        WHERE id = @jobId;
      `).run({ jobId: job.id, orphanNote, lockAcquiredNow });

      // Defense-in-depth: Strictly barred from updating ACTIVE credentials
      if (credRow && credRow.status !== 'ACTIVE') {
        rawDb.prepare(`
          UPDATE oauth_vault_credentials
          SET revocation_last_error = @orphanNote, updated_at = @lockAcquiredNow
          WHERE id = @credentialId
            AND status != 'ACTIVE';
        `).run({ credentialId: job.credentialId, orphanNote, lockAcquiredNow });
      }

      return {
        outcome: 'ORPHANED_JOB_COMPLETED_SAFELY',
        jobId: job.id,
        credentialId: job.credentialId,
        details: { foundStatus },
      };
    });

    return completeTx.immediate();
  }

  async retryJob(
    job: OAuthVaultRevocationJobRow,
    workerId: string,
    nextRetryAt: string,
    errorMessage: string
  ): Promise<boolean> {
    const rawDb = this.sqlite;
    const retryTx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const sanitizedError = errorMessage.slice(0, 500);

      const res = rawDb.prepare(`
        UPDATE oauth_vault_revocation_jobs
        SET
          status = 'PENDING',
          attempts = attempts + 1,
          next_retry_at = @nextRetryAt,
          last_error = @sanitizedError,
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = @lockAcquiredNow
        WHERE id = @jobId
          AND status = 'CLAIMED'
          AND lease_owner = @workerId
          AND lease_token = @leaseToken
          AND lease_expires_at > @lockAcquiredNow;
      `).run({
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        nextRetryAt,
        sanitizedError,
        lockAcquiredNow,
      });

      return res.changes === 1;
    });

    return retryTx.immediate();
  }

  async failTerminalJob(
    job: OAuthVaultRevocationJobRow,
    workerId: string,
    errorMessage: string,
    retentionDurationDays = 30
  ): Promise<boolean> {
    const rawDb = this.sqlite;
    const failTerminalTx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const retentionUntil = new Date(
        new Date(lockAcquiredNow).getTime() + retentionDurationDays * 86_400_000
      ).toISOString();
      const sanitizedError = errorMessage.slice(0, 500);

      // 1. Fenced Job Terminal Transition
      const jobRes = rawDb.prepare(`
        UPDATE oauth_vault_revocation_jobs
        SET
          status = 'FAILED_TERMINAL',
          attempts = attempts + 1,
          last_error = @sanitizedError,
          terminal_retention_until = @retentionUntil,
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = @lockAcquiredNow
        WHERE id = @jobId
          AND status = 'CLAIMED'
          AND lease_owner = @workerId
          AND lease_token = @leaseToken
          AND lease_expires_at > @lockAcquiredNow;
      `).run({
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        sanitizedError,
        retentionUntil,
        lockAcquiredNow,
      });

      if (jobRes.changes !== 1) {
        throw new RevocationLeaseFencedError(
          `Revocation job ${job.id} lease expired or stolen during terminal failure.`
        );
      }

      // 2. Conditional Credential Terminal Transition
      // INVARIANT: Matches ONLY original pending version!
      // If reconnected (status='ACTIVE' or version > expectedVersion), changes === 0 (Untouched!)
      const credRes = rawDb.prepare(`
        UPDATE oauth_vault_credentials
        SET
          status = 'REVOCATION_FAILED_TERMINAL',
          terminal_retention_until = @retentionUntil,
          revocation_attempts = revocation_attempts + 1,
          revocation_last_error = @sanitizedError,
          lease_owner = NULL,
          lease_expires_at = NULL,
          lease_purpose = NULL,
          updated_at = @lockAcquiredNow
        WHERE id = @credentialId
          AND credential_version = @expectedCredentialVersion
          AND status = 'REVOCATION_PENDING';
      `).run({
        credentialId: job.credentialId,
        expectedCredentialVersion: job.expectedCredentialVersion,
        retentionUntil,
        sanitizedError,
        lockAcquiredNow,
      });

      if (credRes.changes === 0) {
        // Credential was reconnected or altered: record durable audit record on job
        rawDb.prepare(`
          UPDATE oauth_vault_revocation_jobs
          SET last_error = last_error || ' [RECONNECTED_CREDENTIAL_PRESERVED]', updated_at = @lockAcquiredNow
          WHERE id = @jobId;
        `).run({ jobId: job.id, lockAcquiredNow });
      }

      return true;
    });

    return failTerminalTx.immediate();
  }

  async recoverStrandedJobs(): Promise<number> {
    const rawDb = this.sqlite;
    const tx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const res = rawDb.prepare(`
        UPDATE oauth_vault_revocation_jobs
        SET
          status = 'PENDING',
          lease_owner = NULL,
          lease_expires_at = NULL,
          updated_at = @lockAcquiredNow
        WHERE status = 'CLAIMED'
          AND lease_expires_at <= @lockAcquiredNow;
      `).run({ lockAcquiredNow });

      return res.changes;
    });

    return tx.immediate();
  }

  async cleanupExpiredTerminalJobs(): Promise<number> {
    const rawDb = this.sqlite;
    const tx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const res = rawDb.prepare(`
        UPDATE oauth_vault_revocation_jobs
        SET
          encrypted_token_to_revoke = '',
          token_iv = '',
          token_auth_tag = '',
          updated_at = @lockAcquiredNow
        WHERE status = 'FAILED_TERMINAL'
          AND terminal_retention_until IS NOT NULL
          AND terminal_retention_until <= @lockAcquiredNow
          AND encrypted_token_to_revoke != '';
      `).run({ lockAcquiredNow });

      return res.changes;
    });

    return tx.immediate();
  }

  async findById(jobId: string): Promise<OAuthVaultRevocationJobRow | null> {
    const rawDb = this.sqlite;
    const stmt = rawDb.prepare('SELECT * FROM oauth_vault_revocation_jobs WHERE id = ?');
    const row = stmt.get(jobId) as any;
    if (!row) return null;
    return this.mapJobRow(row);
  }

  async listByWorkspace(workspaceId: string): Promise<OAuthVaultRevocationJobRow[]> {
    const rawDb = this.sqlite;
    const stmt = rawDb.prepare('SELECT * FROM oauth_vault_revocation_jobs WHERE workspace_id = ? ORDER BY created_at DESC');
    const rows = stmt.all(workspaceId) as any[];
    return rows.map((r) => this.mapJobRow(r));
  }

  private mapJobRow(row: any): OAuthVaultRevocationJobRow {
    return {
      id: row.id,
      credentialId: row.credential_id,
      workspaceId: row.workspace_id,
      platform: row.platform,
      accountReference: row.account_reference,
      expectedCredentialVersion: row.expected_credential_version,
      encryptedTokenToRevoke: row.encrypted_token_to_revoke,
      tokenIv: row.token_iv,
      tokenAuthTag: row.token_auth_tag,
      tokenKeyVersion: row.token_key_version,
      tokenType: row.token_type,
      status: row.status,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      nextRetryAt: row.next_retry_at,
      lastError: row.last_error,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      leaseToken: row.lease_token,
      terminalRetentionUntil: row.terminal_retention_until,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
