/**
 * INFLOURA — Suite 83: Step 5D Phase 4 Credential Lifecycle, Proactive Refresh & Durable Revocation
 * 100% offline deterministic verification suite covering TC-01 through TC-21.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import {
  createDatabaseClient,
  initializeSchema,
  migrateSocialIntegrations,
  migrateSocialIntegrationsPhase4,
  SqliteCredentialVaultRepository,
  SqliteSocialAccountRepository,
  type DatabaseInstance,
} from '@infloura/database';
import type { SocialPlatform } from '@infloura/schemas';
import {
  Aes256GcmVault,
  buildCanonicalAad,
  CredentialRefreshLeaseManager,
  CredentialRefreshWorker,
  CredentialRevocationWorker,
  MockOAuthClient,
  OAuthClientValidationError,
  OAuthProviderAuthError,
  OAuthProviderTimeoutError,
  OAuthResponseValidationError,
  OAuthStateService,
  OAuthTokenGrantInvalidError,
  PkceService,
  SocialCredentialResolver,
  YouTubeOAuthClient,
  LinkedInOAuthClient,
  type IOAuthPlatformClient,
} from '../../src/index.js';
import { INTERNAL_TEST_SEAM_TOKEN } from '../../src/web-research/deep-research/safe-fetcher.js';
import { buildServer } from '../../../../apps/api/src/server.js';
import type { EnvConfig } from '../../../../apps/api/src/config/index.js';
import { createUnifiedLauncher } from '../../../../apps/api/src/launcher.js';
import { ApiKeyAuthenticator } from '../../../../apps/api/src/security/authenticators/api-key-authenticator.js';
import type { ApiScope, IAuthenticator, RequestIdentity } from '../../../../apps/api/src/security/types.js';
import { createStandaloneWorker } from '../../../../apps/worker/src/index.js';

interface TrackedAsserter {
  strictEqual: <T>(actual: unknown, expected: T, message?: string) => asserts actual is T;
  equal: <T>(actual: unknown, expected: T, message?: string) => void;
  ok: (value: unknown, message?: string) => asserts value;
  notStrictEqual: (actual: unknown, expected: unknown, message?: string) => void;
  match: (value: string, regexp: RegExp, message?: string) => void;
  getCount: () => number;
}

function createTrackedAsserter(): TrackedAsserter {
  let count = 0;
  return {
    strictEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T {
      count += 1;
      assert.strictEqual(actual, expected, message);
    },
    equal<T>(actual: unknown, expected: T, message?: string): void {
      count += 1;
      assert.strictEqual(actual, expected, message);
    },
    ok(value: unknown, message?: string): asserts value {
      count += 1;
      assert.ok(value, message);
    },
    notStrictEqual(actual: unknown, expected: unknown, message?: string): void {
      count += 1;
      assert.notStrictEqual(actual, expected, message);
    },
    match(value: string, regexp: RegExp, message?: string): void {
      count += 1;
      assert.match(value, regexp, message);
    },
    getCount(): number {
      return count;
    },
  };
}

function createMemoryTestDb(): DatabaseInstance {
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  db.sqlite.pragma('foreign_keys = ON');
  db.sqlite.pragma('busy_timeout = 5000');
  initializeSchema(db);
  return db;
}

function buildTestConfig(overrides: Partial<EnvConfig> = {}): EnvConfig {
  return {
    PORT: 0,
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    INFLOURA_DB_PATH: ':memory:',
    LOG_LEVEL: 'silent',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

async function resolveBearerViaResolver(params: {
  db: DatabaseInstance;
  vault: Aes256GcmVault;
  workspaceId: string;
  socialAccountId: string;
  expectedProvider: SocialPlatform;
}): Promise<string> {
  const accountRepo = new SqliteSocialAccountRepository(params.db);
  const vaultRepo = new SqliteCredentialVaultRepository(params.db);
  let capturedAuth = '';
  const resolver = new SocialCredentialResolver({
    socialAccountRepo: accountRepo,
    credentialVaultRepo: vaultRepo,
    vault: params.vault,
    testSeams: {
      testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers);
        capturedAuth = headers.get('authorization') ?? '';
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  });

  const targetUrl =
    params.expectedProvider === 'YOUTUBE'
      ? 'https://www.googleapis.com/youtube/v3/channels?part=id'
      : 'https://api.linkedin.com/v2/userinfo';

  await resolver.withAuthorizedSession(
    {
      socialAccountId: params.socialAccountId,
      workspaceId: params.workspaceId,
      expectedProvider: params.expectedProvider,
    },
    async (session) => {
      await session.authorizedFetch(targetUrl, { method: 'GET' });
    }
  );
  return capturedAuth;
}

async function seedSocialAccountWithCredential(params: {
  db: DatabaseInstance;
  vault: Aes256GcmVault;
  workspaceId: string;
  provider: SocialPlatform;
  providerAccountId?: string;
  displayName?: string;
  accessToken?: string;
  refreshToken?: string | null;
  expiresInMs?: number;
  status?: 'ACTIVE' | 'REFRESHING' | 'EXPIRED' | 'PENDING_REVOCATION' | 'REVOKED' | 'REFRESH_DESYNC_QUARANTINE';
}) {
  const accountRepo = new SqliteSocialAccountRepository(params.db);
  const vaultRepo = new SqliteCredentialVaultRepository(params.db);
  const suffix = crypto.randomBytes(4).toString('hex');

  const account = await accountRepo.createAccount({
    workspaceId: params.workspaceId,
    provider: params.provider,
    providerAccountId: params.providerAccountId ?? `prov_${suffix}`,
    displayName: params.displayName ?? `Channel ${suffix}`,
    status: 'ACTIVE',
  });

  const credId = `crd_${crypto.randomUUID()}`;
  const keyVersion = params.vault.primaryKeyVersion;
  const aad = buildCanonicalAad({
    id: credId,
    provider: params.provider,
    workspaceId: params.workspaceId,
    keyVersion,
  });
  const accessEnv = params.vault.encrypt(params.accessToken ?? `at_${suffix}`, aad);
  const refreshEnv =
    params.refreshToken === null
      ? null
      : params.vault.encrypt(params.refreshToken ?? `rt_${suffix}`, aad);

  const tokenExpiresAt = new Date(Date.now() + (params.expiresInMs ?? 60_000)).toISOString();
  const credential = await vaultRepo.insertCredential({
    id: credId,
    socialAccountId: account.id,
    workspaceId: params.workspaceId,
    keyVersion,
    encryptedAccessToken: accessEnv.ciphertext,
    accessTokenIv: accessEnv.iv,
    accessTokenTag: accessEnv.tag,
    encryptedRefreshToken: refreshEnv?.ciphertext ?? null,
    refreshTokenIv: refreshEnv?.iv ?? null,
    refreshTokenTag: refreshEnv?.tag ?? null,
    tokenExpiresAt,
    status: params.status ?? 'ACTIVE',
  });

  return { accountRepo, vaultRepo, account, credential };
}

class CustomScopeAuthenticator implements IAuthenticator {
  public readonly name = 'custom_scope_test_authenticator';
  private readonly tokens: Record<string, RequestIdentity>;

  constructor(tokens: Record<string, RequestIdentity>) {
    this.tokens = tokens;
  }

  async authenticate(request: FastifyRequest): Promise<RequestIdentity | null> {
    const rawKey = request.headers['x-api-key'];
    const token = typeof rawKey === 'string' ? rawKey : undefined;
    if (!token || !(token in this.tokens)) {
      return null;
    }
    return this.tokens[token]!;
  }
}

export async function runStep60CredentialLifecycleTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
  assertionsPassed: number;
  details: string[];
}> {
  const t: TrackedAsserter = createTrackedAsserter();
  const details: string[] = [];
  let passed = 0;

  const vaultKeyV1 = crypto.randomBytes(32);
  const vaultKeyV2 = crypto.randomBytes(32);

  const testCases: Array<{ name: string; run: () => Promise<void> }> = [
    {
      name: 'TC-01: Proactive refresh eligibility, leased execution, commit, and SocialCredentialResolver usability',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const { vaultRepo, account, credential } = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc01',
            provider: 'YOUTUBE',
            accessToken: 'yt_old_access_tc01',
            refreshToken: 'yt_old_refresh_tc01',
            expiresInMs: 300_000, // 5m < 15m window
          });

          let refreshCalls = 0;
          const ytClient = new YouTubeOAuthClient({
            clientId: 'yt-cid',
            clientSecret: 'yt-sec',
            fetchImpl: async (url, init) => {
              refreshCalls += 1;
              t.ok(String(url).includes('oauth2.googleapis.com/token'));
              t.match(String(init?.body ?? ''), /refresh_token=yt_old_refresh_tc01/);
              return jsonResponse({
                access_token: 'yt_fresh_access_tc01',
                refresh_token: 'yt_fresh_refresh_tc01',
                expires_in: 7200,
                token_type: 'Bearer',
              });
            },
          });

          const leaseManager = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () => ytClient,
          });
          const worker = new CredentialRefreshWorker({
            credentialVaultRepo: vaultRepo,
            leaseManager,
            refreshWindowMs: 900_000,
          });

          const outcomes = await worker.tick();
          t.strictEqual(refreshCalls, 1);
          t.strictEqual(outcomes.length, 1);
          t.strictEqual(outcomes[0]?.outcome, 'REFRESHED');

          const updated = await vaultRepo.getById(credential.id, 'ws_tc01');
          t.ok(updated);
          t.strictEqual(updated.status, 'ACTIVE');
          t.strictEqual(updated.version, 3); // 1 -> 2 (acquire lease) -> 3 (commit)
          t.strictEqual(updated.leaseToken, null);
          t.strictEqual(updated.leaseExpiresAt, null);

          const bearer = await resolveBearerViaResolver({
            db,
            vault,
            workspaceId: 'ws_tc01',
            socialAccountId: account.id,
            expectedProvider: 'YOUTUBE',
          });
          t.strictEqual(bearer, 'Bearer yt_fresh_access_tc01');
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-02: Refresh eligibility boundaries (>15m skipped) & LinkedIn refreshless EXPIRED sweep',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc02',
            provider: 'YOUTUBE',
            expiresInMs: 2_400_000, // 40m > 15m window
          });
          const liExpired = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc02',
            provider: 'LINKEDIN',
            refreshToken: null,
            expiresInMs: -5_000, // Already lapsed
          });

          let httpCalls = 0;
          const leaseManager = new CredentialRefreshLeaseManager({
            credentialVaultRepo: liExpired.vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    httpCalls += 1;
                    return {
                      accessToken: 'should_not_run',
                      tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
                    };
                  },
                },
              }),
          });
          const worker = new CredentialRefreshWorker({
            credentialVaultRepo: liExpired.vaultRepo,
            leaseManager,
            refreshWindowMs: 900_000,
          });

          const outcomes = await worker.tick();
          t.strictEqual(httpCalls, 0);
          t.strictEqual(outcomes.length, 0);

          const postSweep = await liExpired.vaultRepo.getById(liExpired.credential.id, 'ws_tc02');
          t.strictEqual(postSweep?.status, 'EXPIRED');
          t.strictEqual(postSweep?.quarantineReason, 'OAUTH_INVALID_GRANT_REAUTH_REQUIRED');
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-03: Concurrent refresh mutual exclusion allows 1 winner & 0 duplicate HTTP calls',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const { vaultRepo, credential } = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc03',
            provider: 'YOUTUBE',
            expiresInMs: 120_000,
          });

          let providerCalls = 0;
          const leaseManager = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    providerCalls += 1;
                    await new Promise((r) => setTimeout(r, 40));
                    return {
                      accessToken: 'at_concurrent_win',
                      refreshToken: 'rt_concurrent_win',
                      tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
                    };
                  },
                },
              }),
          });

          const [r1, r2, r3] = await Promise.all([
            leaseManager.refreshCredential(credential.id, 'ws_tc03'),
            leaseManager.refreshCredential(credential.id, 'ws_tc03'),
            leaseManager.refreshCredential(credential.id, 'ws_tc03'),
          ]);

          const outcomes = [r1, r2, r3];
          const refreshedCount = outcomes.filter((o) => o.outcome === 'REFRESHED').length;
          const skippedCount = outcomes.filter((o) => o.outcome === 'LEASE_NOT_ACQUIRED').length;
          t.strictEqual(refreshedCount, 1);
          t.strictEqual(skippedCount, 2);
          t.strictEqual(providerCalls, 1);
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-04: Lease expiration with no successor transitions unclaimed expiry to REFRESH_DESYNC_QUARANTINE',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const { vaultRepo, credential } = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc04',
            provider: 'YOUTUBE',
            expiresInMs: 120_000,
          });

          const leaseManager = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            refreshLeaseDurationMs: 60,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    // Simulate stall lasting longer than 60ms lease while no successor runs
                    await new Promise((r) => setTimeout(r, 110));
                    return {
                      accessToken: 'at_late_unclaimed',
                      refreshToken: 'rt_late_unclaimed',
                      tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
                    };
                  },
                },
              }),
          });

          const outcome = await leaseManager.refreshCredential(credential.id, 'ws_tc04');
          t.strictEqual(outcome.outcome, 'QUARANTINED_LOCAL_CAS');

          const after = await vaultRepo.getById(credential.id, 'ws_tc04');
          t.strictEqual(after?.status, 'REFRESH_DESYNC_QUARANTINE');
          t.strictEqual(after?.quarantineReason, 'REFRESH_DESYNC_CONFLICT');
          t.strictEqual(after?.leaseToken, null);
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-05: Stale worker blocked after successor takeover + commit preserves Worker B tokens',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const { vaultRepo, account, credential } = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc05',
            provider: 'YOUTUBE',
            accessToken: 'at_initial',
            refreshToken: 'rt_initial',
            expiresInMs: 120_000,
          });

          // Worker A acquires L1 (epoch 1, version 2) with already expired lease
          const acqA = await vaultRepo.acquireRefreshLease({
            credentialId: credential.id,
            workspaceId: 'ws_tc05',
            leaseDurationMs: 1000,
            nowMs: Date.now() - 5000,
          });
          t.strictEqual(acqA.acquired, true);
          if (!acqA.acquired) throw new Error('Expected Worker A acquisition');

          // Worker B takes over expired lease -> L2 (epoch 2, version 3)
          const acqB = await vaultRepo.acquireRefreshLease({
            credentialId: credential.id,
            workspaceId: 'ws_tc05',
            leaseDurationMs: 60_000,
          });
          t.strictEqual(acqB.acquired, true);
          if (!acqB.acquired) throw new Error('Expected Worker B acquisition');
          t.strictEqual(acqB.leaseEpoch, acqA.leaseEpoch + 1);

          // Worker B commits ACTIVE (A2, R2)
          const aadB = buildCanonicalAad({
            id: credential.id,
            provider: 'YOUTUBE',
            workspaceId: 'ws_tc05',
            keyVersion: 1,
          });
          const encA2 = vault.encrypt('at_worker_b_winner', aadB);
          const encR2 = vault.encrypt('rt_worker_b_winner', aadB);
          const commitB = await vaultRepo.commitRefreshedTokens({
            credentialId: credential.id,
            workspaceId: 'ws_tc05',
            heldLeaseToken: acqB.leaseToken,
            expectedLeaseEpoch: acqB.leaseEpoch,
            expectedVersion: acqB.version,
            keyVersion: 1,
            encryptedAccessToken: encA2.ciphertext,
            accessTokenIv: encA2.iv,
            accessTokenTag: encA2.tag,
            encryptedRefreshToken: encR2.ciphertext,
            refreshTokenIv: encR2.iv,
            refreshTokenTag: encR2.tag,
            tokenExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
          });
          t.strictEqual(commitB.committed, true);

          // Stale Worker A tries to commit AND tries markRefreshDesyncQuarantine with L1 -> both fenced!
          const encStale = vault.encrypt('at_stale_a', aadB);
          const commitA = await vaultRepo.commitRefreshedTokens({
            credentialId: credential.id,
            workspaceId: 'ws_tc05',
            heldLeaseToken: acqA.leaseToken,
            expectedLeaseEpoch: acqA.leaseEpoch,
            expectedVersion: acqA.version,
            keyVersion: 1,
            encryptedAccessToken: encStale.ciphertext,
            accessTokenIv: encStale.iv,
            accessTokenTag: encStale.tag,
            tokenExpiresAt: new Date(Date.now() + 7200_000).toISOString(),
          });
          t.strictEqual(commitA.committed, false);
          if (!commitA.committed) {
            t.strictEqual(commitA.reason, 'STALE_WORKER_SUPERSEDED_BY_SUCCESSOR');
          }

          const qA = await vaultRepo.markRefreshDesyncQuarantine({
            credentialId: credential.id,
            workspaceId: 'ws_tc05',
            heldLeaseToken: acqA.leaseToken,
            expectedLeaseEpoch: acqA.leaseEpoch,
            expectedVersion: acqA.version,
            quarantineReason: 'REFRESH_DESYNC_CONFLICT',
          });
          t.strictEqual(qA.transitioned, false);

          // Verify Worker B's ACTIVE (A2, R2) stayed 100% intact & resolvable
          const finalCred = await vaultRepo.getById(credential.id, 'ws_tc05');
          t.strictEqual(finalCred?.status, 'ACTIVE');
          const bearer = await resolveBearerViaResolver({
            db,
            vault,
            workspaceId: 'ws_tc05',
            socialAccountId: account.id,
            expectedProvider: 'YOUTUBE',
          });
          t.strictEqual(bearer, 'Bearer at_worker_b_winner');
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-06: Stale worker blocked while successor holds active REFRESHING lease',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const { vaultRepo, credential } = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc06',
            provider: 'YOUTUBE',
            expiresInMs: 120_000,
          });

          const acqA = await vaultRepo.acquireRefreshLease({
            credentialId: credential.id,
            workspaceId: 'ws_tc06',
            leaseDurationMs: 1000,
            nowMs: Date.now() - 5000,
          });
          t.strictEqual(acqA.acquired, true);
          if (!acqA.acquired) throw new Error('Expected A lease');

          const acqB = await vaultRepo.acquireRefreshLease({
            credentialId: credential.id,
            workspaceId: 'ws_tc06',
            leaseDurationMs: 60_000,
          });
          t.strictEqual(acqB.acquired, true);
          if (!acqB.acquired) throw new Error('Expected B takeover');

          // Stale Worker A tries every write fence while B is actively REFRESHING
          const qRes = await vaultRepo.markRefreshDesyncQuarantine({
            credentialId: credential.id,
            workspaceId: 'ws_tc06',
            heldLeaseToken: acqA.leaseToken,
            expectedLeaseEpoch: acqA.leaseEpoch,
            expectedVersion: acqA.version,
            quarantineReason: 'REFRESH_AMBIGUOUS_FAILURE',
          });
          const relRes = await vaultRepo.releaseRefreshLeaseToActive({
            credentialId: credential.id,
            workspaceId: 'ws_tc06',
            heldLeaseToken: acqA.leaseToken,
            expectedLeaseEpoch: acqA.leaseEpoch,
            expectedVersion: acqA.version,
          });
          const expRes = await vaultRepo.markCredentialExpiredOnInvalidGrant({
            credentialId: credential.id,
            workspaceId: 'ws_tc06',
            heldLeaseToken: acqA.leaseToken,
            expectedLeaseEpoch: acqA.leaseEpoch,
            expectedVersion: acqA.version,
          });

          t.strictEqual(qRes.transitioned, false);
          t.strictEqual(relRes.released, false);
          t.strictEqual(expRes.transitioned, false);

          const midState = await vaultRepo.getById(credential.id, 'ws_tc06');
          t.strictEqual(midState?.status, 'REFRESHING');
          t.strictEqual(midState?.leaseToken, acqB.leaseToken);
          t.strictEqual(midState?.leaseEpoch, acqB.leaseEpoch);
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-07: 3-class refresh failure matrix (pre-dispatch abort -> ACTIVE, 429/503 -> ACTIVE+cooldown, invalid_grant -> EXPIRED, 500/502/timeout/network/invalid-200 -> REFRESH_DESYNC_QUARANTINE)',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const vaultRepo = new SqliteCredentialVaultRepository(db);

          // 1a) Already-aborted signal prior to acquire -> STALE_WORKER_FENCED with 0 lease writes & 0 HTTP
          const cPreAbort = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc07',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });
          let preAbortHttp = 0;
          const lmPreAbort = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    preAbortHttp += 1;
                    return { accessToken: 'nope', tokenExpiresAt: new Date().toISOString() };
                  },
                },
              }),
          });
          const preAborter = new AbortController();
          preAborter.abort(new Error('shutdown_before_acquire'));
          const preAcqOut = await lmPreAbort.refreshCredential(
            cPreAbort.credential.id,
            'ws_tc07',
            preAborter.signal
          );
          t.strictEqual(preAcqOut.outcome, 'STALE_WORKER_FENCED');
          t.strictEqual(preAbortHttp, 0);

          // 1b) Post-acquire / pre-dispatch abort (P4-AUD2-01) -> releases lease back to ACTIVE, 0 HTTP calls
          const midAborter = new AbortController();
          const lmMidAbort = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () => {
              midAborter.abort(new Error('shutdown_pre_dispatch'));
              return new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    preAbortHttp += 1;
                    return { accessToken: 'nope', tokenExpiresAt: new Date().toISOString() };
                  },
                },
              });
            },
          });
          const midAbortOut = await lmMidAbort.refreshCredential(
            cPreAbort.credential.id,
            'ws_tc07',
            midAborter.signal
          );
          t.strictEqual(midAbortOut.outcome, 'RELEASED_PRE_DISPATCH_ERROR');
          t.strictEqual(preAbortHttp, 0);
          t.strictEqual((await vaultRepo.getById(cPreAbort.credential.id, 'ws_tc07'))?.status, 'ACTIVE');

          // 2) Class 1 validation error -> ACTIVE
          const cVal = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc07',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });
          const lmVal = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    throw new OAuthClientValidationError('YOUTUBE', 'refreshAccessToken', 'Bad URL');
                  },
                },
              }),
          });
          const valOut = await lmVal.refreshCredential(cVal.credential.id, 'ws_tc07');
          t.strictEqual(valOut.outcome, 'RELEASED_PRE_DISPATCH_ERROR');
          t.strictEqual((await vaultRepo.getById(cVal.credential.id, 'ws_tc07'))?.status, 'ACTIVE');

          // 3) Class 2 HTTP 429 -> ACTIVE + worker cooldown prevents repeat call
          const c429 = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc07_429',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });
          let calls429 = 0;
          const lm429 = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => {
                  calls429 += 1;
                  return jsonResponse(
                    { error: 'rate_limit_exceeded' },
                    429,
                    { 'retry-after': '15' }
                  );
                },
              }),
          });
          const rw429 = new CredentialRefreshWorker({
            credentialVaultRepo: vaultRepo,
            leaseManager: lm429,
          });
          await db.sqlite
            .prepare("UPDATE oauth_credentials SET token_expires_at = '2099-01-01T00:00:00.000Z' WHERE workspace_id = 'ws_tc07'")
            .run();
          const tick429_1 = await rw429.tick();
          t.strictEqual(tick429_1[0]?.outcome, 'RELEASED_RATE_LIMITED');
          t.strictEqual((await vaultRepo.getById(c429.credential.id, 'ws_tc07_429'))?.status, 'ACTIVE');
          const tick429_2 = await rw429.tick();
          t.strictEqual(tick429_2.length, 0);
          t.strictEqual(calls429, 1);

          // 4) Class 2 invalid_grant -> EXPIRED
          const cInv = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc07',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });
          const lmInv = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    throw new OAuthTokenGrantInvalidError('YOUTUBE', 'refreshAccessToken', 'invalid_grant', 400);
                  },
                },
              }),
          });
          const invOut = await lmInv.refreshCredential(cInv.credential.id, 'ws_tc07');
          t.strictEqual(invOut.outcome, 'EXPIRED_INVALID_GRANT');
          t.strictEqual((await vaultRepo.getById(cInv.credential.id, 'ws_tc07'))?.status, 'EXPIRED');

          // 5) Class 3 Ambiguous post-dispatch failures: Timeout, Network error, HTTP 500, HTTP 502, Invalid HTTP 200
          const class3Factories: Array<() => IOAuthPlatformClient> = [
            () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    throw new OAuthProviderTimeoutError('YOUTUBE', 'refreshAccessToken', 10_000);
                  },
                },
              }),
            () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => {
                  throw new Error('ECONNRESET socket hang up');
                },
              }),
            () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => jsonResponse({ error: 'internal_error' }, 500),
              }),
            () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => jsonResponse({ error: 'bad_gateway' }, 502),
              }),
            () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    throw new OAuthResponseValidationError('YOUTUBE', 'refreshAccessToken', 'Malformed HTTP 200', 200);
                  },
                },
              }),
          ];

          for (const mkClient of class3Factories) {
            const seeded = await seedSocialAccountWithCredential({
              db,
              vault,
              workspaceId: 'ws_tc07_c3',
              provider: 'YOUTUBE',
              expiresInMs: 60_000,
            });
            const lmC3 = new CredentialRefreshLeaseManager({
              credentialVaultRepo: vaultRepo,
              vaultProvider: () => vault,
              platformClientResolver: () => mkClient(),
            });
            const c3Out = await lmC3.refreshCredential(seeded.credential.id, 'ws_tc07_c3');
            t.strictEqual(c3Out.outcome, 'QUARANTINED_AMBIGUOUS_FAILURE');
            const c3Row = await vaultRepo.getById(seeded.credential.id, 'ws_tc07_c3');
            t.strictEqual(c3Row?.status, 'REFRESH_DESYNC_QUARANTINE');
            t.strictEqual(c3Row?.quarantineReason, 'REFRESH_AMBIGUOUS_FAILURE');
          }
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-08: Google omitted refresh_token + vault key-rotation AAD re-encryption (keyVersion 1 -> 2)',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vaultV1 = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const { vaultRepo, account, credential } = await seedSocialAccountWithCredential({
            db,
            vault: vaultV1,
            workspaceId: 'ws_tc08',
            provider: 'YOUTUBE',
            accessToken: 'at_v1_initial',
            refreshToken: 'rt_v1_preserved',
            expiresInMs: 60_000,
          });

          const vaultV2 = new Aes256GcmVault({
            primaryKey: vaultKeyV2,
            keyVersion: 2,
            secondaryKeys: new Map([[1, vaultKeyV1]]),
            nodeEnv: 'test',
          });

          let callCount = 0;
          const lm = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vaultV2,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => {
                  callCount += 1;
                  return jsonResponse({
                    access_token: `at_v2_round_${callCount}`,
                    // Intentionally omit refresh_token!
                    expires_in: 3600,
                    token_type: 'Bearer',
                  });
                },
              }),
          });

          const out1 = await lm.refreshCredential(credential.id, 'ws_tc08');
          t.strictEqual(out1.outcome, 'REFRESHED');

          const afterV2 = await vaultRepo.getById(credential.id, 'ws_tc08');
          t.strictEqual(afterV2?.keyVersion, 2);

          // Decrypt preserved refreshToken directly under keyVersion 2 canonical AAD
          const aad2 = buildCanonicalAad({
            id: credential.id,
            provider: 'YOUTUBE',
            workspaceId: 'ws_tc08',
            keyVersion: 2,
          });
          const decryptedRt = vaultV2
            .decrypt(
              {
                ciphertext: afterV2!.encryptedRefreshToken!,
                iv: afterV2!.refreshTokenIv!,
                tag: afterV2!.refreshTokenTag!,
                keyVersion: 2,
              },
              aad2
            )
            .toString('utf-8');
          t.strictEqual(decryptedRt, 'rt_v1_preserved');

          // Second refresh + SocialCredentialResolver work cleanly under V2
          const out2 = await lm.refreshCredential(credential.id, 'ws_tc08');
          t.strictEqual(out2.outcome, 'REFRESHED');
          const bearer = await resolveBearerViaResolver({
            db,
            vault: vaultV2,
            workspaceId: 'ws_tc08',
            socialAccountId: account.id,
            expectedProvider: 'YOUTUBE',
          });
          t.strictEqual(bearer, 'Bearer at_v2_round_2');
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-09: HTTP 401/403 client rejection (OAuthProviderAuthError) -> OAUTH_CLIENT_MISCONFIGURED quarantine',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const { vaultRepo, credential } = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc09',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });

          const lm = new CredentialRefreshLeaseManager({
            credentialVaultRepo: vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    throw new OAuthProviderAuthError('YOUTUBE', 'refreshAccessToken', 'invalid_client', 401);
                  },
                },
              }),
          });

          const out = await lm.refreshCredential(credential.id, 'ws_tc09');
          t.strictEqual(out.outcome, 'QUARANTINED_CLIENT_AUTH');
          const after = await vaultRepo.getById(credential.id, 'ws_tc09');
          t.strictEqual(after?.status, 'REFRESH_DESYNC_QUARANTINE');
          t.strictEqual(after?.quarantineReason, 'OAUTH_CLIENT_MISCONFIGURED');
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-10: YouTube revocation (HTTP 200) & crash replay idempotency (400 invalid_token) + cryptographic erasure + permanent audit',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const seeded1 = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc10',
            provider: 'YOUTUBE',
            accessToken: 'yt_at_revoke_1',
            refreshToken: 'yt_rt_revoke_1',
          });
          const init1 = await seeded1.vaultRepo.initiateRevocation({
            accountId: seeded1.account.id,
            workspaceId: 'ws_tc10',
            actorId: 'usr_op_1',
          });
          t.strictEqual(init1.state, 'INITIATED');

          const revokeBodies: string[] = [];
          const revWorker200 = new CredentialRevocationWorker({
            credentialVaultRepo: seeded1.vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async (_url, init) => {
                  revokeBodies.push(String(init?.body ?? ''));
                  return jsonResponse({}, 200);
                },
              }),
          });

          const tick1 = await revWorker200.tick();
          t.strictEqual(tick1.length, 1);
          t.strictEqual(tick1[0]?.outcome, 'REVOKED');
          t.strictEqual(revokeBodies[0], 'token=yt_rt_revoke_1');
          const c1After = await seeded1.vaultRepo.getById(seeded1.credential.id, 'ws_tc10');
          t.strictEqual(c1After?.status, 'REVOKED');
          t.strictEqual(c1After?.encryptedAccessToken, 'REVOKED');
          t.strictEqual(c1After?.accessTokenIv, 'REVOKED');
          t.strictEqual(c1After?.accessTokenTag, 'REVOKED');
          t.strictEqual(c1After?.encryptedRefreshToken, null);
          const recons1 = await seeded1.vaultRepo.listRevocationReconciliations('ws_tc10', seeded1.credential.id);
          t.strictEqual(recons1.length, 1);
          t.strictEqual(recons1[0]?.outcome, 'REVOCATION_COMPLETED');
          t.strictEqual(recons1[0]?.actorId, 'SYSTEM:worker:revocation_daemon');
          t.strictEqual(recons1[0]?.details.providerRevocationSupported, true);
          t.strictEqual(recons1[0]?.details.remoteRevoked, true);

          // Crash replay path: Google already processed prior revoke -> returns 400 invalid_token
          const seeded2 = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc10',
            provider: 'YOUTUBE',
            accessToken: 'yt_at_replay',
            refreshToken: 'yt_rt_replay',
          });
          await seeded2.vaultRepo.initiateRevocation({
            accountId: seeded2.account.id,
            workspaceId: 'ws_tc10',
            actorId: 'usr_op_replay',
          });
          const revWorker400 = new CredentialRevocationWorker({
            credentialVaultRepo: seeded2.vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => jsonResponse({ error: 'invalid_token' }, 400),
              }),
          });
          const tick2 = await revWorker400.tick();
          t.strictEqual(tick2[0]?.outcome, 'REVOKED');
          const recons2 = await seeded2.vaultRepo.listRevocationReconciliations('ws_tc10', seeded2.credential.id);
          t.strictEqual(recons2[0]?.outcome, 'REVOCATION_ALREADY_REVOKED');
          t.strictEqual(recons2[0]?.details.providerRevocationSupported, true);
          t.strictEqual(recons2[0]?.details.remoteRevoked, false);
          t.strictEqual(recons2[0]?.details.tokenRemainsActiveUntilExpiry, false);
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-11: LinkedIn revocation executes 0 HTTP calls with explicit non-remote disclosure booleans',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const seeded = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc11',
            provider: 'LINKEDIN',
            accessToken: 'li_at_11',
            refreshToken: null,
          });

          const app = await buildServer({
            config: buildTestConfig(),
            dbInstance: db,
            autoInitSchema: false,
            logger: false,
            socialOptions: { vault },
            authenticator: new ApiKeyAuthenticator({ adminKey: 'op_tc11' }),
          });

          const discRes = await app.inject({
            method: 'POST',
            url: `/v1/social/accounts/${seeded.account.id}/disconnect`,
            headers: { 'x-api-key': 'op_tc11' },
            payload: { workspaceId: 'ws_tc11' },
          });
          t.strictEqual(discRes.statusCode, 202);
          const discJson = discRes.json();
          t.strictEqual(discJson.providerRevocationSupported, false);
          t.strictEqual(discJson.remoteRevoked, false);
          t.strictEqual(discJson.tokenRemainsActiveUntilExpiry, true);

          let liHttpCalls = 0;
          const revWorker = new CredentialRevocationWorker({
            credentialVaultRepo: seeded.vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new LinkedInOAuthClient({
                clientId: 'li_cid',
                clientSecret: 'li_sec',
                fetchImpl: async () => {
                  liHttpCalls += 1;
                  return jsonResponse({}, 200);
                },
              }),
          });
          const revTick = await revWorker.tick();
          t.strictEqual(liHttpCalls, 0);
          t.strictEqual(revTick[0]?.outcome, 'REVOKED');

          const listRes = await app.inject({
            method: 'GET',
            url: '/v1/social/accounts?workspaceId=ws_tc11',
            headers: { 'x-api-key': 'op_tc11' },
          });
          t.strictEqual(listRes.statusCode, 200);
          const summary = listRes.json().accounts[0];
          t.strictEqual(summary.credentialStatus, 'REVOKED');
          t.strictEqual(summary.providerRevocationSupported, false);
          t.strictEqual(summary.remoteRevoked, false);

          const recons = await seeded.vaultRepo.listRevocationReconciliations('ws_tc11', seeded.credential.id);
          t.strictEqual(recons[0]?.details.providerRevocationSupported, false);
          t.strictEqual(recons[0]?.details.remoteRevoked, false);
          t.strictEqual(recons[0]?.details.tokenRemainsActiveUntilExpiry, true);
          await app.close();
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-12: Simultaneous refresh & /disconnect race prevents quarantine overwrite and lets revocation complete',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const seeded = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc12',
            provider: 'YOUTUBE',
            accessToken: 'yt_at_race',
            refreshToken: 'yt_rt_race',
            expiresInMs: 60_000,
          });

          let releaseRefresh!: () => void;
          const refreshGate = new Promise<void>((r) => {
            releaseRefresh = r;
          });
          let startedRefresh!: () => void;
          const onRefreshStarted = new Promise<void>((r) => {
            startedRefresh = r;
          });

          const lm = new CredentialRefreshLeaseManager({
            credentialVaultRepo: seeded.vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  refreshAccessToken: async () => {
                    startedRefresh();
                    await refreshGate;
                    return {
                      accessToken: 'at_should_be_superseded',
                      refreshToken: 'rt_should_be_superseded',
                      tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
                    };
                  },
                },
              }),
          });

          const refreshPromise = lm.refreshCredential(seeded.credential.id, 'ws_tc12');
          await onRefreshStarted;

          // Operator disconnects while refresh HTTP is in flight
          const initRes = await seeded.vaultRepo.initiateRevocation({
            accountId: seeded.account.id,
            workspaceId: 'ws_tc12',
            actorId: 'usr_op_race',
          });
          t.strictEqual(initRes.state, 'INITIATED');

          releaseRefresh();
          const refreshOutcome = await refreshPromise;
          t.strictEqual(refreshOutcome.outcome, 'SUPERSEDED');

          const afterRace = await seeded.vaultRepo.getById(seeded.credential.id, 'ws_tc12');
          t.strictEqual(afterRace?.status, 'PENDING_REVOCATION');

          // Revocation worker completes cleanly afterward
          const revWorker = new CredentialRevocationWorker({
            credentialVaultRepo: seeded.vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => jsonResponse({}, 200),
              }),
          });
          const tick = await revWorker.tick();
          t.strictEqual(tick[0]?.outcome, 'REVOKED');
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-13: Strict reconnect lockout (409 OAUTH_REVOCATION_IN_PROGRESS), forceLocalFinalize rejection, and post-REVOKED reconnect success',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const stateSecret = crypto.randomBytes(32);
          const stateService = new OAuthStateService({
            sqlite: db.sqlite,
            stateSecret,
            vault,
            ttlSeconds: 600,
            nodeEnv: 'test',
          });

          const seeded = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc13',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_tc13_chan',
            accessToken: 'at_tc13',
            refreshToken: 'rt_tc13',
          });
          await seeded.vaultRepo.initiateRevocation({
            accountId: seeded.account.id,
            workspaceId: 'ws_tc13',
            actorId: 'usr_op_tc13',
          });

          const app = await buildServer({
            config: buildTestConfig(),
            dbInstance: db,
            autoInitSchema: false,
            logger: false,
            authenticator: new ApiKeyAuthenticator({ adminKey: 'op_tc13' }),
            socialOptions: {
              vault,
              stateService,
              mockProvider: {
                exchangeCode: async () => ({
                  accessToken: 'yt_reconnected_at',
                  refreshToken: 'yt_reconnected_rt',
                  tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
                }),
                resolveIdentity: async () => ({
                  providerAccountId: 'UC_tc13_chan',
                  displayName: 'TC13 Channel',
                  itemsCount: 1,
                }),
              },
            },
          });

          // 1) Reject unknown bypass { forceLocalFinalize: true } on /disconnect
          const bypassRes = await app.inject({
            method: 'POST',
            url: `/v1/social/accounts/${seeded.account.id}/disconnect`,
            headers: { 'x-api-key': 'op_tc13' },
            payload: { workspaceId: 'ws_tc13', forceLocalFinalize: true },
          });
          t.strictEqual(bypassRes.statusCode, 400);

          // 2) /authorize fast-fail with socialAccountId query when PENDING_REVOCATION
          const authFastFail = await app.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/authorize?workspaceId=ws_tc13&socialAccountId=${seeded.account.id}`,
            headers: { 'x-api-key': 'op_tc13' },
          });
          t.strictEqual(authFastFail.statusCode, 409);
          t.strictEqual(authFastFail.json().error.code, 'OAUTH_REVOCATION_IN_PROGRESS');

          // 3) /callback blocked with 409 OAUTH_REVOCATION_IN_PROGRESS
          const pkce1 = PkceService.generatePair();
          const st1 = await stateService.createState({
            userId: 'usr_tc13',
            workspaceId: 'ws_tc13',
            provider: 'YOUTUBE',
            redirectUri: 'http://localhost:3000/callback',
            pkceVerifier: pkce1.verifier,
          });
          const cbBlocked = await app.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/callback?code=c1&state=${encodeURIComponent(st1.stateToken)}`,
            headers: { cookie: `infloura_oauth_bind=${st1.browserBindingSecret}` },
          });
          t.strictEqual(cbBlocked.statusCode, 409);
          t.strictEqual(cbBlocked.json().error.code, 'OAUTH_REVOCATION_IN_PROGRESS');
          t.strictEqual((await seeded.vaultRepo.getById(seeded.credential.id, 'ws_tc13'))?.status, 'PENDING_REVOCATION');

          // 4) Complete revocation -> now reconnect via /callback succeeds!
          const revWorker = new CredentialRevocationWorker({
            credentialVaultRepo: seeded.vaultRepo,
            vaultProvider: () => vault,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => jsonResponse({}, 200),
              }),
          });
          await revWorker.tick();
          t.strictEqual((await seeded.vaultRepo.getById(seeded.credential.id, 'ws_tc13'))?.status, 'REVOKED');

          const pkce2 = PkceService.generatePair();
          const st2 = await stateService.createState({
            userId: 'usr_tc13',
            workspaceId: 'ws_tc13',
            provider: 'YOUTUBE',
            redirectUri: 'http://localhost:3000/callback',
            pkceVerifier: pkce2.verifier,
          });
          const cbOk = await app.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/callback?code=c2&state=${encodeURIComponent(st2.stateToken)}`,
            headers: { cookie: `infloura_oauth_bind=${st2.browserBindingSecret}` },
          });
          t.strictEqual(cbOk.statusCode, 200);
          const reconnected = await seeded.vaultRepo.getBySocialAccountId(seeded.account.id, 'ws_tc13');
          t.strictEqual(reconnected?.status, 'ACTIVE');
          await app.close();
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-14: Fenced revocation retry exhaustion (5 attempts) -> halted poll, surviving audit row, stale worker safety',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const seeded = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc14',
            provider: 'YOUTUBE',
            accessToken: 'yt_at_exh',
            refreshToken: 'yt_rt_exh',
            status: 'PENDING_REVOCATION',
          });

          const revWorker = new CredentialRevocationWorker({
            credentialVaultRepo: seeded.vaultRepo,
            vaultProvider: () => vault,
            maxAttempts: 5,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => jsonResponse({ error: 'temporarily_unavailable' }, 503),
              }),
          });

          for (let attempt = 1; attempt <= 5; attempt++) {
            await db.sqlite
              .prepare("UPDATE oauth_credentials SET revocation_next_attempt_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
              .run(seeded.credential.id);
            const outcomes = await revWorker.tick();
            t.strictEqual(outcomes.length, 1);
            if (attempt < 5) {
              t.strictEqual(outcomes[0]?.outcome, 'RETRY_SCHEDULED');
            } else {
              t.strictEqual(outcomes[0]?.outcome, 'RETRY_EXHAUSTED_QUARANTINED');
            }
          }

          const exhaustedRow = await seeded.vaultRepo.getById(seeded.credential.id, 'ws_tc14');
          t.strictEqual(exhaustedRow?.status, 'PENDING_REVOCATION');
          t.strictEqual(exhaustedRow?.revocationAttempts, 5);
          t.strictEqual(exhaustedRow?.revocationNextAttemptAt, null);
          t.strictEqual(exhaustedRow?.quarantineReason, 'REVOCATION_RETRY_EXHAUSTED');

          // Subsequent worker poll skips exhausted row (0 churn)
          const extraTick = await revWorker.tick();
          t.strictEqual(extraTick.length, 0);

          // Stale revocation worker with mismatched leaseToken/epoch fails fence without duplicate audit
          const staleRetry = await seeded.vaultRepo.scheduleRevocationRetryOrExhaust({
            credentialId: seeded.credential.id,
            workspaceId: 'ws_tc14',
            heldLeaseToken: 'stale_token_wrong',
            expectedLeaseEpoch: 99,
            expectedVersion: 99,
            nextAttemptAt: null,
            exhausted: true,
            quarantineReasonCode: 'REVOCATION_RETRY_EXHAUSTED',
            providerRevocationSupported: true,
            errorCodeSummary: 'OAUTH_PROVIDER_UNAVAILABLE',
          });
          t.strictEqual(staleRetry.updated, false);

          const reconsBeforeDelete = await seeded.vaultRepo.listRevocationReconciliations('ws_tc14', seeded.credential.id);
          t.strictEqual(reconsBeforeDelete.length, 1);
          t.strictEqual(reconsBeforeDelete[0]?.outcome, 'REVOCATION_PROVIDER_ERROR_QUARANTINED');

          // Permanent audit survives social_accounts deletion
          await seeded.accountRepo.deleteAccount(seeded.account.id, 'ws_tc14');
          const reconsAfterDelete = await seeded.vaultRepo.listRevocationReconciliations('ws_tc14', seeded.credential.id);
          t.strictEqual(reconsAfterDelete.length, 1);
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-15: Operator revocation-retry route re-arms exhausted PENDING_REVOCATION & daemon restart completes revoke',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const seeded = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc15',
            provider: 'YOUTUBE',
            accessToken: 'yt_at_15',
            refreshToken: 'yt_rt_15',
            status: 'PENDING_REVOCATION',
          });
          db.sqlite
            .prepare(
              `UPDATE oauth_credentials
               SET revocation_attempts = 5, revocation_next_attempt_at = NULL,
                   quarantined_at = ?, quarantine_reason = 'REVOCATION_RETRY_EXHAUSTED'
               WHERE id = ?`
            )
            .run(new Date().toISOString(), seeded.credential.id);

          const app = await buildServer({
            config: buildTestConfig(),
            dbInstance: db,
            autoInitSchema: false,
            logger: false,
            socialOptions: { vault },
            authenticator: new ApiKeyAuthenticator({ adminKey: 'op_tc15' }),
          });

          const rearmRes = await app.inject({
            method: 'POST',
            url: `/v1/social/accounts/${seeded.account.id}/revocation-retry`,
            headers: { 'x-api-key': 'op_tc15' },
            payload: { workspaceId: 'ws_tc15' },
          });
          t.strictEqual(rearmRes.statusCode, 202);
          t.strictEqual(rearmRes.json().state, 'PENDING_REVOCATION');

          const revWorkerRestarted = new CredentialRevocationWorker({
            credentialVaultRepo: seeded.vaultRepo,
            vaultProvider: () => vault,
            maxAttempts: 5,
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () => jsonResponse({}, 200),
              }),
          });
          const tick = await revWorkerRestarted.tick();
          t.strictEqual(tick[0]?.outcome, 'REVOKED');
          t.strictEqual((await seeded.vaultRepo.getById(seeded.credential.id, 'ws_tc15'))?.status, 'REVOKED');
          await app.close();
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-16: Multi-tenant workspace isolation (404) & secret scrubbing in 503 error bodies/logs/DB/audit',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const secretAccess = 'SUPER_SECRET_ACCESS_TOKEN_LEAK_GUARD_999';
          const secretRefresh = 'SUPER_SECRET_REFRESH_TOKEN_LEAK_GUARD_888';
          const seededA = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tenant_a',
            provider: 'YOUTUBE',
            accessToken: secretAccess,
            refreshToken: secretRefresh,
            status: 'PENDING_REVOCATION',
          });

          const app = await buildServer({
            config: buildTestConfig(),
            dbInstance: db,
            autoInitSchema: false,
            logger: false,
            socialOptions: { vault },
            authenticator: new ApiKeyAuthenticator({ adminKey: 'op_tc16' }),
          });

          // Tenant B cannot disconnect, retry, or inspect reconciliations for Tenant A's accountId
          const crossDisconnect = await app.inject({
            method: 'POST',
            url: `/v1/social/accounts/${seededA.account.id}/disconnect`,
            headers: { 'x-api-key': 'op_tc16' },
            payload: { workspaceId: 'ws_tenant_b' },
          });
          t.strictEqual(crossDisconnect.statusCode, 404);

          const crossRetry = await app.inject({
            method: 'POST',
            url: `/v1/social/accounts/${seededA.account.id}/revocation-retry`,
            headers: { 'x-api-key': 'op_tc16' },
            payload: { workspaceId: 'ws_tenant_b' },
          });
          t.strictEqual(crossRetry.statusCode, 404);

          const crossRecons = await app.inject({
            method: 'GET',
            url: `/v1/social/accounts/${seededA.account.id}/reconciliations?workspaceId=ws_tenant_b`,
            headers: { 'x-api-key': 'op_tc16' },
          });
          t.strictEqual(crossRecons.statusCode, 404);

          // Inject upstream 503 echoing secret inside error body and inspect captured logs + audit
          const loggedLines: string[] = [];
          const revWorker = new CredentialRevocationWorker({
            credentialVaultRepo: seededA.vaultRepo,
            vaultProvider: () => vault,
            maxAttempts: 1,
            logger: {
              warn: (obj, msg) => loggedLines.push(JSON.stringify({ obj, msg })),
              error: (obj, msg) => loggedLines.push(JSON.stringify({ obj, msg })),
            },
            platformClientResolver: () =>
              new YouTubeOAuthClient({
                clientId: 'cid',
                clientSecret: 'sec',
                fetchImpl: async () =>
                  jsonResponse({ error: `echo=${secretRefresh}&access_token=${secretAccess}` }, 503),
              }),
          });
          await revWorker.tick();

          const allLogs = loggedLines.join('\n');
          t.strictEqual(allLogs.includes(secretAccess), false);
          t.strictEqual(allLogs.includes(secretRefresh), false);

          const recons = await seededA.vaultRepo.listRevocationReconciliations('ws_tenant_a', seededA.credential.id);
          const reconsJson = JSON.stringify(recons);
          t.strictEqual(reconsJson.includes(secretAccess), false);
          t.strictEqual(reconsJson.includes(secretRefresh), false);

          const accountsRes = await app.inject({
            method: 'GET',
            url: '/v1/social/accounts?workspaceId=ws_tenant_a',
            headers: { 'x-api-key': 'op_tc16' },
          });
          const accountsText = accountsRes.body;
          t.strictEqual(accountsText.includes(secretAccess), false);
          t.strictEqual(accountsText.includes(secretRefresh), false);
          await app.close();
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-17: Migration fresh DB initialization creates Phase 1 baseline + all 6 Phase 4 columns & index',
      run: async () => {
        const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
        try {
          initializeSchema(db);
          const cols = db.sqlite
            .prepare('PRAGMA table_info(oauth_credentials)')
            .all() as Array<{ name: string }>;
          const colNames = new Set(cols.map((c) => c.name));
          for (const required of [
            'revocation_attempts',
            'revocation_next_attempt_at',
            'revocation_requested_at',
            'revocation_requested_by',
            'quarantined_at',
            'quarantine_reason',
          ]) {
            t.ok(colNames.has(required), `Missing Phase 4 column: ${required}`);
          }
          const idxs = db.sqlite
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'oauth_credentials'")
            .all() as Array<{ name: string }>;
          t.ok(
            idxs.some((i) => i.name === 'oauth_credentials_revocation_due_idx'),
            'Missing oauth_credentials_revocation_due_idx'
          );
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-18: Pre-Phase-4 DB upgrade & P4-AUD2-02 legacy mapCredentialRow compatibility + raw INSERT parity',
      run: async () => {
        const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
        try {
          db.sqlite.pragma('foreign_keys = ON');
          // 1) Legacy DB initialized strictly via Phase 1 migrateSocialIntegrations ONLY
          migrateSocialIntegrations(db.sqlite);
          const nowIso = new Date().toISOString();
          db.sqlite
            .prepare(
              `INSERT INTO social_accounts (id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at)
               VALUES ('sa_pre_p4', 'ws_pre_p4', 'YOUTUBE', 'UC_pre_p4', 'Legacy Account', 'ACTIVE', ?, ?)`
            )
            .run(nowIso, nowIso);
          db.sqlite
            .prepare(
              `INSERT INTO oauth_credentials (
                 id, social_account_id, workspace_id, key_version,
                 encrypted_access_token, access_token_iv, access_token_tag,
                 encrypted_refresh_token, refresh_token_iv, refresh_token_tag,
                 token_expires_at, status, version, lease_token, lease_epoch, lease_expires_at,
                 created_at, updated_at, revoked_at
               ) VALUES (?, ?, ?, 1, 'encA', 'ivA', 'tagA', 'encR', 'ivR', 'tagR', ?, 'ACTIVE', 1, NULL, 0, NULL, ?, ?, NULL)`
            )
            .run('crd_pre_p4', 'sa_pre_p4', 'ws_pre_p4', nowIso, nowIso, nowIso);

          // 2) Verify P4-AUD2-02: legacy VaultRepo read BEFORE Phase 4 migration decodes cleanly
          const vaultRepo = new SqliteCredentialVaultRepository(db);
          const preUpgradeCred = await vaultRepo.getById('crd_pre_p4', 'ws_pre_p4');
          t.ok(preUpgradeCred);
          t.strictEqual(preUpgradeCred.id, 'crd_pre_p4');
          t.strictEqual(preUpgradeCred.revocationAttempts, undefined);
          t.strictEqual(preUpgradeCred.quarantineReason, undefined);

          // 3) Run Phase 4 upgrade migration -> backfills existing rows cleanly & preserves FKs
          migrateSocialIntegrationsPhase4(db.sqlite);
          const postUpgradeCred = await vaultRepo.getById('crd_pre_p4', 'ws_pre_p4');
          t.ok(postUpgradeCred);
          t.strictEqual(postUpgradeCred.revocationAttempts, 0);
          t.strictEqual(postUpgradeCred.revocationNextAttemptAt, null);

          // 4) Raw INSERT omitting Phase 4 columns (matching social.ts callback) still works post-upgrade
          db.sqlite
            .prepare(
              `INSERT INTO social_accounts (id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at)
               VALUES ('sa_raw_p4', 'ws_pre_p4', 'LINKEDIN', 'li_raw_p4', 'Raw Post Upgrade Account', 'ACTIVE', ?, ?)`
            )
            .run(nowIso, nowIso);
          db.sqlite
            .prepare(
              `INSERT INTO oauth_credentials (
                 id, social_account_id, workspace_id, key_version,
                 encrypted_access_token, access_token_iv, access_token_tag,
                 encrypted_refresh_token, refresh_token_iv, refresh_token_tag,
                 token_expires_at, status, version, lease_token, lease_epoch, lease_expires_at,
                 created_at, updated_at, revoked_at
               ) VALUES ('crd_raw_p4', 'sa_raw_p4', 'ws_pre_p4', 1, 'encA2', 'ivA2', 'tagA2', NULL, NULL, NULL, ?, 'ACTIVE', 1, NULL, 0, NULL, ?, ?, NULL)`
            )
            .run(nowIso, nowIso, nowIso);
          t.strictEqual((await vaultRepo.getById('crd_raw_p4', 'ws_pre_p4'))?.revocationAttempts, 0);
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-19: Repeated Phase 4 migration idempotency, autoInitSchema=false direct path & TX.immediate atomic rollback',
      run: async () => {
        const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
        try {
          migrateSocialIntegrations(db.sqlite);
          migrateSocialIntegrationsPhase4(db.sqlite);
          migrateSocialIntegrationsPhase4(db.sqlite);
          migrateSocialIntegrationsPhase4(db.sqlite);

          const cols = db.sqlite
            .prepare('PRAGMA table_info(oauth_credentials)')
            .all() as Array<{ name: string }>;
          t.strictEqual(cols.filter((c) => c.name === 'revocation_attempts').length, 1);

          // Rollback test: inject a failing table colliding with index creation inside TX
          const rbDb = createDatabaseClient({ dbPath: ':memory:', wal: false });
          try {
            migrateSocialIntegrations(rbDb.sqlite);
            rbDb.sqlite.exec('CREATE TABLE oauth_credentials_revocation_due_idx (id INTEGER);');
            let threw = false;
            try {
              migrateSocialIntegrationsPhase4(rbDb.sqlite);
            } catch {
              threw = true;
            }
            t.strictEqual(threw, true);
            const rbCols = rbDb.sqlite
              .prepare('PRAGMA table_info(oauth_credentials)')
              .all() as Array<{ name: string }>;
            t.strictEqual(
              rbCols.some((c) => c.name === 'revocation_attempts'),
              false,
              'Rolled-back TX must not leave partial Phase 4 columns behind'
            );
          } finally {
            rbDb.close();
          }
        } finally {
          db.close();
        }
      },
    },
    {
      name: 'TC-20: Cooperative shutdown drain, un-aborted fetch DRAIN_TIMED_OUT lease retention, & effectiveIsProduction lazy vault guard',
      run: async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-tc20-'));
        const origVaultKey = process.env['INFLOURA_CREDENTIAL_VAULT_KEY'];
        const origEncKey = process.env['INFLOURA_ENCRYPTION_KEY'];
        const origNodeEnv = process.env['NODE_ENV'];
        delete process.env['INFLOURA_CREDENTIAL_VAULT_KEY'];
        delete process.env['INFLOURA_ENCRYPTION_KEY'];

        try {
          // 1) Boot UnifiedLauncher without vault keys when idle (Suites 36/68A/69 parity)
          const dbPath1 = path.join(tmpDir, 'idle.db');
          const launcherIdle = await createUnifiedLauncher({
            apiConfig: buildTestConfig({ INFLOURA_DB_PATH: dbPath1 }),
            managedMediaDir: path.join(tmpDir, 'media1'),
          });
          await launcherIdle.start();
          await launcherIdle.stop();
          t.strictEqual(launcherIdle.status, 'STOPPED');

          // 2) Signal-ignoring fetch triggers WorkerDrainTimeoutError -> DRAIN_TIMED_OUT, lease retained, DB kept open
          const dbPath2 = path.join(tmpDir, 'hang.db');
          const launcherHang = await createUnifiedLauncher({
            apiConfig: buildTestConfig({ INFLOURA_DB_PATH: dbPath2 }),
            workerConfig: {
              WORKER_SHUTDOWN_TIMEOUT_MS: 120,
              SOCIAL_LIFECYCLE_POLL_INTERVAL_MS: 60_000,
              SOCIAL_REFRESH_WINDOW_MS: 900_000,
            },
            managedMediaDir: path.join(tmpDir, 'media2'),
            socialLifecycleOptions: {
              vault: new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' }),
              platformClientResolver: () =>
                new MockOAuthClient({
                  provider: 'YOUTUBE',
                  hooks: {
                    refreshAccessToken: async () =>
                      new Promise(() => {
                        /* deliberately ignore AbortSignal to test bounded timeout */
                      }),
                  },
                }),
            },
          });
          await seedSocialAccountWithCredential({
            db: launcherHang.dbInstance,
            vault: new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' }),
            workspaceId: 'ws_tc20_hang',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });
          await launcherHang.start();
          const activeTick = launcherHang.socialRefreshWorker.tick();
          await new Promise((r) => setTimeout(r, 25));

          let drainErr: unknown = null;
          try {
            await launcherHang.stop();
          } catch (e) {
            drainErr = e;
          }
          t.ok(drainErr instanceof Error);
          t.strictEqual(launcherHang.status, 'DRAIN_TIMED_OUT');
          t.strictEqual(launcherHang.dbInstance.sqlite.open, true);
          const leaseRow = launcherHang.dbInstance.sqlite
            .prepare("SELECT owner_instance_id FROM worker_process_leases WHERE role = 'EXECUTION_WORKER'")
            .get() as { owner_instance_id: string } | undefined;
          t.strictEqual(leaseRow?.owner_instance_id, launcherHang.processLeaseManager.instanceId);
          void activeTick;
          launcherHang.dbInstance.close();

          // 3) StandaloneWorker effectiveIsProduction fails closed on due credential without vault key, then stops cleanly
          const dbPath3 = path.join(tmpDir, 'coop.db');
          const prodErrorLogs: string[] = [];
          const sw = await createStandaloneWorker({
            config: {
              INFLOURA_DB_PATH: dbPath3,
              NODE_ENV: 'production',
              INSTAGRAM_EXECUTION_MODE: 'MOCK',
              INSTAGRAM_EXECUTION_ENABLED: false,
              WORKER_SHUTDOWN_TIMEOUT_MS: 2000,
            },
            logger: {
              error: (obj, msg) => prodErrorLogs.push(JSON.stringify({ obj, msg })),
            },
          });
          const dummyVault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const prodSeeded = await seedSocialAccountWithCredential({
            db: sw.dbInstance,
            vault: dummyVault,
            workspaceId: 'ws_tc20_prod',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });
          const prodOutcomes = await sw.socialRefreshWorker.tick();
          t.strictEqual(prodOutcomes.length, 1);
          t.strictEqual(prodOutcomes[0]?.outcome, 'QUARANTINED_AMBIGUOUS_FAILURE');
          t.ok(
            prodErrorLogs.some((l) => l.includes('Primary vault key is required in production mode')),
            'Production mode without vault key must fail closed and log diagnostic'
          );
          t.strictEqual(
            (await prodSeeded.vaultRepo.getById(prodSeeded.credential.id, 'ws_tc20_prod'))?.status,
            'REFRESH_DESYNC_QUARANTINE'
          );
          await sw.start();
          await sw.stop();
          t.strictEqual(sw.status, 'STOPPED');

          // 4) Cooperative AbortSignal drain succeeds cleanly within timeout when fetch honors AbortSignal
          const dbPath4 = path.join(tmpDir, 'abort_coop.db');
          const launcherCoop = await createUnifiedLauncher({
            apiConfig: buildTestConfig({ INFLOURA_DB_PATH: dbPath4 }),
            workerConfig: {
              WORKER_SHUTDOWN_TIMEOUT_MS: 1000,
              SOCIAL_LIFECYCLE_POLL_INTERVAL_MS: 60_000,
              SOCIAL_REFRESH_WINDOW_MS: 900_000,
            },
            managedMediaDir: path.join(tmpDir, 'media4'),
            socialLifecycleOptions: {
              vault: dummyVault,
              platformClientResolver: () =>
                new YouTubeOAuthClient({
                  clientId: 'cid',
                  clientSecret: 'sec',
                  fetchImpl: (_url, init) =>
                    new Promise((_resolve, reject) => {
                      init?.signal?.addEventListener('abort', () => {
                        const abortErr = new Error('aborted');
                        abortErr.name = 'AbortError';
                        reject(abortErr);
                      });
                    }),
                }),
            },
          });
          await seedSocialAccountWithCredential({
            db: launcherCoop.dbInstance,
            vault: dummyVault,
            workspaceId: 'ws_tc20_coop',
            provider: 'YOUTUBE',
            expiresInMs: 60_000,
          });
          await launcherCoop.start();
          const inFlightCoopTick = launcherCoop.socialRefreshWorker.tick();
          await new Promise((r) => setTimeout(r, 20));
          await launcherCoop.stop();
          await inFlightCoopTick;
          t.strictEqual(launcherCoop.status, 'STOPPED');
          t.strictEqual(launcherCoop.dbInstance.sqlite.open, false);
        } finally {
          if (origVaultKey !== undefined) process.env['INFLOURA_CREDENTIAL_VAULT_KEY'] = origVaultKey;
          if (origEncKey !== undefined) process.env['INFLOURA_ENCRYPTION_KEY'] = origEncKey;
          if (origNodeEnv !== undefined) process.env['NODE_ENV'] = origNodeEnv;
          await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        }
      },
    },
    {
      name: 'TC-21: Strict RBAC scope matrix (READONLY/OPERATOR/custom social-only keys) & ciphertext-free closed-enum DTOs',
      run: async () => {
        const db = createMemoryTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: vaultKeyV1, keyVersion: 1, nodeEnv: 'test' });
          const seeded = await seedSocialAccountWithCredential({
            db,
            vault,
            workspaceId: 'ws_tc21',
            provider: 'YOUTUBE',
            accessToken: 'yt_at_rbac',
            refreshToken: 'yt_rt_rbac',
            status: 'REFRESH_DESYNC_QUARANTINE',
          });
          db.sqlite
            .prepare("UPDATE oauth_credentials SET quarantine_reason = 'REFRESH_AMBIGUOUS_FAILURE' WHERE id = ?")
            .run(seeded.credential.id);

          const apiKeyAuth = new ApiKeyAuthenticator({
            adminKey: 'op_key_21',
            readOnlyKey: 'ro_key_21',
          });
          const customAuth = new CustomScopeAuthenticator({
            only_social_read: {
              subject: 'u_sr',
              scopes: ['social:read'] as ApiScope[],
              authMethod: 'test_custom',
            },
            only_social_write: {
              subject: 'u_sw',
              scopes: ['social:write'] as ApiScope[],
              authMethod: 'test_custom',
            },
          });
          const combinedAuth: IAuthenticator = {
            name: 'combined_tc21_auth',
            authenticate: async (req) => (await apiKeyAuth.authenticate(req)) ?? (await customAuth.authenticate(req)),
          };

          const app = await buildServer({
            config: buildTestConfig(),
            dbInstance: db,
            autoInitSchema: false,
            logger: false,
            socialOptions: { vault },
            authenticator: combinedAuth,
          });

          // READONLY lacks social:read -> 403 on /accounts (preserves 32fcc39 security invariant)
          const roList = await app.inject({
            method: 'GET',
            url: '/v1/social/accounts?workspaceId=ws_tc21',
            headers: { 'x-api-key': 'ro_key_21' },
          });
          t.strictEqual(roList.statusCode, 403);

          // Explicitly scoped social:read key retains /accounts read access & ciphertext-free closed-enum DTOs
          const scopedList = await app.inject({
            method: 'GET',
            url: '/v1/social/accounts?workspaceId=ws_tc21',
            headers: { 'x-api-key': 'only_social_read' },
          });
          t.strictEqual(scopedList.statusCode, 200);
          const dtoText = scopedList.body;
          t.strictEqual(dtoText.includes('encryptedAccessToken'), false);
          t.strictEqual(dtoText.includes('accessTokenIv'), false);
          t.strictEqual(dtoText.includes('accessTokenTag'), false);
          t.strictEqual(scopedList.json().accounts[0].quarantineReasonCode, 'REFRESH_AMBIGUOUS_FAILURE');

          // READONLY gets 403 on /disconnect and /revocation-retry
          t.strictEqual(
            (
              await app.inject({
                method: 'POST',
                url: `/v1/social/accounts/${seeded.account.id}/disconnect`,
                headers: { 'x-api-key': 'ro_key_21' },
                payload: { workspaceId: 'ws_tc21' },
              })
            ).statusCode,
            403
          );
          t.strictEqual(
            (
              await app.inject({
                method: 'POST',
                url: `/v1/social/accounts/${seeded.account.id}/revocation-retry`,
                headers: { 'x-api-key': 'ro_key_21' },
                payload: { workspaceId: 'ws_tc21' },
              })
            ).statusCode,
            403
          );

          // social:read-only lacks worker:read -> 403 on /reconciliations
          t.strictEqual(
            (
              await app.inject({
                method: 'GET',
                url: `/v1/social/accounts/${seeded.account.id}/reconciliations?workspaceId=ws_tc21`,
                headers: { 'x-api-key': 'only_social_read' },
              })
            ).statusCode,
            403
          );

          // social:write-only can /disconnect -> PENDING_REVOCATION, but gets 403 on /revocation-retry
          t.strictEqual(
            (
              await app.inject({
                method: 'POST',
                url: `/v1/social/accounts/${seeded.account.id}/disconnect`,
                headers: { 'x-api-key': 'only_social_write' },
                payload: { workspaceId: 'ws_tc21' },
              })
            ).statusCode,
            202
          );
          t.strictEqual(
            (
              await app.inject({
                method: 'POST',
                url: `/v1/social/accounts/${seeded.account.id}/revocation-retry`,
                headers: { 'x-api-key': 'only_social_write' },
                payload: { workspaceId: 'ws_tc21' },
              })
            ).statusCode,
            403
          );

          // OPERATOR succeeds on /revocation-retry (202) and /reconciliations (200)
          t.strictEqual(
            (
              await app.inject({
                method: 'POST',
                url: `/v1/social/accounts/${seeded.account.id}/revocation-retry`,
                headers: { 'x-api-key': 'op_key_21' },
                payload: { workspaceId: 'ws_tc21' },
              })
            ).statusCode,
            202
          );
          t.strictEqual(
            (
              await app.inject({
                method: 'GET',
                url: `/v1/social/accounts/${seeded.account.id}/reconciliations?workspaceId=ws_tc21`,
                headers: { 'x-api-key': 'op_key_21' },
              })
            ).statusCode,
            200
          );

          await app.close();
        } finally {
          db.close();
        }
      },
    },
  ];

  for (const tc of testCases) {
    try {
      await tc.run();
      passed += 1;
      details.push(`PASS: ${tc.name}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.stack || err.message : String(err);
      details.push(`FAIL: ${tc.name} -> ${msg}`);
    }
  }

  return {
    success: passed === testCases.length,
    passed,
    total: testCases.length,
    testsPassed: passed,
    totalTests: testCases.length,
    assertionsPassed: t.getCount(),
    details,
  };
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  runStep60CredentialLifecycleTests()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (!result.success) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
