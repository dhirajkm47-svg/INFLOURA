import crypto from 'node:crypto';

export interface EncryptedTokenBundle {
  ciphertext: string; // Base64 ciphertext
  iv: string;         // Base64 12-byte IV
  authTag: string;    // Base64 16-byte AuthTag
  keyVersion: number;
}

export class MasterKeyMissingError extends Error {
  constructor(version: number, customMessage?: string) {
    super(
      customMessage ??
        `Cryptographic Failure: Master key version ${version} is not configured or is invalid.`
    );
    this.name = 'MasterKeyMissingError';
  }
}

export class OAuthVaultAuthenticationTagMismatchError extends Error {
  constructor() {
    super('Cryptographic Failure: Authentication tag mismatch, context corruption, or invalid ciphertext.');
    this.name = 'OAuthVaultAuthenticationTagMismatchError';
  }
}

export class CryptographicInvariantError extends Error {
  constructor(message: string) {
    super(`Cryptographic Invariant Violation: ${message}`);
    this.name = 'CryptographicInvariantError';
  }
}

/**
 * Safely zeroes a Node.js Buffer in memory
 */
export function zeroBuffer(buf: Buffer): void {
  buf.fill(0);
}

/**
 * Production VaultCipher implementing AES-256-GCM with AAD context binding and fresh 96-bit nonces
 */
export class VaultCipher {
  private readonly keyRing = new Map<number, Buffer>();
  private readonly defaultKeyVersion: number;

  constructor(keyRing: Map<number, Buffer>, defaultKeyVersion = 1) {
    for (const [version, key] of keyRing.entries()) {
      if (!Buffer.isBuffer(key) || key.length !== 32) {
        throw new CryptographicInvariantError(
          `Master key for version ${version} must be a 32-byte (256-bit) Buffer (got ${key?.length ?? 0} bytes).`
        );
      }
      this.keyRing.set(version, Buffer.from(key));
    }
    this.defaultKeyVersion = defaultKeyVersion;

    if (!this.keyRing.has(this.defaultKeyVersion)) {
      throw new MasterKeyMissingError(this.defaultKeyVersion);
    }
  }

  public getDefaultKeyVersion(): number {
    return this.defaultKeyVersion;
  }

  public hasKeyVersion(version: number): boolean {
    return this.keyRing.has(version);
  }

  /**
   * Encrypts plaintext using AES-256-GCM with fresh 96-bit nonce and AAD binding
   */
  public encrypt(
    plaintext: string | Buffer,
    aad: Buffer,
    keyVersion = this.defaultKeyVersion
  ): EncryptedTokenBundle {
    const key = this.keyRing.get(keyVersion);
    if (!key) {
      throw new MasterKeyMissingError(keyVersion);
    }

    const iv = crypto.randomBytes(12); // Fresh 96-bit nonce
    if (iv.length !== 12) {
      throw new CryptographicInvariantError(`Initialization Vector must be exactly 12 bytes (got ${iv.length}).`);
    }

    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);

