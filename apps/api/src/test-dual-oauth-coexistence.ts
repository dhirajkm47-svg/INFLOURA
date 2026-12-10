import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import {
  Database,
  createDatabaseClient,
  initializeSchema,
  SqliteOAuthCredentialRepository,
  SqliteOAuthFlowSessionRepository,
  SqliteOAuthRevocationJobRepository,
  DatabaseBackupService,
} from '@infloura/database';
import {
  VaultCipher,
  buildVaultTokenAad,
  buildPkceVerifierAad,
  buildRevocationJobTokenAad,
  zeroBuffer,
  OAuthVaultService,
  Aes256GcmVault,
  buildCanonicalAad,
} from '@infloura/tools';
import { loadConfig } from './config/index.js';
import { oauthRoutes } from './routes/v1/oauth.js';
import {
  DefaultWorkspaceAuthorizationService,
  type IAuthenticator,
  type RequestIdentity,
} from './security/index.js';
import { createUnifiedLauncher } from './launcher.js';

export async function runDualOAuthCoexistenceTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  const total = 5;
  console.log('\nRunning Dual OAuth Vault Coexistence, Decryption Parity & Gating Suite...\n');

  // 1. Encrypted-row AES-GCM decrypt & AAD parity after legacy M18B -> Dual Vault migration
  {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const now = new Date().toISOString();
    const later = new Date(Date.now() + 3600_000).toISOString();

    const masterKeyV1 = crypto.createHash('sha256').update('dual_oauth_v1').digest();
    const cipher = new VaultCipher(new Map([[1, masterKeyV1]]), 1);

    const credId = 'creds_migrated_parity_1';
    const accessPlain = 'ya29.legacy_access_secret_value';
    const refreshPlain = '1//legacy_refresh_secret_value';
    const pkcePlain = 'legacy_pkce_code_verifier_987654321';
    const revPlain = 'ya29.token_queued_for_revocation';
    const stateTok = 'S'.repeat(43);

    const accessBundle = cipher.encrypt(
      accessPlain,
      buildVaultTokenAad({
        workspaceId: 'ws_parity',
        platform: 'INSTAGRAM_BUSINESS',
        accountReference: 'ig_parity_1',
        credentialId: credId,
        tokenPurpose: 'ACCESS_TOKEN',
        keyVersion: 1,
      }),
      1
    );
    const refreshBundle = cipher.encrypt(
      refreshPlain,
      buildVaultTokenAad({
        workspaceId: 'ws_parity',
        platform: 'INSTAGRAM_BUSINESS',
        accountReference: 'ig_parity_1',
        credentialId: credId,
        tokenPurpose: 'REFRESH_TOKEN',
        keyVersion: 1,
      }),
      1
    );
    const pkceBundle = cipher.encrypt(
      pkcePlain,
      buildPkceVerifierAad({
        workspaceId: 'ws_parity',
        platform: 'INSTAGRAM_BUSINESS',
        principalSubject: 'op_parity',
        stateToken: stateTok,
        keyVersion: 1,
      }),
      1
    );
    const revBundle = cipher.encrypt(
      revPlain,
      buildRevocationJobTokenAad({
        workspaceId: 'ws_parity',
        platform: 'INSTAGRAM_BUSINESS',
        accountReference: 'ig_parity_1',
        credentialId: credId,
        expectedCredentialVersion: 1,
        tokenType: 'ACCESS_TOKEN',
        keyVersion: 1,
      }),
      1
    );

    sqlite.exec(`
      CREATE TABLE oauth_credentials (
        id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account_reference TEXT NOT NULL,
        account_name TEXT, auth_type TEXT NOT NULL, encrypted_access_token TEXT NOT NULL, access_token_iv TEXT NOT NULL,
        access_token_auth_tag TEXT NOT NULL, encrypted_refresh_token TEXT, refresh_token_iv TEXT, refresh_token_auth_tag TEXT,
        key_version INTEGER NOT NULL DEFAULT 1, expires_at TEXT NOT NULL, refresh_token_expires_at TEXT,
        requires_interactive_renewal INTEGER NOT NULL DEFAULT 0, scopes TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE',
        credential_version INTEGER NOT NULL DEFAULT 1, lease_owner TEXT, lease_expires_at TEXT, lease_purpose TEXT,
        revocation_attempts INTEGER NOT NULL DEFAULT 0, revocation_last_error TEXT, terminal_retention_until TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE oauth_flow_sessions (
        state_token TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, principal_subject TEXT NOT NULL, platform TEXT NOT NULL,
        redirect_uri TEXT NOT NULL, encrypted_code_verifier TEXT, code_verifier_iv TEXT, code_verifier_auth_tag TEXT,
        key_version INTEGER NOT NULL DEFAULT 1, expected_scopes TEXT NOT NULL, session_cookie_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL, consumed_at TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE oauth_revocation_jobs (
        id TEXT PRIMARY KEY, credential_id TEXT NOT NULL REFERENCES oauth_credentials(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL, platform TEXT NOT NULL, account_reference TEXT NOT NULL,
        expected_credential_version INTEGER NOT NULL, encrypted_token_to_revoke TEXT NOT NULL, token_iv TEXT NOT NULL,
        token_auth_tag TEXT NOT NULL, token_key_version INTEGER NOT NULL DEFAULT 1, token_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING', attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5,
        next_retry_at TEXT NOT NULL, last_error TEXT, lease_owner TEXT, lease_expires_at TEXT, lease_token INTEGER NOT NULL DEFAULT 0,
        terminal_retention_until TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);

    sqlite
      .prepare(
        `INSERT INTO oauth_credentials (
          id, workspace_id, platform, account_reference, auth_type,
          encrypted_access_token, access_token_iv, access_token_auth_tag,
          encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
          key_version, expires_at, scopes, status, credential_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        credId,
        'ws_parity',
        'INSTAGRAM_BUSINESS',
        'ig_parity_1',
        'OAUTH_2_CODE',
        accessBundle.ciphertext,
        accessBundle.iv,
        accessBundle.authTag,
        refreshBundle.ciphertext,
        refreshBundle.iv,
        refreshBundle.authTag,
        1,
        later,
        '[]',
        'ACTIVE',
        1,
        now,
        now
      );

    sqlite
      .prepare(
        `INSERT INTO oauth_flow_sessions (
          state_token, workspace_id, principal_subject, platform, redirect_uri,
          encrypted_code_verifier, code_verifier_iv, code_verifier_auth_tag,
          key_version, expected_scopes, session_cookie_hash, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        stateTok,
        'ws_parity',
        'op_parity',
        'INSTAGRAM_BUSINESS',
        'http://localhost/cb',
        pkceBundle.ciphertext,
        pkceBundle.iv,
        pkceBundle.authTag,
        1,
        '[]',
        'cookie_hash',
        later,
        now
      );

    sqlite
      .prepare(
        `INSERT INTO oauth_revocation_jobs (
          id, credential_id, workspace_id, platform, account_reference, expected_credential_version,
          encrypted_token_to_revoke, token_iv, token_auth_tag, token_key_version, token_type,
          status, next_retry_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'rev_parity_1',
        credId,
        'ws_parity',
        'INSTAGRAM_BUSINESS',
        'ig_parity_1',
        1,
        revBundle.ciphertext,
        revBundle.iv,
        revBundle.authTag,
        1,
        'ACCESS_TOKEN',
        'PENDING',
        now,
        now,
        now
      );

    // Run full upgrade & migration
    initializeSchema(sqlite);

    const credRepo = new SqliteOAuthCredentialRepository(sqlite, {
      cipher,
      buildAad: buildVaultTokenAad,
      zeroBuffer,
    });
    const flowRepo = new SqliteOAuthFlowSessionRepository(sqlite);
    const revRepo = new SqliteOAuthRevocationJobRepository(sqlite);

    const migratedCred = await credRepo.findByAccount('ws_parity', 'INSTAGRAM_BUSINESS', 'ig_parity_1');
    assert.ok(migratedCred);
    assert.strictEqual(
      cipher.decryptString(
        {
          ciphertext: migratedCred.encryptedAccessToken,
          iv: migratedCred.accessTokenIv,
          authTag: migratedCred.accessTokenAuthTag,
          keyVersion: migratedCred.keyVersion,
        },
        buildVaultTokenAad({
          workspaceId: migratedCred.workspaceId,
          platform: migratedCred.platform,
          accountReference: migratedCred.accountReference,
          credentialId: migratedCred.id,
          tokenPurpose: 'ACCESS_TOKEN',
          keyVersion: migratedCred.keyVersion,
        })
      ),
      accessPlain
    );
    assert.strictEqual(
      cipher.decryptString(
        {
          ciphertext: migratedCred.encryptedRefreshToken!,
          iv: migratedCred.refreshTokenIv!,
          authTag: migratedCred.refreshTokenAuthTag!,
          keyVersion: migratedCred.keyVersion,
        },
        buildVaultTokenAad({
          workspaceId: migratedCred.workspaceId,
          platform: migratedCred.platform,
          accountReference: migratedCred.accountReference,
          credentialId: migratedCred.id,
          tokenPurpose: 'REFRESH_TOKEN',
          keyVersion: migratedCred.keyVersion,
        })
      ),
      refreshPlain
    );

    const migratedSession = await flowRepo.findSession(stateTok);
    assert.ok(migratedSession);
    assert.strictEqual(
      cipher.decryptString(
        {
          ciphertext: migratedSession.encryptedCodeVerifier!,
          iv: migratedSession.codeVerifierIv!,
          authTag: migratedSession.codeVerifierAuthTag!,
          keyVersion: migratedSession.keyVersion,
        },
        buildPkceVerifierAad({
          workspaceId: migratedSession.workspaceId,
          platform: migratedSession.platform,
          principalSubject: migratedSession.principalSubject,
          stateToken: migratedSession.stateToken,
          keyVersion: migratedSession.keyVersion,
        })
      ),
      pkcePlain
    );

    const migratedJob = await revRepo.findById('rev_parity_1');
    assert.ok(migratedJob);
    assert.strictEqual(
      cipher.decryptString(
        {
          ciphertext: migratedJob.encryptedTokenToRevoke,
          iv: migratedJob.tokenIv,
          authTag: migratedJob.tokenAuthTag,
          keyVersion: migratedJob.tokenKeyVersion,
        },
        buildRevocationJobTokenAad({
          workspaceId: migratedJob.workspaceId,
          platform: migratedJob.platform,
          accountReference: migratedJob.accountReference,
          credentialId: migratedJob.credentialId,
          expectedCredentialVersion: migratedJob.expectedCredentialVersion,
          tokenType: migratedJob.tokenType,
          keyVersion: migratedJob.tokenKeyVersion,
        })
      ),
      revPlain
    );

    // Step 5D Aes256GcmVault coexists independently
    const step5dKey = crypto.randomBytes(32);
    const step5dVault = new Aes256GcmVault({ primaryKey: step5dKey, keyVersion: 1, nodeEnv: 'test' });
    const step5dAad = buildCanonicalAad({ id: 'sa_5d', provider: 'YOUTUBE', workspaceId: 'ws_parity', keyVersion: 1 });
    const step5dEnc = step5dVault.encrypt('step5d_secret', step5dAad);
    assert.strictEqual(step5dVault.decryptToString(step5dEnc, step5dAad), 'step5d_secret');

    sqlite.close();
    passed++;
    console.log('  [PASS] 1. AES-GCM decrypt & AAD parity verified across migrated M18B and Step 5D vaults');
  }

  // 2. Default-disabled operational gating across dev/test/prod configs
  {
    const devCfg = loadConfig({ NODE_ENV: 'development' });
    const testCfg = loadConfig({ NODE_ENV: 'test' });
    const prodCfg = loadConfig({
      NODE_ENV: 'production',
      INFLOURA_CORS_ALLOWED_ORIGINS: 'https://infloura.vercel.app',
      INFLOURA_MEDIA_TICKET_SECRET: 'test_media_ticket_secret_at_least_32_bytes_long',
    });
    assert.strictEqual(devCfg.INFLOURA_M18B_OAUTH_VAULT_ENABLED, false);
    assert.strictEqual(testCfg.INFLOURA_M18B_OAUTH_VAULT_ENABLED, false);
    assert.strictEqual(prodCfg.INFLOURA_M18B_OAUTH_VAULT_ENABLED, false);
    passed++;
    console.log('  [PASS] 2. INFLOURA_M18B_OAUTH_VAULT_ENABLED defaults to false across dev/test/prod');
  }

  // 3. Direct oauthRoutes rejects Step 5D-owned YOUTUBE & LINKEDIN by default
  {
    const sqlite = new Database(':memory:');
    initializeSchema(sqlite);
    const cipher = new VaultCipher(
      new Map([[1, crypto.createHash('sha256').update('route_gate_key').digest()]]),
      1
    );
    const credRepo = new SqliteOAuthCredentialRepository(sqlite, {
      cipher,
      buildAad: buildVaultTokenAad,
      zeroBuffer,
    });
    const flowRepo = new SqliteOAuthFlowSessionRepository(sqlite);
    const vaultService = new OAuthVaultService(flowRepo, credRepo, cipher);
    const mockAuth: IAuthenticator = {
      name: 'admin',
      async authenticate(): Promise<RequestIdentity> {
        return { subject: 'admin_1', authMethod: 'test', scopes: ['*'] };
      },
    };
    const wsAuth = new DefaultWorkspaceAuthorizationService({
      admin_1: [{ workspaceId: 'ws_gate', role: 'ADMIN', isActive: true }],
    });

    const app = Fastify();
    await app.register(
      oauthRoutes({
        oauthVaultService: vaultService,
        workspaceAuthService: wsAuth,
        authenticator: mockAuth,
        credentialRepo: credRepo,
      }),
      { prefix: '/v1' }
    );

    const ytRes = await app.inject({
      method: 'GET',
      url: '/v1/oauth/authorize/youtube',
      headers: { 'x-workspace-id': 'ws_gate' },
    });
    const liRes = await app.inject({
      method: 'GET',
      url: '/v1/oauth/callback/linkedin?state=x&code=y',
    });
    const discRes = await app.inject({
      method: 'POST',
      url: '/v1/oauth/disconnect/youtube/UC_1',
      headers: { 'x-workspace-id': 'ws_gate' },
    });
    assert.strictEqual(ytRes.statusCode, 409);
    assert.strictEqual(liRes.statusCode, 409);
    assert.strictEqual(discRes.statusCode, 409);
    assert.strictEqual(ytRes.json().error.code, 'PLATFORM_OWNED_BY_SOCIAL_VAULT');

    await app.close();
    sqlite.close();
    passed++;
    console.log('  [PASS] 3. M18B oauthRoutes rejects YOUTUBE/LINKEDIN overlap by default with HTTP 409');
  }

  // 4. Launcher with default config boots cleanly without initializing M18B OAuth subsystem or dev fallback
  {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-dual-launcher-'));
    const runtime = await createUnifiedLauncher({
      apiConfig: {
        NODE_ENV: 'test',
        PORT: 0,
        HOST: '127.0.0.1',
        INFLOURA_DB_PATH: path.join(tmpDir, 'test.sqlite'),
        LOG_LEVEL: 'silent',
        INFLOURA_MANAGED_MEDIA_DIR: path.join(tmpDir, 'media'),
        INFLOURA_M18B_OAUTH_VAULT_ENABLED: false,
      },
    });
    assert.strictEqual(runtime.revocationWorker, undefined);
    assert.strictEqual(runtime.lifecycleService, undefined);
    try {
      const address = await runtime.start();
      const healthRes = await fetch(`${address}/v1/health`);
      assert.strictEqual(healthRes.status, 200);
      const oauthRes = await fetch(`${address}/v1/oauth/authorize/instagram_business`);
      assert.strictEqual(oauthRes.status, 404, 'M18B /v1/oauth/* routes must not be mounted by default');
    } finally {
      await runtime.stop('TEST_DONE');
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
    passed++;
    console.log('  [PASS] 4. UnifiedRuntime keeps M18B OAuth disabled & unmounted by default');
  }

  // 5. DatabaseBackupService createBackup + verifyBackup + restoreBackupExplicit compatibility at schema v73
  {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-v73-backup-'));
    const liveDbPath = path.join(tmpDir, 'live.sqlite');
    const backupDir = path.join(tmpDir, 'backups');
    const restoredDbPath = path.join(tmpDir, 'restored.sqlite');

    const db = createDatabaseClient({ dbPath: liveDbPath });
    initializeSchema(db);

    const service = new DatabaseBackupService({
      sqlite: db.sqlite,
      backupDir,
      minExpectedSchemaVersion: 73,
    });
    const backup = await service.createBackup({ label: 'v73check' });
    const verified = await service.verifyAndStageRestore({
      backupPath: backup.backupPath,
      expectedSchemaVersion: 73,
      requiredTables: ['oauth_credentials', 'oauth_vault_credentials', 'social_accounts'],
    });
    assert.strictEqual(verified.valid, true);
    assert.strictEqual(verified.schemaVersion, 73);
    assert.strictEqual(verified.foreignKeyViolationsCount, 0);

    db.close();
    const restored = await service.restoreBackupExplicit({
      backupPath: backup.backupPath,
      targetDbPath: restoredDbPath,
      confirmTargetStopped: true,
      expectedSchemaVersion: 73,
      requiredTables: ['oauth_credentials', 'oauth_vault_credentials'],
    });
    assert.ok(restored.restoredPath.endsWith('restored.sqlite'));
    await fs.rm(tmpDir, { recursive: true, force: true });
    passed++;
    console.log('  [PASS] 5. DatabaseBackupService backup, verify & restore pass at schema version 73');
  }

  console.log(`\nDual OAuth Coexistence & Gating Suite Passed: ${passed}/${total}\n`);
  return { success: passed === total, passed, total, testsPassed: passed, totalTests: total };
}

if (process.argv[1]?.endsWith('test-dual-oauth-coexistence.ts')) {
  runDualOAuthCoexistenceTests()
    .then((res) => {
      if (!res.success) process.exit(1);
      process.exit(0);
    })
    .catch((err) => {
      console.error('Dual OAuth coexistence test failed:', err);
      process.exit(1);
    });
}
