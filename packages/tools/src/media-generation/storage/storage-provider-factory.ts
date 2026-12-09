import type { IReconcilableMediaObjectStore } from './streaming-object-store.interface.js';
import { LocalFilesystemMediaObjectStore } from './local-filesystem-store.js';
import {
  R2ConfigurationError,
  R2MediaObjectStore,
  type R2MediaObjectStoreOptions,
} from './r2-object-store.js';

export type MediaStorageProviderKind = 'local' | 'r2';

export interface MediaStorageFactoryR2Input {
  accountId?: string | undefined;
  endpoint?: string | undefined;
  bucket?: string | undefined;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
  region?: string | undefined;
  keyPrefix?: string | undefined;
  pinnedWorkspaceId?: string | undefined;
  scratchWorkspace?: R2MediaObjectStoreOptions['scratchWorkspace'] | undefined;
  scratchRootDir?: string | undefined;
  requestTimeoutMs?: number | undefined;
  allowInsecureHttpForTests?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
  clockFn?: (() => Date) | undefined;
}

export interface MediaStorageFactoryInput {
  provider?: MediaStorageProviderKind | undefined;
  localRootDir?: string | undefined;
  r2?: MediaStorageFactoryR2Input | undefined;
}

/**
 * Resolves and constructs the configured media object store.
 * Local filesystem storage is strictly the default; selecting `'r2'` requires explicit configuration
 * and fails closed with `R2ConfigurationError` if required credentials or bucket/endpoint details are missing.
 */
export function createMediaObjectStoreFromConfig(input: MediaStorageFactoryInput = {}): {
  provider: MediaStorageProviderKind;
  store: IReconcilableMediaObjectStore;
} {
  const provider: MediaStorageProviderKind = input.provider ?? 'local';

  if (provider === 'local') {
    return {
      provider: 'local',
      store: new LocalFilesystemMediaObjectStore({
        rootDir: input.localRootDir,
      }),
    };
  }

  if (provider !== 'r2') {
    throw new R2ConfigurationError(`Unsupported media storage provider "${String(provider)}".`);
  }

  const r2 = input.r2;
  if (!r2) {
    throw new R2ConfigurationError(
      'R2 storage provider selected explicitly, but R2 configuration options are missing.'
    );
  }
  if (!r2.bucket?.trim()) {
    throw new R2ConfigurationError('INFLOURA_R2_BUCKET is required when INFLOURA_MEDIA_STORAGE_PROVIDER=r2.');
  }
  if (!r2.accessKeyId?.trim() || !r2.secretAccessKey?.trim()) {
    throw new R2ConfigurationError(
      'INFLOURA_R2_ACCESS_KEY_ID and INFLOURA_R2_SECRET_ACCESS_KEY are required when INFLOURA_MEDIA_STORAGE_PROVIDER=r2.'
    );
  }
  if (!r2.accountId?.trim() && !r2.endpoint?.trim()) {
    throw new R2ConfigurationError(
      'INFLOURA_R2_ACCOUNT_ID or INFLOURA_R2_ENDPOINT is required when INFLOURA_MEDIA_STORAGE_PROVIDER=r2.'
    );
  }

  const store = new R2MediaObjectStore({
    accountId: r2.accountId,
    endpoint: r2.endpoint,
    bucket: r2.bucket,
    accessKeyId: r2.accessKeyId,
    secretAccessKey: r2.secretAccessKey,
    region: r2.region,
    keyPrefix: r2.keyPrefix,
    pinnedWorkspaceId: r2.pinnedWorkspaceId,
    scratchWorkspace: r2.scratchWorkspace,
    scratchRootDir: r2.scratchRootDir,
    requestTimeoutMs: r2.requestTimeoutMs,
    allowInsecureHttpForTests: r2.allowInsecureHttpForTests,
    fetchFn: r2.fetchFn,
    clockFn: r2.clockFn,
  });

  return {
    provider: 'r2',
    store,
  };
}
