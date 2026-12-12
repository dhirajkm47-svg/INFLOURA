import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  IOAuthCredentialRepository,
  UpsertCredentialParams,
  CommitRefreshedTokensParams,
  AcquireRefreshLeaseResult,
  ClockFn,
} from '../interfaces/oauth-credential.interface.js';
import type { OAuthPlatform, OAuthVaultCredentialRow, OAuthCredentialStatus } from '../schema/oauth.js';

export interface EncryptedTokenBundle {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

export interface TokenAadContext {
  workspaceId: string;
  platform: string;
  accountReference: string;
  credentialId: string;
  tokenPurpose: 'ACCESS_TOKEN' | 'REFRESH_TOKEN';
  keyVersion: number;
}

export interface IVaultCipher {
  getDefaultKeyVersion(): number;
  encrypt(plaintext: string | Buffer, aad: Buffer, keyVersion?: number): EncryptedTokenBundle;
  decrypt(bundle: EncryptedTokenBundle, aad: Buffer): Buffer;
}

export interface UpsertCredentialOptions {
  cipher?: IVaultCipher;
  buildAad?: (ctx: TokenAadContext) => Buffer;
  zeroBuffer?: (buf: Buffer) => void;
  clock?: ClockFn;
}

export class SqliteOAuthCredentialRepository implements IOAuthCredentialRepository {
  private readonly sqlite: SqliteDatabase;
  private readonly clock: ClockFn;

  constructor(
    instanceOrDb: DatabaseInstance | SqliteDatabase,
    private readonly defaultOptions?: UpsertCredentialOptions
  ) {
    if ('sqlite' in instanceOrDb) {
      this.sqlite = instanceOrDb.sqlite;
    } else {
      this.sqlite = instanceOrDb;
    }
    this.clock = defaultOptions?.clock ?? (() => new Date().toISOString());
  }

