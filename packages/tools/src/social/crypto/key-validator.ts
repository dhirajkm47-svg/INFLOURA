/**
 * INFLOURA — Social Integrations Security
 * Cryptographic Key Validation & Fail-Closed Startup Enforcer
 */

export class FatalSecurityConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FatalSecurityConfigurationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;
const BASE64_44_REGEX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Validates and parses a raw secret key into a strictly 32-byte (256-bit) Buffer.
 * Supports 64-char hex strings, 44-char base64 strings, or raw 32-byte Buffers.
 * Throws FatalSecurityConfigurationError if the key is missing, malformed, or not 32 bytes.
 */
export function validateEncryptionKey(
  rawKey: string | Buffer | undefined | null,
  keyName: string = 'KEY'
): Buffer {
  if (!rawKey) {
    throw new FatalSecurityConfigurationError(
      `[SECURITY ERROR] ${keyName} is required but was undefined, null, or empty.`
    );
  }

  if (Buffer.isBuffer(rawKey)) {
    if (rawKey.length !== 32) {
      throw new FatalSecurityConfigurationError(
        `[SECURITY ERROR] ${keyName} Buffer must be exactly 32 bytes (received ${rawKey.length} bytes).`
      );
    }
    return Buffer.from(rawKey);
  }

  if (typeof rawKey !== 'string') {
    throw new FatalSecurityConfigurationError(
      `[SECURITY ERROR] ${keyName} must be a string or Buffer (received ${typeof rawKey}).`
    );
  }

  const trimmed = rawKey.trim();
  if (trimmed.length === 0) {
    throw new FatalSecurityConfigurationError(
      `[SECURITY ERROR] ${keyName} must not be empty or whitespace.`
    );
  }

  // Check 64-character hex encoding (32 raw bytes)
  if (trimmed.length === 64 && HEX_64_REGEX.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'hex');
    if (buf.length === 32) {
      return buf;
    }
  }

  // Check 44-character base64 encoding (32 raw bytes)
  if (trimmed.length === 44 && BASE64_44_REGEX.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length === 32) {
      return buf;
    }
  }

  throw new FatalSecurityConfigurationError(
    `[SECURITY ERROR] ${keyName} must be either a 64-character hex string or 44-character base64 string representing exactly 32 bytes (256 bits). Received length: ${trimmed.length}.`
  );
}

/**
 * Validates OAuth state key configuration.
 * Addresses NB-014: Rejects identical active and previous key IDs.
 * Also verifies key separation (vault key vs state secret) and 32-byte lengths.
 */
export function validateStateKeyConfiguration(options: {
  activeKey: string | Buffer | undefined;
  activeKeyId?: string | undefined;
  previousKey?: string | Buffer | undefined;
  previousKeyId?: string | undefined;
  vaultKey?: string | Buffer | undefined;
  nodeEnv?: string | undefined;
}): {
  activeKeyBuffer: Buffer;
  activeKeyId: string;
  previousKeyBuffer?: Buffer | undefined;
  previousKeyId?: string | undefined;
} {
  const isProduction = options.nodeEnv === 'production';
  const activeKeyId = options.activeKeyId?.trim() || 'k1';
  const previousKeyId = options.previousKeyId?.trim();

  // Fail-closed in production if active state secret is missing
  if (isProduction && !options.activeKey) {
    throw new FatalSecurityConfigurationError(
      '[SECURITY ERROR] INFLOURA_OAUTH_STATE_SECRET must be configured in production.'
    );
  }

  // Validate active key
  const activeKeyBuffer = validateEncryptionKey(
    options.activeKey,
    'INFLOURA_OAUTH_STATE_SECRET'
  );

  let previousKeyBuffer: Buffer | undefined;

  // Validate previous key if provided or if previousKeyId is provided
  if (options.previousKey) {
    previousKeyBuffer = validateEncryptionKey(
      options.previousKey,
      'INFLOURA_OAUTH_STATE_SECRET_PREVIOUS'
    );
  }

  // NB-014: Reject identical active and previous key IDs
  if (previousKeyId) {
    if (previousKeyId === activeKeyId) {
      throw new FatalSecurityConfigurationError(
        `[SECURITY ERROR] Key ID collision detected: INFLOURA_OAUTH_STATE_PREVIOUS_KEY_ID ("${previousKeyId}") must not match active INFLOURA_OAUTH_STATE_KEY_ID ("${activeKeyId}").`
      );
    }
  }

  // Validate vault key if provided and assert key separation
  if (options.vaultKey) {
    const vaultKeyBuffer = validateEncryptionKey(
      options.vaultKey,
      'INFLOURA_CREDENTIAL_VAULT_KEY'
    );
    if (vaultKeyBuffer.equals(activeKeyBuffer)) {
      throw new FatalSecurityConfigurationError(
        '[SECURITY ERROR] Key Separation Violation: INFLOURA_OAUTH_STATE_SECRET must NOT be identical to INFLOURA_CREDENTIAL_VAULT_KEY.'
      );
    }
  }

  return {
    activeKeyBuffer,
    activeKeyId,
    previousKeyBuffer,
    previousKeyId,
  };
}
