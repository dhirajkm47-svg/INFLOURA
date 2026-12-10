import assert from 'node:assert';
import crypto from 'node:crypto';
import {
  VaultCipher,
  serializeCanonicalAad,
  buildVaultTokenAad,
  buildPkceVerifierAad,
  OAuthVaultAuthenticationTagMismatchError,
  MasterKeyMissingError,
  CryptographicInvariantError,
} from '../../../packages/tools/src/crypto/index.js';
import {
  createDatabaseClient,
  oauthVaultCredentials,
  oauthVaultFlowSessions,
} from '@infloura/database';
import {
  DefaultWorkspaceAuthorizationService,
  ForbiddenWorkspaceAccessError,
  requireWorkspaceMembership,
} from './security/index.js';

export async function runOAuthVaultAndRbacTests(): Promise<{
  name: string;
  passed: boolean;
  assertionsPassed: number;
  totalAssertions: number;
}> {
  console.log('\nRunning Phase 5D-1: OAuth Vault & Workspace RBAC Verification Suite...\n');
  let assertionsPassed = 0;
  const totalAssertions = 27;

  const testKey1 = crypto.createHash('sha256').update('test_master_key_v1').digest();
  const testKey2 = crypto.createHash('sha256').update('test_master_key_v2').digest();
  const keyRing = new Map<number, Buffer>([
    [1, testKey1],
    [2, testKey2],
  ]);
  const cipher = new VaultCipher(keyRing, 1);

  // 1. Canonical AAD Serialization Collision Resistance
  {
    const aad1 = serializeCanonicalAad(['workspace_1', 'platform:a', 'account']);
    const aad2 = serializeCanonicalAad(['workspace_1:platform', 'a', 'account']);
    const aad3 = serializeCanonicalAad(['', 'workspace_1', 'platform:a', 'account']);

    assert.ok(!aad1.equals(aad2), 'AAD with internal delimiter must not collide with shifted boundary');
    assert.ok(!aad1.equals(aad3), 'AAD with empty prefix must not collide');
    assertionsPassed++;
    console.log('  [PASS] 1. Canonical AAD Length-Prefixed Serialization is prefix-free and collision-resistant');
  }

  // 2. AES-256-GCM Nonce Freshness
  {
    const aad = buildVaultTokenAad({
      workspaceId: 'ws_alpha',
      platform: 'YOUTUBE',
      accountReference: 'channel_123',
      credentialId: 'creds_001',
      tokenPurpose: 'ACCESS_TOKEN',
      keyVersion: 1,
    });
    const plaintext = 'ya29.a0AfH6SMB_secret_access_token_12345';
    const bundle1 = cipher.encrypt(plaintext, aad);
    const bundle2 = cipher.encrypt(plaintext, aad);

    assert.notStrictEqual(bundle1.iv, bundle2.iv, 'Independent encryptions must generate fresh 96-bit nonces');
    assert.notStrictEqual(bundle1.ciphertext, bundle2.ciphertext, 'Ciphertexts must differ due to nonce freshness');
    assert.strictEqual(Buffer.from(bundle1.iv, 'base64').length, 12, 'IV must be exactly 12 bytes');
    assert.strictEqual(Buffer.from(bundle1.authTag, 'base64').length, 16, 'AuthTag must be exactly 16 bytes');
    assertionsPassed++;
    console.log('  [PASS] 2. AES-256-GCM generates fresh 96-bit nonces on every encryption operation');
  }

  // 3. Authenticated Decryption Roundtrip
  {
    const aad = buildVaultTokenAad({
      workspaceId: 'ws_alpha',
      platform: 'LINKEDIN',
      accountReference: 'urn:li:person:456',
      credentialId: 'creds_002',
      tokenPurpose: 'ACCESS_TOKEN',
      keyVersion: 1,
    });
    const secret = 'AQV_linkedin_access_token_super_secret_value';
    const bundle = cipher.encrypt(secret, aad);
    const decrypted = cipher.decryptString(bundle, aad);

    assert.strictEqual(decrypted, secret, 'Decrypted string must match original plaintext exactly');
    assertionsPassed++;
    console.log('  [PASS] 3. Authenticated encryption and decryption roundtrip matches plaintext exactly');
  }

  // 4. Ciphertext Bit-Flip Tampering Fails Closed
  {
    const aad = buildVaultTokenAad({
      workspaceId: 'ws_alpha',
      platform: 'INSTAGRAM_BUSINESS',
      accountReference: 'ig_789',
      credentialId: 'creds_003',
      tokenPurpose: 'ACCESS_TOKEN',
      keyVersion: 1,
    });
    const bundle = cipher.encrypt('meta_secret_token', aad);
    const cipherBuf = Buffer.from(bundle.ciphertext, 'base64');
    if (cipherBuf.length > 0) {
      cipherBuf[0] = (cipherBuf[0] ?? 0) ^ 0xff; // Flip bits
    }
    const tamperedBundle = { ...bundle, ciphertext: cipherBuf.toString('base64') };

    assert.throws(
      () => cipher.decrypt(tamperedBundle, aad),
      (err) => err instanceof OAuthVaultAuthenticationTagMismatchError,
      'Tampered ciphertext must be rejected by GCM tag validation'
    );
    assertionsPassed++;
    console.log('  [PASS] 4. Ciphertext tampering fails closed immediately via GCM tag verification');
  }

  // 5. AAD Context Tampering (Cross-Tenant Transplant Attack) Fails Closed
  {
    const aadWorkspaceA = buildVaultTokenAad({
      workspaceId: 'workspace_victim',
      platform: 'YOUTUBE',
      accountReference: 'channel_safe',
      credentialId: 'creds_004',
      tokenPurpose: 'ACCESS_TOKEN',
      keyVersion: 1,
    });
    const aadWorkspaceB = buildVaultTokenAad({
      workspaceId: 'workspace_attacker',
      platform: 'YOUTUBE',
      accountReference: 'channel_safe',
      credentialId: 'creds_004',
      tokenPurpose: 'ACCESS_TOKEN',
      keyVersion: 1,
    });

    const bundle = cipher.encrypt('victim_secret_oauth_token', aadWorkspaceA);

    // Attacker attempts to transplant ciphertext into workspace_attacker context
    assert.throws(
      () => cipher.decrypt(bundle, aadWorkspaceB),
      (err) => err instanceof OAuthVaultAuthenticationTagMismatchError,
      'Transplanted ciphertext must fail closed when decrypted with different workspace AAD'
    );
    assertionsPassed++;
    console.log('  [PASS] 5. AAD context tampering (cross-tenant transplant attack) fails closed');
  }

  // 6. AAD Token Purpose Tampering Fails Closed
  {
    const aadAccessToken = buildVaultTokenAad({
      workspaceId: 'ws_alpha',
      platform: 'YOUTUBE',
      accountReference: 'ch_1',
      credentialId: 'creds_005',
      tokenPurpose: 'ACCESS_TOKEN',
      keyVersion: 1,
    });
    const aadRefreshToken = buildVaultTokenAad({
      workspaceId: 'ws_alpha',
      platform: 'YOUTUBE',
      accountReference: 'ch_1',
      credentialId: 'creds_005',
      tokenPurpose: 'REFRESH_TOKEN',
      keyVersion: 1,
    });

    const bundle = cipher.encrypt('refresh_token_xyz', aadRefreshToken);

    // Attacker attempts to decrypt refresh token as access token
    assert.throws(
      () => cipher.decrypt(bundle, aadAccessToken),
      (err) => err instanceof OAuthVaultAuthenticationTagMismatchError,
      'Token purpose mismatch must trigger authentication tag verification failure'
    );
    assertionsPassed++;
    console.log('  [PASS] 6. AAD token purpose tampering (refresh vs access token swapping) fails closed');
  }

  // 7. Nonce Length Validation Invariant
  {
    const aad = serializeCanonicalAad(['test']);
    const invalidIvBundle = {
      ciphertext: 'valid_base64_data',
      iv: Buffer.alloc(11).toString('base64'), // 11 bytes instead of 12
      authTag: Buffer.alloc(16).toString('base64'),
      keyVersion: 1,
    };

    assert.throws(
      () => cipher.decrypt(invalidIvBundle, aad),
      (err) => err instanceof CryptographicInvariantError && err.message.includes('expected 12 bytes'),
      'Invalid IV length must be rejected before cipher initialization'
    );
    assertionsPassed++;
    console.log('  [PASS] 7. Nonce length validation strictly enforces 96-bit (12-byte) length');
  }

  // 8. AuthTag Length Validation Invariant
  {
    const aad = serializeCanonicalAad(['test']);
    const invalidTagBundle = {
      ciphertext: 'valid_base64_data',
      iv: Buffer.alloc(12).toString('base64'),
      authTag: Buffer.alloc(15).toString('base64'), // 15 bytes instead of 16
      keyVersion: 1,
    };

    assert.throws(
      () => cipher.decrypt(invalidTagBundle, aad),
      (err) => err instanceof CryptographicInvariantError && err.message.includes('expected 16 bytes'),
      'Invalid AuthTag length must be rejected before cipher initialization'
    );
    assertionsPassed++;
    console.log('  [PASS] 8. AuthTag length validation strictly enforces 128-bit (16-byte) length');
  }

  // 9. Missing Master Key Fails Closed
  {
    const aad = serializeCanonicalAad(['test']);
    const unconfiguredVersionBundle = {
      ciphertext: 'some_cipher',
      iv: Buffer.alloc(12).toString('base64'),
      authTag: Buffer.alloc(16).toString('base64'),
      keyVersion: 99, // Unconfigured
    };

    assert.throws(
      () => cipher.decrypt(unconfiguredVersionBundle, aad),
      (err) => err instanceof MasterKeyMissingError,
      'Unconfigured master key version must fail closed immediately'
    );
    assertionsPassed++;
    console.log('  [PASS] 9. Missing master key fails closed immediately with MasterKeyMissingError');
  }

  // 10. Key Rotation Support
  {
    const aad = serializeCanonicalAad(['rotation_test']);
    const secret = 'rotate_me_safely_123';

    // Encrypted with key version 1
    const bundleV1 = cipher.encrypt(secret, aad, 1);
    assert.strictEqual(bundleV1.keyVersion, 1);

    // Decrypt with key version 1
    const decryptedV1 = cipher.decryptString(bundleV1, aad);
    assert.strictEqual(decryptedV1, secret);

    // Re-encrypt with key version 2
    const bundleV2 = cipher.encrypt(decryptedV1, aad, 2);
    assert.strictEqual(bundleV2.keyVersion, 2);

    // Decrypt with key version 2
    const decryptedV2 = cipher.decryptString(bundleV2, aad);
    assert.strictEqual(decryptedV2, secret);
    assertionsPassed++;
    console.log('  [PASS] 10. Key rotation seamlessly decrypts older key versions and re-encrypts with active version');
  }

  // 11. PKCE Verifier Purpose-Bound AAD Encryption
  {
    const pkceAad = buildPkceVerifierAad({
      workspaceId: 'ws_pkce',
      platform: 'YOUTUBE',
      stateToken: 'state_xyz123',
      principalSubject: 'operator_dan',
      keyVersion: 1,
    });
    const verifierSecret = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const encryptedVerifier = cipher.encrypt(verifierSecret, pkceAad);
    const decryptedVerifier = cipher.decryptString(encryptedVerifier, pkceAad);

    assert.strictEqual(decryptedVerifier, verifierSecret);
    assertionsPassed++;
    console.log('  [PASS] 11. PKCE codeVerifier is safely encrypted at rest with purpose-bound AAD');
  }

  // 12. Drizzle SQLite Schema Validation
  {
    const instance = createDatabaseClient({ dbPath: ':memory:' });
    const { db, sqlite } = instance;
    sqlite.exec(`
      CREATE TABLE oauth_vault_credentials (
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
      CREATE UNIQUE INDEX oauth_vault_creds_ws_platform_account_uniq_idx ON oauth_vault_credentials(workspace_id, platform, account_reference);

      CREATE TABLE oauth_vault_flow_sessions (
        state_token TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        principal_subject TEXT NOT NULL,
        platform TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        encrypted_code_verifier TEXT NOT NULL,
        code_verifier_iv TEXT NOT NULL,
        code_verifier_auth_tag TEXT NOT NULL,
        key_version INTEGER NOT NULL DEFAULT 1,
        expected_scopes TEXT NOT NULL,
        session_cookie_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL
      );
    `);

    // Insert sample credential
    await db.insert(oauthVaultCredentials).values({
      id: 'creds_test_1',
      workspaceId: 'ws_drizzle',
      platform: 'YOUTUBE',
      accountReference: 'ch_youtube_primary',
      accountName: 'My Channel',
      authType: 'OAUTH_2_CODE',
      encryptedAccessToken: 'cipher_abc',
      accessTokenIv: 'iv_abc',
      accessTokenAuthTag: 'tag_abc',
      encryptedRefreshToken: 'refresh_cipher_xyz',
      refreshTokenIv: 'iv_xyz',
      refreshTokenAuthTag: 'tag_xyz',
      keyVersion: 1,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      scopes: ['https://www.googleapis.com/auth/youtube.upload'],
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const rows = sqlite.prepare('SELECT * FROM oauth_vault_credentials WHERE id = ?').all('creds_test_1') as any[];
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0]?.workspace_id, 'ws_drizzle');
    assert.strictEqual(rows[0]?.platform, 'YOUTUBE');
    const parsedScopes = typeof rows[0]?.scopes === 'string' ? JSON.parse(rows[0].scopes) : rows[0]?.scopes;
    assert.deepStrictEqual(parsedScopes, ['https://www.googleapis.com/auth/youtube.upload']);

    // Insert sample OAuth flow session
    await db.insert(oauthVaultFlowSessions).values({
      stateToken: 'state_session_001',
      workspaceId: 'ws_drizzle',
      principalSubject: 'user_dev_001',
      platform: 'YOUTUBE',
      redirectUri: 'http://localhost:3000/v1/oauth/callback',
      encryptedCodeVerifier: 'enc_verifier_data',
      codeVerifierIv: 'iv_verifier_12b',
      codeVerifierAuthTag: 'tag_verifier_16b',
      keyVersion: 1,
      expectedScopes: ['https://www.googleapis.com/auth/youtube.readonly'],
      sessionCookieHash: 'sha256_cookie_hash_val',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      createdAt: new Date().toISOString(),
    });

    const sessionRows = sqlite.prepare('SELECT * FROM oauth_vault_flow_sessions WHERE state_token = ?').all('state_session_001') as any[];
    assert.strictEqual(sessionRows.length, 1);
    assert.strictEqual(sessionRows[0]?.state_token, 'state_session_001');
    assert.strictEqual(sessionRows[0]?.principal_subject, 'user_dev_001');

    assertionsPassed++;
    console.log('  [PASS] 12. Drizzle SQLite schema models oauthCredentials and oauthFlowSessions accurately');
  }

  // 13. Unique Constraint on (workspace_id, platform, account_reference)
  {
    const instance = createDatabaseClient({ dbPath: ':memory:' });
    const { db, sqlite } = instance;
    sqlite.exec(`
      CREATE TABLE oauth_vault_credentials (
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
      CREATE UNIQUE INDEX oauth_vault_creds_ws_platform_account_uniq_idx ON oauth_vault_credentials(workspace_id, platform, account_reference);
    `);

    await db.insert(oauthVaultCredentials).values({
      id: 'cred_dup_1',
      workspaceId: 'ws_shared',
      platform: 'LINKEDIN',
      accountReference: 'urn:li:person:same_user',
      authType: 'OAUTH_2_CODE',
      encryptedAccessToken: 'token_1',
      accessTokenIv: 'iv_1',
      accessTokenAuthTag: 'tag_1',
      keyVersion: 1,
      expiresAt: new Date().toISOString(),
      scopes: ['w_member_social'],
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    let duplicateThrew = false;
    try {
      await db.insert(oauthVaultCredentials).values({
        id: 'cred_dup_2',
        workspaceId: 'ws_shared',
        platform: 'LINKEDIN',
        accountReference: 'urn:li:person:same_user', // Same workspace and account
        authType: 'OAUTH_2_CODE',
        encryptedAccessToken: 'token_2',
        accessTokenIv: 'iv_2',
        accessTokenAuthTag: 'tag_2',
        keyVersion: 1,
        expiresAt: new Date().toISOString(),
        scopes: ['w_member_social'],
        status: 'ACTIVE',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    } catch (err: any) {
      duplicateThrew = err.code === 'SQLITE_CONSTRAINT_UNIQUE' || String(err).includes('UNIQUE constraint');
    }

    assert.ok(duplicateThrew, 'Duplicate account per workspace must trip SQLITE_CONSTRAINT_UNIQUE');
    assertionsPassed++;
    console.log('  [PASS] 13. Unique constraint on (workspace_id, platform, account_reference) rejects duplicate accounts per tenant');
  }

  // 14. Workspace RBAC Guard Rejects Unauthenticated Request
  {
    const authService = new DefaultWorkspaceAuthorizationService();
    const guard = requireWorkspaceMembership(authService, 'OPERATOR');

    let statusSent = 0;
    let payloadSent: any = null;
    const req: any = {}; // No identity attached
    const reply: any = {
      status: (code: number) => {
        statusSent = code;
        return {
          send: (p: any) => {
            payloadSent = p;
          },
        };
      },
    };

    await guard(req, reply);
    assert.strictEqual(statusSent, 401);
    assert.ok(payloadSent?.error?.includes('Unauthorized'));
    assertionsPassed++;
    console.log('  [PASS] 14. Workspace RBAC guard rejects unauthenticated callers with HTTP 401');
  }

  // 15. Workspace RBAC Guard Rejects Unauthorized Workspace
  {
    const authService = new DefaultWorkspaceAuthorizationService({
      user_dan: [
        { workspaceId: 'ws_marketing', role: 'ADMIN', isActive: true },
      ],
    });
    const guard = requireWorkspaceMembership(authService, 'OPERATOR');

    let statusSent = 0;
    let payloadSent: any = null;
    const req: any = {
      identity: {
        subject: 'user_dan',
        authMethod: 'bearer_token',
        scopes: ['content:read'],
      },
      headers: {
        'x-workspace-id': 'ws_finance_forbidden', // Not authorized
      },
    };
    const reply: any = {
      status: (code: number) => {
        statusSent = code;
        return {
          send: (p: any) => {
            payloadSent = p;
          },
        };
      },
    };

    await guard(req, reply);
    assert.strictEqual(statusSent, 403);
    assert.ok(payloadSent?.error?.includes('is not an authorized member'));

    // Assert that direct assertWorkspaceAccess call also fails with ForbiddenWorkspaceAccessError
    await assert.rejects(
      async () => await authService.assertWorkspaceAccess(
        { subject: 'user_dan', authMethod: 'bearer_token', scopes: ['content:read'] },
        'ws_finance_forbidden',
        'OPERATOR'
      ),
      ForbiddenWorkspaceAccessError
    );

    assertionsPassed++;
    console.log('  [PASS] 15. Workspace RBAC guard rejects caller-supplied unauthorized workspace IDs with HTTP 403');
  }

  // 16. Workspace RBAC Guard Rejects Insufficient Role
  {
    const authService = new DefaultWorkspaceAuthorizationService({
      user_alice: [
        { workspaceId: 'ws_prod', role: 'VIEWER', isActive: true },
      ],
    });
    const guard = requireWorkspaceMembership(authService, 'ADMIN'); // Requires ADMIN, user only has VIEWER

    let statusSent = 0;
    let payloadSent: any = null;
    const req: any = {
      identity: {
        subject: 'user_alice',
        authMethod: 'bearer_token',
        scopes: ['content:read'],
      },
      headers: {
        'x-workspace-id': 'ws_prod',
      },
    };
    const reply: any = {
      status: (code: number) => {
        statusSent = code;
        return {
          send: (p: any) => {
            payloadSent = p;
          },
        };
      },
    };

    await guard(req, reply);
    assert.strictEqual(statusSent, 403);
    assert.ok(payloadSent?.error?.includes('does not satisfy the required minimum role'));
    assertionsPassed++;
    console.log('  [PASS] 16. Workspace RBAC guard enforces hierarchical role requirements with HTTP 403');
  }

  // 17. Workspace RBAC Guard Injects Verified WorkspaceContext
  {
    const authService = new DefaultWorkspaceAuthorizationService({
      user_charlie: [
        { workspaceId: 'ws_enterprise', role: 'OPERATOR', isActive: true },
      ],
    });
    const guard = requireWorkspaceMembership(authService, 'OPERATOR');

    let replySent = false;
    const req: any = {
      identity: {
        subject: 'user_charlie',
        authMethod: 'bearer_token',
        scopes: ['content:read', 'approvals:write'],
      },
      headers: {
        'x-workspace-id': 'ws_enterprise',
      },
    };
    const reply: any = {
      status: () => {
        replySent = true;
        return { send: () => {} };
      },
    };

    await guard(req, reply);
    assert.strictEqual(replySent, false, 'Authorized request must not send error reply');
    assert.ok(req.workspaceContext, 'Guard must attach verified workspaceContext');
    assert.strictEqual(req.workspaceContext.workspaceId, 'ws_enterprise');
    assert.strictEqual(req.workspaceContext.principalSubject, 'user_charlie');
    assert.strictEqual(req.workspaceContext.role, 'OPERATOR');
    assertionsPassed++;
    console.log('  [PASS] 17. Workspace RBAC guard injects verified WorkspaceContext into request upon authorization');
  }

  // --------------------------------------------------------------------------
  // VaultCipher.fromEnvironment() Production Fail-Closed & Factory Invariants
  // --------------------------------------------------------------------------
  function withIsolatedEnv<T>(envOverrides: Record<string, string | undefined>, fn: () => T): T {
    const originalEnv = { ...process.env };
    try {
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
      return fn();
    } finally {
      process.env = originalEnv;
    }
  }

  const validHex1 = crypto.createHash('sha256').update('test_env_master_key_v1').digest('hex');
  const validHex2 = crypto.createHash('sha256').update('test_env_master_key_v2').digest('hex');

  // 18. Production Environment with No Configured Key Fails Closed
  withIsolatedEnv(
    {
      NODE_ENV: 'production',
      INFLOURA_CREDENTIAL_KEY_V1: undefined,
      INFLOURA_CREDENTIAL_KEY_V2: undefined,
      INFLOURA_CREDENTIAL_KEY_V3: undefined,
      INFLOURA_CREDENTIAL_KEY_V4: undefined,
      INFLOURA_CREDENTIAL_KEY_V5: undefined,
      INFLOURA_CREDENTIAL_KEY_V6: undefined,
      INFLOURA_CREDENTIAL_KEY_V7: undefined,
      INFLOURA_CREDENTIAL_KEY_V8: undefined,
      INFLOURA_CREDENTIAL_KEY_V9: undefined,
      INFLOURA_CREDENTIAL_KEY_V10: undefined,
      INFLOURA_CURRENT_KEY_VERSION: undefined,
    },
    () => {
      assert.throws(
        () => VaultCipher.fromEnvironment(),
        (err) =>
          err instanceof MasterKeyMissingError &&
          err.message.includes('Production environment (NODE_ENV=production) requires at least one configured master key'),
        'Production without master key must fail closed with MasterKeyMissingError'
      );
      assertionsPassed++;
      console.log('  [PASS] 18. Production environment with no configured keys fails closed with MasterKeyMissingError');
    }
  );

  // 19. Unknown Environment Fails Closed Without Development Fallback
  withIsolatedEnv(
    {
      NODE_ENV: 'staging',
      INFLOURA_CREDENTIAL_KEY_V1: undefined,
      INFLOURA_CREDENTIAL_KEY_V2: undefined,
      INFLOURA_CREDENTIAL_KEY_V3: undefined,
      INFLOURA_CREDENTIAL_KEY_V4: undefined,
      INFLOURA_CREDENTIAL_KEY_V5: undefined,
      INFLOURA_CREDENTIAL_KEY_V6: undefined,
      INFLOURA_CREDENTIAL_KEY_V7: undefined,
      INFLOURA_CREDENTIAL_KEY_V8: undefined,
      INFLOURA_CREDENTIAL_KEY_V9: undefined,
      INFLOURA_CREDENTIAL_KEY_V10: undefined,
    },
    () => {
      assert.throws(
        () => VaultCipher.fromEnvironment(),
        (err) =>
          err instanceof MasterKeyMissingError &&
          err.message.includes('Environment variable NODE_ENV is "staging"') &&
          err.message.includes('Refusing to silently enable development master key fallback'),
        'Unknown environment must fail closed without development fallback'
      );
      assertionsPassed++;
      console.log('  [PASS] 19. Unknown environment (staging) with no keys fails closed without development fallback');
    }
  );

  // 20. Unset Environment Fails Closed Without Development Fallback
  withIsolatedEnv(
    {
      NODE_ENV: undefined,
      INFLOURA_CREDENTIAL_KEY_V1: undefined,
      INFLOURA_CREDENTIAL_KEY_V2: undefined,
      INFLOURA_CREDENTIAL_KEY_V3: undefined,
      INFLOURA_CREDENTIAL_KEY_V4: undefined,
      INFLOURA_CREDENTIAL_KEY_V5: undefined,
      INFLOURA_CREDENTIAL_KEY_V6: undefined,
      INFLOURA_CREDENTIAL_KEY_V7: undefined,
      INFLOURA_CREDENTIAL_KEY_V8: undefined,
      INFLOURA_CREDENTIAL_KEY_V9: undefined,
      INFLOURA_CREDENTIAL_KEY_V10: undefined,
    },
    () => {
      assert.throws(
        () => VaultCipher.fromEnvironment(),
        (err) =>
          err instanceof MasterKeyMissingError &&
          err.message.includes('Environment variable NODE_ENV is unset') &&
          err.message.includes('Refusing to silently enable development master key fallback'),
        'Unset NODE_ENV must fail closed without development fallback'
      );
      assertionsPassed++;
      console.log('  [PASS] 20. Unset NODE_ENV with no keys fails closed without development fallback');
    }
  );

  // 21. Malformed Key Length and Non-Hex Characters Fail Closed with Secret Masking
  // Case A: Invalid length (63 characters)
  withIsolatedEnv(
    {
      NODE_ENV: 'production',
      INFLOURA_CREDENTIAL_KEY_V1: 'a'.repeat(63),
    },
    () => {
      assert.throws(
        () => VaultCipher.fromEnvironment(),
        (err: any) => {
          const isInvariant = err instanceof CryptographicInvariantError;
          const hasExpectedMsg =
            err.message.includes('malformed') &&
            err.message.includes('INFLOURA_CREDENTIAL_KEY_V1');
          const noSecretLeaked = !err.message.includes('a'.repeat(63));
          return isInvariant && hasExpectedMsg && noSecretLeaked;
        },
        'Malformed key length must throw CryptographicInvariantError without leaking secret'
      );
    }
  );

  // Case B: Non-hex characters
  withIsolatedEnv(
    {
      NODE_ENV: 'production',
      INFLOURA_CREDENTIAL_KEY_V1: 'z'.repeat(64),
    },
    () => {
      assert.throws(
        () => VaultCipher.fromEnvironment(),
        (err: any) => {
          const isInvariant = err instanceof CryptographicInvariantError;
          const hasExpectedMsg =
            err.message.includes('malformed') &&
            err.message.includes('INFLOURA_CREDENTIAL_KEY_V1');
          const noSecretLeaked = !err.message.includes('z'.repeat(64));
          return isInvariant && hasExpectedMsg && noSecretLeaked;
        },
        'Non-hex key must throw CryptographicInvariantError without leaking secret'
      );
      assertionsPassed++;
      console.log('  [PASS] 21. Malformed key length and non-hex characters fail closed with strict secret masking');
    }
  );

  // 22. Invalid Active Version Values ('0', '-1', '1.5', 'abc') Each Fail Closed
  const invalidActiveVersions = ['0', '-1', '1.5', 'abc'];
  for (const invVer of invalidActiveVersions) {
    withIsolatedEnv(
      {
        NODE_ENV: 'production',
        INFLOURA_CREDENTIAL_KEY_V1: validHex1,
        INFLOURA_CURRENT_KEY_VERSION: invVer,
      },
      () => {
        assert.throws(
          () => VaultCipher.fromEnvironment(),
          (err) =>
            err instanceof CryptographicInvariantError &&
            err.message.includes(`Invalid INFLOURA_CURRENT_KEY_VERSION "${invVer}": must be a positive integer.`),
          `Active key version "${invVer}" must be rejected with CryptographicInvariantError`
        );
      }
    );
  }
  assertionsPassed++;
  console.log('  [PASS] 22. Invalid active-version values (0, -1, 1.5, abc) each fail closed with CryptographicInvariantError');

  // 23. Missing Active Key Version in Configured Ring Fails Closed
  withIsolatedEnv(
    {
      NODE_ENV: 'production',
      INFLOURA_CREDENTIAL_KEY_V1: validHex1,
      INFLOURA_CREDENTIAL_KEY_V2: undefined,
      INFLOURA_CURRENT_KEY_VERSION: '2', // V2 requested but not present
    },
    () => {
      assert.throws(
        () => VaultCipher.fromEnvironment(),
        (err) =>
          err instanceof MasterKeyMissingError &&
          err.message.includes('Active key version 2 (INFLOURA_CURRENT_KEY_VERSION) is not present in the configured key ring.'),
        'Missing active key version must throw MasterKeyMissingError'
      );
      assertionsPassed++;
      console.log('  [PASS] 23. Missing active key version in configured key ring fails closed with MasterKeyMissingError');
    }
  );

  // 24. Production with Valid 64-Character Hex Key Boots and Roundtrips
  withIsolatedEnv(
    {
      NODE_ENV: 'production',
      INFLOURA_CREDENTIAL_KEY_V1: validHex1,
      INFLOURA_CURRENT_KEY_VERSION: '1',
    },
    () => {
      const prodCipher = VaultCipher.fromEnvironment();
      assert.strictEqual(prodCipher.getDefaultKeyVersion(), 1);

      const aad = serializeCanonicalAad(['prod_ws', 'YOUTUBE', 'token']);
      const secretText = 'prod_secret_oauth_payload_123';
      const bundle = prodCipher.encrypt(secretText, aad);
      const decrypted = prodCipher.decryptString(bundle, aad);

      assert.strictEqual(decrypted, secretText);
      assertionsPassed++;
      console.log('  [PASS] 24. Production with valid 64-char hex key boots and executes authenticated roundtrip');
    }
  );

  // 25. Development Fallback with No Configured Keys
  withIsolatedEnv(
    {
      NODE_ENV: 'development',
      INFLOURA_CREDENTIAL_KEY_V1: undefined,
      INFLOURA_CREDENTIAL_KEY_V2: undefined,
      INFLOURA_CURRENT_KEY_VERSION: undefined,
    },
    () => {
      const devCipher = VaultCipher.fromEnvironment();
      assert.strictEqual(devCipher.getDefaultKeyVersion(), 1);

      const aad = serializeCanonicalAad(['dev_ws', 'LINKEDIN']);
      const devSecret = 'dev_fallback_secret_456';
      const bundle = devCipher.encrypt(devSecret, aad);
      const decrypted = devCipher.decryptString(bundle, aad);

      assert.strictEqual(decrypted, devSecret);
      assertionsPassed++;
      console.log('  [PASS] 25. Development fallback with no configured keys initializes active v1 and roundtrips cleanly');
    }
  );

  // 26. Test Environment Deterministic Fallback
  withIsolatedEnv(
    {
      NODE_ENV: 'test',
      INFLOURA_CREDENTIAL_KEY_V1: undefined,
      INFLOURA_CREDENTIAL_KEY_V2: undefined,
      INFLOURA_CURRENT_KEY_VERSION: undefined,
    },
    () => {
      const testCipher = VaultCipher.fromEnvironment();
      assert.strictEqual(testCipher.getDefaultKeyVersion(), 1);

      const aad = serializeCanonicalAad(['test_ws', 'INSTAGRAM']);
      const testSecret = 'test_fallback_secret_789';
      const bundle = testCipher.encrypt(testSecret, aad);
      const decrypted = testCipher.decryptString(bundle, aad);

      assert.strictEqual(decrypted, testSecret);
      assertionsPassed++;
      console.log('  [PASS] 26. Test environment deterministic fallback boots active v1 and executes roundtrip');
    }
  );

  // 27. Multi-Version Key Rotation with Explicitly Configured V1 and V2 Keys (V2 Active)
  withIsolatedEnv(
    {
      NODE_ENV: 'production',
      INFLOURA_CREDENTIAL_KEY_V1: validHex1,
      INFLOURA_CREDENTIAL_KEY_V2: validHex2,
      INFLOURA_CURRENT_KEY_VERSION: '2',
    },
    () => {
      const rotatedCipher = VaultCipher.fromEnvironment();
      assert.strictEqual(rotatedCipher.getDefaultKeyVersion(), 2);
      assert.ok(rotatedCipher.hasKeyVersion(1));
      assert.ok(rotatedCipher.hasKeyVersion(2));

      // 1. Verify historical decryption: ciphertext encrypted under Key V1
      const aad = serializeCanonicalAad(['rotation_ws', 'YOUTUBE']);
      const historicalSecret = 'historical_token_encrypted_under_v1';
      const bundleV1 = rotatedCipher.encrypt(historicalSecret, aad, 1);
      assert.strictEqual(bundleV1.keyVersion, 1);

      const decryptedHistorical = rotatedCipher.decryptString(bundleV1, aad);
      assert.strictEqual(decryptedHistorical, historicalSecret);

      // 2. Verify new encryptions default to active Key V2
      const newSecret = 'new_token_encrypted_under_v2';
      const bundleV2 = rotatedCipher.encrypt(newSecret, aad);
      assert.strictEqual(bundleV2.keyVersion, 2);

      const decryptedNew = rotatedCipher.decryptString(bundleV2, aad);
      assert.strictEqual(decryptedNew, newSecret);

      assertionsPassed++;
      console.log('  [PASS] 27. Multi-version key rotation: boots v2 active, decrypts historical v1, and encrypts with v2');
    }
  );

  console.log(`\nPhase 5D-1 Suite Passed: ${assertionsPassed}/${totalAssertions} assertions passing (100%)\n`);

  return {
    name: 'OAuth Vault & Workspace RBAC Verification Suite (Phase 5D-1)',
    passed: assertionsPassed === totalAssertions,
    assertionsPassed,
    totalAssertions,
  };
}

if (process.argv[1]?.includes('test-step58-oauth-vault-and-rbac')) {
  runOAuthVaultAndRbacTests()
    .then((res) => {
      if (!res.passed) {
        console.error('Test suite failed!');
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Fatal test error:', err);
      process.exit(1);
    });
}
