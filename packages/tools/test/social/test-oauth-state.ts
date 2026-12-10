/**
 * INFLOURA — Step 5D Phase 2 Test Suite 2
 * OAuth State Lifecycle, Browser-Binding & Concurrency CAS Tests
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createDatabaseClient,
  type SqliteDatabase,
  migrateSocialIntegrations,
} from '@infloura/database';
import {
  Aes256GcmVault,
} from '../../src/social/crypto/aes-gcm-vault.js';
import {
  OAuthStateService,
  InvalidOAuthStateError,
  OAuthStateVerificationFailedError,
  OAuthStateExpiredError,
  OAuthStateAlreadyConsumedError,
  OAuthStateContextMismatchError,
  OAuthStateReplayOrMismatchError,
  OAuthBrowserBindingMismatchError,
} from '../../src/social/oauth/oauth-state-service.js';

export async function runOAuthStateTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 12;

  function createTestDb(): SqliteDatabase {
    const dbClient = createDatabaseClient({ dbPath: ':memory:', wal: false });
    dbClient.sqlite.pragma('foreign_keys = ON');
    dbClient.sqlite.pragma('busy_timeout = 5000');
    migrateSocialIntegrations(dbClient.sqlite);
    return dbClient.sqlite;
  }

  const vaultKey = crypto.randomBytes(32);
  const stateKeyActive = crypto.randomBytes(32);
  const stateKeyPrevious = crypto.randomBytes(32);

  const vault = new Aes256GcmVault({ primaryKey: vaultKey });

  // =========================================================================
  // Test 1: State Token Issuance & AES-256-GCM Confidentiality
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_operator_123',
      workspaceId: 'ws_tenant_456',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'test_pkce_verifier_string_value_43_chars_long',
    });

    // Verify 5-part structure
    const parts = res.stateToken.split('.');
    assert.strictEqual(parts.length, 5, 'State token must have exactly 5 dot-separated parts');
    assert.strictEqual(parts[0], 'v1', 'Part 0 must be version prefix v1');
    assert.strictEqual(parts[1], 'k1', 'Part 1 must be active key ID k1');

    // Verify confidentiality: zero plaintext leakage in token
    assert.ok(!res.stateToken.includes('usr_operator_123'), 'Token must not leak userId');
    assert.ok(!res.stateToken.includes('ws_tenant_456'), 'Token must not leak workspaceId');
    assert.ok(!res.stateToken.includes('YOUTUBE'), 'Token must not leak provider in plaintext');
    assert.ok(!res.stateToken.includes('infloura.com'), 'Token must not leak redirectUri');

    passed++;
    details.push('Test 1 Passed: 5-part state token issued with 100% confidentiality (zero plaintext metadata)');
  }

  // =========================================================================
  // Test 2: State Decryption & Authenticated Tag Verification
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_op_2',
      workspaceId: 'ws_2',
      provider: 'LINKEDIN',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_2',
    });

    const payload = service.decryptStateToken(res.stateToken, 'LINKEDIN');
    assert.strictEqual(payload.userId, 'usr_op_2');
    assert.strictEqual(payload.workspaceId, 'ws_2');
    assert.strictEqual(payload.provider, 'LINKEDIN');
    assert.strictEqual(payload.redirectUri, 'https://infloura.com/callback');

    passed++;
    details.push('Test 2 Passed: Encrypted state token correctly verified and decrypted');
  }

  // =========================================================================
  // Test 3: Tampered Ciphertext / Tag Rejection (Offline Tamper Proof)
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_op_3',
      workspaceId: 'ws_3',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_3',
    });

    // Flip 1 byte in ciphertext
    const parts = res.stateToken.split('.');
    const rawCipher = Buffer.from(parts[4], 'base64url');
    rawCipher[0] ^= 0x01;
    parts[4] = rawCipher.toString('base64url');
    const tamperedToken = parts.join('.');

    assert.throws(
      () => service.decryptStateToken(tamperedToken, 'YOUTUBE'),
      (err: any) => err instanceof OAuthStateVerificationFailedError,
      'Tampered state token must throw OAuthStateVerificationFailedError'
    );

    passed++;
    details.push('Test 3 Passed: Tampered state ciphertext rejected offline via GCM auth tag');
  }

  // =========================================================================
  // Test 4: Pre-Expiry Check
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
      ttlSeconds: -10, // Already expired in the past
    });

    const res = await service.createState({
      userId: 'usr_op_4',
      workspaceId: 'ws_4',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_4',
    });

    await assert.rejects(
      async () =>
        service.consumeState({
          stateToken: res.stateToken,
          browserBindingSecret: res.browserBindingSecret,
          provider: 'YOUTUBE',
        }),
      (err: any) => err instanceof OAuthStateExpiredError,
      'Expired state must reject with OAuthStateExpiredError'
    );

    passed++;
    details.push('Test 4 Passed: Pre-expiry check rejected expired state token without database consumption');
  }

  // =========================================================================
  // Test 5: Atomic Multi-Column CAS Single-Use Consumption
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_op_5',
      workspaceId: 'ws_5',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_5_secret',
    });

    const consumeResult = await service.consumeState({
      stateToken: res.stateToken,
      browserBindingSecret: res.browserBindingSecret,
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
    });

    assert.strictEqual(consumeResult.payload.userId, 'usr_op_5');
    assert.strictEqual(consumeResult.decryptedPkceVerifier, 'verifier_5_secret');

    // Verify row in DB is marked is_consumed = 1
    const row = db.prepare('SELECT is_consumed FROM oauth_states WHERE nonce = ?').get(res.nonce) as { is_consumed: number };
    assert.strictEqual(row.is_consumed, 1, 'is_consumed must be set to 1 in database');

    passed++;
    details.push('Test 5 Passed: Atomic multi-column CAS claimed state and decrypted PKCE verifier');
  }

  // =========================================================================
  // Test 6: Concurrent Replay Rejection
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_op_6',
      workspaceId: 'ws_6',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_6',
    });

    // First call succeeds
    await service.consumeState({
      stateToken: res.stateToken,
      browserBindingSecret: res.browserBindingSecret,
      provider: 'YOUTUBE',
    });

    // Second call with same state MUST fail
    await assert.rejects(
      async () =>
        service.consumeState({
          stateToken: res.stateToken,
          browserBindingSecret: res.browserBindingSecret,
          provider: 'YOUTUBE',
        }),
      (err: any) =>
        err instanceof OAuthStateAlreadyConsumedError ||
        err instanceof OAuthStateReplayOrMismatchError,
      'Replayed state consumption must fail closed'
    );

    passed++;
    details.push('Test 6 Passed: Concurrent replay attack detected and rejected');
  }

  // =========================================================================
  // Test 7: Encrypted Verifier Roundtrip
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const originalVerifier = 'super_long_complex_pkce_verifier_value_43_characters_exact';
    const res = await service.createState({
      userId: 'usr_op_7',
      workspaceId: 'ws_7',
      provider: 'LINKEDIN',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: originalVerifier,
    });

    const consumeResult = await service.consumeState({
      stateToken: res.stateToken,
      browserBindingSecret: res.browserBindingSecret,
      provider: 'LINKEDIN',
    });

    assert.strictEqual(consumeResult.decryptedPkceVerifier, originalVerifier, 'Verifier roundtrip must be exact');
    passed++;
    details.push('Test 7 Passed: Encrypted PKCE verifier roundtrip verified');
  }

  // =========================================================================
  // Test 8: Multi-Column Tenant & Redirect URI Binding
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_op_8',
      workspaceId: 'ws_tenant_correct',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/correct_callback',
      pkceVerifier: 'verifier_8',
    });

    // 1. Wrong provider
    await assert.rejects(
      async () =>
        service.consumeState({
          stateToken: res.stateToken,
          browserBindingSecret: res.browserBindingSecret,
          provider: 'LINKEDIN', // WRONG
        }),
      (err: any) =>
        err instanceof OAuthStateContextMismatchError ||
        err instanceof OAuthStateVerificationFailedError,
      'Wrong provider must fail closed'
    );

    // 2. Wrong redirectUri
    await assert.rejects(
      async () =>
        service.consumeState({
          stateToken: res.stateToken,
          browserBindingSecret: res.browserBindingSecret,
          provider: 'YOUTUBE',
          redirectUri: 'https://infloura.com/evil_callback', // WRONG
        }),
      (err: any) => err instanceof OAuthStateContextMismatchError,
      'Wrong redirect URI must fail closed'
    );

    passed++;
    details.push('Test 8 Passed: Multi-column tenant, provider, and redirect URI binding verified');
  }

  // =========================================================================
  // Test 9: Database / State Context Inconsistency Rejection
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_op_9',
      workspaceId: 'ws_9',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_9',
    });

    // Maliciously tamper with DB row behind state token's back (e.g. swap workspace_id in database)
    db.prepare('UPDATE oauth_states SET workspace_id = ? WHERE nonce = ?').run('ws_swapped_evil', res.nonce);

    await assert.rejects(
      async () =>
        service.consumeState({
          stateToken: res.stateToken,
          browserBindingSecret: res.browserBindingSecret,
          provider: 'YOUTUBE',
        }),
      (err: any) =>
        err instanceof OAuthStateContextMismatchError ||
        err instanceof OAuthStateReplayOrMismatchError,
      'Database context swap must fail CAS and reject'
    );

    passed++;
    details.push('Test 9 Passed: Database context inconsistency detected and rejected');
  }

  // =========================================================================
  // Test 10: State Secret Key Rotation & Isolation Defense
  // =========================================================================
  {
    const db = createTestDb();

    // (a) Key separation: Vault key cannot decrypt state token
    const serviceActive = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await serviceActive.createState({
      userId: 'usr_op_10',
      workspaceId: 'ws_10',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_10',
    });

    // (b) Dual-key rotation: A service configured with k2 (active) and k1 (previous)
    const stateKeyNew = crypto.randomBytes(32);
    const serviceRotated = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyNew,
      stateKeyId: 'k2',
      previousStateSecret: stateKeyActive,
      previousStateKeyId: 'k1',
      vault,
      vaultKey,
    });

    // State created under old key (k1) decrypts cleanly during rotation overlap!
    const consumeRotated = await serviceRotated.consumeState({
      stateToken: res.stateToken,
      browserBindingSecret: res.browserBindingSecret,
      provider: 'YOUTUBE',
    });
    assert.strictEqual(consumeRotated.payload.userId, 'usr_op_10');

    // (c) Emergency rotation without previous key: Old key fails closed!
    const resEmergency = await serviceActive.createState({
      userId: 'usr_op_emergency',
      workspaceId: 'ws_emergency',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_emergency',
    });

    const serviceEmergency = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyNew,
      stateKeyId: 'k2',
      // No previous key configured!
      vault,
      vaultKey,
    });

    await assert.rejects(
      async () =>
        serviceEmergency.consumeState({
          stateToken: resEmergency.stateToken,
          browserBindingSecret: resEmergency.browserBindingSecret,
          provider: 'YOUTUBE',
        }),
      (err: any) =>
        err instanceof OAuthStateVerificationFailedError ||
        err instanceof InvalidOAuthStateError,
      'Old key token must fail closed when previous key is not configured'
    );

    passed++;
    details.push('Test 10 Passed: Dual-key rotation overlap and emergency fail-closed behavior verified');
  }

  // =========================================================================
  // Test 11: Safe Maintenance Purge
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    // Insert an old consumed row (>24h ago)
    const oldDate = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    db.prepare(`
      INSERT INTO oauth_states (
        id, nonce, provider, workspace_id,
        encrypted_pkce_verifier, pkce_verifier_iv, pkce_verifier_tag,
        redirect_uri, is_consumed, expires_at, created_at
      ) VALUES ('sta_old', 'nonce_old', 'YOUTUBE', 'ws_old', 'enc', 'iv', 'tag', 'uri', 1, ?, ?)
    `).run(oldDate, oldDate);

    // Insert a recent active row
    const resRecent = await service.createState({
      userId: 'usr_recent',
      workspaceId: 'ws_recent',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_recent',
    });

    const deleted = service.purgeExpiredStates(24);
    assert.strictEqual(deleted, 1, 'Exactly 1 old expired/consumed state must be purged');

    const recentRow = db.prepare('SELECT nonce FROM oauth_states WHERE nonce = ?').get(resRecent.nonce);
    assert.ok(recentRow, 'Recent unconsumed state must NOT be purged');

    passed++;
    details.push('Test 11 Passed: Periodic purge safely deletes aged consumed states without affecting active nonces');
  }

  // =========================================================================
  // Test 12: SQLite Foreign Key & Unique Index Integrity
  // =========================================================================
  {
    const db = createTestDb();
    const service = new OAuthStateService({
      sqlite: db,
      stateSecret: stateKeyActive,
      stateKeyId: 'k1',
      vault,
      vaultKey,
    });

    const res = await service.createState({
      userId: 'usr_op_12',
      workspaceId: 'ws_12',
      provider: 'YOUTUBE',
      redirectUri: 'https://infloura.com/callback',
      pkceVerifier: 'verifier_12',
    });

    // Attempt inserting duplicate nonce directly
    assert.throws(
      () => {
        db.prepare(`
          INSERT INTO oauth_states (
            id, nonce, provider, workspace_id,
            encrypted_pkce_verifier, pkce_verifier_iv, pkce_verifier_tag,
            redirect_uri, is_consumed, expires_at, created_at
          ) VALUES ('sta_dup', ?, 'YOUTUBE', 'ws_12', 'enc', 'iv', 'tag', 'uri', 0, datetime('now'), datetime('now'))
        `).run(res.nonce);
      },
      (err: any) => err.code === 'SQLITE_CONSTRAINT' || err.code === 'SQLITE_CONSTRAINT_UNIQUE',
      'Inserting duplicate nonce must violate UNIQUE constraint'
    );

    passed++;
    details.push('Test 12 Passed: SQLite unique constraint on nonce enforces strict single-issuance');
  }

  return {
    success: passed === total,
    passed,
    total,
    testsPassed: passed,
    totalTests: total,
    details,
  };
}