  async upsertCredentialWithPreservation(
    params: UpsertCredentialParams,
    overrideOptions?: UpsertCredentialOptions
  ): Promise<OAuthVaultCredentialRow> {
    const rawDb = this.sqlite;
    const cipher = overrideOptions?.cipher ?? this.defaultOptions?.cipher;
    const buildAad = overrideOptions?.buildAad ?? this.defaultOptions?.buildAad;
    const zeroBuffer = overrideOptions?.zeroBuffer ?? this.defaultOptions?.zeroBuffer ?? ((b: Buffer) => b.fill(0));

    if (!cipher || !buildAad) {
      throw new Error('OAuthCredentialRepository requires cipher and buildAad for atomic encrypted upsert.');
    }

    const baseTimeMs = new Date(params.now).getTime();
    if (Number.isNaN(baseTimeMs)) {
      throw new Error(`Invalid injected timestamp "now": "${params.now}"`);
    }

    const expiresAt = new Date(baseTimeMs + params.expiresInSeconds * 1000).toISOString();
    const activeKeyVersion = cipher.getDefaultKeyVersion();

    const persistTx = rawDb.transaction(() => {
      // 1. Acquire RESERVED write lock immediately; prevent concurrent reconnects or updates
      const selectStmt = rawDb.prepare(`
        SELECT *
        FROM oauth_vault_credentials
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
      `);

      const existing = selectStmt.get({
        workspaceId: params.workspaceId,
        platform: params.platform,
        accountReference: params.accountReference,
      }) as any;

      const credentialId = existing?.id ?? `creds_${crypto.randomUUID()}`;

      // Encrypt fresh access token under active key version with fresh IV
      const accessAad = buildAad({
        workspaceId: params.workspaceId,
        platform: params.platform,
        accountReference: params.accountReference,
        credentialId,
        tokenPurpose: 'ACCESS_TOKEN',
        keyVersion: activeKeyVersion,
      });
      const accessBundle = cipher.encrypt(params.freshAccessToken, accessAad, activeKeyVersion);

      let refreshBundle: EncryptedTokenBundle | null = null;
      let finalRefreshTokenExpiresAt: string | null = null;
      let requiresInteractiveRenewal = false;

      if (params.freshRefreshToken) {
        // Case A: Fresh refresh token provided by provider
        const refreshAad = buildAad({
          workspaceId: params.workspaceId,
          platform: params.platform,
          accountReference: params.accountReference,
          credentialId,
          tokenPurpose: 'REFRESH_TOKEN',
          keyVersion: activeKeyVersion,
        });
        refreshBundle = cipher.encrypt(params.freshRefreshToken, refreshAad, activeKeyVersion);

        if (params.refreshTokenExpiresInSeconds !== undefined && params.refreshTokenExpiresInSeconds !== null) {
          finalRefreshTokenExpiresAt = new Date(baseTimeMs + params.refreshTokenExpiresInSeconds * 1000).toISOString();
        } else {
          finalRefreshTokenExpiresAt = null;
        }
      } else if (existing?.encrypted_refresh_token) {
        // Case B: Preserve existing refresh token across reconnection (re-encrypt under active key version)
        const oldAad = buildAad({
          workspaceId: params.workspaceId,
          platform: params.platform,
          accountReference: params.accountReference,
          credentialId: existing.id,
          tokenPurpose: 'REFRESH_TOKEN',
          keyVersion: existing.key_version,
        });

        let decryptedPlaintextBuf: Buffer | null = null;
        try {
          decryptedPlaintextBuf = cipher.decrypt(
            {
              ciphertext: existing.encrypted_refresh_token,
              iv: existing.refresh_token_iv,
              authTag: existing.refresh_token_auth_tag,
              keyVersion: existing.key_version,
            },
            oldAad
          );

          const newAad = buildAad({
            workspaceId: params.workspaceId,
            platform: params.platform,
            accountReference: params.accountReference,
            credentialId,
            tokenPurpose: 'REFRESH_TOKEN',
            keyVersion: activeKeyVersion,
          });

          refreshBundle = cipher.encrypt(decryptedPlaintextBuf, newAad, activeKeyVersion);
          // Preserve existing refresh_token_expires_at exactly
          finalRefreshTokenExpiresAt = existing.refresh_token_expires_at ?? null;
        } finally {
          if (decryptedPlaintextBuf) {
            zeroBuffer(decryptedPlaintextBuf);
          }
        }
      } else {
        // Case C: Neither fresh nor existing refresh token available
        requiresInteractiveRenewal = true;
        finalRefreshTokenExpiresAt = null;
      }

      // 2. Perform atomic upsert
      const upsertStmt = rawDb.prepare(`
        INSERT INTO oauth_vault_credentials (
          id, workspace_id, platform, account_reference, account_name, auth_type,
          encrypted_access_token, access_token_iv, access_token_auth_tag,
          encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
          key_version, expires_at, refresh_token_expires_at, requires_interactive_renewal,
          scopes, status, credential_version, lease_owner, lease_expires_at, lease_purpose,
          revocation_attempts, revocation_last_error, created_at, updated_at
        ) VALUES (
          @id, @workspaceId, @platform, @accountReference, @accountName, @authType,
          @encryptedAccessToken, @accessTokenIv, @accessTokenAuthTag,
          @encryptedRefreshToken, @refreshTokenIv, @refreshTokenAuthTag,
          @keyVersion, @expiresAt, @refreshTokenExpiresAt, @requiresInteractiveRenewal,
          @scopes, 'ACTIVE', 1, NULL, NULL, NULL,
          0, NULL, @now, @now
        )
        ON CONFLICT (workspace_id, platform, account_reference)
        DO UPDATE SET
          account_name = excluded.account_name,
          encrypted_access_token = excluded.encrypted_access_token,
          access_token_iv = excluded.access_token_iv,
          access_token_auth_tag = excluded.access_token_auth_tag,
          encrypted_refresh_token = excluded.encrypted_refresh_token,
          refresh_token_iv = excluded.refresh_token_iv,
          refresh_token_auth_tag = excluded.refresh_token_auth_tag,
          key_version = excluded.key_version,
          expires_at = excluded.expires_at,
          refresh_token_expires_at = excluded.refresh_token_expires_at,
          requires_interactive_renewal = excluded.requires_interactive_renewal,
          scopes = excluded.scopes,
          status = 'ACTIVE',
          credential_version = oauth_vault_credentials.credential_version + 1,
          lease_owner = NULL,
          lease_expires_at = NULL,
          lease_purpose = NULL,
          updated_at = @now
      `);

      upsertStmt.run({
        id: credentialId,
        workspaceId: params.workspaceId,
        platform: params.platform,
        accountReference: params.accountReference,
        accountName: params.accountName,
        authType: params.authType,
        encryptedAccessToken: accessBundle.ciphertext,
        accessTokenIv: accessBundle.iv,
        accessTokenAuthTag: accessBundle.authTag,
        encryptedRefreshToken: refreshBundle?.ciphertext ?? null,
        refreshTokenIv: refreshBundle?.iv ?? null,
        refreshTokenAuthTag: refreshBundle?.authTag ?? null,
        keyVersion: activeKeyVersion,
        expiresAt,
        refreshTokenExpiresAt: finalRefreshTokenExpiresAt,
        requiresInteractiveRenewal: requiresInteractiveRenewal ? 1 : 0,
        scopes: JSON.stringify(params.scopes),
        now: params.now,
      });

      const updatedRow = selectStmt.get({
        workspaceId: params.workspaceId,
        platform: params.platform,
        accountReference: params.accountReference,
      }) as any;

      return this.mapRow(updatedRow);
    });

    return persistTx.immediate();
  }

