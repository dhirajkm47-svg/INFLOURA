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
