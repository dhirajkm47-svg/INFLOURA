import crypto from 'node:crypto';

/**
 * Payload carried by ephemeral media streaming tickets
 */
export interface MediaTicketPayload {
  fn: string;    // Target media filename (strictly bound to this exact file)
  sub: string;   // Subject / operator who requested access
  iat: number;   // Epoch seconds when issued
  exp: number;   // Epoch seconds when ticket expires
  nonce: string; // Cryptographic randomness
}

export type TicketVerificationFailureReason =
  | 'MISSING_TICKET'
  | 'MALFORMED_TICKET'
  | 'INVALID_SIGNATURE'
  | 'TICKET_EXPIRED'
  | 'FUTURE_TICKET'
  | 'FILENAME_MISMATCH';

export interface VerifyTicketResult {
  valid: boolean;
  reason?: TicketVerificationFailureReason;
  payload?: MediaTicketPayload;
}

export interface IMediaTicketService {
  readonly defaultTtlSeconds: number;
  createTicket(filename: string, subject: string, ttlSeconds?: number): string;
  verifyTicket(ticket: string, expectedFilename: string): VerifyTicketResult;
}

/**
 * Sanitizes URLs for secure logging by masking sensitive query parameters (e.g. ticket, code, state, tokens)
 */
export function sanitizeLogUrl(url: string | undefined): string {
  if (!url || typeof url !== 'string') return '';
  try {
    // 1. Redact standard query parameters
    let sanitized = url
      .replace(/([?&](?:ticket|code|state|access_token|refresh_token|secret)=)[^&]*/gi, '$1[REDACTED]')
      .replace(/([?&](?:ticket|code|state|access_token|refresh_token|secret)(?:%3D|%3d))[^&]*/gi, '$1[REDACTED]');

    // 2. Protect against percent-encoded parameter names (e.g., %63%6f%64%65 = code)
    if (/%[0-9a-fA-F]{2}/.test(sanitized)) {
      try {
        const decoded = decodeURIComponent(sanitized);
        if (/([?&](?:ticket|code|state|access_token|refresh_token|secret)=)[^&]*/i.test(decoded)) {
          sanitized = sanitized.replace(
            /([?&](?:%63%6f%64%65|%73%74%61%74%65|%74%69%63%6b%65%74|%61%63%63%65%73%73%5f%74%6f%6b%65%6e|%72%65%66%72%65%73%68%5f%74%6f%6b%65%6e|%73%65%63%72%65%74)=)[^&]*/gi,
            '$1[REDACTED]'
          );
        }
      } catch {
        // In case of malformed percent-encoding, aggressively mask key-like tokens
        sanitized = sanitized.replace(/(code|state|ticket)=[^&]*/gi, '$1=[REDACTED]');
      }
    }
    return sanitized;
  } catch {
    return '[MALFORMED_URL_REDACTED]';
  }
}

/**
 * Cryptographically Secure Ephemeral Media Ticket Service
 *
 * Implements HMAC-SHA256 signed stateless tickets bound strictly to a target filename.
 * Zero database persistence required; constant-time signature verification prevents timing attacks.
 */
export class MediaTicketService implements IMediaTicketService {
  private readonly secret: Buffer;
  public readonly defaultTtlSeconds: number;
  public static readonly MAX_CLOCK_SKEW_SECONDS = 60;

  constructor(options?: { secret?: string; defaultTtlSeconds?: number }) {
    const rawSecret =
      options?.secret ||
      process.env.INFLOURA_MEDIA_TICKET_SECRET;

    if (rawSecret && rawSecret.trim().length > 0) {
      this.secret = Buffer.from(rawSecret.trim(), 'utf-8');
    } else {
      // In development / test environments when INFLOURA_MEDIA_TICKET_SECRET is omitted,
      // generate an ephemeral CSPRNG random secret.
      // NOTE: Tickets issued with this in-memory secret will become invalid across server restarts,
      // and independently running workers or cluster processes cannot share tickets without configuring
      // INFLOURA_MEDIA_TICKET_SECRET with the same dedicated secret.
      this.secret = Buffer.from(crypto.randomBytes(32).toString('hex'), 'utf-8');
    }

    this.defaultTtlSeconds = options?.defaultTtlSeconds ?? 300; // 5 minutes default
  }

  createTicket(filename: string, subject: string, ttlSeconds?: number): string {
    const now = Math.floor(Date.now() / 1000);
    const ttl = ttlSeconds !== undefined ? ttlSeconds : this.defaultTtlSeconds;

    const payload: MediaTicketPayload = {
      fn: filename,
      sub: subject,
      iat: ttl < 0 ? now + ttl - this.defaultTtlSeconds : now,
      exp: now + ttl,
      nonce: crypto.randomBytes(8).toString('hex'),
    };

    const payloadJson = JSON.stringify(payload);
    const encodedPayload = Buffer.from(payloadJson, 'utf-8').toString('base64url');
    const signature = crypto
      .createHmac('sha256', this.secret)
      .update(encodedPayload)
      .digest('base64url');

    return `${encodedPayload}.${signature}`;
  }

  verifyTicket(ticket: string, expectedFilename: string): VerifyTicketResult {
    if (!ticket || typeof ticket !== 'string') {
      return { valid: false, reason: 'MISSING_TICKET' };
    }

    const trimmed = ticket.trim();
    const parts = trimmed.split('.');
    if (parts.length !== 2) {
      return { valid: false, reason: 'MALFORMED_TICKET' };
    }

    const [encodedPayload, signature] = parts;
    if (!encodedPayload || !signature) {
      return { valid: false, reason: 'MALFORMED_TICKET' };
    }

    const expectedSignature = crypto
      .createHmac('sha256', this.secret)
      .update(encodedPayload)
      .digest('base64url');

    const sigBuf = Buffer.from(signature, 'utf-8');
    const expBuf = Buffer.from(expectedSignature, 'utf-8');

    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { valid: false, reason: 'INVALID_SIGNATURE' };
    }

    let payload: MediaTicketPayload;
    try {
      const decodedJson = Buffer.from(encodedPayload, 'base64url').toString('utf-8');
      payload = JSON.parse(decodedJson);
    } catch {
      return { valid: false, reason: 'MALFORMED_TICKET' };
    }

    // Phase 4: Strict claim validation
    if (
      !payload ||
      typeof payload !== 'object' ||
      typeof payload.fn !== 'string' ||
      payload.fn.trim().length === 0 ||
      typeof payload.sub !== 'string' ||
      payload.sub.trim().length === 0 ||
      !Number.isFinite(payload.exp) ||
      !Number.isFinite(payload.iat)
    ) {
      return { valid: false, reason: 'MALFORMED_TICKET' };
    }

    // Expiry must be strictly greater than issue timestamp
    if (payload.exp <= payload.iat) {
      return { valid: false, reason: 'MALFORMED_TICKET' };
    }

    const now = Math.floor(Date.now() / 1000);

    // Reject implausibly future-issued tickets beyond clock skew tolerance (60s)
    if (payload.iat > now + MediaTicketService.MAX_CLOCK_SKEW_SECONDS) {
      return { valid: false, reason: 'FUTURE_TICKET' };
    }

    if (payload.exp < now) {
      return { valid: false, reason: 'TICKET_EXPIRED' };
    }

    if (payload.fn !== expectedFilename) {
      return { valid: false, reason: 'FILENAME_MISMATCH' };
    }

    return { valid: true, payload };
  }
}
