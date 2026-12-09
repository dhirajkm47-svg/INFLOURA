import path from 'node:path';
import type { DatabaseInstance } from '@infloura/database';
import { createMediaRuntimeCore, type MediaRuntimeCore } from '@infloura/tools';
import type { EnvConfig } from './config/index.js';

export type MediaRuntimeServices = MediaRuntimeCore;

export async function createMediaRuntimeServices(options: {
  config: EnvConfig;
  dbInstance: DatabaseInstance;
  managedMediaDir?: string | undefined;
  r2FetchFn?: typeof fetch | undefined;
}): Promise<MediaRuntimeServices> {
  const rawDir =
    options.managedMediaDir ||
    options.config.INFLOURA_MANAGED_MEDIA_DIR ||
    process.env.INFLOURA_MANAGED_MEDIA_DIR ||
    './.infloura/assets/reels';
  const resolvedMediaDir = path.resolve(rawDir);

  return createMediaRuntimeCore({
    dbInstance: options.dbInstance,
    managedMediaDir: resolvedMediaDir,
    limitsProfile: options.config.INFLOURA_MEDIA_LIMITS_PROFILE ?? 'default',
    ffmpegPath: options.config.FFMPEG_PATH,
    ffprobePath: options.config.FFPROBE_PATH,
    storageProvider: options.config.INFLOURA_MEDIA_STORAGE_PROVIDER,
    r2: {
      accountId: options.config.INFLOURA_R2_ACCOUNT_ID,
      endpoint: options.config.INFLOURA_R2_ENDPOINT,
      bucket: options.config.INFLOURA_R2_BUCKET,
      accessKeyId: options.config.INFLOURA_R2_ACCESS_KEY_ID,
      secretAccessKey: options.config.INFLOURA_R2_SECRET_ACCESS_KEY,
      region: options.config.INFLOURA_R2_REGION,
      keyPrefix: options.config.INFLOURA_R2_KEY_PREFIX,
      scratchRootDir:
        options.config.INFLOURA_R2_SCRATCH_DIR ?? path.join(resolvedMediaDir, '.tmp', 'r2_scratch'),
      fetchFn: options.r2FetchFn,
    },
  });
}