  async findByAccount(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string
  ): Promise<OAuthVaultCredentialRow | null> {
    const rawDb = this.sqlite;
    const stmt = rawDb.prepare(`
      SELECT * FROM oauth_vault_credentials
      WHERE workspace_id = ? AND platform = ? AND account_reference = ?
    `);
    const row = stmt.get(workspaceId, platform, accountReference) as any;
    if (!row) return null;

    return this.mapRow(row);
  }

  async listByWorkspace(workspaceId: string, platform?: OAuthPlatform): Promise<OAuthVaultCredentialRow[]> {
    const rawDb = this.sqlite;
    let stmt;
    let rows: any[];
    if (platform) {
      stmt = rawDb.prepare('SELECT * FROM oauth_vault_credentials WHERE workspace_id = ? AND platform = ?');
      rows = stmt.all(workspaceId, platform) as any[];
    } else {
      stmt = rawDb.prepare('SELECT * FROM oauth_vault_credentials WHERE workspace_id = ?');
      rows = stmt.all(workspaceId) as any[];
    }

    return rows.map((row) => this.mapRow(row));
  }

  async updateStatus(id: string, status: OAuthCredentialStatus, error?: string): Promise<boolean> {
    const rawDb = this.sqlite;
    const stmt = rawDb.prepare(`
      UPDATE oauth_vault_credentials
      SET status = ?, revocation_last_error = ?, updated_at = ?
      WHERE id = ?
    `);
    const res = stmt.run(status, error ?? null, new Date().toISOString(), id);
    return res.changes === 1;
  }

  async acquireRefreshLease(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    workerId: string,
    leaseDurationMs = 60_000
  ): Promise<AcquireRefreshLeaseResult> {
    const rawDb = this.sqlite;
    const acquireTx = rawDb.transaction((): AcquireRefreshLeaseResult => {
      const lockAcquiredNow = this.clock();
      const leaseExpiresAt = new Date(new Date(lockAcquiredNow).getTime() + leaseDurationMs).toISOString();

      const updateStmt = rawDb.prepare(`
        UPDATE oauth_vault_credentials
        SET
          lease_owner = @workerId,
          lease_expires_at = @leaseExpiresAt,
          lease_purpose = 'REFRESH',
          updated_at = @lockAcquiredNow
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
          AND status = 'ACTIVE'
          AND (lease_owner IS NULL OR lease_expires_at <= @lockAcquiredNow);
      `);

      const res = updateStmt.run({
        workerId,
        leaseExpiresAt,
        lockAcquiredNow,
        workspaceId,
        platform,
        accountReference,
      });

      if (res.changes !== 1) {
        return { acquired: false };
      }

      const selectStmt = rawDb.prepare(`
        SELECT * FROM oauth_vault_credentials
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
      `);
      const row = selectStmt.get({ workspaceId, platform, accountReference }) as any;
      if (!row) {
        return { acquired: false };
      }

      return {
        acquired: true,
        credential: {
          id: row.id,
          workspaceId: row.workspace_id,
          platform: row.platform,
          accountReference: row.account_reference,
          accountName: row.account_name,
          authType: row.auth_type,
          encryptedAccessToken: row.encrypted_access_token,
          accessTokenIv: row.access_token_iv,
          accessTokenAuthTag: row.access_token_auth_tag,
          encryptedRefreshToken: row.encrypted_refresh_token,
          refreshTokenIv: row.refresh_token_iv,
          refreshTokenAuthTag: row.refresh_token_auth_tag,
          keyVersion: row.key_version,
          expiresAt: row.expires_at,
          refreshTokenExpiresAt: row.refresh_token_expires_at,
          requiresInteractiveRenewal: Boolean(row.requires_interactive_renewal),
          scopes: typeof row.scopes === 'string' ? JSON.parse(row.scopes) : row.scopes,
          status: row.status,
          credentialVersion: row.credential_version,
          leaseOwner: row.lease_owner,
          leaseExpiresAt: row.lease_expires_at,
          leasePurpose: row.lease_purpose,
          revocationAttempts: row.revocation_attempts ?? 0,
          revocationLastError: row.revocation_last_error ?? null,
          terminalRetentionUntil: row.terminal_retention_until ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      };
    });

    return acquireTx.immediate();
  }

  async releaseRefreshLease(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    workerId: string
  ): Promise<boolean> {
    const rawDb = this.sqlite;
    const releaseTx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const stmt = rawDb.prepare(`
        UPDATE oauth_vault_credentials
        SET
          lease_owner = NULL,
          lease_expires_at = NULL,
          lease_purpose = NULL,
          updated_at = @lockAcquiredNow
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
          AND lease_owner = @workerId;
      `);
      const res = stmt.run({
        workspaceId,
        platform,
        accountReference,
        workerId,
        lockAcquiredNow,
      });
      return res.changes === 1;
    });

