/**
 * Canonical Length-Prefixed Binary AAD Serialization
 * Prevents delimiter collision attacks by encoding each field as:
 * [4-byte Big-Endian Length] + [UTF-8 Bytes].
 * Mathematically prefix-free and collision-free across arbitrary strings.
 */
export function serializeCanonicalAad(fields: string[]): Buffer {
  const buffers: Buffer[] = [];
  for (const field of fields) {
    const fieldBuf = Buffer.from(field, 'utf8');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(fieldBuf.length, 0);
    buffers.push(lenBuf, fieldBuf);
  }
  return Buffer.concat(buffers);
}

export interface TokenAadContext {
  workspaceId: string;
  platform: string;
  accountReference: string;
  credentialId: string;
  tokenPurpose: 'ACCESS_TOKEN' | 'REFRESH_TOKEN';
  keyVersion: number;
}

export function buildVaultTokenAad(ctx: TokenAadContext): Buffer {
  return serializeCanonicalAad([
    'INFLOURA_OAUTH_TOKEN',
    ctx.workspaceId,
    ctx.platform,
    ctx.accountReference,
    ctx.credentialId,
    ctx.tokenPurpose,
    String(ctx.keyVersion),
  ]);
}

export interface PkceAadContext {
  workspaceId: string;
  platform: string;
  stateToken: string;
  principalSubject: string;
  keyVersion: number;
}

export function buildPkceVerifierAad(ctx: PkceAadContext): Buffer {
  return serializeCanonicalAad([
    'INFLOURA_PKCE_VERIFIER',
    ctx.workspaceId,
    ctx.platform,
    ctx.stateToken,
    ctx.principalSubject,
    String(ctx.keyVersion),
  ]);
}

export interface RevocationJobTokenAadContext {
  workspaceId: string;
  platform: string;
  accountReference: string;
  credentialId: string;
  tokenType: 'REFRESH_TOKEN' | 'ACCESS_TOKEN';
  keyVersion: number;
}

export function buildRevocationJobTokenAad(ctx: RevocationJobTokenAadContext): Buffer {
  return serializeCanonicalAad([
    'INFLOURA_REVOCATION_JOB_TOKEN',
    ctx.workspaceId,
    ctx.platform,
    ctx.accountReference,
    ctx.credentialId,
    ctx.tokenType,
    String(ctx.keyVersion),
  ]);
}

