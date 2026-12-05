/**
 * INFLOURA — OAuth State Lifecycle & Concurrency Engine
 * Hybrid Authenticated Encrypted Token (AEAD) with Atomic DB Binding CAS
 */

import crypto from 'node:crypto';
import type { SqliteDatabase, DatabaseInstance } from '@infloura/database';
import { Aes256GcmVault, buildPkceCanonicalAad } from '../crypto/aes-gcm-vault.js';
import { validateStateKeyConfiguration } from '../crypto/key-validator.js';

export class InvalidOAuthStateError extends Error {
  constructor(message: string = 'Invalid or malformed OAuth state token.') {
    super(message);
    this.name = 'InvalidOAuthStateError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthStateVerificationFailedError extends InvalidOAuthStateError {
  constructor(message: string = 'OAuth state authentication tag verification failed or key is invalid.') {
    super(message);
    this.name = 'OAuthStateVerificationFailedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthStateExpiredError extends Error {
  constructor(message: string = 'OAuth state has expired.') {
    super(message);
    this.name = 'OAuthStateExpiredError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthStateAlreadyConsumedError extends Error {
  constructor(message: string = 'OAuth state has already been consumed (replay detected).') {
    super(message);
    this.name = 'OAuthStateAlreadyConsumedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthStateNotFoundError extends Error {
  constructor(message: string = 'OAuth state was not found in database.') {
    super(message);
    this.name = 'OAuthStateNotFoundError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthStateContextMismatchError extends Error {
  constructor(message: string = 'OAuth state context (workspace, provider, or redirectUri) mismatch.') {
    super(message);
    this.name = 'OAuthStateContextMismatchError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthStateReplayOrMismatchError extends Error {
  constructor(message: string = 'OAuth state is invalid, replayed, expired, or context mismatched.') {
    super(message);
    this.name = 'OAuthStateReplayOrMismatchError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthBrowserBindingMismatchError extends Error {
  constructor(message: string = 'Browser binding cookie verification failed.') {
    super(message);
    this.name = 'OAuthBrowserBindingMismatchError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class OAuthBrowserBindingMissingError extends Error {
  constructor(message: string = 'Browser binding cookie is missing from request.') {
    super(message);
    this.name = 'OAuthBrowserBindingMissingError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface OAuthStatePayload {
  nonce: string;
  userId: string;
  browserBindingHash: string;
  workspaceId: string;
  provider: 'YOUTUBE' | 'LINKEDIN';
  redirectUri: string;
  expiresAt: string;
}

export interface OAuthStateServiceOptions {
  sqlite: SqliteDatabase | DatabaseInstance;
  stateSecret: string | Buffer | undefined;
  stateKeyId?: string | undefined;
  previousStateSecret?: string | Buffer | undefined;
  previousStateKeyId?: string | undefined;
  vaultKey?: string | Buffer | undefined;
  vault: Aes256GcmVault;
  ttlSeconds?: number | undefined;
  nodeEnv?: string | undefined;
}

export class OAuthStateService {
  private readonly sqlite: SqliteDatabase;
  private readonly vault: Aes256GcmVault;
  private readonly activeKey: Buffer;
  public readonly activeKeyId: string;
  private readonly previousKey?: Buffer | undefined;
  public readonly previousKeyId?: string | undefined;
  public readonly ttlSeconds: number;

  constructor(options: OAuthStateServiceOptions) {
    if ('sqlite' in options.sqlite) {
      this.sqlite = options.sqlite.sqlite;
    } else {
      this.sqlite = options.sqlite;
    }
    this.vault = options.vault;
    this.ttlSeconds = options.ttlSeconds ?? 600; // 10 minutes default

    const validated = validateStateKeyConfiguration({
      activeKey: options.stateSecret,
      activeKeyId: options.stateKeyId,
      previousKey: options.previousStateSecret,
      previousKeyId: options.previousStateKeyId,
      vaultKey: options.vaultKey,
      nodeEnv: options.nodeEnv,
    });

    this.activeKey = validated.activeKeyBuffer;
    this.activeKeyId = validated.activeKeyId;
    this.previousKey = validated.previousKeyBuffer;
    this.previousKeyId = validated.previousKeyId;
  }

  /**
   * Generates a confidential OAuth state token, browser-binding cookie secret, and stores in SQLite.
   */
  public async createState(params: {
    userId: string;
    workspaceId: string;
    provider: 'YOUTUBE' | 'LINKEDIN';
    redirectUri: string;
    pkceVerifier: string;
  }): Promise<{
    stateToken: string;
    browserBindingSecret: string;
    expiresAt: string;
    nonce: string;
  }> {
    const nonce = crypto.randomBytes(32).toString('base64url');
    const browserBindingSecret = crypto.randomBytes(32).toString('base64url');
    const browserBindingHash = crypto
      .createHash('sha256')
      .update(browserBindingSecret, 'utf8')
      .digest('base64url');

    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.ttlSeconds * 1000).toISOString();
    const createdAt = now.toISOString();

    // 1. Encrypt PKCE verifier using dedicated Canonical AAD
    const pkceAad = buildPkceCanonicalAad({
      nonce,
      provider: params.provider,
      workspaceId: params.workspaceId,
    });
    const encryptedPkce = this.vault.encrypt(params.pkceVerifier, pkceAad);

    // 2. Persist to SQLite table oauth_states
    const id = `sta_${crypto.randomUUID()}`;
    const insertStmt = this.sqlite.prepare(`
      INSERT INTO oauth_states (
        id, nonce, provider, workspace_id,
        encrypted_pkce_verifier, pkce_verifier_iv, pkce_verifier_tag,
        redirect_uri, is_consumed, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `);

    insertStmt.run(
      id,
      nonce,
      params.provider,
      params.workspaceId,
      encryptedPkce.ciphertext,
      encryptedPkce.iv,
      encryptedPkce.tag,
      params.redirectUri,
      expiresAt,
      createdAt
    );

    // 3. Construct state payload
    const payload: OAuthStatePayload = {
      nonce,
      userId: params.userId,
      browserBindingHash,
      workspaceId: params.workspaceId,
      provider: params.provider,
      redirectUri: params.redirectUri,
      expiresAt,
    };

    // 4. Encrypt state token with active key and Canonical State AAD
    const stateToken = this.encryptStatePayload(payload);

    return {
      stateToken,
      browserBindingSecret,
      expiresAt,
      nonce,
    };
  }

  /**
   * Encrypts state payload to formatted token: v1.<kid>.<iv>.<tag>.<ciphertext>
   */
  public encryptStatePayload(payload: OAuthStatePayload): string {
    const iv = crypto.randomBytes(12);
    const aad = Buffer.from(`v1|infloura_oauth_state|${payload.provider}`, 'utf8');

    const cipher = crypto.createCipheriv('aes-256-gcm', this.activeKey, iv);
    cipher.setAAD(aad);

    const payloadJson = JSON.stringify(payload);
    const ciphertext = Buffer.concat([
      cipher.update(Buffer.from(payloadJson, 'utf8')),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();

    return `v1.${this.activeKeyId}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
  }

  /**
   * Decrypts and verifies state token, supporting active and previous key IDs.
   */
  public decryptStateToken(stateToken: string, expectedProvider?: string): OAuthStatePayload {
    if (!stateToken || typeof stateToken !== 'string') {
      throw new InvalidOAuthStateError('State token must be a non-empty string.');
    }

    const parts = stateToken.split('.');
    if (parts.length !== 5 || parts[0] !== 'v1') {
      throw new InvalidOAuthStateError('Invalid state token format. Expected v1.<kid>.<iv>.<tag>.<ciphertext>.');
    }

    const [, kid, ivStr, tagStr, ciphertextStr] = parts;
    if (!kid || !ivStr || !tagStr || !ciphertextStr) {
      throw new InvalidOAuthStateError('Malformed state token parts.');
    }

    let key: Buffer;
    if (kid === this.activeKeyId) {
      key = this.activeKey;
    } else if (this.previousKey && this.previousKeyId && kid === this.previousKeyId) {
      key = this.previousKey;
    } else {
      throw new OAuthStateVerificationFailedError(`Unknown or expired state key ID: ${kid}.`);
    }

    const iv = Buffer.from(ivStr, 'base64url');
    const tag = Buffer.from(tagStr, 'base64url');
    const ciphertext = Buffer.from(ciphertextStr, 'base64url');

    if (iv.length !== 12 || tag.length !== 16) {
      throw new InvalidOAuthStateError('Malformed IV or auth tag length in state token.');
    }

    // Attempt decryption with provider AAD if supplied, or candidate provider
    const providersToTry = expectedProvider ? [expectedProvider] : ['YOUTUBE', 'LINKEDIN'];

    let decryptedJson: string | null = null;
    for (const prov of providersToTry) {
      try {
        const aad = Buffer.from(`v1|infloura_oauth_state|${prov}`, 'utf8');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);

        const plaintext = Buffer.concat([
          decipher.update(ciphertext),
          decipher.final(),
        ]);
        decryptedJson = plaintext.toString('utf8');
        break;
      } catch {
        // Tag mismatch with this provider AAD, try next
      }
    }

    if (!decryptedJson) {
      throw new OAuthStateVerificationFailedError(
        'Decryption or authentication tag verification failed. State token is tampered, corrupted, or used wrong key.'
      );
    }

    try {
      const parsed = JSON.parse(decryptedJson) as OAuthStatePayload;
      if (!parsed.nonce || !parsed.userId || !parsed.workspaceId || !parsed.provider || !parsed.expiresAt) {
        throw new InvalidOAuthStateError('Missing required fields in decrypted state payload.');
      }
      return parsed;
    } catch (err: unknown) {
      if (err instanceof InvalidOAuthStateError) throw err;
      throw new InvalidOAuthStateError('Decrypted state payload is not valid JSON.');
    }
  }

  /**
   * Consumes state atomically using multi-column CAS in SQLite.
   * Verifies browser-binding secret via constant-time comparison.
   */
  public async consumeState(params: {
    stateToken: string;
    browserBindingSecret?: string | undefined;
    provider: 'YOUTUBE' | 'LINKEDIN';
    redirectUri?: string | undefined;
  }): Promise<{
    payload: OAuthStatePayload;
    decryptedPkceVerifier: string;
  }> {
    // 1. Decrypt token and verify GCM tag offline
    const payload = this.decryptStateToken(params.stateToken, params.provider);

    // 2. Validate provider matches
    if (payload.provider !== params.provider) {
      throw new OAuthStateContextMismatchError(
        `State provider mismatch: token is for ${payload.provider}, request is for ${params.provider}.`
      );
    }

    // 3. Pre-expiry check
    const now = new Date();
    const expiryDate = new Date(payload.expiresAt);
    if (expiryDate.getTime() <= now.getTime()) {
      throw new OAuthStateExpiredError(
        `OAuth state expired at ${payload.expiresAt} (current time: ${now.toISOString()}).`
      );
    }

    // 4. Verify browser binding
    if (!params.browserBindingSecret) {
      throw new OAuthBrowserBindingMissingError('Browser binding secret cookie is missing.');
    }

    const candidateHash = crypto
      .createHash('sha256')
      .update(params.browserBindingSecret, 'utf8')
      .digest('base64url');

    const candidateBuf = Buffer.from(candidateHash, 'utf8');
    const expectedBuf = Buffer.from(payload.browserBindingHash, 'utf8');

    if (candidateBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
      throw new OAuthBrowserBindingMismatchError(
        'Browser binding cookie does not match the initiating authorization session.'
      );
    }

    // 5. Verify redirectUri if supplied
    if (params.redirectUri && params.redirectUri !== payload.redirectUri) {
      throw new OAuthStateContextMismatchError('Redirect URI mismatch between callback and state token.');
    }

    const nowIso = now.toISOString();

    // 6. Atomic multi-column CAS in SQLite
    const updateStmt = this.sqlite.prepare(`
      UPDATE oauth_states 
      SET is_consumed = 1 
      WHERE nonce = ? 
        AND is_consumed = 0 
        AND expires_at > ?
        AND workspace_id = ?
        AND provider = ?
        AND redirect_uri = ?
    `);

    const result = updateStmt.run(
      payload.nonce,
      nowIso,
      payload.workspaceId,
      payload.provider,
      payload.redirectUri
    );

    if (result.changes === 0) {
      // Diagnostic check for precise failure reason
      const row = this.sqlite
        .prepare('SELECT is_consumed, expires_at, workspace_id, provider, redirect_uri FROM oauth_states WHERE nonce = ?')
        .get(payload.nonce) as any;

      if (!row) {
        throw new OAuthStateNotFoundError(`OAuth state with nonce ${payload.nonce} not found in database.`);
      }

      if (row.is_consumed === 1) {
        throw new OAuthStateAlreadyConsumedError(`OAuth state with nonce ${payload.nonce} has already been consumed.`);
      }

      if (new Date(row.expires_at).getTime() <= now.getTime()) {
        throw new OAuthStateExpiredError(`OAuth state expired at ${row.expires_at}.`);
      }

      if (
        row.workspace_id !== payload.workspaceId ||
        row.provider !== payload.provider ||
        row.redirect_uri !== payload.redirectUri
      ) {
        throw new OAuthStateContextMismatchError('OAuth state context mismatch against persisted database row.');
      }

      throw new OAuthStateReplayOrMismatchError('OAuth state update CAS failed.');
    }

    // 7. Retrieve encrypted PKCE verifier
    const stateRecord = this.sqlite
      .prepare('SELECT encrypted_pkce_verifier, pkce_verifier_iv, pkce_verifier_tag FROM oauth_states WHERE nonce = ?')
      .get(payload.nonce) as any;

    if (!stateRecord) {
      throw new OAuthStateNotFoundError('Failed to retrieve consumed state record.');
    }

    const pkceAad = buildPkceCanonicalAad({
      nonce: payload.nonce,
      provider: payload.provider,
      workspaceId: payload.workspaceId,
    });

    const decryptedPkceVerifier = this.vault.decryptToString(
      {
        ciphertext: stateRecord.encrypted_pkce_verifier,
        iv: stateRecord.pkce_verifier_iv,
        tag: stateRecord.pkce_verifier_tag,
      },
      pkceAad
    );

    return {
      payload,
      decryptedPkceVerifier,
    };
  }

  /**
   * Safely prunes consumed and expired states older than retention cutoff (default 24h).
   */
  public purgeExpiredStates(retentionHours: number = 24): number {
    const cutoffDate = new Date(Date.now() - retentionHours * 3600 * 1000).toISOString();
    const info = this.sqlite
      .prepare('DELETE FROM oauth_states WHERE is_consumed = 1 AND expires_at < ?')
      .run(cutoffDate);
    return info.changes;
  }
}