    return releaseTx.immediate();
  }

  async commitRefreshedTokens(params: CommitRefreshedTokensParams): Promise<boolean> {
    const rawDb = this.sqlite;
    const commitTx = rawDb.transaction(() => {
      // 1. Authoritative timestamp generated strictly inside .immediate() callback:
      const lockAcquiredNow = this.clock();

      // 2. Execute lease-fenced persistence SQL with lockAcquiredNow
      const updateStmt = rawDb.prepare(`
        UPDATE oauth_vault_credentials
        SET
          encrypted_access_token = @newEncryptedAccessToken,
          access_token_iv = @newAccessTokenIv,
          access_token_auth_tag = @newAccessTokenAuthTag,
          encrypted_refresh_token = COALESCE(@newEncryptedRefreshToken, encrypted_refresh_token),
          refresh_token_iv = COALESCE(@newRefreshTokenIv, refresh_token_iv),
          refresh_token_auth_tag = COALESCE(@newRefreshTokenAuthTag, refresh_token_auth_tag),
          refresh_token_expires_at = COALESCE(@newRefreshTokenExpiresAt, refresh_token_expires_at),
          key_version = @activeKeyVersion,
          expires_at = @newExpiresAt,
          credential_version = credential_version + 1,
          lease_owner = NULL,
          lease_expires_at = NULL,
          lease_purpose = NULL,
          updated_at = @lockAcquiredNow
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
          AND status = 'ACTIVE'
          AND lease_owner = @workerId
          AND lease_expires_at > @lockAcquiredNow
          AND credential_version = @expectedVersion;
      `);

      const result = updateStmt.run({
        workspaceId: params.workspaceId,
        platform: params.platform,
        accountReference: params.accountReference,
        workerId: params.workerId,
        expectedVersion: params.expectedVersion,
        newEncryptedAccessToken: params.newEncryptedAccessToken,
        newAccessTokenIv: params.newAccessTokenIv,
        newAccessTokenAuthTag: params.newAccessTokenAuthTag,
        newEncryptedRefreshToken: params.newEncryptedRefreshToken ?? null,
        newRefreshTokenIv: params.newRefreshTokenIv ?? null,
        newRefreshTokenAuthTag: params.newRefreshTokenAuthTag ?? null,
        newRefreshTokenExpiresAt: params.newRefreshTokenExpiresAt ?? null,
        activeKeyVersion: params.activeKeyVersion,
        newExpiresAt: params.newExpiresAt,
        lockAcquiredNow,
      });

      return result.changes === 1;
    });

    return commitTx.immediate();
  }

