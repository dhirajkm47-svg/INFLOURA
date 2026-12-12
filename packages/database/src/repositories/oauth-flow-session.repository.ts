import type { DatabaseInstance, SqliteDatabase } from '../client.js';
import type {
  IOAuthFlowSessionRepository,
  CreateFlowSessionParams,
  ClaimFlowSessionParams,
  ClaimedFlowSession,
} from '../interfaces/oauth-flow-session.interface.js';
import { OAuthFlowQuotaExceededError } from '../interfaces/oauth-flow-session.interface.js';
import type { OAuthVaultFlowSessionRow } from '../schema/oauth.js';

export class SqliteOAuthFlowSessionRepository implements IOAuthFlowSessionRepository {
  private readonly sqlite: SqliteDatabase;

  constructor(instanceOrDb: DatabaseInstance | SqliteDatabase) {
    if ('sqlite' in instanceOrDb) {
      this.sqlite = instanceOrDb.sqlite;
    } else {
      this.sqlite = instanceOrDb;
    }
  }

  createSessionWithAtomicQuota(params: CreateFlowSessionParams): void {
    const limit = params.maxActiveLimit ?? 5;
    const rawDb = this.sqlite;

    const createTx = rawDb.transaction(() => {
      // 1. Scoped purge of expired or consumed flow sessions for this workspace/principal
      const purgeStmt = rawDb.prepare(`
        DELETE FROM oauth_vault_flow_sessions
        WHERE workspace_id = @workspaceId
          AND principal_subject = @principalSubject
          AND (expires_at <= @now OR consumed_at IS NOT NULL)
      `);
      purgeStmt.run({
        workspaceId: params.workspaceId,
        principalSubject: params.principalSubject,
        now: params.now,
      });

      // 2. Count active (unconsumed, unexpired) flow sessions for this exact workspace & principal
      const countStmt = rawDb.prepare(`
        SELECT COUNT(*) AS activeCount
        FROM oauth_vault_flow_sessions
        WHERE workspace_id = @workspaceId
          AND principal_subject = @principalSubject
          AND consumed_at IS NULL
          AND expires_at > @now
      `);
      const countRow = countStmt.get({
        workspaceId: params.workspaceId,
        principalSubject: params.principalSubject,
        now: params.now,
      }) as { activeCount: number };

      // 3. Reject if limit reached (generic message, stable error code)
      if (countRow.activeCount >= limit) {
        throw new OAuthFlowQuotaExceededError(limit);
      }

      // 4. Insert new flow session
      const insertStmt = rawDb.prepare(`
        INSERT INTO oauth_vault_flow_sessions (
          state_token, workspace_id, principal_subject, platform, redirect_uri,
          encrypted_code_verifier, code_verifier_iv, code_verifier_auth_tag,
          key_version, expected_scopes, session_cookie_hash, expires_at,
          consumed_at, created_at
        ) VALUES (
          @stateToken, @workspaceId, @principalSubject, @platform, @redirectUri,
          @encryptedCodeVerifier, @codeVerifierIv, @codeVerifierAuthTag,
          @keyVersion, @expectedScopes, @sessionCookieHash, @expiresAt,
          NULL, @now
        )
      `);

      insertStmt.run({
        stateToken: params.stateToken,
        workspaceId: params.workspaceId,
        principalSubject: params.principalSubject,
        platform: params.platform,
        redirectUri: params.redirectUri,
        encryptedCodeVerifier: params.encryptedCodeVerifier,
        codeVerifierIv: params.codeVerifierIv,
        codeVerifierAuthTag: params.codeVerifierAuthTag,
        keyVersion: params.keyVersion,
        expectedScopes: JSON.stringify(params.expectedScopes),
        sessionCookieHash: params.sessionCookieHash,
        expiresAt: params.expiresAt,
        now: params.now,
      });
    });

    createTx.immediate();
  }

  async claimAndConsumeSession(params: ClaimFlowSessionParams): Promise<ClaimedFlowSession | null> {
    const rawDb = this.sqlite;

    const claimTx = rawDb.transaction(() => {
      const updateStmt = rawDb.prepare(`
        UPDATE oauth_vault_flow_sessions
        SET consumed_at = @now
        WHERE state_token = @stateToken
          AND session_cookie_hash = @sessionCookieHash
          AND platform = @platform
          AND consumed_at IS NULL
          AND expires_at > @now
      `);

      const result = updateStmt.run({
        now: params.now,
        stateToken: params.stateToken,
        sessionCookieHash: params.sessionCookieHash,
        platform: params.platform,
      });

      if (result.changes !== 1) {
        return null;
      }

      const selectStmt = rawDb.prepare(`
        SELECT
          state_token AS stateToken,
          workspace_id AS workspaceId,
          principal_subject AS principalSubject,
          platform,
          redirect_uri AS redirectUri,
          encrypted_code_verifier AS encryptedCodeVerifier,
          code_verifier_iv AS codeVerifierIv,
          code_verifier_auth_tag AS codeVerifierAuthTag,
          key_version AS keyVersion,
          expected_scopes AS expectedScopes
        FROM oauth_vault_flow_sessions
        WHERE state_token = @stateToken
      `);

      const row = selectStmt.get({ stateToken: params.stateToken }) as any;
      if (!row) return null;

      return {
        stateToken: row.stateToken,
        workspaceId: row.workspaceId,
        principalSubject: row.principalSubject,
        platform: row.platform,
        redirectUri: row.redirectUri,
        encryptedCodeVerifier: row.encryptedCodeVerifier ?? null,
        codeVerifierIv: row.codeVerifierIv ?? null,
        codeVerifierAuthTag: row.codeVerifierAuthTag ?? null,
        keyVersion: row.keyVersion,
        expectedScopes: JSON.parse(row.expectedScopes),
      };
    });

    return claimTx();
  }

  async consumeSessionForDenial(params: ClaimFlowSessionParams): Promise<boolean> {
    const rawDb = this.sqlite;

    const denyTx = rawDb.transaction(() => {
      const updateStmt = rawDb.prepare(`
        UPDATE oauth_vault_flow_sessions
        SET consumed_at = @now
        WHERE state_token = @stateToken
          AND session_cookie_hash = @sessionCookieHash
          AND platform = @platform
          AND consumed_at IS NULL
          AND expires_at > @now
      `);

      const result = updateStmt.run({
        now: params.now,
        stateToken: params.stateToken,
        sessionCookieHash: params.sessionCookieHash,
        platform: params.platform,
      });

      return result.changes === 1;
    });

    return denyTx();
  }

  async findSession(stateToken: string): Promise<OAuthVaultFlowSessionRow | null> {
    const rawDb = this.sqlite;
    const stmt = rawDb.prepare('SELECT * FROM oauth_vault_flow_sessions WHERE state_token = ?');
    const row = stmt.get(stateToken) as any;
    if (!row) return null;

    return {
      stateToken: row.state_token,
      workspaceId: row.workspace_id,
      principalSubject: row.principal_subject,
      platform: row.platform,
      redirectUri: row.redirect_uri,
      encryptedCodeVerifier: row.encrypted_code_verifier,
      codeVerifierIv: row.code_verifier_iv,
      codeVerifierAuthTag: row.code_verifier_auth_tag,
      keyVersion: row.key_version,
      expectedScopes: JSON.parse(row.expected_scopes),
      sessionCookieHash: row.session_cookie_hash,
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
      createdAt: row.created_at,
    };
  }
}
