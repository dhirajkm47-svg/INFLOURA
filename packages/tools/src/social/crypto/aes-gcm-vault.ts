/**
 * INFLOURA — Cryptographic Security Vault
 * AES-256-GCM Authenticated Encryption with Canonical Length-Prefixed AAD
 */

import crypto from 'node:crypto';
import { validateEncryptionKey, FatalSecurityConfigurationError } from './key-validator.js';

export class CredentialTamperedError extends Error {
  constructor(message: string = 'Ciphertext, IV, or authentication tag has been tampered with or corrupted.') {
    super(message);
    this.name = 'CredentialTamperedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class AuthenticationTagMismatchError extends CredentialTamperedError {
  constructor(message: string = 'Authentication tag verification failed.') {
    super(message);
    this.name = 'AuthenticationTagMismatchError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Builds length-prefixed Canonical AAD for credential persistence.
 * Formula: v1|byteLen(id)|id|byteLen(provider)|provider|byteLen(workspaceId)|workspaceId|keyVersion
 */
export function buildCanonicalAad(params: {
  id: string;
  provider: string;
  workspaceId: string;
  keyVersion: number;
}): Buffer {
  const idBytes = Buffer.byteLength(params.id, 'utf8');
  const providerBytes = Buffer.byteLength(params.provider, 'utf8');
  const workspaceBytes = Buffer.byteLength(params.workspaceId, 'utf8');

  const aadString = `v1|${idBytes}|${params.id}|${providerBytes}|${params.provider}|${workspaceBytes}|${params.workspaceId}|${params.keyVersion}`;
  return Buffer.from(aadString, 'utf8');
}

/**
 * Builds length-prefixed Dedicated Canonical AAD for PKCE verifiers.
 * Formula: v1|pkce_verifier|byteLen(nonce)|nonce|byteLen(provider)|provider|byteLen(workspaceId)|workspaceId
 */
export function buildPkceCanonicalAad(params: {
  nonce: string;
  provider: string;
  workspaceId: string;
}): Buffer {
  const nonceBytes = Buffer.byteLength(params.nonce, 'utf8');
  const providerBytes = Buffer.byteLength(params.provider, 'utf8');
  const workspaceBytes = Buffer.byteLength(params.workspaceId, 'utf8');

  const aadString = `v1|pkce_verifier|${nonceBytes}|${params.nonce}|${providerBytes}|${params.provider}|${workspaceBytes}|${params.workspaceId}`;
  return Buffer.from(aadString, 'utf8');
}

export interface EncryptedPayload {
  ciphertext: string; // base64url
  iv: string;         // base64url
  tag: string;        // base64url
  keyVersion: number;
}

export interface DecryptInput {
  ciphertext: string | Buffer;
  iv: string | Buffer;
  tag: string | Buffer;
  keyVersion?: number | undefined;
}

export interface VaultOptions {
  primaryKey: Buffer | string | undefined | null;
  keyVersion?: number | undefined;
  secondaryKeys?: Map<number, Buffer | string> | undefined;
  nodeEnv?: string | undefined;
}

export class Aes256GcmVault {
  private readonly primaryKey: Buffer;
  public readonly primaryKeyVersion: number;
  private readonly keysByVersion: Map<number, Buffer> = new Map();

  constructor(options: VaultOptions) {
    if (options.nodeEnv === 'production' && !options.primaryKey) {
      throw new FatalSecurityConfigurationError(
        '[SECURITY ERROR] Primary vault key is required in production mode.'
      );
    }

    this.primaryKey = validateEncryptionKey(options.primaryKey, 'PRIMARY_VAULT_KEY');
    this.primaryKeyVersion = options.keyVersion ?? 1;
    this.keysByVersion.set(this.primaryKeyVersion, this.primaryKey);

    if (options.secondaryKeys) {
      for (const [version, key] of options.secondaryKeys.entries()) {
        const validatedKey = validateEncryptionKey(key, `SECONDARY_VAULT_KEY_V${version}`);
        this.keysByVersion.set(version, validatedKey);
      }
    }
  }

  /**
   * Encrypts plaintext using AES-256-GCM with a fresh 12-byte IV and length-prefixed AAD.
   */
  public encrypt(
    plaintext: string | Buffer,
    aad: Buffer,
    keyVersion?: number
  ): EncryptedPayload {
    const targetVersion = keyVersion ?? this.primaryKeyVersion;
    const key = this.keysByVersion.get(targetVersion);
    if (!key) {
      throw new FatalSecurityConfigurationError(
        `[SECURITY ERROR] No encryption key available for keyVersion ${targetVersion}.`
      );
    }

    // Fresh 12-byte CSPRNG IV for every call
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);

    const plaintextBuf = typeof plaintext === 'string'
      ? Buffer.from(plaintext, 'utf8')
      : Buffer.from(plaintext);

    try {
      const ciphertextBuf = Buffer.concat([
        cipher.update(plaintextBuf),
        cipher.final(),
      ]);
      const tagBuf = cipher.getAuthTag();

      return {
        ciphertext: ciphertextBuf.toString('base64url'),
        iv: iv.toString('base64url'),
        tag: tagBuf.toString('base64url'),
        keyVersion: targetVersion,
      };
    } finally {
      // Zero temporary plaintext buffer if we created one from string
      if (typeof plaintext === 'string') {
        plaintextBuf.fill(0);
      }
    }
  }

  /**
   * Decrypts ciphertext using AES-256-GCM and verifies 16-byte authentication tag and AAD.
   */
  public decrypt(input: DecryptInput, aad: Buffer): Buffer {
    const targetVersion = input.keyVersion ?? this.primaryKeyVersion;
    const key = this.keysByVersion.get(targetVersion);
    if (!key) {
      throw new FatalSecurityConfigurationError(
        `[SECURITY ERROR] No decryption key available for keyVersion ${targetVersion}.`
      );
    }

    const ivBuf = typeof input.iv === 'string'
      ? Buffer.from(input.iv, 'base64url')
      : input.iv;

    const tagBuf = typeof input.tag === 'string'
      ? Buffer.from(input.tag, 'base64url')
      : input.tag;

    const ciphertextBuf = typeof input.ciphertext === 'string'
      ? Buffer.from(input.ciphertext, 'base64url')
      : input.ciphertext;

    if (ivBuf.length !== 12) {
      throw new CredentialTamperedError(
        `Invalid IV length: expected 12 bytes, received ${ivBuf.length}.`
      );
    }

    if (tagBuf.length !== 16) {
      throw new AuthenticationTagMismatchError(
        `Invalid authentication tag length: expected 16 bytes, received ${tagBuf.length}.`
      );
    }

    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf);
      decipher.setAAD(aad);
      decipher.setAuthTag(tagBuf);

      const plaintextBuf = Buffer.concat([
        decipher.update(ciphertextBuf),
        decipher.final(),
      ]);

      return plaintextBuf;
    } catch (err: unknown) {
      if (err instanceof FatalSecurityConfigurationError) {
        throw err;
      }
      // OpenSSL / node:crypto throws Error with message containing 'Unsupported state or unable to authenticate data'
      throw new CredentialTamperedError(
        'Decryption or authentication tag verification failed. Ciphertext, AAD, IV, or Tag is invalid.'
      );
    }
  }

  /**
   * Decrypts and decodes to UTF-8 string.
   */
  public decryptToString(input: DecryptInput, aad: Buffer): string {
    const buf = this.decrypt(input, aad);
    try {
      return buf.toString('utf8');
    } finally {
      buf.fill(0);
    }
  }
}