  async markRevocationPending(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    expectedVersion: number
  ): Promise<{ success: boolean; credential?: OAuthVaultCredentialRow }> {
    const rawDb = this.sqlite;
    const tx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const updateStmt = rawDb.prepare(`
        UPDATE oauth_vault_credentials
        SET
          status = 'REVOCATION_PENDING',
          credential_version = credential_version + 1,
          lease_owner = NULL,
          lease_expires_at = NULL,
          lease_purpose = NULL,
          updated_at = @lockAcquiredNow
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
          AND status = 'ACTIVE'
          AND credential_version = @expectedVersion;
      `);

      const res = updateStmt.run({
        workspaceId,
        platform,
        accountReference,
        expectedVersion,
        lockAcquiredNow,
      });

      if (res.changes !== 1) {
        return { success: false };
      }

      const selectStmt = rawDb.prepare(`
        SELECT * FROM oauth_vault_credentials
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
      `);
      const row = selectStmt.get({ workspaceId, platform, accountReference }) as any;
      if (!row) {
        return { success: false };
      }

      return {
        success: true,
        credential: {
          id: row.id,
          workspaceId: row.workspace_id,
          platform: row.platform,
          accountReference: row.account_reference,
          accountName: row.account_name,
          authType: row.auth_type,
          encryptedAccessToken: row.encrypted_access_token,
          accessTokenIv: row.access_token_iv,
          accessTokenAuthTag: row.access_token_auth_tag,
          encryptedRefreshToken: row.encrypted_refresh_token,
          refreshTokenIv: row.refresh_token_iv,
          refreshTokenAuthTag: row.refresh_token_auth_tag,
          keyVersion: row.key_version,
          expiresAt: row.expires_at,
          refreshTokenExpiresAt: row.refresh_token_expires_at,
          requiresInteractiveRenewal: Boolean(row.requires_interactive_renewal),
          scopes: typeof row.scopes === 'string' ? JSON.parse(row.scopes) : row.scopes,
          status: row.status,
          credentialVersion: row.credential_version,
          leaseOwner: row.lease_owner,
          leaseExpiresAt: row.lease_expires_at,
          leasePurpose: row.lease_purpose,
          revocationAttempts: row.revocation_attempts ?? 0,
          revocationLastError: row.revocation_last_error ?? null,
          terminalRetentionUntil: row.terminal_retention_until ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      };
    });

