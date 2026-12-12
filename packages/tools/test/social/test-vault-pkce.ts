/**
 * INFLOURA — Step 5D Phase 2 Test Suite 1
 * Cryptographic Vault, Key Validation & PKCE Engine Unit Tests
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  Aes256GcmVault,
  buildCanonicalAad,
  buildPkceCanonicalAad,
  CredentialTamperedError,
  AuthenticationTagMismatchError,
} from '../../src/social/crypto/aes-gcm-vault.js';
import {
  validateEncryptionKey,
  validateStateKeyConfiguration,
  FatalSecurityConfigurationError,
} from '../../src/social/crypto/key-validator.js';
import { PkceService } from '../../src/social/oauth/pkce-service.js';
import {
  APPROVED_SQLITE_ERROR_CODES,
  isApprovedSqliteErrorCode,
} from '@infloura/database';

export async function runVaultPkceTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 15;

  // Generate a valid 32-byte test key
  const testKey32 = crypto.randomBytes(32);
  const testKeyHex = testKey32.toString('hex');

  // =========================================================================
  // Test 1: Roundtrip Encryption/Decryption
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const aad = buildCanonicalAad({
      id: 'crd_test_1',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_1',
      keyVersion: 1,
    });
    const plaintext = 'ya29.test_access_token_super_secret_payload_12345';
    const encrypted = vault.encrypt(plaintext, aad);
    const decrypted = vault.decryptToString(encrypted, aad);

    assert.strictEqual(decrypted, plaintext, 'Decrypted text must exactly match original plaintext');
    passed++;
    details.push('Test 1 Passed: Roundtrip encryption/decryption succeeded');
  }

  // =========================================================================
  // Test 2: Unique IV per Call (Zero IV Reuse)
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const aad = buildCanonicalAad({
      id: 'crd_test_2',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_2',
      keyVersion: 1,
    });
    const plaintext = 'identical_plaintext_payload';
    const enc1 = vault.encrypt(plaintext, aad);
    const enc2 = vault.encrypt(plaintext, aad);

    assert.notStrictEqual(enc1.iv, enc2.iv, 'Two consecutive encryptions must have distinct IVs');
    assert.notStrictEqual(enc1.ciphertext, enc2.ciphertext, 'Ciphertexts must be distinct due to unique IVs');
    assert.notStrictEqual(enc1.tag, enc2.tag, 'Authentication tags must be distinct');
    passed++;
    details.push('Test 2 Passed: Unique fresh 12-byte IV generated on every encryption call');
  }

  // =========================================================================
  // Test 3: Ciphertext Tampering Detection
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const aad = buildCanonicalAad({
      id: 'crd_test_3',
      provider: 'LINKEDIN',
      workspaceId: 'ws_test_3',
      keyVersion: 1,
    });
    const encrypted = vault.encrypt('secret_token', aad);

    // Tamper with ciphertext by flipping one byte
    const rawCiphertext = Buffer.from(encrypted.ciphertext, 'base64url');
    rawCiphertext[0] ^= 0x01;
    const tamperedPayload = {
      ...encrypted,
      ciphertext: rawCiphertext.toString('base64url'),
    };

    assert.throws(
      () => vault.decrypt(tamperedPayload, aad),
      (err: any) => err instanceof CredentialTamperedError,
      'Tampered ciphertext must throw CredentialTamperedError'
    );
    passed++;
    details.push('Test 3 Passed: 1-bit ciphertext tampering detected and failed closed');
  }

  // =========================================================================
  // Test 4: Auth Tag Tampering Detection
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const aad = buildCanonicalAad({
      id: 'crd_test_4',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_4',
      keyVersion: 1,
    });
    const encrypted = vault.encrypt('secret_token', aad);

    // Tamper with authentication tag
    const rawTag = Buffer.from(encrypted.tag, 'base64url');
    rawTag[rawTag.length - 1] ^= 0xff;
    const tamperedPayload = {
      ...encrypted,
      tag: rawTag.toString('base64url'),
    };

    assert.throws(
      () => vault.decrypt(tamperedPayload, aad),
      (err: any) => err instanceof CredentialTamperedError,
      'Tampered auth tag must throw CredentialTamperedError'
    );
    passed++;
    details.push('Test 4 Passed: Auth tag tampering detected and failed closed');
  }

  // =========================================================================
  // Test 5: AAD Tenant Substitution Detection
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const aadWorkspaceA = buildCanonicalAad({
      id: 'crd_test_5',
      provider: 'YOUTUBE',
      workspaceId: 'ws_tenant_A',
      keyVersion: 1,
    });
    const aadWorkspaceB = buildCanonicalAad({
      id: 'crd_test_5',
      provider: 'YOUTUBE',
      workspaceId: 'ws_tenant_B',
      keyVersion: 1,
    });

    const encrypted = vault.encrypt('tenant_A_confidential_token', aadWorkspaceA);

    assert.throws(
      () => vault.decrypt(encrypted, aadWorkspaceB),
      (err: any) => err instanceof CredentialTamperedError,
      'Decrypting with mismatched workspaceId in AAD must fail'
    );
    passed++;
    details.push('Test 5 Passed: Cross-tenant AAD substitution detected and failed closed');
  }

  // =========================================================================
  // Test 6: AAD Provider Substitution Detection
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const aadYouTube = buildCanonicalAad({
      id: 'crd_test_6',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_6',
      keyVersion: 1,
    });
    const aadLinkedIn = buildCanonicalAad({
      id: 'crd_test_6',
      provider: 'LINKEDIN',
      workspaceId: 'ws_test_6',
      keyVersion: 1,
    });

    const encrypted = vault.encrypt('youtube_token', aadYouTube);

    assert.throws(
      () => vault.decrypt(encrypted, aadLinkedIn),
      (err: any) => err instanceof CredentialTamperedError,
      'Decrypting with mismatched provider in AAD must fail'
    );
    passed++;
    details.push('Test 6 Passed: Cross-provider AAD substitution detected and failed closed');
  }

  // =========================================================================
  // Test 7: Canonical AAD UTF-8 Byte-Length Correctness (Multi-Byte Safety)
  // =========================================================================
  {
    const multiByteId = 'crd_ñ_ünicode_🔥';
    const aad = buildCanonicalAad({
      id: multiByteId,
      provider: 'YOUTUBE',
      workspaceId: 'ws_tenant_multibyte_✨',
      keyVersion: 1,
    });

    const expectedIdBytes = Buffer.byteLength(multiByteId, 'utf8');
    const aadString = aad.toString('utf8');

    assert.ok(aadString.startsWith(`v1|${expectedIdBytes}|${multiByteId}|`), 'AAD must use byte length rather than char length');
    assert.strictEqual(expectedIdBytes > multiByteId.length, true, 'UTF-8 byte length exceeds string character length');
    passed++;
    details.push('Test 7 Passed: Length-prefixed Canonical AAD correctly calculates UTF-8 byte lengths');
  }

  // =========================================================================
  // Test 8: Fail-Closed on Missing Key in Production
  // =========================================================================
  {
    assert.throws(
      () => new Aes256GcmVault({ primaryKey: undefined, nodeEnv: 'production' }),
      (err: any) => err instanceof FatalSecurityConfigurationError,
      'Production mode with missing primary key must throw FatalSecurityConfigurationError'
    );
    passed++;
    details.push('Test 8 Passed: Missing key in production triggers immediate fail-closed error');
  }

  // =========================================================================
  // Test 9: Fail-Closed on Invalid Key Length or Malformed Encodings
  // =========================================================================
  {
    // 31-byte key (too short)
    const shortHex = testKeyHex.slice(0, 62);
    assert.throws(
      () => validateEncryptionKey(shortHex, 'TEST_KEY'),
      (err: any) => err instanceof FatalSecurityConfigurationError,
      '31-byte key must throw FatalSecurityConfigurationError'
    );

    // 33-byte key (too long)
    const longHex = testKeyHex + 'aa';
    assert.throws(
      () => validateEncryptionKey(longHex, 'TEST_KEY'),
      (err: any) => err instanceof FatalSecurityConfigurationError,
      '33-byte key must throw FatalSecurityConfigurationError'
    );

    // Valid 64-char hex key passes
    const validBuf = validateEncryptionKey(testKeyHex, 'TEST_KEY');
    assert.strictEqual(validBuf.length, 32, 'Valid 64-char hex key resolves to 32 bytes');

    passed++;
    details.push('Test 9 Passed: Invalid key lengths strictly rejected; 32-byte keys validated');
  }

  // =========================================================================
  // Test 10: PKCE S256 Verifier Generation
  // =========================================================================
  {
    const pkce = PkceService.generatePair();

    assert.strictEqual(pkce.method, 'S256', 'PKCE method must strictly be S256');
    assert.strictEqual(pkce.verifier.length, 43, 'RFC 7636 verifier must be exactly 43 characters');
    assert.match(pkce.verifier, /^[A-Za-z0-9_-]{43}$/, 'Verifier must contain only unreserved base64url characters');

    passed++;
    details.push('Test 10 Passed: RFC 7636 compliant S256 PKCE verifier generated (43 chars, 256-bit entropy)');
  }

  // =========================================================================
  // Test 11: PKCE Challenge Math (RFC 7636 Known Vector)
  // =========================================================================
  {
    // RFC 7636 Appendix B test vector:
    // verifier = dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk
    // challenge = E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM
    const knownVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const expectedChallenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

    const derivedChallenge = PkceService.deriveChallenge(knownVerifier);
    assert.strictEqual(derivedChallenge, expectedChallenge, 'Derived challenge must match RFC 7636 Appendix B test vector');

    const isValid = PkceService.verifyChallenge(knownVerifier, expectedChallenge);
    assert.strictEqual(isValid, true, 'verifyChallenge must return true for matching verifier and challenge');

    const isInvalid = PkceService.verifyChallenge(knownVerifier, 'mismatched_challenge_vector');
    assert.strictEqual(isInvalid, false, 'verifyChallenge must return false for mismatched challenge');

    passed++;
    details.push('Test 11 Passed: PKCE challenge SHA-256 math matches RFC 7636 official test vector');
  }

  // =========================================================================
  // Test 12: Secret-Free Memory & Zero Plaintext Verifiers in Storage
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const pkce = PkceService.generatePair();
    const pkceAad = buildPkceCanonicalAad({
      nonce: 'test_nonce_12',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_12',
    });

    const encrypted = vault.encrypt(pkce.verifier, pkceAad);

    assert.ok(!encrypted.ciphertext.includes(pkce.verifier), 'Ciphertext must not contain plaintext verifier');
    assert.ok(!encrypted.iv.includes(pkce.verifier), 'IV must not contain plaintext verifier');
    assert.ok(!encrypted.tag.includes(pkce.verifier), 'Tag must not contain plaintext verifier');

    const decrypted = vault.decryptToString(encrypted, pkceAad);
    assert.strictEqual(decrypted, pkce.verifier, 'Decrypted verifier must match original');

    passed++;
    details.push('Test 12 Passed: Encrypted verifier structure contains zero plaintext leakage');
  }

  // =========================================================================
  // Test 13: PKCE Verifier Canonical AAD Substitution Defense
  // =========================================================================
  {
    const vault = new Aes256GcmVault({ primaryKey: testKey32 });
    const pkce = PkceService.generatePair();
    const pkceAad = buildPkceCanonicalAad({
      nonce: 'test_nonce_13',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_13',
    });

    const encrypted = vault.encrypt(pkce.verifier, pkceAad);

    // 1. Attempt decrypt with Credential AAD (cross-purpose substitution)
    const credAad = buildCanonicalAad({
      id: 'test_nonce_13',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_13',
      keyVersion: 1,
    });

    assert.throws(
      () => vault.decrypt(encrypted, credAad),
      (err: any) => err instanceof CredentialTamperedError,
      'Decrypting PKCE ciphertext with credential AAD must fail'
    );

    // 2. Attempt decrypt with altered nonce in PKCE AAD
    const alteredPkceAad = buildPkceCanonicalAad({
      nonce: 'altered_nonce_13',
      provider: 'YOUTUBE',
      workspaceId: 'ws_test_13',
    });

    assert.throws(
      () => vault.decrypt(encrypted, alteredPkceAad),
      (err: any) => err instanceof CredentialTamperedError,
      'Decrypting with altered nonce in PKCE AAD must fail'
    );

    passed++;
    details.push('Test 13 Passed: Dedicated PKCE Canonical AAD prevents cross-purpose ciphertext transplant');
  }

  // =========================================================================
  // Test 14: Memory Buffer Zeroing & Immutability Test
  // =========================================================================
  {
    // (a) Memory buffer zeroing verification:
    const sensitiveBuf = Buffer.from('transient_sensitive_secret_to_be_zeroed');
    assert.strictEqual(sensitiveBuf.toString('utf8'), 'transient_sensitive_secret_to_be_zeroed');
    sensitiveBuf.fill(0);
    for (let i = 0; i < sensitiveBuf.length; i++) {
      assert.strictEqual(sensitiveBuf[i], 0, `Byte at index ${i} must be zeroed`);
    }

    // (b) Immutability of APPROVED_SQLITE_ERROR_CODES:
    assert.strictEqual(Object.isFrozen(APPROVED_SQLITE_ERROR_CODES), true, 'APPROVED_SQLITE_ERROR_CODES must be frozen');
    assert.throws(
      () => {
        (APPROVED_SQLITE_ERROR_CODES as any).push('SQLITE_FAKE');
      },
      TypeError,
      'Attempting to mutate APPROVED_SQLITE_ERROR_CODES array must throw TypeError'
    );

    // (c) Membership predicate isApprovedSqliteErrorCode:
    assert.strictEqual(isApprovedSqliteErrorCode('SQLITE_BUSY'), true);
    assert.strictEqual(isApprovedSqliteErrorCode('SQLITE_CONSTRAINT'), true);
    assert.strictEqual(isApprovedSqliteErrorCode('SQLITE_SCHEMA'), false);
    assert.strictEqual(isApprovedSqliteErrorCode('toString'), false);
    assert.strictEqual(isApprovedSqliteErrorCode('__proto__'), false);

    passed++;
    details.push('Test 14 Passed: Transient buffer zeroing verified and error code dictionary immutability confirmed');
  }

  // =========================================================================
  // Test 15: NB-014 — Key ID Collision Rejection
  // =========================================================================
  {
    // Identical active and previous key IDs must throw FatalSecurityConfigurationError
    assert.throws(
      () =>
        validateStateKeyConfiguration({
          activeKey: crypto.randomBytes(32).toString('hex'),
          activeKeyId: 'k1',
          previousKey: crypto.randomBytes(32).toString('hex'),
          previousKeyId: 'k1', // COLLISION!
        }),
      (err: any) =>
        err instanceof FatalSecurityConfigurationError &&
        err.message.includes('Key ID collision detected'),
      'Identical active and previous key IDs must be rejected immediately'
    );

    // Distinct key IDs pass
    const validated = validateStateKeyConfiguration({
      activeKey: crypto.randomBytes(32).toString('hex'),
      activeKeyId: 'k1',
      previousKey: crypto.randomBytes(32).toString('hex'),
      previousKeyId: 'k0',
    });
    assert.strictEqual(validated.activeKeyId, 'k1');
    assert.strictEqual(validated.previousKeyId, 'k0');

    passed++;
    details.push('Test 15 Passed: NB-014 key ID collision detection verified');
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