    const inputBuf = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
    const cipherBuffer = Buffer.concat([cipher.update(inputBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();

    if (authTag.length !== 16) {
      throw new CryptographicInvariantError(`Authentication Tag must be exactly 16 bytes (got ${authTag.length}).`);
    }

    return {
      ciphertext: cipherBuffer.toString('base64'),
      iv: iv.toString('base64'),
      authTag: authTag.toString('base64'),
      keyVersion,
    };
  }

  /**
   * Authenticated decryption using AES-256-GCM. Fails closed immediately on any tag or context mismatch.
   */
  public decrypt(bundle: EncryptedTokenBundle, aad: Buffer): Buffer {
    const key = this.keyRing.get(bundle.keyVersion);
    if (!key) {
      throw new MasterKeyMissingError(bundle.keyVersion);
    }

    if (!bundle.ciphertext || bundle.ciphertext.trim().length === 0) {
      throw new CryptographicInvariantError('Ciphertext cannot be empty.');
    }

    const iv = Buffer.from(bundle.iv, 'base64');
    if (iv.length !== 12) {
      throw new CryptographicInvariantError(`Invalid IV length: expected 12 bytes, got ${iv.length}.`);
    }

    const authTag = Buffer.from(bundle.authTag, 'base64');
    if (authTag.length !== 16) {
      throw new CryptographicInvariantError(`Invalid AuthTag length: expected 16 bytes, got ${authTag.length}.`);
    }

    const ciphertextBuf = Buffer.from(bundle.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);

    try {
      return Buffer.concat([decipher.update(ciphertextBuf), decipher.final()]);
    } catch {
      throw new OAuthVaultAuthenticationTagMismatchError();
    }
  }

  /**
   * Decrypts to string, safely clearing intermediate buffers
   */
  public decryptString(bundle: EncryptedTokenBundle, aad: Buffer): string {
    const decryptedBuf = this.decrypt(bundle, aad);
    const result = decryptedBuf.toString('utf8');
    zeroBuffer(decryptedBuf);
    return result;
  }

  /**
   * Factory method to load key ring from environment variables:
   * INFLOURA_CREDENTIAL_KEY_V1=<64-hex chars>
   * INFLOURA_CURRENT_KEY_VERSION=1
   *
   * Environment Classification Invariants:
   * - production: configured valid master key required. Refuses development fallback.
   * - development: deterministic fallback permitted if no keys configured.
   * - test: deterministic fallback permitted if no keys configured.
   * - unknown environments (e.g. staging, preview, uat): fails closed with MasterKeyMissingError.
   * - unset or empty NODE_ENV: fails closed with MasterKeyMissingError.
   */
  public static fromEnvironment(): VaultCipher {
    const rawEnv = process.env.NODE_ENV;
    const normalizedEnv = typeof rawEnv === 'string' ? rawEnv.trim().toLowerCase() : '';
    const isExplicitDevOrTest = normalizedEnv === 'development' || normalizedEnv === 'test';

    const rawVersion = process.env.INFLOURA_CURRENT_KEY_VERSION || '1';
    const trimmedVersion = rawVersion.trim();
    const parsedNum = Number(trimmedVersion);

    // Strictly validate active version: must be a positive integer without decimals (e.g., rejects '0', '-1', '1.5', 'abc')
    if (!/^\d+$/.test(trimmedVersion) || !Number.isInteger(parsedNum) || parsedNum < 1) {
      throw new CryptographicInvariantError(
        `Invalid INFLOURA_CURRENT_KEY_VERSION "${rawVersion}": must be a positive integer.`
      );
    }
    const defaultVersion = parsedNum;

    const ring = new Map<number, Buffer>();

    for (let v = 1; v <= 10; v++) {
      const envVarName = `INFLOURA_CREDENTIAL_KEY_V${v}`;
      const rawHexKey = process.env[envVarName];

      if (rawHexKey !== undefined && rawHexKey.trim().length > 0) {
        const hexKey = rawHexKey.trim();
        // Strict 64-character hexadecimal check (never leak hexKey in error)
        if (!/^[0-9a-fA-F]{64}$/.test(hexKey)) {
          throw new CryptographicInvariantError(
            `Configuration Failure: Environment variable ${envVarName} is malformed. Expected a 64-character hexadecimal string (32 bytes).`
          );
        }
        ring.set(v, Buffer.from(hexKey, 'hex'));
      }
    }

    // Fail-closed enforcement when no valid keys are configured
    if (ring.size === 0) {
      if (normalizedEnv === 'production') {
        throw new MasterKeyMissingError(
          defaultVersion,
          'Configuration Failure: Production environment (NODE_ENV=production) requires at least one configured master key (INFLOURA_CREDENTIAL_KEY_V1). Refusing to initialize with development fallback.'
        );
      }

      if (!isExplicitDevOrTest) {
        const envLabel = normalizedEnv.length > 0 ? `"${rawEnv}"` : 'unset';
        throw new MasterKeyMissingError(
          defaultVersion,
          `Configuration Failure: Environment variable NODE_ENV is ${envLabel}. Refusing to silently enable development master key fallback. Configure INFLOURA_CREDENTIAL_KEY_V1 or explicitly set NODE_ENV to "development" or "test".`
        );
      }

      // Explicitly authorized non-production development / test fallback
      const devKey = crypto.createHash('sha256').update('infloura_development_master_key_v1').digest();
      ring.set(1, devKey);
    }

    // Ensure the designated active key version exists in the ring
    if (!ring.has(defaultVersion)) {
      throw new MasterKeyMissingError(
        defaultVersion,
        `Configuration Failure: Active key version ${defaultVersion} (INFLOURA_CURRENT_KEY_VERSION) is not present in the configured key ring.`
      );
    }

    return new VaultCipher(ring, defaultVersion);
  }
}
