import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer, PRODUCTION_ALLOWED_HEADERS, DEVELOPMENT_ALLOWED_HEADERS } from './server.js';
import {
  validateOrigin,
  resolveAllowedCorsOrigins,
  DEFAULT_DEVELOPMENT_ORIGINS,
  loadConfig,
  type EnvConfig,
} from './config/index.js';

export interface Step69CorsSecurityResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

export async function runStep69CorsSecurityTests(): Promise<Step69CorsSecurityResult> {
  console.log('\nRunning Step 69: CORS Security Policy & Fail-Closed Origin Enforcement Suite...\n');

  let passed = 0;
  const total = 24;

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);
  const context = createApplicationContext({ dbInstance });

  // Store original process.env to restore in finally block
  const originalApiKey = process.env['INFLOURA_API_KEY'];
  const originalNodeEnv = process.env['NODE_ENV'];
  const originalCorsOrigins = process.env['INFLOURA_CORS_ALLOWED_ORIGINS'];
  const originalTicketSecret = process.env['INFLOURA_MEDIA_TICKET_SECRET'];

  let prodApp: Awaited<ReturnType<typeof buildServer>> | null = null;

  try {
    // -------------------------------------------------------------------------
    // TC-01: Origin Validation - Trailing slash strict rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('https://infloura-staging.onrender.com/', true);
        },
        /Invalid CORS origin format.*trailing slashes/,
        'TC-01: validateOrigin must strictly reject trailing slashes'
      );
      passed++;
      console.log('  [PASS] TC-01: Trailing slash strictly rejected');
    }

    // -------------------------------------------------------------------------
    // TC-02: Origin Validation - Subpath strict rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('https://infloura-staging.onrender.com/ui', true);
        },
        /Invalid CORS origin format.*paths/,
        'TC-02: validateOrigin must strictly reject subpaths'
      );
      passed++;
      console.log('  [PASS] TC-02: Subpath strictly rejected');
    }

    // -------------------------------------------------------------------------
    // TC-03: Origin Validation - Query string strict rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('https://infloura-staging.onrender.com?q=1', true);
        },
        /Invalid CORS origin format.*queries/,
        'TC-03: validateOrigin must strictly reject query parameters'
      );
      passed++;
      console.log('  [PASS] TC-03: Query string strictly rejected');
    }

    // -------------------------------------------------------------------------
    // TC-04: Origin Validation - Hash fragment strict rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('https://infloura-staging.onrender.com#top', true);
        },
        /Invalid CORS origin format.*fragments/,
        'TC-04: validateOrigin must strictly reject hash fragments'
      );
      passed++;
      console.log('  [PASS] TC-04: Hash fragment strictly rejected');
    }

    // -------------------------------------------------------------------------
    // TC-05: Origin Validation - User credentials strict rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('https://user:pass@infloura-staging.onrender.com', true);
        },
        /Invalid CORS origin format.*credentials/,
        'TC-05: validateOrigin must strictly reject embedded user credentials'
      );
      passed++;
      console.log('  [PASS] TC-05: User credentials strictly rejected');
    }

    // -------------------------------------------------------------------------
    // TC-06: Origin Validation - Wildcard strict rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('*', true);
        },
        /Wildcard origins are strictly prohibited/,
        'TC-06: validateOrigin must strictly reject wildcard "*"'
      );
      assert.throws(
        () => {
          validateOrigin('https://*.onrender.com', true);
        },
        /Wildcard origins are strictly prohibited/,
        'TC-06: validateOrigin must strictly reject wildcard subdomains'
      );
      passed++;
      console.log('  [PASS] TC-06: Wildcard origins strictly rejected');
    }

    // -------------------------------------------------------------------------
    // TC-07: Origin Validation - Unsupported protocol rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('ftp://infloura.com', false);
        },
        /Unsupported CORS protocol/,
        'TC-07: validateOrigin must reject ftp protocol'
      );
      assert.throws(
        () => {
          validateOrigin('ws://infloura.com', false);
        },
        /Unsupported CORS protocol/,
        'TC-07: validateOrigin must reject ws protocol'
      );
      passed++;
      console.log('  [PASS] TC-07: Unsupported protocol rejected');
    }

    // -------------------------------------------------------------------------
    // TC-08: Origin Validation - Malformed hostname rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('not-a-valid-uri', false);
        },
        /Malformed CORS origin URI/,
        'TC-08: validateOrigin must reject non-URI strings'
      );
      assert.throws(
        () => {
          validateOrigin('https://in valid.com', false);
        },
        /Malformed CORS origin URI/,
        'TC-08: validateOrigin must reject hostname containing spaces'
      );
      passed++;
      console.log('  [PASS] TC-08: Malformed hostname rejected');
    }

    // -------------------------------------------------------------------------
    // TC-09: Origin Validation - Port out of bounds rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          validateOrigin('https://localhost:99999', false);
        },
        /Invalid port number/,
        'TC-09: validateOrigin must reject port > 65535'
      );
      assert.throws(
        () => {
          validateOrigin('https://localhost:0', false);
        },
        /Invalid port number/,
        'TC-09: validateOrigin must reject port 0'
      );
      passed++;
      console.log('  [PASS] TC-09: Port out of bounds rejected');
    }

    // -------------------------------------------------------------------------
    // TC-10: Origin Validation - Comma formatting error rejection
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          resolveAllowedCorsOrigins('https://infloura-staging.onrender.com,', 'production');
        },
        /CORS origin entry cannot be empty/,
        'TC-10: resolveAllowedCorsOrigins must reject trailing commas'
      );
      assert.throws(
        () => {
          resolveAllowedCorsOrigins('https://a.com,,https://b.com', 'development');
        },
        /CORS origin entry cannot be empty/,
        'TC-10: resolveAllowedCorsOrigins must reject double commas'
      );
      passed++;
      console.log('  [PASS] TC-10: Comma formatting errors rejected');
    }

    // -------------------------------------------------------------------------
    // TC-11: Origin Validation - Mixed invalid list fail-closed
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          resolveAllowedCorsOrigins('https://infloura-staging.onrender.com, not-an-origin', 'production');
        },
        /Malformed CORS origin URI/,
        'TC-11: resolveAllowedCorsOrigins must fail closed if any entry in list is invalid'
      );
      passed++;
      console.log('  [PASS] TC-11: Mixed invalid list fails closed');
    }

    // -------------------------------------------------------------------------
    // TC-12: Production Gate - Missing INFLOURA_CORS_ALLOWED_ORIGINS fail-closed
    // -------------------------------------------------------------------------
    {
      delete process.env['INFLOURA_CORS_ALLOWED_ORIGINS'];
      assert.throws(
        () => {
          loadConfig({
            NODE_ENV: 'production',
            INFLOURA_MEDIA_TICKET_SECRET: 'a'.repeat(32),
            INFLOURA_CORS_ALLOWED_ORIGINS: undefined,
          });
        },
        /INFLOURA_CORS_ALLOWED_ORIGINS must be explicitly configured in production/,
        'TC-12: loadConfig must throw when INFLOURA_CORS_ALLOWED_ORIGINS is missing in production'
      );
      passed++;
      console.log('  [PASS] TC-12: Missing production CORS env var fails closed');
    }

    // -------------------------------------------------------------------------
    // TC-13: Production Gate - Plaintext HTTP rejected in production
    // -------------------------------------------------------------------------
    {
      assert.throws(
        () => {
          loadConfig({
            NODE_ENV: 'production',
            INFLOURA_MEDIA_TICKET_SECRET: 'a'.repeat(32),
            INFLOURA_CORS_ALLOWED_ORIGINS: 'http://infloura-staging.onrender.com',
          });
        },
        /Insecure CORS origin protocol.*production/,
        'TC-13: loadConfig must reject http: protocol in production'
      );
      passed++;
      console.log('  [PASS] TC-13: Plaintext HTTP rejected in production');
    }

    // -------------------------------------------------------------------------
    // TC-14: Dev Fallback - Unset origins fall back to 4 loopback origins
    // -------------------------------------------------------------------------
    {
      const devOrigins = resolveAllowedCorsOrigins(undefined, 'development');
      assert.strictEqual(devOrigins.length, 4, 'TC-14: must return exactly 4 default dev origins');
      assert.ok(devOrigins.includes('http://localhost:5173'), 'TC-14: must include http://localhost:5173');
      assert.ok(devOrigins.includes('http://127.0.0.1:5173'), 'TC-14: must include http://127.0.0.1:5173');
      assert.ok(devOrigins.includes('http://localhost:4000'), 'TC-14: must include http://localhost:4000');
      assert.ok(devOrigins.includes('http://127.0.0.1:4000'), 'TC-14: must include http://127.0.0.1:4000');
      assert.deepStrictEqual(devOrigins, DEFAULT_DEVELOPMENT_ORIGINS);
      passed++;
      console.log('  [PASS] TC-14: Development fallback resolves strictly to 4 loopback origins');
    }

    // -------------------------------------------------------------------------
    // TC-15: Dev Override - Explicit development origin override
    // -------------------------------------------------------------------------
    {
      const customDevOrigins = resolveAllowedCorsOrigins('http://localhost:3000', 'development');
      assert.deepStrictEqual(customDevOrigins, ['http://localhost:3000']);
      assert.ok(!customDevOrigins.includes('http://localhost:5173'), 'TC-15: must not include unconfigured ports');
      passed++;
      console.log('  [PASS] TC-15: Explicit development override configured cleanly');
    }

    // -------------------------------------------------------------------------
    // TC-16: Multi-Origin - Multiple production origins parsed and deduplicated
    // -------------------------------------------------------------------------
    {
      const multiOrigins = resolveAllowedCorsOrigins(
        'https://infloura-staging.onrender.com, https://infloura-backup.onrender.com, https://infloura-staging.onrender.com',
        'production'
      );
      assert.strictEqual(multiOrigins.length, 2, 'TC-16: duplicate origin must be deduplicated');
      assert.ok(multiOrigins.includes('https://infloura-staging.onrender.com'));
      assert.ok(multiOrigins.includes('https://infloura-backup.onrender.com'));
      passed++;
      console.log('  [PASS] TC-16: Multi-origin comma list parsed and deduplicated');
    }

    // -------------------------------------------------------------------------
    // Initialize Production Fastify Server for Network / CORS Tests (TC-17 to TC-24)
    // -------------------------------------------------------------------------
    const testAdminKey = 'step69_secret_admin_key_for_test!';
    process.env['INFLOURA_API_KEY'] = testAdminKey;

    const prodConfig: EnvConfig = {
      PORT: 4000,
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      INFLOURA_DB_PATH: ':memory:',
      LOG_LEVEL: 'silent',
      INFLOURA_MEDIA_TICKET_SECRET: 'test_secret_step69_valid_32_characters_long!',
      INFLOURA_CORS_ALLOWED_ORIGINS: 'https://infloura-staging.onrender.com',
    };

    prodApp = await buildServer({
      config: prodConfig,
      context,
      autoInitSchema: false,
      logger: false,
    });

    // -------------------------------------------------------------------------
    // TC-17: HTTP Response - Approved origin simple GET returns matching ACAO and omits ACAC
    // -------------------------------------------------------------------------
    {
      const res = await prodApp.inject({
        method: 'GET',
        url: '/health',
        headers: {
          origin: 'https://infloura-staging.onrender.com',
        },
      });

      assert.strictEqual(res.statusCode, 200, 'TC-17: approved origin GET must return 200');
      assert.strictEqual(
        res.headers['access-control-allow-origin'],
        'https://infloura-staging.onrender.com',
        'TC-17: Access-Control-Allow-Origin must match approved origin'
      );
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
        'TC-17: Access-Control-Allow-Credentials must be absent'
      );
      passed++;
      console.log('  [PASS] TC-17: Approved origin simple GET returns matching ACAO and omits ACAC');
    }

    // -------------------------------------------------------------------------
    // TC-18: HTTP Response - Unapproved origin simple GET omits ACAO and ACAC
    // -------------------------------------------------------------------------
    {
      const res = await prodApp.inject({
        method: 'GET',
        url: '/health',
        headers: {
          origin: 'https://evil.com',
        },
      });

      assert.strictEqual(res.statusCode, 200, 'TC-18: request should complete with 200');
      assert.strictEqual(
        res.headers['access-control-allow-origin'],
        undefined,
        'TC-18: Access-Control-Allow-Origin must be ABSENT for unapproved origin'
      );
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
        'TC-18: Access-Control-Allow-Credentials must be ABSENT'
      );
      passed++;
      console.log('  [PASS] TC-18: Unapproved origin simple GET omits ACAO and ACAC');
    }

    // -------------------------------------------------------------------------
    // TC-19: HTTP Response - Direct / same-origin GET without Origin header
    // -------------------------------------------------------------------------
    {
      const res = await prodApp.inject({
        method: 'GET',
        url: '/health',
      });

      assert.strictEqual(res.statusCode, 200, 'TC-19: direct GET must return 200');
      const body = JSON.parse(res.payload);
      assert.ok(typeof body === 'object' && body !== null, 'TC-19: normal response payload returned');
      assert.strictEqual(
        res.headers['access-control-allow-origin'],
        undefined,
        'TC-19: Access-Control-Allow-Origin must be ABSENT for direct request'
      );
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
        'TC-19: Access-Control-Allow-Credentials must be ABSENT'
      );
      passed++;
      console.log('  [PASS] TC-19: Same-origin / direct GET succeeds with normal payload and omits ACAO/ACAC');
    }

    // -------------------------------------------------------------------------
    // TC-20: Preflight - Approved origin preflight OPTIONS returns matching ACAO and static headers
    // -------------------------------------------------------------------------
    {
      const res = await prodApp.inject({
        method: 'OPTIONS',
        url: '/v1/trends',
        headers: {
          origin: 'https://infloura-staging.onrender.com',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type, authorization, x-api-key, x-correlation-id',
        },
      });

      assert.strictEqual(res.statusCode, 204, 'TC-20: approved preflight must return 204');
      assert.strictEqual(
        res.headers['access-control-allow-origin'],
        'https://infloura-staging.onrender.com',
        'TC-20: Access-Control-Allow-Origin must match approved origin'
      );
      assert.strictEqual(
        res.headers['access-control-allow-headers'],
        'Content-Type, Authorization, x-api-key, x-correlation-id',
        'TC-20: Access-Control-Allow-Headers must return exact static production allowed headers'
      );
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
        'TC-20: Access-Control-Allow-Credentials must be ABSENT'
      );
      passed++;
      console.log('  [PASS] TC-20: Approved origin preflight OPTIONS authorizes exact production headers');
    }

    // -------------------------------------------------------------------------
    // TC-21: Preflight - Unapproved origin preflight OPTIONS omits ACAO and ACAC
    // -------------------------------------------------------------------------
    {
      const res = await prodApp.inject({
        method: 'OPTIONS',
        url: '/v1/trends',
        headers: {
          origin: 'https://evil.com',
          'access-control-request-method': 'POST',
        },
      });

      assert.strictEqual(res.statusCode, 204, 'TC-21: preflight endpoint responds with 204');
      assert.strictEqual(
        res.headers['access-control-allow-origin'],
        undefined,
        'TC-21: Access-Control-Allow-Origin must be ABSENT for unapproved preflight'
      );
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
        'TC-21: Access-Control-Allow-Credentials must be ABSENT'
      );
      passed++;
      console.log('  [PASS] TC-21: Unapproved origin preflight OPTIONS omits ACAO and ACAC');
    }

    // -------------------------------------------------------------------------
    // TC-22: Authenticated CORS - Approved origin Bearer-authenticated request succeeds under credentials: false
    // -------------------------------------------------------------------------
    {
      const res = await prodApp.inject({
        method: 'GET',
        url: '/v1/auth/me',
        headers: {
          origin: 'https://infloura-staging.onrender.com',
          authorization: `Bearer ${testAdminKey}`,
        },
      });

      assert.strictEqual(res.statusCode, 200, 'TC-22: Bearer authenticated request must return 200');
      const body = JSON.parse(res.payload);
      assert.strictEqual(body.success, true, 'TC-22: response must indicate success');
      assert.strictEqual(body.data.role, 'ADMIN', 'TC-22: role must be resolved as ADMIN');
      assert.strictEqual(
        res.headers['access-control-allow-origin'],
        'https://infloura-staging.onrender.com',
        'TC-22: Access-Control-Allow-Origin must match approved origin'
      );
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
        'TC-22: Access-Control-Allow-Credentials must be ABSENT under credentials: false'
      );
      passed++;
      console.log('  [PASS] TC-22: Approved origin Bearer-authenticated GET succeeds under credentials: false');
    }

    // -------------------------------------------------------------------------
    // TC-23: Preflight Security Gate - Production preflight omits development headers
    // -------------------------------------------------------------------------
    {
      const res = await prodApp.inject({
        method: 'OPTIONS',
        url: '/v1/trends',
        headers: {
          origin: 'https://infloura-staging.onrender.com',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'x-dev-subject, x-dev-scopes',
        },
      });

      assert.strictEqual(res.statusCode, 204, 'TC-23: preflight returns 204');
      assert.strictEqual(
        res.headers['access-control-allow-origin'],
        'https://infloura-staging.onrender.com',
        'TC-23: Access-Control-Allow-Origin returned for approved origin'
      );
      const allowHeaders = (res.headers['access-control-allow-headers'] as string) || '';
      assert.strictEqual(
        allowHeaders,
        PRODUCTION_ALLOWED_HEADERS.join(', '),
        'TC-23: Access-Control-Allow-Headers must be strictly the 4 production allowed headers'
      );
      assert.ok(!allowHeaders.includes('x-dev-subject'), 'TC-23: x-dev-subject must NOT be authorized');
      assert.ok(!allowHeaders.includes('x-dev-scopes'), 'TC-23: x-dev-scopes must NOT be authorized');
      assert.ok(DEVELOPMENT_ALLOWED_HEADERS.includes('x-dev-subject'), 'DEVELOPMENT_ALLOWED_HEADERS includes x-dev-subject');
      assert.ok(DEVELOPMENT_ALLOWED_HEADERS.includes('x-dev-scopes'), 'DEVELOPMENT_ALLOWED_HEADERS includes x-dev-scopes');
      assert.strictEqual(
        res.headers['access-control-allow-credentials'],
        undefined,
        'TC-23: Access-Control-Allow-Credentials must be ABSENT'
      );
      passed++;
      console.log('  [PASS] TC-23: Production CORS preflight strictly omits development authentication headers');
    }

    // -------------------------------------------------------------------------
    // TC-24: Production Auth Guard - Real production authenticator chain rejects dev-only headers
    // -------------------------------------------------------------------------
    {
      // Request sent with ONLY dev bypass headers (no Bearer token or x-api-key)
      // Must use the production server with its real production authenticator chain
      const res = await prodApp.inject({
        method: 'GET',
        url: '/v1/auth/me',
        headers: {
          'x-dev-subject': 'operator_local',
          'x-dev-scopes': '*',
        },
      });

      assert.strictEqual(res.statusCode, 401, 'TC-24: dev bypass headers in production must yield 401');
      const body = JSON.parse(res.payload);
      assert.strictEqual(body.success, false, 'TC-24: success must be false');
      assert.strictEqual(
        body.error?.code,
        'UNAUTHORIZED',
        'TC-24: error code must be exactly UNAUTHORIZED'
      );
      assert.strictEqual(
        body.error?.message,
        'Authentication is required to access this resource',
        'TC-24: error message must state authentication is required'
      );
      passed++;
      console.log('  [PASS] TC-24: Production authentication rejects dev headers with 401 UNAUTHORIZED');
    }

    console.log(`\nStep 69 CORS Security Suite: ${passed}/${total} test cases passed (100%).\n`);
    return {
      success: true,
      testsPassed: passed,
      totalTests: total,
    };
  } finally {
    if (prodApp) {
      await prodApp.close();
    }
    // Restore environment variables
    if (originalApiKey !== undefined) {
      process.env['INFLOURA_API_KEY'] = originalApiKey;
    } else {
      delete process.env['INFLOURA_API_KEY'];
    }
    if (originalNodeEnv !== undefined) {
      process.env['NODE_ENV'] = originalNodeEnv;
    } else {
      delete process.env['NODE_ENV'];
    }
    if (originalCorsOrigins !== undefined) {
      process.env['INFLOURA_CORS_ALLOWED_ORIGINS'] = originalCorsOrigins;
    } else {
      delete process.env['INFLOURA_CORS_ALLOWED_ORIGINS'];
    }
    if (originalTicketSecret !== undefined) {
      process.env['INFLOURA_MEDIA_TICKET_SECRET'] = originalTicketSecret;
    } else {
      delete process.env['INFLOURA_MEDIA_TICKET_SECRET'];
    }
  }
}

if (
  process.argv[1]?.endsWith('test-step69-cors-security.ts') ||
  process.argv[1]?.endsWith('test-step69-cors-security.js')
) {
  runStep69CorsSecurityTests()
    .then((result) => {
      console.log('Step 69 Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 69 Tests FAILED:', err);
      process.exit(1);
    });
}
