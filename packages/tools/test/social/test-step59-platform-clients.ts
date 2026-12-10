/**
 * INFLOURA — Suite 82: Step 5D Phase 3 OAuth Platform Clients & Social Credential Resolver Tests
 * 100% offline deterministic suite covering YouTube, LinkedIn, Mock clients, fail-closed factory,
 * SocialCredentialResolver, Fastify DI routes, and static boundary verification.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDatabaseClient,
  initializeSchema,
  migrateSocialIntegrations,
  SqliteCredentialVaultRepository,
  SqliteSocialAccountRepository,
  type ISocialAccountRepository,
  type ICredentialVaultRepository,
} from '@infloura/database';
import type { OAuthCredentialRecord, SocialAccount } from '@infloura/schemas';
import {
  Aes256GcmVault,
  AuthorizedSessionClosedError,
  buildCanonicalAad,
  createOAuthPlatformClient,
  CredentialTamperedError,
  CrossOriginCredentialLeakError,
  DisallowedAuthorizationOverrideError,
  DisallowedHeaderError,
  DisallowedHttpMethodError,
  LinkedInOAuthClient,
  LiveOAuthPlatformClient,
  loadOAuthProviderConfig,
  MockOAuthClient,
  normalizeOAuthErrorForRoute,
  OAuthClientConfigurationError,
  OAuthClientValidationError,
  OAuthIdentityValidationError,
  OAuthMockForbiddenInProductionError,
  OAuthProviderAuthError,
  OAuthProviderRateLimitError,
  OAuthProviderTimeoutError,
  OAuthProviderUnavailableError,
  OAuthRedirectProhibitedError,
  OAuthResponseValidationError,
  OAuthStateService,
  OAuthTokenGrantInvalidError,
  SocialAccountInactiveError,
  SocialAccountNotFoundError,
  SocialAccountProviderMismatchError,
  SocialAccountWorkspaceMismatchError,
  SocialCredentialConfigurationError,
  SocialCredentialError,
  SocialCredentialExpiredError,
  SocialCredentialInactiveError,
  SocialCredentialInFlightLeakError,
  SocialCredentialResolver,
  SocialCredentialTimeoutError,
  YouTubeChannelNotFoundError,
  YouTubeOAuthClient,
} from '../../src/index.js';
import { INTERNAL_TEST_SEAM_TOKEN } from '../../src/web-research/deep-research/safe-fetcher.js';
import { buildServer } from '../../../../apps/api/src/server.js';
import { loadConfig } from '../../../../apps/api/src/config/index.js';
import { ApiKeyAuthenticator } from '../../../../apps/api/src/security/index.js';

export interface Step59TestResult {
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
  assertionsPassed: number;
  details: string[];
}

function createAssertionTracker() {
  let assertions = 0;
  return {
    ok(condition: unknown, message?: string) {
      assertions += 1;
      assert.ok(condition, message);
    },
    strictEqual<T>(actual: T, expected: T, message?: string) {
      assertions += 1;
      assert.strictEqual(actual, expected, message);
    },
    notStrictEqual<T>(actual: T, expected: T, message?: string) {
      assertions += 1;
      assert.notStrictEqual(actual, expected, message);
    },
    deepStrictEqual<T>(actual: T, expected: T, message?: string) {
      assertions += 1;
      assert.deepStrictEqual(actual, expected, message);
    },
    match(value: string, regex: RegExp, message?: string) {
      assertions += 1;
      assert.match(value, regex, message);
    },
    doesNotMatch(value: string, regex: RegExp, message?: string) {
      assertions += 1;
      assert.doesNotMatch(value, regex, message);
    },
    throws(block: () => unknown, error?: any, message?: string) {
      assertions += 1;
      assert.throws(block, error, message);
    },
    async rejects(block: (() => Promise<unknown>) | Promise<unknown>, error?: any, message?: string) {
      assertions += 1;
      await assert.rejects(block, error, message);
    },
    getCount(): number {
      return assertions;
    },
  };
}

type AssertionTracker = ReturnType<typeof createAssertionTracker>;

function jsonResponse(body: unknown, status: number = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...(extraHeaders ?? {}),
    },
  });
}

function createTestDb() {
  const db = createDatabaseClient({ dbPath: ':memory:' });
  initializeSchema(db);
  migrateSocialIntegrations(db.sqlite);
  return db;
}

async function seedSocialAccountAndCredential(params: {
  accountRepo: SqliteSocialAccountRepository;
  credentialRepo: SqliteCredentialVaultRepository;
  vault: Aes256GcmVault;
  workspaceId: string;
  provider: 'YOUTUBE' | 'LINKEDIN';
  providerAccountId: string;
  displayName: string;
  accessToken: string;
  refreshToken?: string | undefined;
  expiresOffsetMs?: number;
  accountStatus?: 'ACTIVE' | 'DISCONNECTED' | 'SUSPENDED';
  credentialStatus?:
    | 'ACTIVE'
    | 'REFRESHING'
    | 'PENDING_REVOCATION'
    | 'REVOKED'
    | 'EXPIRED'
    | 'REFRESH_DESYNC_QUARANTINE';
}) {
  const account = await params.accountRepo.createAccount({
    workspaceId: params.workspaceId,
    provider: params.provider,
    providerAccountId: params.providerAccountId,
    displayName: params.displayName,
    status: params.accountStatus ?? 'ACTIVE',
  });

  const credId = `crd_${crypto.randomUUID()}`;
  const keyVersion = params.vault.primaryKeyVersion;
  const aad = buildCanonicalAad({
    id: credId,
    provider: params.provider,
    workspaceId: params.workspaceId,
    keyVersion,
  });

  const encAccess = params.vault.encrypt(params.accessToken, aad);
  const encRefresh = params.refreshToken
    ? params.vault.encrypt(params.refreshToken, aad)
    : undefined;

  const expiresAt = new Date(Date.now() + (params.expiresOffsetMs ?? 3600_000)).toISOString();
  const credential = await params.credentialRepo.insertCredential({
    id: credId,
    socialAccountId: account.id,
    workspaceId: params.workspaceId,
    keyVersion,
    encryptedAccessToken: encAccess.ciphertext,
    accessTokenIv: encAccess.iv,
    accessTokenTag: encAccess.tag,
    encryptedRefreshToken: encRefresh?.ciphertext ?? null,
    refreshTokenIv: encRefresh?.iv ?? null,
    refreshTokenTag: encRefresh?.tag ?? null,
    tokenExpiresAt: expiresAt,
    status: params.credentialStatus ?? 'ACTIVE',
  });

  return { account, credential };
}

function buildTestProductionServerEnv() {
  return loadConfig({
    NODE_ENV: 'production',
    INFLOURA_DB_PATH: ':memory:',
    INFLOURA_MEDIA_TICKET_SECRET: 'step59-media-ticket-secret-32chars-minimum!',
    INFLOURA_CORS_ALLOWED_ORIGINS: 'https://app.infloura.test',
    LOG_LEVEL: 'silent',
  });
}

async function withTemporaryEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, process.env[k]);
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [k, prev] of previous.entries()) {
      if (prev === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = prev;
      }
    }
  }
}

export async function runStep59PlatformClientTests(): Promise<Step59TestResult> {
  const t = createAssertionTracker();
  const details: string[] = [];

  const testCases: Array<{ name: string; run: () => Promise<void> }> = [
    {
      name: '1. YouTubeOAuthClient.buildAuthorizationUrl & fail-closed constructor',
      run: async () => {
        t.throws(
          () => new YouTubeOAuthClient({ clientId: '   ', clientSecret: 'sec' }),
          OAuthClientConfigurationError
        );
        t.throws(
          () => new YouTubeOAuthClient({ clientId: 'id', clientSecret: '' }),
          OAuthClientConfigurationError
        );

        const yt = new YouTubeOAuthClient({
          clientId: 'yt_client_id',
          clientSecret: 'yt_client_secret',
        });
        t.strictEqual(yt.provider, 'YOUTUBE');
        t.strictEqual(yt.isMock, false);

        const authUrl = new URL(
          yt.buildAuthorizationUrl({
            redirectUri: 'http://localhost:3000/callback',
            state: 'state_123',
            codeChallenge: 'challenge_abc',
            codeChallengeMethod: 'S256',
          })
        );
        t.strictEqual(authUrl.origin, 'https://accounts.google.com');
        t.strictEqual(authUrl.pathname, '/o/oauth2/v2/auth');
        t.strictEqual(authUrl.searchParams.get('client_id'), 'yt_client_id');
        t.strictEqual(authUrl.searchParams.get('code_challenge'), 'challenge_abc');
        t.strictEqual(authUrl.searchParams.get('code_challenge_method'), 'S256');
        t.strictEqual(authUrl.searchParams.get('access_type'), 'offline');
        t.strictEqual(authUrl.searchParams.get('prompt'), 'consent');

        t.throws(
          () =>
            yt.buildAuthorizationUrl({
              redirectUri: 'http://localhost:3000/callback',
              state: 'state_123',
              codeChallenge: '   ',
            }),
          OAuthClientValidationError
        );
        t.throws(
          () =>
            yt.buildAuthorizationUrl({
              redirectUri: 'ftp://evil.example/cb',
              state: 'state_123',
              codeChallenge: 'challenge_abc',
            }),
          OAuthClientValidationError
        );
      },
    },
    {
      name: '2. YouTubeOAuthClient.exchangeAuthorizationCode & refreshAccessToken + pre-dispatch trim guards',
      run: async () => {
        const calls: Array<{ url: string; body: string; redirect?: RequestRedirect }> = [];
        const yt = new YouTubeOAuthClient({
          clientId: 'yt_id',
          clientSecret: 'yt_secret',
          fetchImpl: async (input, init) => {
            calls.push({
              url: String(input),
              body: String(init?.body ?? ''),
              redirect: init?.redirect,
            });
            return jsonResponse({
              access_token: 'yt_acc_1',
              refresh_token: 'yt_ref_1',
              expires_in: 1800,
              token_type: 'Bearer',
            });
          },
        });

        await t.rejects(
          yt.exchangeAuthorizationCode({
            code: 'code_1',
            redirectUri: 'http://localhost:3000/callback',
            codeVerifier: '   ',
          }),
          OAuthClientValidationError
        );
        t.strictEqual(calls.length, 0);

        const exchanged = await yt.exchangeAuthorizationCode({
          code: '  auth_code_1  ',
          redirectUri: 'http://localhost:3000/callback',
          codeVerifier: '  verifier_xyz  ',
        });
        t.strictEqual(exchanged.accessToken, 'yt_acc_1');
        t.strictEqual(exchanged.refreshToken, 'yt_ref_1');
        t.strictEqual(calls[0]!.url, 'https://oauth2.googleapis.com/token');
        t.strictEqual(calls[0]!.redirect, 'error');
        const bodyParams = new URLSearchParams(calls[0]!.body);
        t.strictEqual(bodyParams.get('code_verifier'), 'verifier_xyz');
        t.strictEqual(bodyParams.get('code'), 'auth_code_1');

        const refreshed = await yt.refreshAccessToken('yt_ref_1');
        t.strictEqual(refreshed.accessToken, 'yt_acc_1');
        const refreshParams = new URLSearchParams(calls[1]!.body);
        t.strictEqual(refreshParams.get('grant_type'), 'refresh_token');
        t.strictEqual(refreshParams.get('refresh_token'), 'yt_ref_1');
      },
    },
    {
      name: '3. YouTubeOAuthClient.resolveIdentity (UC validation, 0-channel 422, multi-channel count)',
      run: async () => {
        let mode: 'single' | 'multi' | 'empty' | 'bad_id' = 'single';
        const yt = new YouTubeOAuthClient({
          clientId: 'yt_id',
          clientSecret: 'yt_secret',
          fetchImpl: async () => {
            if (mode === 'single') {
              return jsonResponse({ items: [{ id: 'UC_primary_01', snippet: { title: 'Infloura Studio' } }] });
            }
            if (mode === 'multi') {
              return jsonResponse({
                items: [
                  { id: 'UC_first_01', snippet: { title: 'Main Channel' } },
                  { id: 'UC_second_02', snippet: { title: 'Alt Channel' } },
                ],
              });
            }
            if (mode === 'empty') {
              return jsonResponse({ items: [] });
            }
            return jsonResponse({ items: [{ id: 'NOT_UC_123', snippet: { title: 'Bad' } }] });
          },
        });

        const single = await yt.resolveIdentity('tok_1');
        t.strictEqual(single.providerAccountId, 'UC_primary_01');
        t.strictEqual(single.displayName, 'Infloura Studio');
        t.strictEqual(single.channelCount, 1);

        mode = 'multi';
        const multi = await yt.resolveIdentity('tok_1');
        t.strictEqual(multi.providerAccountId, 'UC_first_01');
        t.strictEqual(multi.channelCount, 2);

        mode = 'empty';
        await t.rejects(yt.resolveIdentity('tok_1'), (err: unknown) => {
          t.ok(err instanceof YouTubeChannelNotFoundError);
          t.strictEqual((err as YouTubeChannelNotFoundError).statusCode, 422);
          t.strictEqual((err as YouTubeChannelNotFoundError).code, 'YOUTUBE_CHANNEL_NOT_FOUND');
          return true;
        });

        mode = 'bad_id';
        await t.rejects(yt.resolveIdentity('tok_1'), OAuthIdentityValidationError);
      },
    },
    {
      name: '4. YouTubeOAuthClient.revokeToken (200 revoked, 400 invalid_token idempotent, whitespace guard)',
      run: async () => {
        let callCount = 0;
        let nextMode: 'ok' | 'invalid_token' | 'other_400' = 'ok';
        const yt = new YouTubeOAuthClient({
          clientId: 'yt_id',
          clientSecret: 'yt_secret',
          fetchImpl: async () => {
            callCount += 1;
            if (nextMode === 'ok') return jsonResponse('', 200);
            if (nextMode === 'invalid_token') return jsonResponse({ error: 'invalid_token' }, 400);
            return jsonResponse({ error: 'unsupported_token_type' }, 400);
          },
        });

        await t.rejects(yt.revokeToken('   '), OAuthClientValidationError);
        t.strictEqual(callCount, 0);

        const okRes = await yt.revokeToken('tok_live');
        t.strictEqual(okRes.status, 'REVOKED_AT_PROVIDER');
        t.strictEqual(okRes.providerRevoked, true);
        t.strictEqual(okRes.tokenRemainsActiveUntilExpiry, false);

        nextMode = 'invalid_token';
        const idempRes = await yt.revokeToken('tok_already_gone');
        t.strictEqual(idempRes.status, 'ALREADY_INVALID_OR_REVOKED');
        t.strictEqual(idempRes.supportedAtProvider, true);
        t.strictEqual(idempRes.providerRevoked, false);

        nextMode = 'other_400';
        await t.rejects(yt.revokeToken('tok_bad'), OAuthProviderAuthError);
      },
    },
    {
      name: '5. LinkedInOAuthClient (auth URL, exchange omits code_verifier, OIDC userinfo, refresh)',
      run: async () => {
        const requests: Array<{ url: string; body: string }> = [];
        let userInfoBody: unknown = { sub: 'li_member_42', given_name: 'Ada', family_name: 'Lovelace' };
        const li = new LinkedInOAuthClient({
          clientId: 'li_id',
          clientSecret: 'li_secret',
          fetchImpl: async (input, init) => {
            const url = String(input);
            requests.push({ url, body: String(init?.body ?? '') });
            if (url.includes('/accessToken')) {
              return jsonResponse({
                access_token: 'li_acc_1',
                refresh_token: 'li_ref_1',
                expires_in: 5184000,
              });
            }
            return jsonResponse(userInfoBody);
          },
        });

        const url = new URL(
          li.buildAuthorizationUrl({
            redirectUri: 'http://localhost:3000/callback',
            state: 'st_li',
            codeChallenge: 'ignored_pkce',
            codeChallengeMethod: 'S256',
          })
        );
        t.strictEqual(url.origin, 'https://www.linkedin.com');
        t.strictEqual(url.searchParams.has('code_challenge'), false);

        const tokenRes = await li.exchangeAuthorizationCode({
          code: 'li_code',
          redirectUri: 'http://localhost:3000/callback',
          codeVerifier: 'should_not_be_sent',
        });
        t.strictEqual(tokenRes.accessToken, 'li_acc_1');
        const form = new URLSearchParams(requests[0]!.body);
        t.strictEqual(form.has('code_verifier'), false);

        const identity = await li.resolveIdentity('li_acc_1');
        t.strictEqual(identity.providerAccountId, 'li_member_42');
        t.strictEqual(identity.displayName, 'Ada Lovelace');

        userInfoBody = { name: 'Missing Sub' };
        await t.rejects(li.resolveIdentity('li_acc_1'), OAuthIdentityValidationError);
      },
    },
    {
      name: '6. LinkedInOAuthClient.revokeToken (0 HTTP calls + PROVIDER_REVOCATION_UNSUPPORTED contract)',
      run: async () => {
        let networkCalls = 0;
        const li = new LinkedInOAuthClient({
          clientId: 'li_id',
          clientSecret: 'li_secret',
          fetchImpl: async () => {
            networkCalls += 1;
            return jsonResponse({});
          },
        });

        await t.rejects(li.revokeToken(''), OAuthClientValidationError);
        const res = await li.revokeToken('li_token_1');
        t.strictEqual(networkCalls, 0);
        t.strictEqual(res.supportedAtProvider, false);
        t.strictEqual(res.providerRevoked, false);
        t.strictEqual(res.status, 'PROVIDER_REVOCATION_UNSUPPORTED');
        t.strictEqual(res.tokenRemainsActiveUntilExpiry, true);
      },
    },
    {
      name: '7. HTTP taxonomy mapping (invalid_grant, 429 Retry-After, 503, timeout, strict JSON, scrubbed error w/o raw cause)',
      run: async () => {
        let handler: (init?: RequestInit) => Promise<Response> = async () => jsonResponse({});
        const yt = new YouTubeOAuthClient({
          clientId: 'yt_id',
          clientSecret: 'super_secret_yt_999',
          timeoutMs: 30,
          fetchImpl: async (_input, init) => handler(init),
        });

        handler = async () =>
          jsonResponse({ error: 'invalid_grant', error_description: 'Token expired' }, 400);
        await t.rejects(yt.refreshAccessToken('ref_secret_123'), (err: unknown) => {
          t.ok(err instanceof OAuthTokenGrantInvalidError);
          t.strictEqual((err as OAuthTokenGrantInvalidError).requiresReauth, true);
          t.strictEqual((err as OAuthTokenGrantInvalidError).isRetryable, false);
          return true;
        });

        handler = async () => jsonResponse({ error: 'rate_limited' }, 429, { 'Retry-After': '45' });
        await t.rejects(yt.refreshAccessToken('ref_1'), (err: unknown) => {
          t.ok(err instanceof OAuthProviderRateLimitError);
          t.strictEqual((err as OAuthProviderRateLimitError).retryAfterSeconds, 45);
          t.strictEqual((err as OAuthProviderRateLimitError).isRetryable, true);
          return true;
        });

        handler = async () => jsonResponse('upstream down', 503);
        await t.rejects(yt.refreshAccessToken('ref_1'), OAuthProviderUnavailableError);

        // Strict numeric schema check (string/boolean/non-positive expires_in rejected)
        handler = async () => jsonResponse({ access_token: 'ok', expires_in: '3600' }, 200);
        await t.rejects(yt.refreshAccessToken('ref_1'), OAuthResponseValidationError);

        // Transport error containing secrets must scrub secrets and omit .cause (NBC-03)
        handler = async () => {
          throw new Error('connect ETIMEDOUT secret=super_secret_yt_999 refresh_token=raw_ref_token_888');
        };
        await t.rejects(yt.refreshAccessToken('raw_ref_token_888'), (err: unknown) => {
          t.ok(err instanceof OAuthProviderUnavailableError);
          const msg = (err as Error).message;
          t.strictEqual(msg.includes('super_secret_yt_999'), false);
          t.strictEqual(msg.includes('raw_ref_token_888'), false);
          t.strictEqual((err as Error & { cause?: unknown }).cause, undefined);
          return true;
        });

        // Timeout handling
        handler = (init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        await t.rejects(yt.refreshAccessToken('ref_timeout'), OAuthProviderTimeoutError);
      },
    },
    {
      name: '8. MockOAuthClient deterministic defaults, pre-dispatch trimmed parity & hooks',
      run: async () => {
        const ytMock = new MockOAuthClient({ provider: 'YOUTUBE' });
        t.strictEqual(ytMock.isMock, true);
        await t.rejects(
          ytMock.exchangeAuthorizationCode({
            code: 'c',
            redirectUri: 'http://localhost:3000/callback',
            codeVerifier: '  ',
          }),
          OAuthClientValidationError
        );
        const tok = await ytMock.exchangeAuthorizationCode({
          code: 'c1',
          redirectUri: 'http://localhost:3000/callback',
          codeVerifier: 'ver_1',
        });
        t.match(tok.accessToken, /^mock_youtube_access_/);
        const id = await ytMock.resolveIdentity(tok.accessToken);
        t.match(id.providerAccountId, /^UC/);

        const liMock = new MockOAuthClient({ provider: 'LINKEDIN' });
        const liRevoke = await liMock.revokeToken('tok');
        t.strictEqual(liRevoke.status, 'PROVIDER_REVOCATION_UNSUPPORTED');
      },
    },
    {
      name: '9. ProviderFactory Zod strict config & production fail-closed guarantees',
      run: async () => {
        t.throws(
          () => loadOAuthProviderConfig({ INFLOURA_ALLOW_MOCK_OAUTH_IN_PROD: 'yes' }),
          OAuthClientConfigurationError
        );
        t.throws(
          () => loadOAuthProviderConfig({ INFLOURA_OAUTH_PROVIDER: 'invalid_mode' }),
          OAuthClientConfigurationError
        );

        // Production forbids mock without break-glass opt-in
        t.throws(
          () =>
            createOAuthPlatformClient('YOUTUBE', {
              env: { NODE_ENV: 'production', INFLOURA_OAUTH_PROVIDER: 'mock' },
            }),
          OAuthMockForbiddenInProductionError
        );

        // Production auto/live fails closed when secrets missing (never falls back to mock)
        t.throws(
          () =>
            createOAuthPlatformClient('YOUTUBE', {
              env: { NODE_ENV: 'production', GOOGLE_CLIENT_ID: 'only_id' },
            }),
          OAuthClientConfigurationError
        );

        // Production live succeeds with LiveOAuthPlatformClient when both credentials exist
        const prodLive = createOAuthPlatformClient('LINKEDIN', {
          env: {
            NODE_ENV: 'production',
            LINKEDIN_CLIENT_ID: 'li_prod_id',
            LINKEDIN_CLIENT_SECRET: 'li_prod_secret',
          },
        });
        t.ok(prodLive instanceof LiveOAuthPlatformClient);
        t.strictEqual(prodLive.isMock, false);

        // Break-glass explicit opt-in allows mock in production
        const prodBreakGlass = createOAuthPlatformClient('YOUTUBE', {
          env: {
            NODE_ENV: 'production',
            INFLOURA_OAUTH_PROVIDER: 'mock',
            INFLOURA_ALLOW_MOCK_OAUTH_IN_PROD: 'true',
          },
        });
        t.ok(prodBreakGlass instanceof MockOAuthClient);
        t.strictEqual(prodBreakGlass.isMock, true);
      },
    },
    {
      name: '10. SocialCredentialResolver happy path: AES-GCM decrypt -> origin-pinned authorizedFetch -> zeroed Buffer',
      run: async () => {
        const db = createTestDb();
        try {
          const masterKey = crypto.randomBytes(32);
          const vault = new Aes256GcmVault({ primaryKey: masterKey, keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);

          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_alpha',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_alpha_01',
            displayName: 'Alpha Studio',
            accessToken: 'secret_yt_access_token_xyz',
          });

          const observedTelemetry: Array<{ bufferZeroed: boolean; bufferLength: number; leakedInFlight: number }> = [];
          const observedAuthHeaders: string[] = [];
          const observedUrls: string[] = [];
          let observedRedirect: RequestRedirect | undefined;
          let observedCredentials: RequestCredentials | undefined;
          let observedReferrerPolicy: ReferrerPolicy | undefined;

          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              onSessionDisposed: (telemetry) => observedTelemetry.push(telemetry),
              fetchImpl: async (input, init) => {
                observedUrls.push(String(input));
                const headers = new Headers(init?.headers);
                observedAuthHeaders.push(headers.get('authorization') ?? '');
                observedRedirect = init?.redirect;
                observedCredentials = init?.credentials;
                observedReferrerPolicy = init?.referrerPolicy;
                return jsonResponse({ ok: true });
              },
            },
          });

          const out = await resolver.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_alpha', expectedProvider: 'YOUTUBE' },
            async (session) => {
              t.strictEqual('accessToken' in session, false);
              t.strictEqual('refreshToken' in session, false);
              const res = await session.authorizedFetch(
                'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
                { headers: { 'X-Client-Context': 'step59' } }
              );
              await session.authorizedFetch('https://upload.googleapis.com/upload/youtube/v3/videos', {
                method: 'POST',
              });
              await session.authorizedFetch('https://youtube.googleapis.com/youtube/v3/channels');
              await session.authorizedFetch('https://oauth2.googleapis.com/tokeninfo');
              return res.json();
            }
          );

          t.deepStrictEqual(out, { ok: true });
          t.strictEqual(observedUrls.length, 4);
          t.strictEqual(observedAuthHeaders[0], 'Bearer secret_yt_access_token_xyz');
          t.strictEqual(observedRedirect, 'error');
          t.strictEqual(observedCredentials, 'omit');
          t.strictEqual(observedReferrerPolicy, 'no-referrer');
          t.strictEqual(observedTelemetry.length, 1);
          t.strictEqual(observedTelemetry[0]!.bufferZeroed, true);
          t.strictEqual(observedTelemetry[0]!.leakedInFlight, 0);
        } finally {
          db.close();
        }
      },
    },
    {
      name: '11. SocialCredentialResolver: tenant isolation, workspace defense-in-depth, provider/status fail-closed',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);

          const activeAcc = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_a',
            provider: 'LINKEDIN',
            providerAccountId: 'li_a',
            displayName: 'LI A',
            accessToken: 'li_tok_a',
          });

          const revokedAcc = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_a',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_rev',
            displayName: 'Revoked YT',
            accessToken: 'yt_rev_tok',
            credentialStatus: 'REVOKED',
          });

          const disconnectedAcc = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_a',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_disc',
            displayName: 'Disc YT',
            accessToken: 'yt_disc_tok',
            accountStatus: 'DISCONNECTED',
          });

          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
          });

          await t.rejects(
            resolver.withAuthorizedSession(
              { socialAccountId: activeAcc.account.id, workspaceId: 'ws_other' },
              async () => 'never'
            ),
            SocialAccountNotFoundError
          );

          await t.rejects(
            resolver.withAuthorizedSession(
              {
                socialAccountId: activeAcc.account.id,
                workspaceId: 'ws_a',
                expectedProvider: 'YOUTUBE',
              },
              async () => 'never'
            ),
            SocialAccountProviderMismatchError
          );

          await t.rejects(
            resolver.withAuthorizedSession(
              { socialAccountId: revokedAcc.account.id, workspaceId: 'ws_a' },
              async () => 'never'
            ),
            SocialCredentialInactiveError
          );

          await t.rejects(
            resolver.withAuthorizedSession(
              { socialAccountId: disconnectedAcc.account.id, workspaceId: 'ws_a' },
              async () => 'never'
            ),
            SocialAccountInactiveError
          );

          // Defense-in-depth workspace mismatch even if a buggy repo ignores workspaceId filter
          const leakyRepo: ISocialAccountRepository = {
            createAccount: accountRepo.createAccount.bind(accountRepo),
            getByProviderAccountId: accountRepo.getByProviderAccountId.bind(accountRepo),
            listByWorkspace: accountRepo.listByWorkspace.bind(accountRepo),
            updateAccount: accountRepo.updateAccount.bind(accountRepo),
            deleteAccount: accountRepo.deleteAccount.bind(accountRepo),
            getById: async (id) => accountRepo.getById(id, 'ws_a'),
          };
          const leakyResolver = new SocialCredentialResolver({
            socialAccountRepo: leakyRepo,
            credentialVaultRepo: credentialRepo,
            vault,
          });
          await t.rejects(
            leakyResolver.withAuthorizedSession(
              { socialAccountId: activeAcc.account.id, workspaceId: 'ws_b' },
              async () => 'never'
            ),
            SocialAccountWorkspaceMismatchError
          );
        } finally {
          db.close();
        }
      },
    },
    {
      name: '12. SocialCredentialResolver: clock-skew expiry & AES-GCM ciphertext tampering checks',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);

          // Expires in 20s (< default 60s clockSkewSeconds)
          const nearExpiry = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_1',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_exp',
            displayName: 'Near Exp',
            accessToken: 'tok_near_exp',
            expiresOffsetMs: 20_000,
          });

          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
          });

          await t.rejects(
            resolver.withAuthorizedSession(
              { socialAccountId: nearExpiry.account.id, workspaceId: 'ws_1' },
              async () => 'never'
            ),
            SocialCredentialExpiredError
          );

          // Same credential succeeds if minimumValiditySeconds = 5
          const shortWindow = await resolver.withAuthorizedSession(
            {
              socialAccountId: nearExpiry.account.id,
              workspaceId: 'ws_1',
              minimumValiditySeconds: 5,
            },
            async (s) => s.credentialId
          );
          t.strictEqual(shortWindow, nearExpiry.credential.id);

          // Tamper ciphertext in DB -> CredentialTamperedError
          const valid = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_1',
            provider: 'LINKEDIN',
            providerAccountId: 'li_tamper',
            displayName: 'Tamper Test',
            accessToken: 'tok_good',
          });
          db.sqlite
            .prepare('UPDATE oauth_credentials SET encrypted_access_token = ? WHERE id = ?')
            .run('AAAA_tampered_ciphertext', valid.credential.id);

          await t.rejects(
            resolver.withAuthorizedSession(
              { socialAccountId: valid.account.id, workspaceId: 'ws_1' },
              async () => 'never'
            ),
            CredentialTamperedError
          );
        } finally {
          db.close();
        }
      },
    },
    {
      name: '13. SocialCredentialResolver: cross-origin leak block, userinfo URL block & post-exit closure',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);
          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_1',
            provider: 'LINKEDIN',
            providerAccountId: 'li_1',
            displayName: 'LI 1',
            accessToken: 'tok_li_pin',
          });

          let fetchCalls = 0;
          let telemetry: { bufferZeroed: boolean } | undefined;
          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              onSessionDisposed: (s) => {
                telemetry = { bufferZeroed: s.bufferZeroed };
              },
              fetchImpl: async () => {
                fetchCalls += 1;
                return jsonResponse({});
              },
            },
          });

          let escapedFetch!: (input: string | URL, init?: RequestInit) => Promise<Response>;

          await t.rejects(
            resolver.withAuthorizedSession(
              { socialAccountId: account.id, workspaceId: 'ws_1' },
              async (session) => {
                escapedFetch = session.authorizedFetch;
                await t.rejects(
                  session.authorizedFetch('https://attacker.example/exfiltrate'),
                  CrossOriginCredentialLeakError
                );
                await t.rejects(
                  session.authorizedFetch('https://user:pass@api.linkedin.com/v2/userinfo'),
                  CrossOriginCredentialLeakError
                );
                throw new Error('simulated_callback_failure');
              }
            ),
            /simulated_callback_failure/
          );

          t.strictEqual(fetchCalls, 0);
          t.strictEqual(telemetry?.bufferZeroed, true);
          await t.rejects(
            escapedFetch('https://api.linkedin.com/v2/userinfo'),
            AuthorizedSessionClosedError
          );
          t.strictEqual(fetchCalls, 0);
        } finally {
          db.close();
        }
      },
    },
    {
      name: '14. SocialCredentialResolver (NBC-01): inFlightCount leak detection aborts lingering fetch & zeroes Buffer',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);
          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_1',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_leak',
            displayName: 'Leak Test',
            accessToken: 'tok_leak_check',
          });

          let fetchAbortedOnExit = false;
          let leakedCountObserved = 0;
          let bufferZeroedObserved = false;
          let leakedPromise!: Promise<Response>;

          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              onSessionDisposed: (stats) => {
                leakedCountObserved = stats.leakedInFlight;
                bufferZeroedObserved = stats.bufferZeroed;
              },
              fetchImpl: (_input, init) =>
                new Promise<Response>((_resolve, reject) => {
                  init?.signal?.addEventListener('abort', () => {
                    fetchAbortedOnExit = true;
                    reject(new Error('aborted_on_session_close'));
                  });
                }),
            },
          });

          await t.rejects(
            resolver.withAuthorizedSession(
              { socialAccountId: account.id, workspaceId: 'ws_1' },
              async (session) => {
                // Deliberately fail to await authorizedFetch before returning
                leakedPromise = session.authorizedFetch(
                  'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true'
                );
                return 'returned_early';
              }
            ),
            SocialCredentialInFlightLeakError
          );

          await t.rejects(leakedPromise, AuthorizedSessionClosedError);
          t.strictEqual(fetchAbortedOnExit, true);
          t.strictEqual(leakedCountObserved, 1);
          t.strictEqual(bufferZeroedObserved, true);
        } finally {
          db.close();
        }
      },
    },
    {
      name: '15. SocialCredentialResolver (NBC-02): testSeams blocked if options.nodeEnv OR process.env.NODE_ENV === production & token check',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);

          t.throws(
            () =>
              new SocialCredentialResolver({
                socialAccountRepo: accountRepo,
                credentialVaultRepo: credentialRepo,
                vault,
                nodeEnv: 'production',
                testSeams: { testSeamToken: INTERNAL_TEST_SEAM_TOKEN },
              }),
            SocialCredentialConfigurationError
          );

          await withTemporaryEnv({ NODE_ENV: 'production' }, async () => {
            t.throws(
              () =>
                new SocialCredentialResolver({
                  socialAccountRepo: accountRepo,
                  credentialVaultRepo: credentialRepo,
                  vault,
                  nodeEnv: 'development',
                  testSeams: { testSeamToken: INTERNAL_TEST_SEAM_TOKEN },
                }),
              SocialCredentialConfigurationError
            );
          });

          t.throws(
            () =>
              new SocialCredentialResolver({
                socialAccountRepo: accountRepo,
                credentialVaultRepo: credentialRepo,
                vault,
                nodeEnv: 'test',
                testSeams: { testSeamToken: Symbol('INTERNAL_TEST_SEAM_TOKEN') },
              }),
            SocialCredentialConfigurationError
          );
        } finally {
          db.close();
        }
      },
    },
    {
      name: '16. SocialCredentialResolver: transport failure scrubs accessToken and omits raw .cause',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);
          const secretTok = 'ya29.super_sensitive_bearer_secret_987';
          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_1',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_scrub',
            displayName: 'Scrub YT',
            accessToken: secretTok,
          });

          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              fetchImpl: async () => {
                throw new Error(`socket hang up sending Bearer ${secretTok}`);
              },
            },
          });

          await resolver.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_1' },
            async (session) => {
              await t.rejects(
                session.authorizedFetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true'),
                (err: unknown) => {
                  t.ok(err instanceof SocialCredentialError);
                  t.strictEqual((err as SocialCredentialError).code, 'AUTHORIZED_FETCH_FAILED');
                  t.strictEqual((err as Error).message.includes(secretTok), false);
                  t.strictEqual((err as Error & { cause?: unknown }).cause, undefined);
                  return true;
                }
              );
            }
          );
        } finally {
          db.close();
        }
      },
    },
    {
      name: '17. Fastify DI Path 1 (options.platformClient) & provider-mismatch fail-closed',
      run: async () => {
        const db = createTestDb();
        const adminKey = 'admin-key-step59-di1';
        const ytCustom = new MockOAuthClient({
          provider: 'YOUTUBE',
          hooks: {
            resolveIdentity: async () => ({
              providerAccountId: 'UC_di_path_1',
              displayName: 'DI Path 1 Studio',
              channelCount: 1,
            }),
          },
        });

        const app = await buildServer({
          config: loadConfig({ NODE_ENV: 'test', INFLOURA_DB_PATH: ':memory:', LOG_LEVEL: 'silent' }),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: { dbInstance: db, platformClient: ytCustom },
        });

        try {
          const authRes = await app.inject({
            method: 'GET',
            url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_di1',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(authRes.statusCode, 200);
          const authJson = authRes.json();
          const setCookie = String(authRes.headers['set-cookie']);
          const cookiePair = setCookie.split(';')[0]!;

          const cbRes = await app.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/callback?code=code_di1&state=${encodeURIComponent(authJson.state)}`,
            headers: { cookie: cookiePair },
          });
          t.strictEqual(cbRes.statusCode, 200);
          const cbJson = cbRes.json();
          t.strictEqual(cbJson.displayName, 'DI Path 1 Studio');
          const row1 = db.sqlite
            .prepare('SELECT provider_account_id FROM social_accounts WHERE id = ?')
            .get(cbJson.accountId) as { provider_account_id: string };
          t.strictEqual(row1.provider_account_id, 'UC_di_path_1');

          const mismatchRes = await app.inject({
            method: 'GET',
            url: '/v1/social/LINKEDIN/authorize?workspaceId=ws_di1',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(mismatchRes.statusCode, 500);
          t.strictEqual(mismatchRes.json().error.code, 'OAUTH_PROVIDER_NOT_CONFIGURED');
        } finally {
          await app.close();
          db.close();
        }
      },
    },
    {
      name: '18. Fastify DI Path 2 (platformClients) & Path 3 (platformClientFactory) + 422 YOUTUBE_CHANNEL_NOT_FOUND',
      run: async () => {
        const db = createTestDb();
        const adminKey = 'admin-key-step59-di2';

        const appPath2 = await buildServer({
          config: loadConfig({ NODE_ENV: 'test', INFLOURA_DB_PATH: ':memory:', LOG_LEVEL: 'silent' }),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: {
            dbInstance: db,
            platformClients: {
              YOUTUBE: new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  resolveIdentity: async () => ({
                    providerAccountId: 'UC_map_yt',
                    displayName: 'Map YT',
                    channelCount: 1,
                  }),
                },
              }),
              LINKEDIN: new MockOAuthClient({
                provider: 'LINKEDIN',
                hooks: {
                  resolveIdentity: async () => ({
                    providerAccountId: 'urn:li:person:map_li',
                    displayName: 'Map LI',
                  }),
                },
              }),
            },
          },
        });

        try {
          const liAuth = await appPath2.inject({
            method: 'GET',
            url: '/v1/social/LINKEDIN/authorize?workspaceId=ws_di2',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(liAuth.statusCode, 200);
          const liCookie = String(liAuth.headers['set-cookie']).split(';')[0]!;
          const liCb = await appPath2.inject({
            method: 'GET',
            url: `/v1/social/LINKEDIN/callback?code=c2&state=${encodeURIComponent(liAuth.json().state)}`,
            headers: { cookie: liCookie },
          });
          t.strictEqual(liCb.statusCode, 200);
          const liCbJson = liCb.json();
          t.strictEqual(liCbJson.displayName, 'Map LI');
          const row2 = db.sqlite
            .prepare('SELECT provider_account_id FROM social_accounts WHERE id = ?')
            .get(liCbJson.accountId) as { provider_account_id: string };
          t.strictEqual(row2.provider_account_id, 'urn:li:person:map_li');
        } finally {
          await appPath2.close();
        }

        const appPath3 = await buildServer({
          config: loadConfig({ NODE_ENV: 'test', INFLOURA_DB_PATH: ':memory:', LOG_LEVEL: 'silent' }),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: {
            dbInstance: db,
            platformClientFactory: (provider) =>
              new MockOAuthClient({
                provider,
                hooks: {
                  resolveIdentity: async () => {
                    throw new YouTubeChannelNotFoundError();
                  },
                },
              }),
          },
        });

        try {
          const ytAuth = await appPath3.inject({
            method: 'GET',
            url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_di3',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(ytAuth.statusCode, 200);
          const ytCookie = String(ytAuth.headers['set-cookie']).split(';')[0]!;
          const ytCb = await appPath3.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/callback?code=c3&state=${encodeURIComponent(ytAuth.json().state)}`,
            headers: { cookie: ytCookie },
          });
          t.strictEqual(ytCb.statusCode, 422);
          t.strictEqual(ytCb.json().error.code, 'YOUTUBE_CHANNEL_NOT_FOUND');
        } finally {
          await appPath3.close();
          db.close();
        }
      },
    },
    {
      name: '19. Fastify DI Path 4 (default createOAuthPlatformClient auto-mock) & mockProvider legacy shim',
      run: async () => {
        const db = createTestDb();
        const adminKey = 'admin-key-step59-di4';
        const appDefault = await buildServer({
          config: loadConfig({ NODE_ENV: 'test', INFLOURA_DB_PATH: ':memory:', LOG_LEVEL: 'silent' }),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: { dbInstance: db },
        });
        const appShim = await buildServer({
          config: loadConfig({ NODE_ENV: 'test', INFLOURA_DB_PATH: ':memory:', LOG_LEVEL: 'silent' }),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: {
            dbInstance: db,
            mockProvider: {
              resolveIdentity: async () => ({
                providerAccountId: 'UC_legacy_shim',
                displayName: 'Legacy Shim YT',
                itemsCount: 1,
              }),
            },
          },
        });

        try {
          await withTemporaryEnv(
            { GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined },
            async () => {
              const authDef = await appDefault.inject({
                method: 'GET',
                url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_default_path4',
                headers: { 'x-api-key': adminKey },
              });
              t.strictEqual(authDef.statusCode, 200);
              const defCookie = String(authDef.headers['set-cookie']).split(';')[0]!;
              const cbDef = await appDefault.inject({
                method: 'GET',
                url: `/v1/social/YOUTUBE/callback?code=c_def4&state=${encodeURIComponent(authDef.json().state)}`,
                headers: { cookie: defCookie },
              });
              t.strictEqual(cbDef.statusCode, 200);
              const defRow = db.sqlite
                .prepare('SELECT provider_account_id FROM social_accounts WHERE id = ?')
                .get(cbDef.json().accountId) as { provider_account_id: string };
              t.strictEqual(defRow.provider_account_id, 'UC_mock_channel_001');
            }
          );

          const authRes = await appShim.inject({
            method: 'GET',
            url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_legacy',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(authRes.statusCode, 200);
          const cookie = String(authRes.headers['set-cookie']).split(';')[0]!;
          const cbRes = await appShim.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/callback?code=c_leg&state=${encodeURIComponent(authRes.json().state)}`,
            headers: { cookie },
          });
          t.strictEqual(cbRes.statusCode, 200);
          const cbJson = cbRes.json();
          t.strictEqual(cbJson.displayName, 'Legacy Shim YT');
          const row4 = db.sqlite
            .prepare('SELECT provider_account_id FROM social_accounts WHERE id = ?')
            .get(cbJson.accountId) as { provider_account_id: string };
          t.strictEqual(row4.provider_account_id, 'UC_legacy_shim');
        } finally {
          await appDefault.close();
          await appShim.close();
          db.close();
        }
      },
    },
    {
      name: '20. Fastify production /authorize fail-closed via ApiKeyAuthenticator BEFORE PKCE/state minting (NBC-03)',
      run: async () => {
        const db = createTestDb();
        const adminKey = 'admin-key-step59-prod-auth';
        const app = await buildServer({
          config: buildTestProductionServerEnv(),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: { dbInstance: db },
        });

        try {
          await withTemporaryEnv(
            {
              GOOGLE_CLIENT_ID: undefined,
              GOOGLE_CLIENT_SECRET: undefined,
              INFLOURA_OAUTH_PROVIDER: undefined,
            },
            async () => {
              const unauth = await app.inject({
                method: 'GET',
                url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_prod_1',
              });
              t.strictEqual(unauth.statusCode, 401);

              const authed = await app.inject({
                method: 'GET',
                url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_prod_1',
                headers: { 'x-api-key': adminKey },
              });
              t.strictEqual(authed.statusCode, 500);
              t.strictEqual(authed.json().error.code, 'OAUTH_PROVIDER_NOT_CONFIGURED');
              t.strictEqual(authed.headers['set-cookie'], undefined);

              const row = db.sqlite.prepare('SELECT COUNT(*) as cnt FROM oauth_states').get() as {
                cnt: number;
              };
              t.strictEqual(row.cnt, 0);
            }
          );
        } finally {
          await app.close();
          db.close();
        }
      },
    },
    {
      name: '21. Fastify production /callback fail-closed BEFORE consumeState() without burning OAuth state (NBC-03)',
      run: async () => {
        const db = createTestDb();
        const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
        const stateService = new OAuthStateService({
          sqlite: db.sqlite,
          stateSecret: crypto.randomBytes(32),
          stateKeyId: 'k1',
          vault,
          ttlSeconds: 600,
          nodeEnv: 'test',
        });

        const minted = await stateService.createState({
          userId: 'usr_1',
          workspaceId: 'ws_prod_cb',
          provider: 'YOUTUBE',
          redirectUri: 'http://localhost:3000/callback',
          pkceVerifier: 'verifier_12345678901234567890123456789012345678901234',
        });

        const app = await buildServer({
          config: buildTestProductionServerEnv(),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey: 'admin-key-step59-cb' }),
          socialOptions: { dbInstance: db, vault, stateService },
        });

        try {
          await withTemporaryEnv(
            {
              GOOGLE_CLIENT_ID: undefined,
              GOOGLE_CLIENT_SECRET: undefined,
            },
            async () => {
              const res = await app.inject({
                method: 'GET',
                url: `/v1/social/YOUTUBE/callback?code=auth_1&state=${encodeURIComponent(minted.stateToken)}`,
                headers: {
                  cookie: `infloura_oauth_bind=${minted.browserBindingSecret}`,
                },
              });

              t.strictEqual(res.statusCode, 500);
              t.strictEqual(res.json().error.code, 'OAUTH_PROVIDER_NOT_CONFIGURED');

              const row = db.sqlite
                .prepare('SELECT is_consumed FROM oauth_states')
                .get() as { is_consumed: number };
              t.strictEqual(row.is_consumed, 0);
            }
          );
        } finally {
          await app.close();
          db.close();
        }
      },
    },
    {
      name: '22. Fastify production rejects mock DI & mockProvider across all resolution paths',
      run: async () => {
        const db = createTestDb();
        const adminKey = 'admin-key-step59-nomock';

        const appMockClient = await buildServer({
          config: buildTestProductionServerEnv(),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: {
            dbInstance: db,
            platformClient: new MockOAuthClient({ provider: 'YOUTUBE' }),
          },
        });

        const appLegacyMock = await buildServer({
          config: buildTestProductionServerEnv(),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: {
            dbInstance: db,
            mockProvider: {
              resolveIdentity: async () => ({
                providerAccountId: 'UC_x',
                displayName: 'X',
              }),
            },
          },
        });

        try {
          const r1 = await appMockClient.inject({
            method: 'GET',
            url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_nm',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(r1.statusCode, 500);
          t.strictEqual(r1.json().error.code, 'OAUTH_MOCK_FORBIDDEN_IN_PROD');

          const r2 = await appLegacyMock.inject({
            method: 'GET',
            url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_nm',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(r2.statusCode, 500);
          t.strictEqual(r2.json().error.code, 'OAUTH_MOCK_FORBIDDEN_IN_PROD');
        } finally {
          await appMockClient.close();
          await appLegacyMock.close();
          db.close();
        }
      },
    },
    {
      name: '23. Key rotation compatibility (Phase 2 v1 vault credential -> v2 resolver secondaryKeys)',
      run: async () => {
        const db = createTestDb();
        try {
          const v1Key = crypto.randomBytes(32);
          const v2Key = crypto.randomBytes(32);
          const vaultV1 = new Aes256GcmVault({ primaryKey: v1Key, keyVersion: 1 });
          const vaultV2 = new Aes256GcmVault({
            primaryKey: v2Key,
            keyVersion: 2,
            secondaryKeys: new Map([[1, v1Key]]),
          });

          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);

          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault: vaultV1,
            workspaceId: 'ws_rot',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_rot_1',
            displayName: 'Rotated YT',
            accessToken: 'v1_rotated_access_secret',
          });

          let seenBearer = '';
          const resolverV2 = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault: vaultV2,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              fetchImpl: async (_url, init) => {
                seenBearer = new Headers(init?.headers).get('authorization') ?? '';
                return jsonResponse({ ok: true });
              },
            },
          });

          await resolverV2.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_rot' },
            async (session) => {
              await session.authorizedFetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true');
            }
          );
          t.strictEqual(seenBearer, 'Bearer v1_rotated_access_secret');
        } finally {
          db.close();
        }
      },
    },
    {
      name: '24. Static boundary check: apps/api/src/routes/v1/social.ts contains zero inline OAuth URLs or fetch(',
      run: async () => {
        const currentDir = path.dirname(fileURLToPath(import.meta.url));
        const socialRoutePath = path.resolve(
          currentDir,
          '../../../../apps/api/src/routes/v1/social.ts'
        );
        const source = await fs.readFile(socialRoutePath, 'utf8');

        const forbiddenPatterns: RegExp[] = [
          /oauth2\.googleapis\.com/,
          /linkedin\.com\/oauth\/v2/,
          /googleapis\.com\/youtube\/v3\/channels/,
          /api\.linkedin\.com\/v2\/userinfo/,
          /\bfetch\s*\(/,
        ];

        for (const pattern of forbiddenPatterns) {
          t.doesNotMatch(source, pattern, `Forbidden pattern ${pattern} found in social.ts`);
        }
      },
    },
    {
      name: '25. P3-IMP-01 & P3-IMP-02: URL type guard, alternate-port block, and production override lock',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);
          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_imp12',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_imp12',
            displayName: 'IMP12 YT',
            accessToken: 'tok_imp12',
          });

          // Production allowedOriginsByPlatform & custom fetchImpl blocked unconditionally
          t.throws(
            () =>
              new SocialCredentialResolver({
                socialAccountRepo: accountRepo,
                credentialVaultRepo: credentialRepo,
                vault,
                nodeEnv: 'production',
                allowedOriginsByPlatform: { YOUTUBE: ['https://www.googleapis.com:8443'] },
              }),
            SocialCredentialConfigurationError
          );
          t.throws(
            () =>
              new SocialCredentialResolver({
                socialAccountRepo: accountRepo,
                credentialVaultRepo: credentialRepo,
                vault,
                nodeEnv: 'production',
                fetchImpl: async () => jsonResponse({}),
              }),
            SocialCredentialConfigurationError
          );

          // Non-production top-level overrides without INTERNAL_TEST_SEAM_TOKEN blocked
          t.throws(
            () =>
              new SocialCredentialResolver({
                socialAccountRepo: accountRepo,
                credentialVaultRepo: credentialRepo,
                vault,
                nodeEnv: 'test',
                allowedOriginsByPlatform: { YOUTUBE: ['https://www.googleapis.com'] },
              }),
            SocialCredentialConfigurationError
          );
          t.throws(
            () =>
              new SocialCredentialResolver({
                socialAccountRepo: accountRepo,
                credentialVaultRepo: credentialRepo,
                vault,
                nodeEnv: 'test',
                fetchImpl: async () => jsonResponse({}),
              }),
            SocialCredentialConfigurationError
          );

          // Dangerous combination: options.nodeEnv = 'development' while process.env.NODE_ENV = 'production'
          await withTemporaryEnv({ NODE_ENV: 'production' }, async () => {
            t.throws(
              () =>
                new SocialCredentialResolver({
                  socialAccountRepo: accountRepo,
                  credentialVaultRepo: credentialRepo,
                  vault,
                  nodeEnv: 'development',
                  testSeams: {
                    testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
                    fetchImpl: async () => jsonResponse({}),
                  },
                }),
              SocialCredentialConfigurationError
            );
          });

          let fetchCalls = 0;
          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              fetchImpl: async () => {
                fetchCalls += 1;
                return jsonResponse({});
              },
            },
          });

          await resolver.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_imp12' },
            async (session) => {
              let toStringInvoked = false;
              const objWrapper = {
                toString() {
                  toStringInvoked = true;
                  return 'https://www.googleapis.com/youtube/v3/channels';
                },
              } as unknown as string;

              await t.rejects(session.authorizedFetch(objWrapper), (err: unknown) => {
                t.ok(err instanceof SocialCredentialError);
                t.strictEqual((err as SocialCredentialError).code, 'INVALID_TARGET_URL');
                return true;
              });
              t.strictEqual(toStringInvoked, false);

              await t.rejects(
                session.authorizedFetch(
                  new Request('https://www.googleapis.com/youtube/v3/channels') as unknown as URL
                ),
                (err: unknown) => {
                  t.ok(err instanceof SocialCredentialError);
                  t.strictEqual((err as SocialCredentialError).code, 'INVALID_TARGET_URL');
                  return true;
                }
              );

              await t.rejects(
                session.authorizedFetch('https://www.googleapis.com:8443/youtube/v3/channels'),
                CrossOriginCredentialLeakError
              );
              await t.rejects(
                session.authorizedFetch('http://www.googleapis.com/youtube/v3/channels'),
                CrossOriginCredentialLeakError
              );
            }
          );

          t.strictEqual(fetchCalls, 0);
        } finally {
          db.close();
        }
      },
    },
    {
      name: '26. P3-IMP-01: Method allowlist, sensitive header prohibition & RFC 9110/CRLF injection rejection',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);
          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_imp1_mh',
            provider: 'LINKEDIN',
            providerAccountId: 'li_imp1_mh',
            displayName: 'LI Method Header',
            accessToken: 'tok_li_mh',
          });

          const seenMethods: string[] = [];
          const resolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              fetchImpl: async (_url, init) => {
                seenMethods.push(init?.method ?? '');
                return jsonResponse({ ok: true });
              },
            },
          });

          await resolver.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_imp1_mh' },
            async (session) => {
              // All 5 allowed methods succeed
              for (const m of ['get', 'POST', 'put', 'PATCH', 'DELETE']) {
                const res = await session.authorizedFetch('https://api.linkedin.com/v2/userinfo', {
                  method: m,
                });
                t.strictEqual(res.status, 200);
              }
              t.deepStrictEqual(seenMethods, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

              // Unsupported / unsafe methods rejected pre-dispatch
              const dispatchCountBeforeRejects = seenMethods.length;
              for (const badMethod of ['TRACE', 'CONNECT', 'HEAD', 'OPTIONS', 'GET\r\n', ' GET ']) {
                await t.rejects(
                  session.authorizedFetch('https://api.linkedin.com/v2/userinfo', {
                    method: badMethod,
                  }),
                  DisallowedHttpMethodError
                );
              }

              // Caller Authorization override rejected rather than silently overwritten (both object and Headers)
              await t.rejects(
                session.authorizedFetch('https://api.linkedin.com/v2/userinfo', {
                  headers: { Authorization: 'Bearer spoofed' },
                }),
                DisallowedAuthorizationOverrideError
              );
              await t.rejects(
                session.authorizedFetch('https://api.linkedin.com/v2/userinfo', {
                  headers: new Headers({ authorization: 'Bearer spoofed' }),
                }),
                DisallowedAuthorizationOverrideError
              );

              // Prohibited sensitive headers rejected pre-dispatch
              for (const hdr of [
                { Cookie: 'sid=abc' },
                { Cookie2: 'sid=abc' },
                { Host: 'evil.example' },
                { 'Proxy-Authorization': 'Basic dXNlcjpwYXNz' },
              ]) {
                await t.rejects(
                  session.authorizedFetch('https://api.linkedin.com/v2/userinfo', {
                    headers: hdr as Record<string, string>,
                  }),
                  DisallowedHeaderError
                );
              }

              // RFC 9110 invalid header names & CRLF/NUL value injection rejected
              for (const badHeaders of [
                { 'Bad Header': 'val' },
                [['X-Inject\r\nEvil', '1']] as [string, string][],
                { 'X-Note': 'hello\r\nInjected: true' },
                { 'X-Null': 'bad\0val' },
              ]) {
                await t.rejects(
                  session.authorizedFetch('https://api.linkedin.com/v2/userinfo', {
                    headers: badHeaders,
                  }),
                  DisallowedHeaderError
                );
              }

              t.strictEqual(seenMethods.length, dispatchCountBeforeRejects);
            }
          );
        } finally {
          db.close();
        }
      },
    },
    {
      name: '27. P3-IMP-01: Runtime 3xx block, bounded timeout cancellation & concurrent buffer cleanup',
      run: async () => {
        const db = createTestDb();
        try {
          const vault = new Aes256GcmVault({ primaryKey: crypto.randomBytes(32), keyVersion: 1 });
          const accountRepo = new SqliteSocialAccountRepository(db);
          const credentialRepo = new SqliteCredentialVaultRepository(db);
          const { account } = await seedSocialAccountAndCredential({
            accountRepo,
            credentialRepo,
            vault,
            workspaceId: 'ws_imp1_rt',
            provider: 'YOUTUBE',
            providerAccountId: 'UC_imp1_rt',
            displayName: 'RT Redirect Timeout',
            accessToken: 'tok_rt_secret',
          });

          t.throws(
            () =>
              new SocialCredentialResolver({
                socialAccountRepo: accountRepo,
                credentialVaultRepo: credentialRepo,
                vault,
                timeoutMs: 999,
              }),
            SocialCredentialConfigurationError
          );

          // Runtime 3xx responses from custom fetch rejected
          const redirectResolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              fetchImpl: async () => new Response('', { status: 302, headers: { location: 'https://evil.example' } }),
            },
          });

          await redirectResolver.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_imp1_rt' },
            async (session) => {
              await t.rejects(
                session.authorizedFetch('https://upload.googleapis.com/upload/youtube/v3/videos'),
                OAuthRedirectProhibitedError
              );
            }
          );

          // Bounded per-request timeoutMs triggers SocialCredentialTimeoutError & abort signal, then zeros buffer
          let timeoutAbortObserved = false;
          let disposedStats: { bufferZeroed: boolean; leakedInFlight: number } | undefined;
          const timeoutResolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            timeoutMs: 1_000,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              onSessionDisposed: (s) => {
                disposedStats = { bufferZeroed: s.bufferZeroed, leakedInFlight: s.leakedInFlight };
              },
              fetchImpl: async (_u, init) =>
                new Promise<Response>((_resolve, reject) => {
                  init?.signal?.addEventListener('abort', () => {
                    timeoutAbortObserved = true;
                    reject(new Error('aborted_by_timeout'));
                  });
                }),
            },
          });

          await timeoutResolver.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_imp1_rt' },
            async (session) => {
              await t.rejects(
                session.authorizedFetch('https://www.googleapis.com/youtube/v3/channels'),
                SocialCredentialTimeoutError
              );
            }
          );
          t.strictEqual(timeoutAbortObserved, true);
          t.strictEqual(disposedStats?.bufferZeroed, true);
          t.strictEqual(disposedStats?.leakedInFlight, 0);

          // Concurrent requests inside one session succeed cleanly & zero buffer
          let concurrentCount = 0;
          let concurrentDisposed: { bufferZeroed: boolean; leakedInFlight: number } | undefined;
          const concurrentResolver = new SocialCredentialResolver({
            socialAccountRepo: accountRepo,
            credentialVaultRepo: credentialRepo,
            vault,
            testSeams: {
              testSeamToken: INTERNAL_TEST_SEAM_TOKEN,
              onSessionDisposed: (s) => {
                concurrentDisposed = { bufferZeroed: s.bufferZeroed, leakedInFlight: s.leakedInFlight };
              },
              fetchImpl: async () => {
                concurrentCount += 1;
                return jsonResponse({ ok: true });
              },
            },
          });

          await concurrentResolver.withAuthorizedSession(
            { socialAccountId: account.id, workspaceId: 'ws_imp1_rt' },
            async (session) => {
              const results = await Promise.all([
                session.authorizedFetch('https://www.googleapis.com/youtube/v3/channels'),
                session.authorizedFetch('https://upload.googleapis.com/upload/youtube/v3/videos'),
              ]);
              t.strictEqual(results.length, 2);
            }
          );
          t.strictEqual(concurrentCount, 2);
          t.strictEqual(concurrentDisposed?.bufferZeroed, true);
          t.strictEqual(concurrentDisposed?.leakedInFlight, 0);
        } finally {
          db.close();
        }
      },
    },
    {
      name: '28. P3-IMP-03: Forged/mismatched/unbranded OAuth errors rejected & arbitrary .code never logged',
      run: async () => {
        // Direct boundary unit checks
        const forgedUnbranded = Object.assign(new Error('spoof'), {
          code: 'YOUTUBE_CHANNEL_NOT_FOUND',
          provider: 'YOUTUBE',
        });
        const unitRes1 = normalizeOAuthErrorForRoute(forgedUnbranded, 'YOUTUBE', 'identity_resolution');
        t.strictEqual(unitRes1.trusted, false);
        t.strictEqual(unitRes1.httpStatus, 502);
        t.strictEqual(unitRes1.code, 'PROVIDER_IDENTITY_RESOLUTION_FAILED');
        t.strictEqual(unitRes1.logErrorCode, undefined);

        const realYtNotFound = new YouTubeChannelNotFoundError();
        const mismatchedRoute = normalizeOAuthErrorForRoute(
          realYtNotFound,
          'LINKEDIN',
          'identity_resolution'
        );
        t.strictEqual(mismatchedRoute.trusted, false);
        t.strictEqual(mismatchedRoute.httpStatus, 502);
        t.strictEqual(mismatchedRoute.logErrorCode, undefined);

        // Route integration checks: forged error on LINKEDIN + spoofed log code injection
        const db = createTestDb();
        const adminKey = 'admin-key-step59-forged';
        const loggedLines: string[] = [];

        const appSpoof = await buildServer({
          config: loadConfig({ NODE_ENV: 'test', INFLOURA_DB_PATH: ':memory:', LOG_LEVEL: 'info' }),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          logger: { stream: { write: (line: string) => loggedLines.push(line) } },
          socialOptions: {
            dbInstance: db,
            platformClients: {
              LINKEDIN: new MockOAuthClient({
                provider: 'LINKEDIN',
                hooks: {
                  resolveIdentity: async () => {
                    throw Object.assign(new Error('forged channel error'), {
                      code: 'YOUTUBE_CHANNEL_NOT_FOUND',
                      provider: null,
                    });
                  },
                },
              }),
              YOUTUBE: new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  exchangeAuthorizationCode: async () => {
                    throw Object.assign(new Error('raw http client err'), {
                      code: 'SPOOFED_UNVALIDATED_CODE_SECRET_999',
                      provider: 'YOUTUBE',
                    });
                  },
                },
              }),
            },
          },
        });

        try {
          const liAuth = await appSpoof.inject({
            method: 'GET',
            url: '/v1/social/LINKEDIN/authorize?workspaceId=ws_imp3',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(liAuth.statusCode, 200);
          const liCookie = String(liAuth.headers['set-cookie']).split(';')[0]!;
          const liCb = await appSpoof.inject({
            method: 'GET',
            url: `/v1/social/LINKEDIN/callback?code=c&state=${encodeURIComponent(liAuth.json().state)}`,
            headers: { cookie: liCookie },
          });
          t.strictEqual(liCb.statusCode, 502);
          t.strictEqual(liCb.json().error.code, 'PROVIDER_IDENTITY_RESOLUTION_FAILED');

          const ytAuth = await appSpoof.inject({
            method: 'GET',
            url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_imp3',
            headers: { 'x-api-key': adminKey },
          });
          t.strictEqual(ytAuth.statusCode, 200);
          const ytCookie = String(ytAuth.headers['set-cookie']).split(';')[0]!;
          const ytCb = await appSpoof.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/callback?code=c&state=${encodeURIComponent(ytAuth.json().state)}`,
            headers: { cookie: ytCookie },
          });
          t.strictEqual(ytCb.statusCode, 502);
          t.strictEqual(ytCb.json().error.code, 'PROVIDER_TOKEN_EXCHANGE_FAILED');
          t.strictEqual(
            loggedLines.some((l) => l.includes('SPOOFED_UNVALIDATED_CODE_SECRET_999')),
            false
          );
        } finally {
          await appSpoof.close();
          db.close();
        }
      },
    },
    {
      name: '29. P3-IMP-03: Genuine source & compiled dist OAuth errors map faithfully via buildServer()',
      run: async () => {
        const db = createTestDb();
        const adminKey = 'admin-key-step59-srcdist';
        const distTools = await import('../../dist/index.js');

        const app = await buildServer({
          config: loadConfig({ NODE_ENV: 'test', INFLOURA_DB_PATH: ':memory:', LOG_LEVEL: 'silent' }),
          dbInstance: db,
          authenticator: new ApiKeyAuthenticator({ adminKey }),
          socialOptions: {
            dbInstance: db,
            platformClients: {
              YOUTUBE: new MockOAuthClient({
                provider: 'YOUTUBE',
                hooks: {
                  resolveIdentity: async () => {
                    throw new YouTubeChannelNotFoundError();
                  },
                },
              }),
              LINKEDIN: new distTools.MockOAuthClient({
                provider: 'LINKEDIN',
                hooks: {
                  resolveIdentity: async () => {
                    // Wrong-provider YouTube error even from dist realm must NOT produce 422 on LINKEDIN
                    throw new distTools.YouTubeChannelNotFoundError();
                  },
                },
              }),
            },
          },
        });

        try {
          const ytAuth = await app.inject({
            method: 'GET',
            url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_sd',
            headers: { 'x-api-key': adminKey },
          });
          const ytCookie = String(ytAuth.headers['set-cookie']).split(';')[0]!;
          const ytCb = await app.inject({
            method: 'GET',
            url: `/v1/social/YOUTUBE/callback?code=c&state=${encodeURIComponent(ytAuth.json().state)}`,
            headers: { cookie: ytCookie },
          });
          t.strictEqual(ytCb.statusCode, 422);
          t.strictEqual(ytCb.json().error.code, 'YOUTUBE_CHANNEL_NOT_FOUND');

          const liAuth = await app.inject({
            method: 'GET',
            url: '/v1/social/LINKEDIN/authorize?workspaceId=ws_sd',
            headers: { 'x-api-key': adminKey },
          });
          const liCookie = String(liAuth.headers['set-cookie']).split(';')[0]!;
          const liCb = await app.inject({
            method: 'GET',
            url: `/v1/social/LINKEDIN/callback?code=c&state=${encodeURIComponent(liAuth.json().state)}`,
            headers: { cookie: liCookie },
          });
          t.strictEqual(liCb.statusCode, 502);
          t.strictEqual(liCb.json().error.code, 'PROVIDER_IDENTITY_RESOLUTION_FAILED');
        } finally {
          await app.close();
          db.close();
        }
      },
    },
  ];

  let passed = 0;

  for (const tc of testCases) {
    try {
      await tc.run();
      passed += 1;
      details.push(`PASS: ${tc.name}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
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

if (
  process.argv[1] &&
  import.meta.url.endsWith(path.basename(process.argv[1]))
) {
  runStep59PlatformClientTests()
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