    return tx.immediate();
  }

  async markDisconnectedLocal(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    expectedVersion: number
  ): Promise<{ success: boolean; credential?: OAuthVaultCredentialRow }> {
    const rawDb = this.sqlite;
    const tx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const updateStmt = rawDb.prepare(`
        UPDATE oauth_vault_credentials
        SET
          status = 'DISCONNECTED_LOCAL',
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
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
          AND credential_version = @expectedVersion;
      `);

      const res = updateStmt.run({
        workspaceId,
        platform,
        accountReference,
        expectedVersion,
        lockAcquiredNow,
      });

      if (res.changes !== 1) {
        return { success: false };
      }

      const selectStmt = rawDb.prepare(`
        SELECT * FROM oauth_vault_credentials
        WHERE workspace_id = @workspaceId
          AND platform = @platform
          AND account_reference = @accountReference
      `);
      const row = selectStmt.get({ workspaceId, platform, accountReference }) as any;
      if (!row) {
        return { success: false };
      }

      return {
        success: true,
        credential: {
          id: row.id,
          workspaceId: row.workspace_id,
          platform: row.platform,
          accountReference: row.account_reference,
          accountName: row.account_name,
          authType: row.auth_type,
          encryptedAccessToken: row.encrypted_access_token,
          accessTokenIv: row.access_token_iv,
          accessTokenAuthTag: row.access_token_auth_tag,
          encryptedRefreshToken: row.encrypted_refresh_token,
          refreshTokenIv: row.refresh_token_iv,
          refreshTokenAuthTag: row.refresh_token_auth_tag,
          keyVersion: row.key_version,
          expiresAt: row.expires_at,
          refreshTokenExpiresAt: row.refresh_token_expires_at,
          requiresInteractiveRenewal: Boolean(row.requires_interactive_renewal),
          scopes: typeof row.scopes === 'string' ? JSON.parse(row.scopes) : row.scopes,
          status: row.status,
          credentialVersion: row.credential_version,
          leaseOwner: row.lease_owner,
          leaseExpiresAt: row.lease_expires_at,
          leasePurpose: row.lease_purpose,
          revocationAttempts: row.revocation_attempts ?? 0,
          revocationLastError: row.revocation_last_error ?? null,
          terminalRetentionUntil: row.terminal_retention_until ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      };
    });

    return tx.immediate();
  }

  async listCredentialsDueForRefresh(
    platform: OAuthPlatform,
    refreshBeforeTimestamp: string
  ): Promise<OAuthVaultCredentialRow[]> {
    const rawDb = this.sqlite;
    const currentTime = this.clock();
    const stmt = rawDb.prepare(`
      SELECT * FROM oauth_vault_credentials
      WHERE platform = ?
        AND status = 'ACTIVE'
        AND expires_at <= ?
        AND (lease_owner IS NULL OR lease_expires_at <= ?)
      ORDER BY expires_at ASC
    `);

    const rows = stmt.all(platform, refreshBeforeTimestamp, currentTime) as any[];

    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      platform: row.platform,
      accountReference: row.account_reference,
      accountName: row.account_name,
      authType: row.auth_type,
      encryptedAccessToken: row.encrypted_access_token,
      accessTokenIv: row.access_token_iv,
      accessTokenAuthTag: row.access_token_auth_tag,
      encryptedRefreshToken: row.encrypted_refresh_token,
      refreshTokenIv: row.refresh_token_iv,
      refreshTokenAuthTag: row.refresh_token_auth_tag,
      keyVersion: row.key_version,
      expiresAt: row.expires_at,
      refreshTokenExpiresAt: row.refresh_token_expires_at,
      requiresInteractiveRenewal: Boolean(row.requires_interactive_renewal),
      scopes: typeof row.scopes === 'string' ? JSON.parse(row.scopes) : row.scopes,
      status: row.status,
      credentialVersion: row.credential_version,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      leasePurpose: row.lease_purpose,
      revocationAttempts: row.revocation_attempts ?? 0,
      revocationLastError: row.revocation_last_error ?? null,
      terminalRetentionUntil: row.terminal_retention_until ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  async cleanupExpiredTerminalRetention(): Promise<number> {
    const rawDb = this.sqlite;
    const cleanupTx = rawDb.transaction(() => {
      const lockAcquiredNow = this.clock();
      const stmt = rawDb.prepare(`
        UPDATE oauth_vault_credentials
        SET
          encrypted_access_token = '',
          access_token_iv = '',
          access_token_auth_tag = '',
          encrypted_refresh_token = NULL,
          refresh_token_iv = NULL,
          refresh_token_auth_tag = NULL,
          updated_at = @lockAcquiredNow
        WHERE status = 'REVOCATION_FAILED_TERMINAL'
          AND terminal_retention_until IS NOT NULL
          AND terminal_retention_until <= @lockAcquiredNow
          AND (encrypted_access_token != '' OR encrypted_refresh_token IS NOT NULL);
      `);

      const res = stmt.run({ lockAcquiredNow });
      return res.changes;
    });

    return cleanupTx.immediate();
  }

  private mapRow(row: any): OAuthVaultCredentialRow {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      platform: row.platform,
      accountReference: row.account_reference,
      accountName: row.account_name,
      authType: row.auth_type,
      encryptedAccessToken: row.encrypted_access_token,
      accessTokenIv: row.access_token_iv,
      accessTokenAuthTag: row.access_token_auth_tag,
      encryptedRefreshToken: row.encrypted_refresh_token,
      refreshTokenIv: row.refresh_token_iv,
      refreshTokenAuthTag: row.refresh_token_auth_tag,
      keyVersion: row.key_version,
      expiresAt: row.expires_at,
      refreshTokenExpiresAt: row.refresh_token_expires_at,
      requiresInteractiveRenewal: Boolean(row.requires_interactive_renewal),
      scopes: typeof row.scopes === 'string' ? JSON.parse(row.scopes) : row.scopes,
      status: row.status,
      credentialVersion: row.credential_version,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      leasePurpose: row.lease_purpose,
      revocationAttempts: row.revocation_attempts ?? 0,
      revocationLastError: row.revocation_last_error ?? null,
      terminalRetentionUntil: row.terminal_retention_until ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
