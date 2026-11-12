import dotenv from 'dotenv';
import { z } from 'zod';

// Load .env file into process.env
dotenv.config();

export const EnvConfigSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    HOST: z.string().default('127.0.0.1'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    INFLOURA_DB_PATH: z.string().min(1).default('./.infloura/infloura.db'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    INFLOURA_MEDIA_TICKET_SECRET: z.string().optional(),
    CORS_ALLOWED_ORIGINS: z.string().optional(),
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

    if (data.CORS_ALLOWED_ORIGINS !== undefined) {
      const origins = parseAllowedOrigins(data.CORS_ALLOWED_ORIGINS);
      for (const origin of origins) {
        if (origin === '*') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CORS_ALLOWED_ORIGINS'],
            message:
              "CORS_ALLOWED_ORIGINS cannot contain wildcard '*' when credentials are enabled. Specify explicit trusted origins.",
          });
          continue;
        }

        try {
          const parsed = new URL(origin);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['CORS_ALLOWED_ORIGINS'],
              message: `Invalid origin protocol in '${origin}': only http: and https: are allowed.`,
            });
          }
          if (parsed.origin !== origin) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['CORS_ALLOWED_ORIGINS'],
              message: `Invalid origin format in '${origin}': origins must not contain paths, trailing slashes, or query strings (e.g. 'https://example.com').`,
            });
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CORS_ALLOWED_ORIGINS'],
            message: `Malformed origin URL in '${origin}': failed to parse origin.`,
          });
        }
      }
    }
  });

export type EnvConfig = z.infer<typeof EnvConfigSchema>;

export const DEFAULT_DEV_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4000',
  'http://127.0.0.1:4000',
];

export function parseAllowedOrigins(raw?: string): string[] {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function resolveAllowedOrigins(
  config: EnvConfig,
  customOrigins?: string[] | undefined
): string[] {
  if (customOrigins && customOrigins.length > 0) {
    return customOrigins;
  }

  const configured = parseAllowedOrigins(config.CORS_ALLOWED_ORIGINS);

  if (config.NODE_ENV === 'production') {
    return configured;
  }

  return Array.from(new Set([...DEFAULT_DEV_CORS_ORIGINS, ...configured]));
}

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
    CORS_ALLOWED_ORIGINS: overrides?.CORS_ALLOWED_ORIGINS ?? process.env.CORS_ALLOWED_ORIGINS,
  };

  const parseResult = EnvConfigSchema.safeParse(rawConfig);

  if (!parseResult.success) {
    const formattedErrors = parseResult.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid API environment configuration:\n${formattedErrors}`);
  }

  return parseResult.data;
}
