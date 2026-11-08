import dotenv from 'dotenv';
import { z } from 'zod';

// Load .env file into process.env
dotenv.config();

export const DEFAULT_DEVELOPMENT_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4000',
  'http://127.0.0.1:4000',
];

/**
 * Validates a single CORS origin against strict WHATWG URL specification requirements.
 * Surrounding whitespace is trimmed, but any trailing slash, path, query, fragment,
 * or user credential is strictly rejected (fails closed).
 */
export function validateOrigin(rawOrigin: string, isProduction: boolean): string {
  const trimmed = rawOrigin.trim();
  if (trimmed.length === 0) {
    throw new Error('CORS origin entry cannot be empty.');
  }

  // Reject wildcards immediately
  if (trimmed.includes('*')) {
    throw new Error(`Wildcard origins are strictly prohibited: "${trimmed}".`);
  }

  // Pre-validate port bounds if port is specified (URL constructor throws generic TypeError for ports > 65535)
  const portMatch = trimmed.match(/:(\d+)$/);
  if (portMatch) {
    const portNum = Number(portMatch[1]);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(`Invalid port number "${portMatch[1]}" in CORS origin "${trimmed}".`);
    }
  }

  // Attempt URL parse
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Malformed CORS origin URI: "${trimmed}".`);
  }

  // Strict Origin Identity: WHATWG origin MUST match the trimmed input exactly.
  // In the WHATWG specification, URL.origin never includes a trailing slash (e.g. "https://example.com").
  // If the input was "https://example.com/", parsed.origin !== trimmed evaluates to true,
  // strictly rejecting trailing slashes, paths, queries, fragments, and credentials.
  if (parsed.origin !== trimmed) {
    throw new Error(
      `Invalid CORS origin format: "${trimmed}". Origins must consist strictly of protocol, hostname, and optional port without trailing slashes, paths, queries, fragments, or credentials (expected "${parsed.origin}").`
    );
  }

  // Protocol validation
  if (isProduction && parsed.protocol !== 'https:') {
    throw new Error(`Insecure CORS origin protocol "${parsed.protocol}" in production. Origins must use "https:".`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported CORS protocol: "${parsed.protocol}". Only "http:" and "https:" are allowed.`);
  }

  // Hostname validation
  if (!parsed.hostname || parsed.hostname.length === 0) {
    throw new Error(`Missing hostname in CORS origin: "${trimmed}".`);
  }

  // Port bounds validation
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error(`Invalid port number "${parsed.port}" in CORS origin "${trimmed}".`);
    }
  }

  return parsed.origin;
}

/**
 * Resolves comma-separated allowed CORS origins into an array of strictly validated origins.
 * In development/test environments, missing or empty origins fall back to the 4 documented loopback origins.
 * In production, missing or invalid origins fail closed.
 */
export function resolveAllowedCorsOrigins(
  rawOrigins: string | undefined,
  nodeEnv: string
): string[] {
  const isProduction = nodeEnv === 'production';

  if (!rawOrigins || rawOrigins.trim().length === 0) {
    if (isProduction) {
      throw new Error('INFLOURA_CORS_ALLOWED_ORIGINS must be explicitly configured in production.');
    }
    return [...DEFAULT_DEVELOPMENT_ORIGINS];
  }

  const rawEntries = rawOrigins.split(',');
  const resolved: string[] = [];

  for (const entry of rawEntries) {
    if (entry.trim().length === 0) {
      throw new Error('CORS origin entry cannot be empty (malformed comma-separated list).');
    }
    const validated = validateOrigin(entry, isProduction);
    resolved.push(validated);
  }

  return Array.from(new Set(resolved));
}

export const EnvConfigSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    HOST: z.string().default('127.0.0.1'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    INFLOURA_DB_PATH: z.string().min(1).default('./.infloura/infloura.db'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    INFLOURA_MEDIA_TICKET_SECRET: z.string().optional(),
    INFLOURA_CORS_ALLOWED_ORIGINS: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      const secret = data.INFLOURA_MEDIA_TICKET_SECRET;
      if (!secret || typeof secret !== 'string' || secret.trim().length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['INFLOURA_MEDIA_TICKET_SECRET'],
          message:
            'INFLOURA_MEDIA_TICKET_SECRET must be explicitly configured with at least 32 characters in production.',
        });
      }
    }
  });

export type EnvConfig = z.infer<typeof EnvConfigSchema>;

/**
 * Validates and loads API configuration from environment variables or custom overrides.
 */
export function loadConfig(overrides?: Partial<EnvConfig>): EnvConfig {
  const rawConfig = {
    PORT: overrides?.PORT ?? process.env.PORT,
    HOST: overrides?.HOST ?? process.env.HOST,
    NODE_ENV: overrides?.NODE_ENV ?? process.env.NODE_ENV,
    INFLOURA_DB_PATH: overrides?.INFLOURA_DB_PATH ?? process.env.INFLOURA_DB_PATH ?? process.env.DATABASE_URL,
    LOG_LEVEL: overrides?.LOG_LEVEL ?? process.env.LOG_LEVEL,
    INFLOURA_MEDIA_TICKET_SECRET:
      overrides?.INFLOURA_MEDIA_TICKET_SECRET ?? process.env.INFLOURA_MEDIA_TICKET_SECRET,
    INFLOURA_CORS_ALLOWED_ORIGINS:
      overrides?.INFLOURA_CORS_ALLOWED_ORIGINS ?? process.env.INFLOURA_CORS_ALLOWED_ORIGINS,
  };

  const parseResult = EnvConfigSchema.safeParse(rawConfig);

  if (!parseResult.success) {
    const formattedErrors = parseResult.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid API environment configuration:\n${formattedErrors}`);
  }

  // Enforce production CORS origin requirements fail-closed
  if (parseResult.data.NODE_ENV === 'production') {
    const corsOrigins = parseResult.data.INFLOURA_CORS_ALLOWED_ORIGINS;
    if (!corsOrigins || typeof corsOrigins !== 'string' || corsOrigins.trim().length === 0) {
      throw new Error(
        'Invalid API environment configuration:\n  INFLOURA_CORS_ALLOWED_ORIGINS: INFLOURA_CORS_ALLOWED_ORIGINS must be explicitly configured in production.'
      );
    }
    try {
      resolveAllowedCorsOrigins(corsOrigins, 'production');
    } catch (err: any) {
      throw new Error(
        `Invalid API environment configuration:\n  INFLOURA_CORS_ALLOWED_ORIGINS: ${err.message || 'Invalid CORS origin'}`
      );
    }
  } else if (parseResult.data.INFLOURA_CORS_ALLOWED_ORIGINS) {
    try {
      resolveAllowedCorsOrigins(parseResult.data.INFLOURA_CORS_ALLOWED_ORIGINS, parseResult.data.NODE_ENV);
    } catch (err: any) {
      throw new Error(
        `Invalid API environment configuration:\n  INFLOURA_CORS_ALLOWED_ORIGINS: ${err.message || 'Invalid CORS origin'}`
      );
    }
  }

  return parseResult.data;
}
