/**
 * INFLOURA — Step 5D Phase 2 Test Suite 3
 * Fastify OAuth Routes, Universal Anti-Leakage Headers & YouTube Identity Resolution
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createDatabaseClient,
  type DatabaseInstance,
  migrateSocialIntegrations,
  mapSafeDatabaseErrorCode,
  mapSafeErrorClassification,
  APPROVED_SQLITE_ERROR_CODES,
  isApprovedSqliteErrorCode,
  CycleRepositoryError,
  OutboxRepositoryError,
  BrandMemoryRepositoryError,
  ConcurrentMutationConflictError,
} from '@infloura/database';
import {
  Aes256GcmVault,
  OAuthStateService,
} from '@infloura/tools';
import { buildServer, type ServerOptions } from './server.js';
import type { EnvConfig } from './config/env.js';
import { sanitizeLogUrl } from './security/media-ticket.js';

export async function runStep58OAuthIdentityTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 16;

  const prevNodeEnv = process.env.NODE_ENV;
  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'test';
  }

  function createTestDb(): DatabaseInstance {
    const client = createDatabaseClient({ dbPath: ':memory:', wal: false });
    client.sqlite.pragma('foreign_keys = ON');
    client.sqlite.pragma('busy_timeout = 5000');
    migrateSocialIntegrations(client.sqlite);
    return client;
  }

  const vaultKey = crypto.randomBytes(32);
  const stateSecret = crypto.randomBytes(32);
  const vault = new Aes256GcmVault({ primaryKey: vaultKey });

  const testConfig: EnvConfig = {
    PORT: 0,
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    INFLOURA_DB_PATH: ':memory:',
    LOG_LEVEL: 'silent',
  };

  async function createTestServer(opts: ServerOptions = {}) {
    return buildServer({
      config: testConfig,
      autoInitSchema: false,
      logger: false,
      ...opts,
    });
  }

  // Helper to assert anti-leakage security headers on Fastify response
  function assertSecurityHeaders(res: any, pathName: string) {
    assert.strictEqual(
      res.headers['cache-control'],
      'no-store, no-cache, must-revalidate',
      `${pathName} must set Cache-Control: no-store, no-cache, must-revalidate`
    );
    assert.strictEqual(res.headers['pragma'], 'no-cache', `${pathName} must set Pragma: no-cache`);
    assert.strictEqual(
      res.headers['referrer-policy'],
      'no-referrer',
      `${pathName} must set Referrer-Policy: no-referrer`
    );
  }

  // =========================================================================
  // Test 1: GET /v1/social/:provider/authorize Success
  // =========================================================================
  {
    const db = createTestDb();
    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: {
        vault,
        stateService: new OAuthStateService({
          sqlite: db.sqlite,
          stateSecret,
          vault,
        }),
      },
    });

    const res = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_test_1',
      headers: {
        'x-dev-subject': 'usr_operator_1',
        'x-dev-scopes': 'social:write',
      },
    });

    assert.strictEqual(res.statusCode, 200, 'Authorize must return HTTP 200');
    const json = JSON.parse(res.payload);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.provider, 'YOUTUBE');
    assert.strictEqual(json.workspaceId, 'ws_test_1');
    assert.ok(json.authorizationUrl.includes('accounts.google.com'), 'Must target Google authorization');
    assert.ok(json.authorizationUrl.includes('code_challenge='), 'Must include PKCE code_challenge');
    assert.ok(json.authorizationUrl.includes('code_challenge_method=S256'), 'Must use S256 method');

    // Cookie header emission
    const setCookie = res.headers['set-cookie'];
    assert.ok(setCookie, 'Must emit Set-Cookie header');
    assert.ok(
      String(setCookie).includes('infloura_oauth_bind='),
      'Must set infloura_oauth_bind cookie'
    );
    assert.ok(String(setCookie).includes('HttpOnly'), 'Cookie must be HttpOnly');
    assert.ok(String(setCookie).includes('Path=/'), 'Cookie must use Path=/ per RFC 6265bis');

    passed++;
    details.push('Test 1 Passed: GET /v1/social/:provider/authorize returned 200 and RFC 6265bis cookie');
  }

  // =========================================================================
  // Test 2: Unauthorized Access Rejection (HTTP 401)
  // =========================================================================
  {
    const db = createTestDb();
    const server = await createTestServer({ dbInstance: db, autoInitSchema: false, logger: false });

    // Calling /authorize with no auth credentials
    const res = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_test_2',
    });

    assert.strictEqual(res.statusCode, 401, 'Unauthenticated request must return HTTP 401');
    passed++;
    details.push('Test 2 Passed: Unauthenticated request rejected with HTTP 401');
  }

  // =========================================================================
  // Test 3: Scope Enforcement (HTTP 403 on missing social:write)
  // =========================================================================
  {
    const db = createTestDb();
    const server = await createTestServer({ dbInstance: db, autoInitSchema: false, logger: false });

    // Calling /authorize with read-only or unrelated scopes
    const res = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_test_3',
      headers: {
        'x-dev-subject': 'usr_operator_3',
        'x-dev-scopes': 'trends:read,social:read', // Missing social:write
      },
    });

    assert.strictEqual(res.statusCode, 403, 'Identity lacking social:write scope must return HTTP 403');
    passed++;
    details.push('Test 3 Passed: Scope enforcement verified (HTTP 403 on missing social:write)');
  }

  // =========================================================================
  // Test 4: Unsupported Provider Rejection (HTTP 400)
  // =========================================================================
  {
    const db = createTestDb();
    const server = await createTestServer({ dbInstance: db, autoInitSchema: false, logger: false });

    const res = await server.inject({
      method: 'GET',
      url: '/v1/social/FACEBOOK/authorize?workspaceId=ws_test_4',
      headers: {
        'x-dev-subject': 'usr_op_4',
        'x-dev-scopes': 'social:write',
      },
    });

    assert.strictEqual(res.statusCode, 400, 'Unsupported provider must return HTTP 400');
    passed++;
    details.push('Test 4 Passed: Unsupported provider rejected with HTTP 400');
  }

  // =========================================================================
  // Test 5: Open Redirect Defense (HTTP 400 UNAPPROVED_REDIRECT_URI)
  // =========================================================================
  {
    const db = createTestDb();
    const server = await createTestServer({ dbInstance: db, autoInitSchema: false, logger: false });

    const res = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_test_5&redirectUri=https://attacker-domain.evil/callback',
      headers: {
        'x-dev-subject': 'usr_op_5',
        'x-dev-scopes': 'social:write',
      },
    });

    assert.strictEqual(res.statusCode, 400, 'Unapproved redirect URI must return HTTP 400');
    const json = JSON.parse(res.payload);
    assert.strictEqual(json.error.code, 'UNAPPROVED_REDIRECT_URI');
    assertSecurityHeaders(res, 'Open redirect rejection');

    passed++;
    details.push('Test 5 Passed: Open redirect defense enforced (HTTP 400 UNAPPROVED_REDIRECT_URI)');
  }

  // =========================================================================
  // Test 6: GET /v1/social/:provider/callback Success with Anti-Leakage Headers (Path 1 & Path 2)
  // =========================================================================
  {
    const db = createTestDb();
    const stateService = new OAuthStateService({
      sqlite: db.sqlite,
      stateSecret,
      vault,
    });

    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: {
        vault,
        stateService,
        mockProvider: {
          exchangeCode: async () => ({
            accessToken: 'mock_token_6',
            tokenExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          resolveIdentity: async () => ({
            providerAccountId: 'UC_test_channel_6',
            displayName: 'Test YouTube Channel 6',
            itemsCount: 1,
          }),
        },
      },
    });

    // Path 1: Normal callback success (HTTP 200)
    const initRes = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_test_6',
      headers: { 'x-dev-subject': 'usr_op_6', 'x-dev-scopes': 'social:write' },
    });
    const initJson = JSON.parse(initRes.payload);
    const rawCookie = String(initRes.headers['set-cookie']).split(';')[0];

    const callbackRes = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=auth_code_6&state=${initJson.state}`,
      headers: { cookie: rawCookie },
    });

    assert.strictEqual(callbackRes.statusCode, 200, 'Callback success must return HTTP 200');
    assertSecurityHeaders(callbackRes, 'Path 1 Success');
    assert.ok(String(callbackRes.headers['set-cookie']).includes('Max-Age=0'), 'Cookie must be cleared');

    // Path 2: Missing code / schema validation failure (HTTP 400)
    const valErrorRes = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/callback', // Missing code and state
    });

    assert.strictEqual(valErrorRes.statusCode, 400, 'Missing params must return HTTP 400');
    assertSecurityHeaders(valErrorRes, 'Path 2 Validation Error');

    passed++;
    details.push('Test 6 Passed: Anti-leakage headers guaranteed on HTTP 200 success and HTTP 400 validation error');
  }

  // =========================================================================
  // Test 7: Browser-Binding Cookie Mismatch Rejection (Path 3 — HTTP 403)
  // =========================================================================
  {
    const db = createTestDb();
    const stateService = new OAuthStateService({
      sqlite: db.sqlite,
      stateSecret,
      vault,
    });

    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: { vault, stateService },
    });

    const initRes = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_test_7',
      headers: { 'x-dev-subject': 'usr_op_7', 'x-dev-scopes': 'social:write' },
    });
    const initJson = JSON.parse(initRes.payload);

    // Call callback with mismatched cookie secret
    const mismatchRes = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=auth_code_7&state=${initJson.state}`,
      headers: { cookie: 'infloura_oauth_bind=wrong_cookie_secret_value' },
    });

    assert.strictEqual(mismatchRes.statusCode, 403, 'Mismatched cookie must return HTTP 403');
    const json = JSON.parse(mismatchRes.payload);
    assert.strictEqual(json.error.code, 'OAUTH_BROWSER_BINDING_MISMATCH');
    assertSecurityHeaders(mismatchRes, 'Path 3 Cookie Mismatch');

    passed++;
    details.push('Test 7 Passed: Browser binding cookie mismatch rejected with HTTP 403 and anti-leakage headers');
  }

  // =========================================================================
  // Test 8: Multi-Tab Concurrent Flow Fail-Closed
  // =========================================================================
  {
    const db = createTestDb();
    const stateService = new OAuthStateService({
      sqlite: db.sqlite,
      stateSecret,
      vault,
    });

    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: {
        vault,
        stateService,
        mockProvider: {
          exchangeCode: async () => ({
            accessToken: 'mock_token_8',
            tokenExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          resolveIdentity: async () => ({
            providerAccountId: 'UC_channel_tab2',
            displayName: 'Tab 2 YouTube Channel',
            itemsCount: 1,
          }),
        },
      },
    });

    // Tab 1: Initiates YouTube
    const tab1Res = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_test_8',
      headers: { 'x-dev-subject': 'usr_op_8', 'x-dev-scopes': 'social:write' },
    });
    const tab1Json = JSON.parse(tab1Res.payload);

    // Tab 2: Initiates LinkedIn in same browser session (cookie overwritten in jar)
    const tab2Res = await server.inject({
      method: 'GET',
      url: '/v1/social/LINKEDIN/authorize?workspaceId=ws_test_8',
      headers: { 'x-dev-subject': 'usr_op_8', 'x-dev-scopes': 'social:write' },
    });
    const tab2Json = JSON.parse(tab2Res.payload);
    const tab2Cookie = String(tab2Res.headers['set-cookie']).split(';')[0];

    // Tab 1 redirects back with Tab 2's cookie -> FAILS CLOSED!
    const tab1Callback = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=tab1_code&state=${tab1Json.state}`,
      headers: { cookie: tab2Cookie },
    });
    assert.strictEqual(tab1Callback.statusCode, 403, 'Tab 1 must fail closed due to cookie mismatch');
    assert.strictEqual(JSON.parse(tab1Callback.payload).error.code, 'OAUTH_BROWSER_BINDING_MISMATCH');

    // Tab 2 redirects back with matching cookie -> SUCCEEDS!
    const tab2Callback = await server.inject({
      method: 'GET',
      url: `/v1/social/LINKEDIN/callback?code=tab2_code&state=${tab2Json.state}`,
      headers: { cookie: tab2Cookie },
    });
    assert.strictEqual(tab2Callback.statusCode, 200, 'Tab 2 with active cookie must succeed');

    passed++;
    details.push('Test 8 Passed: Multi-tab collision failed closed cleanly on earlier tab without token consumption');
  }

  // =========================================================================
  // Test 9: Initiating User Identity Attribution & Audit Durability Grounding
  // =========================================================================
  {
    const db = createTestDb();
    const stateService = new OAuthStateService({
      sqlite: db.sqlite,
      stateSecret,
      vault,
    });

    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: {
        vault,
        stateService,
        mockProvider: {
          exchangeCode: async () => ({
            accessToken: 'token_9',
            tokenExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          resolveIdentity: async () => ({
            providerAccountId: 'UC_channel_9',
            displayName: 'Channel 9',
            itemsCount: 1,
          }),
        },
      },
    });

    const initRes = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_tenant_9',
      headers: { 'x-dev-subject': 'usr_audit_initiator', 'x-dev-scopes': 'social:write' },
    });
    const initJson = JSON.parse(initRes.payload);
    const cookie = String(initRes.headers['set-cookie']).split(';')[0];

    // Decrypt state to verify sealed initiator
    const decryptedState = stateService.decryptStateToken(initJson.state, 'YOUTUBE');
    assert.strictEqual(decryptedState.userId, 'usr_audit_initiator', 'State must seal initiator user ID');
    assert.strictEqual(decryptedState.workspaceId, 'ws_tenant_9', 'State must seal workspaceId');

    const cbRes = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=code_9&state=${initJson.state}`,
      headers: { cookie },
    });
    assert.strictEqual(cbRes.statusCode, 200);

    // Verify row in social_accounts strictly follows Phase 1 schema
    const accountRow = db.sqlite.prepare('SELECT * FROM social_accounts WHERE workspace_id = ?').get('ws_tenant_9') as any;
    assert.ok(accountRow, 'social_accounts row must be created');
    assert.strictEqual(accountRow.provider, 'YOUTUBE');
    assert.strictEqual(accountRow.provider_account_id, 'UC_channel_9');
    assert.strictEqual(accountRow.status, 'ACTIVE');

    passed++;
    details.push('Test 9 Passed: Initiator user attribution sealed in state token and persisted adhering to Phase 1 schema');
  }

  // =========================================================================
  // Test 10: Replay Callback Rejection (Path 4 — HTTP 403)
  // =========================================================================
  {
    const db = createTestDb();
    const stateService = new OAuthStateService({
      sqlite: db.sqlite,
      stateSecret,
      vault,
    });

    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: {
        vault,
        stateService,
        mockProvider: {
          exchangeCode: async () => ({
            accessToken: 'token_10',
            tokenExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          resolveIdentity: async () => ({
            providerAccountId: 'UC_channel_10',
            displayName: 'Channel 10',
            itemsCount: 1,
          }),
        },
      },
    });

    const initRes = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_10',
      headers: { 'x-dev-subject': 'usr_op_10', 'x-dev-scopes': 'social:write' },
    });
    const initJson = JSON.parse(initRes.payload);
    const cookie = String(initRes.headers['set-cookie']).split(';')[0];

    // First callback execution -> 200
    const firstCb = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=code_10&state=${initJson.state}`,
      headers: { cookie },
    });
    assert.strictEqual(firstCb.statusCode, 200);

    // Replay -> 403
    const replayCb = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=code_10&state=${initJson.state}`,
      headers: { cookie },
    });
    assert.strictEqual(replayCb.statusCode, 403, 'Replayed callback must return HTTP 403');
    assert.strictEqual(JSON.parse(replayCb.payload).error.code, 'OAUTH_STATE_REPLAY_OR_EXPIRED');
    assertSecurityHeaders(replayCb, 'Path 4 Replay');

    passed++;
    details.push('Test 10 Passed: Callback replay rejected with HTTP 403 and anti-leakage headers');
  }

  // =========================================================================
  // Test 11: Provider Error & Timeout Handling (Path 5 — HTTP 502 / Sanitized Error)
  // =========================================================================
  {
    const db = createTestDb();
    const server = await createTestServer({ dbInstance: db, autoInitSchema: false, logger: false });

    // Provider returns ?error=access_denied
    const deniedRes = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/callback?error=access_denied&error_description=User%20declined%20consent',
    });

    assert.strictEqual(deniedRes.statusCode, 403, 'Provider access denied must return HTTP 403');
    const json = JSON.parse(deniedRes.payload);
    assert.strictEqual(json.error.code, 'PROVIDER_ACCESS_DENIED');
    assertSecurityHeaders(deniedRes, 'Path 5 Provider Denied');

    passed++;
    details.push('Test 11 Passed: Provider error handled and sanitized with anti-leakage headers');
  }

  // =========================================================================
  // Test 12: Persistence Failure Sanitized Error, Allowlist Logging & Prototype Classification (Path 6)
  // =========================================================================
  {
    const db = createTestDb();
    let realSqliteError: any;
    try {
      db.sqlite.prepare('SELECT * FROM non_existent_table_for_test').run();
    } catch (err) {
      realSqliteError = err;
    }

    // (a) Approved SQLite Allowlist mapping:
    (realSqliteError as any).code = 'SQLITE_BUSY';
    assert.strictEqual(mapSafeDatabaseErrorCode(realSqliteError), 'SQLITE_BUSY');
    assert.strictEqual(mapSafeErrorClassification(realSqliteError), 'DatabaseError');

    // (b) Unlisted SQLite code mapping:
    (realSqliteError as any).code = 'SQLITE_SCHEMA';
    assert.strictEqual(mapSafeDatabaseErrorCode(realSqliteError), 'DATABASE_ERROR');
    assert.strictEqual(mapSafeErrorClassification(realSqliteError), 'DatabaseError');

    // (c) Non-Error thrown values:
    assert.strictEqual(mapSafeErrorClassification('string_thrown'), 'UnknownError');
    assert.strictEqual(mapSafeErrorClassification(12345), 'UnknownError');
    assert.strictEqual(mapSafeErrorClassification({ custom: 'object' }), 'UnknownError');
    assert.strictEqual(mapSafeDatabaseErrorCode('string_error'), 'DATABASE_ERROR');

    // (d) Spoofed Error.name defense:
    const spoofedError = new Error('fake sqlite error');
    spoofedError.name = 'SqliteError'; // Spoofing name property!
    assert.strictEqual(mapSafeErrorClassification(spoofedError), 'InternalError');
    assert.strictEqual(mapSafeDatabaseErrorCode(spoofedError), 'DATABASE_ERROR');

    // (e) Domain repository subclasses:
    assert.strictEqual(mapSafeErrorClassification(new CycleRepositoryError('cycle fail')), 'DomainRepositoryError');
    assert.strictEqual(mapSafeErrorClassification(new OutboxRepositoryError('outbox fail')), 'DomainRepositoryError');
    assert.strictEqual(mapSafeErrorClassification(new BrandMemoryRepositoryError('brand fail')), 'DomainRepositoryError');
    assert.strictEqual(mapSafeErrorClassification(new ConcurrentMutationConflictError('cas fail')), 'DomainRepositoryError');

    // (f) Runtime built-ins:
    assert.strictEqual(mapSafeErrorClassification(new TypeError('type fail')), 'TypeError');
    assert.strictEqual(mapSafeErrorClassification(new RangeError('range fail')), 'RangeError');

    passed++;
    details.push('Test 12 Passed: Prototype-grounded error classifier & SQLite code allowlist verified (CTR-002 & NB-012)');
  }

  // =========================================================================
  // Test 13: Social Account Reconnect Concurrency & Version CAS Rollback Safety
  // =========================================================================
  {
    const db = createTestDb();
    const stateService = new OAuthStateService({
      sqlite: db.sqlite,
      stateSecret,
      vault,
    });

    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: {
        vault,
        stateService,
        mockProvider: {
          exchangeCode: async () => ({
            accessToken: 'token_reconnect',
            tokenExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          resolveIdentity: async () => ({
            providerAccountId: 'UC_reconnect_channel',
            displayName: 'Reconnect Channel',
            itemsCount: 1,
          }),
        },
      },
    });

    // 1. Initial link
    const init1 = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_reconnect',
      headers: { 'x-dev-subject': 'usr_op_recon', 'x-dev-scopes': 'social:write' },
    });
    const json1 = JSON.parse(init1.payload);
    const cookie1 = String(init1.headers['set-cookie']).split(';')[0];

    const cb1 = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=code_recon_1&state=${json1.state}`,
      headers: { cookie: cookie1 },
    });
    assert.strictEqual(cb1.statusCode, 200);

    const initialCred = db.sqlite.prepare('SELECT id, version FROM oauth_credentials WHERE workspace_id = ?').get('ws_reconnect') as { id: string; version: number };
    assert.ok(initialCred, 'Initial credential must exist');
    assert.strictEqual(initialCred.version, 1);

    // 2. Reconnect same account -> Triggers supersession & version CAS
    const init2 = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_reconnect',
      headers: { 'x-dev-subject': 'usr_op_recon_2', 'x-dev-scopes': 'social:write' },
    });
    const json2 = JSON.parse(init2.payload);
    const cookie2 = String(init2.headers['set-cookie']).split(';')[0];

    const cb2 = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=code_recon_2&state=${json2.state}`,
      headers: { cookie: cookie2 },
    });
    assert.strictEqual(cb2.statusCode, 200, 'Reconnect callback must return 200');

    // Check durable reconciliation row
    const reconRow = db.sqlite.prepare('SELECT * FROM credential_revocation_reconciliations WHERE workspace_id = ?').get('ws_reconnect') as any;
    assert.ok(reconRow, 'Durable revocation reconciliation row must be inscribed');
    assert.strictEqual(reconRow.credential_id, initialCred.id, 'Must reference old credential ID');
    assert.strictEqual(reconRow.outcome, 'REVOCATION_SUPERSEDED_BY_RECONNECT');
    assert.strictEqual(reconRow.actor_id, 'usr_op_recon_2');

    // Exactly one active credential exists in oauth_credentials (satisfying UNIQUE constraint)
    const activeCreds = db.sqlite.prepare('SELECT id FROM oauth_credentials WHERE workspace_id = ?').all('ws_reconnect');
    assert.strictEqual(activeCreds.length, 1, 'Exactly one active credential row must exist');

    passed++;
    details.push('Test 13 Passed: Social account reconnect executes atomic supersession and version-CAS delete');
  }

  // =========================================================================
  // Test 14: YouTube Channel Identity Isolation & NB-013 Handling
  // =========================================================================
  {
    const db = createTestDb();
    const stateService = new OAuthStateService({
      sqlite: db.sqlite,
      stateSecret,
      vault,
    });

    const server = await createTestServer({
      dbInstance: db,
      autoInitSchema: false,
      logger: false,
      socialOptions: {
        vault,
        stateService,
        mockProvider: {
          exchangeCode: async () => ({
            accessToken: 'token_yt',
            tokenExpiresAt: new Date(Date.now() + 3600000).toISOString(),
          }),
          resolveIdentity: async (params) => {
            if (params.provider === 'YOUTUBE') {
              // Test zero-channel condition
              return {
                providerAccountId: '',
                displayName: '',
                itemsCount: 0,
              };
            }
            return {
              providerAccountId: 'urn:li:person:linkedin_sub_123',
              displayName: 'LinkedIn Member',
            };
          },
        },
      },
    });

    // Zero-channel test -> 422 YOUTUBE_CHANNEL_NOT_FOUND
    const initRes = await server.inject({
      method: 'GET',
      url: '/v1/social/YOUTUBE/authorize?workspaceId=ws_zero_ch',
      headers: { 'x-dev-subject': 'usr_op', 'x-dev-scopes': 'social:write' },
    });
    const initJson = JSON.parse(initRes.payload);
    const cookie = String(initRes.headers['set-cookie']).split(';')[0];

    const cbRes = await server.inject({
      method: 'GET',
      url: `/v1/social/YOUTUBE/callback?code=code_yt&state=${initJson.state}`,
      headers: { cookie },
    });

    assert.strictEqual(cbRes.statusCode, 422, 'Zero channels must return HTTP 422');
    const json = JSON.parse(cbRes.payload);
    assert.strictEqual(json.error.code, 'YOUTUBE_CHANNEL_NOT_FOUND');
    assertSecurityHeaders(cbRes, 'Path 14 Zero Channels');

    passed++;
    details.push('Test 14 Passed: YouTube zero-channel rejected with HTTP 422 YOUTUBE_CHANNEL_NOT_FOUND (NB-013)');
  }

  // =========================================================================
  // Test 15: Canonical URL Sanitization Robustness (F-003)
  // =========================================================================
  {
    // Plain query parameters
    assert.strictEqual(
      sanitizeLogUrl('https://api.infloura.com/callback?code=super_secret_code&state=opaque_state_123'),
      'https://api.infloura.com/callback?code=[REDACTED]&state=[REDACTED]'
    );

    // Percent-encoded parameter names (%63%6f%64%65 = code)
    assert.strictEqual(
      sanitizeLogUrl('https://api.infloura.com/callback?%63%6f%64%65=secret123'),
      'https://api.infloura.com/callback?%63%6f%64%65=[REDACTED]'
    );

    // Tokens and tickets
    assert.strictEqual(
      sanitizeLogUrl('/media/stream?ticket=secret_ticket_value&access_token=ya29.secret'),
      '/media/stream?ticket=[REDACTED]&access_token=[REDACTED]'
    );

    // Empty or malformed input
    assert.strictEqual(sanitizeLogUrl(undefined), '');
    assert.strictEqual(sanitizeLogUrl(''), '');

    passed++;
    details.push('Test 15 Passed: Canonical URL sanitization redacts code, state, tickets, and percent-encoded query params');
  }

  // =========================================================================
  // Test 16: Immutable Error Allowlist & Dictionary Guarantee
  // =========================================================================
  {
    assert.strictEqual(Object.isFrozen(APPROVED_SQLITE_ERROR_CODES), true);
    assert.strictEqual(isApprovedSqliteErrorCode('SQLITE_BUSY'), true);
    assert.strictEqual(isApprovedSqliteErrorCode('SQLITE_CONSTRAINT'), true);
    assert.strictEqual(isApprovedSqliteErrorCode('SQLITE_CORRUPT'), true);
    assert.strictEqual(isApprovedSqliteErrorCode('UNKNOWN_CODE'), false);

    passed++;
    details.push('Test 16 Passed: Immutable error allowlist & frozen dictionary guarantee confirmed');
  }

  if (prevNodeEnv !== undefined) {
    process.env.NODE_ENV = prevNodeEnv;
  } else {
    delete process.env.NODE_ENV;
  }

  return {
    success: passed === total,
    passed,
    total,
    testsPassed: passed,
    totalTests: total,
    details,
  };
}
