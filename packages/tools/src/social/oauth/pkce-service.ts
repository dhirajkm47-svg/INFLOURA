/**
 * INFLOURA — PKCE Service
 * RFC 7636 Compliant S256 Proof Key for Code Exchange
 */

import crypto from 'node:crypto';

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: 'S256';
}

export class PkceService {
  /**
   * Generates an RFC 7636 compliant S256 PKCE pair.
   * Verifier: 32 raw random bytes (256 bits) encoded as 43 base64url characters.
   * Challenge: SHA-256 digest of verifier encoded as base64url.
   */
  public static generatePair(): PkcePair {
    // 32 bytes -> 43 unpadded base64url characters
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = PkceService.deriveChallenge(verifier);

    return {
      verifier,
      challenge,
      method: 'S256',
    };
  }

  /**
   * Derives code_challenge from code_verifier using SHA-256 and base64url encoding.
   */
  public static deriveChallenge(verifier: string): string {
    return crypto
      .createHash('sha256')
      .update(verifier, 'utf8')
      .digest('base64url');
  }

  /**
   * Constant-time verification of code_verifier against expected code_challenge.
   */
  public static verifyChallenge(verifier: string, expectedChallenge: string): boolean {
    if (!verifier || !expectedChallenge) return false;

    const candidateChallenge = PkceService.deriveChallenge(verifier);
    const candidateBuf = Buffer.from(candidateChallenge, 'utf8');
    const expectedBuf = Buffer.from(expectedChallenge, 'utf8');

    if (candidateBuf.length !== expectedBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(candidateBuf, expectedBuf);
  }
}
