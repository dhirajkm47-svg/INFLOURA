import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

export const WorkerConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  INFLOURA_DB_PATH: z.string().min(1).default('./.infloura/infloura.db'),
  INFLOURA_MANAGED_MEDIA_DIR: z.string().min(1).default('./.infloura/assets/reels'),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(60000).default(5000),
  WORKER_CONCURRENCY_LIMIT: z.coerce.number().int().min(1).max(20).default(1),
  WORKER_LEASE_DURATION_MS: z.coerce.number().int().min(10000).max(3600000).default(300_000),
  WORKER_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(100).max(120000).default(10000),
  VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(50).max(150000).default(65000),
  WORKER_MEDIA_MAINTENANCE_ENABLED: z
    .union([
      z.boolean(),
      z.string().transform((val, ctx) => {
        const normalized = val.trim().toLowerCase();
        if (normalized === 'true') return true;
        if (normalized === 'false') return false;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid boolean environment variable: "${val}". Expected "true" or "false".`,
        });
        return z.NEVER;
      }),
    ])
    .default(false),
  VIDEO_EDITING_WORKER_ENABLED: z
    .union([z.boolean(), z.string()])
    .transform((val) => val === true || val === 'true')
    .default(false),
  AI_SCENE_PLANNING_WORKER_ENABLED: z
    .union([z.boolean(), z.string()])
    .transform((val) => val === true || val === 'true')
    .default(false),
  BACKUP_SCHEDULER_ENABLED: z
    .union([z.boolean(), z.string()])
    .transform((val) => val === true || val === 'true')
    .default(false),
  INFLOURA_BACKUP_INTERVAL_MS: z.coerce.number().int().min(1000).max(604_800_000).default(86_400_000),
  INFLOURA_BACKUP_RETENTION_COUNT: z.coerce.number().int().min(1).max(365).default(7),
  SOCIAL_LIFECYCLE_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(3600000).default(30000),
  SOCIAL_REFRESH_WINDOW_MS: z.coerce.number().int().min(1000).max(86400000).default(900000),
  SOCIAL_REFRESH_LEASE_DURATION_MS: z.coerce.number().int().min(1000).max(600000).default(60000),
  SOCIAL_OAUTH_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(10000),
  SOCIAL_REVOCATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  INSTAGRAM_EXECUTION_MODE: z.enum(['MOCK', 'CONTROLLED_INTEGRATION', 'LIVE']).default('MOCK'),
  INSTAGRAM_EXECUTION_ENABLED: z
    .union([z.boolean(), z.string()])
    .transform((val) => val === true || val === 'true')
    .default(false),
  INFLOURA_INSTAFLOW_PROVIDER: z.enum(['mock', 'http']).default('mock'),
  INFLOURA_INSTAFLOW_BASE_URL: z.string().url().default('http://localhost:3000'),
  INFLOURA_INSTAFLOW_API_KEY: z.string().optional(),
});

export type WorkerConfig = z.infer<typeof WorkerConfigSchema>;

export function loadWorkerConfig(overrides?: Partial<WorkerConfig>): WorkerConfig {
  const rawNodeEnv = overrides?.NODE_ENV ?? process.env.NODE_ENV;
  const raw = {
    NODE_ENV: rawNodeEnv === 'undefined' ? undefined : rawNodeEnv,
    LOG_LEVEL: overrides?.LOG_LEVEL ?? process.env.LOG_LEVEL,
    INFLOURA_DB_PATH: overrides?.INFLOURA_DB_PATH ?? process.env.INFLOURA_DB_PATH ?? process.env.DATABASE_URL,
    INFLOURA_MANAGED_MEDIA_DIR: overrides?.INFLOURA_MANAGED_MEDIA_DIR ?? process.env.INFLOURA_MANAGED_MEDIA_DIR,
    WORKER_POLL_INTERVAL_MS: overrides?.WORKER_POLL_INTERVAL_MS ?? process.env.WORKER_POLL_INTERVAL_MS,
    WORKER_CONCURRENCY_LIMIT: overrides?.WORKER_CONCURRENCY_LIMIT ?? process.env.WORKER_CONCURRENCY_LIMIT,
    WORKER_LEASE_DURATION_MS: overrides?.WORKER_LEASE_DURATION_MS ?? process.env.WORKER_LEASE_DURATION_MS,
    WORKER_SHUTDOWN_TIMEOUT_MS: overrides?.WORKER_SHUTDOWN_TIMEOUT_MS ?? process.env.WORKER_SHUTDOWN_TIMEOUT_MS,
    VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS:
      overrides?.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS ?? process.env.VIDEO_WORKER_SHUTDOWN_TIMEOUT_MS,
    WORKER_MEDIA_MAINTENANCE_ENABLED:
      overrides?.WORKER_MEDIA_MAINTENANCE_ENABLED ?? process.env.WORKER_MEDIA_MAINTENANCE_ENABLED,
    VIDEO_EDITING_WORKER_ENABLED:
      overrides?.VIDEO_EDITING_WORKER_ENABLED ?? process.env.VIDEO_EDITING_WORKER_ENABLED,
    AI_SCENE_PLANNING_WORKER_ENABLED:
      overrides?.AI_SCENE_PLANNING_WORKER_ENABLED ?? process.env.AI_SCENE_PLANNING_WORKER_ENABLED,
    BACKUP_SCHEDULER_ENABLED:
      overrides?.BACKUP_SCHEDULER_ENABLED ?? process.env.BACKUP_SCHEDULER_ENABLED ?? process.env.INFLOURA_BACKUP_SCHEDULER_ENABLED,
    INFLOURA_BACKUP_INTERVAL_MS:
      overrides?.INFLOURA_BACKUP_INTERVAL_MS ?? process.env.INFLOURA_BACKUP_INTERVAL_MS,
    INFLOURA_BACKUP_RETENTION_COUNT:
      overrides?.INFLOURA_BACKUP_RETENTION_COUNT ?? process.env.INFLOURA_BACKUP_RETENTION_COUNT,
    SOCIAL_LIFECYCLE_POLL_INTERVAL_MS:
      overrides?.SOCIAL_LIFECYCLE_POLL_INTERVAL_MS ?? process.env.SOCIAL_LIFECYCLE_POLL_INTERVAL_MS,
    SOCIAL_REFRESH_WINDOW_MS: overrides?.SOCIAL_REFRESH_WINDOW_MS ?? process.env.SOCIAL_REFRESH_WINDOW_MS,
    SOCIAL_REFRESH_LEASE_DURATION_MS:
      overrides?.SOCIAL_REFRESH_LEASE_DURATION_MS ?? process.env.SOCIAL_REFRESH_LEASE_DURATION_MS,
    SOCIAL_OAUTH_TIMEOUT_MS: overrides?.SOCIAL_OAUTH_TIMEOUT_MS ?? process.env.SOCIAL_OAUTH_TIMEOUT_MS,
    SOCIAL_REVOCATION_MAX_ATTEMPTS:
      overrides?.SOCIAL_REVOCATION_MAX_ATTEMPTS ?? process.env.SOCIAL_REVOCATION_MAX_ATTEMPTS,
    INSTAGRAM_EXECUTION_MODE: overrides?.INSTAGRAM_EXECUTION_MODE ?? process.env.INSTAGRAM_EXECUTION_MODE,
    INSTAGRAM_EXECUTION_ENABLED: overrides?.INSTAGRAM_EXECUTION_ENABLED ?? process.env.INSTAGRAM_EXECUTION_ENABLED,
    INFLOURA_INSTAFLOW_PROVIDER: overrides?.INFLOURA_INSTAFLOW_PROVIDER ?? process.env.INFLOURA_INSTAFLOW_PROVIDER,
    INFLOURA_INSTAFLOW_BASE_URL: overrides?.INFLOURA_INSTAFLOW_BASE_URL ?? process.env.INFLOURA_INSTAFLOW_BASE_URL,
    INFLOURA_INSTAFLOW_API_KEY: overrides?.INFLOURA_INSTAFLOW_API_KEY ?? process.env.INFLOURA_INSTAFLOW_API_KEY,
  };

  const parseResult = WorkerConfigSchema.safeParse(raw);
  if (!parseResult.success) {
    const formattedErrors = parseResult.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid Worker environment configuration:\n${formattedErrors}`);
  }

  const config = parseResult.data;

  // Fail-closed safety validation:
  if (config.INSTAGRAM_EXECUTION_MODE === 'LIVE') {
    if (!config.INSTAGRAM_EXECUTION_ENABLED) {
      throw new Error(
        'Operational Safety Violation: INSTAGRAM_EXECUTION_MODE is "LIVE" but INSTAGRAM_EXECUTION_ENABLED is false (Kill switch active).'
      );
    }
    if (config.INFLOURA_INSTAFLOW_PROVIDER === 'mock') {
      throw new Error(
        'Operational Safety Violation: INSTAGRAM_EXECUTION_MODE is "LIVE" but INFLOURA_INSTAFLOW_PROVIDER is "mock". Mock adapter cannot be used for live execution.'
      );
    }
    if (!config.INFLOURA_INSTAFLOW_API_KEY || config.INFLOURA_INSTAFLOW_API_KEY.trim().length === 0) {
      throw new Error(
        'Operational Safety Violation: Live execution requires non-empty INFLOURA_INSTAFLOW_API_KEY.'
      );
    }
  }

  return config;
}
