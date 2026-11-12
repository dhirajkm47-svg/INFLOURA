import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { buildServer } from './server.js';
import { loadConfig, EnvConfigSchema } from './config/index.js';
import { createRepositories } from './plugins/container.js';
import { DevAuthenticator } from './security/index.js';

/**
 * Dedicated Security & Authorization Test Suite
 */
export async function runSecurityTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-sec-db');
  const testDbPath = path.join(testDir, `sec-test-${Date.now()}.db`);

  const dbInstance = createDatabaseClient({
    dbPath: testDbPath,
    wal: true,
  });

  initializeSchema(dbInstance);
  const repositories = createRepositories(dbInstance);

  const config = loadConfig({
    INFLOURA_DB_PATH: testDbPath,
    LOG_LEVEL: 'silent',
    NODE_ENV: 'test',
  });

  const app = await buildServer({
    config,
    dbInstance,
    repositories,
    logger: false,
    autoInitSchema: false,
  });

  let testsPassed = 0;
  const totalTests = 18;

  try {
    // 1. GET /v1/health works without authentication (200 OK)
    const resHealth = await app.inject({
      method: 'GET',
      url: '/v1/health',
    });
    if (resHealth.statusCode !== 200) {
      throw new Error(`Sec Test 1 Failed: Health expected 200, got ${resHealth.statusCode}`);
    }
    testsPassed++;

    // 2. Protected GET route without authentication returns 401
    const resUnauthGet = await app.inject({
      method: 'GET',
      url: '/v1/trends',
    });
    if (resUnauthGet.statusCode !== 401) {
      throw new Error(`Sec Test 2 Failed: Unauthenticated GET expected 401, got ${resUnauthGet.statusCode}`);
    }
    const unauthGetBody = resUnauthGet.json();
    if (unauthGetBody.error?.code !== 'UNAUTHORIZED') {
      throw new Error(`Sec Test 2 Failed: Error code was not UNAUTHORIZED: ${resUnauthGet.body}`);
    }
    testsPassed++;

    // 3. Protected POST route without authentication returns 401
    const resUnauthPost = await app.inject({
      method: 'POST',
      url: '/v1/trends',
      payload: { topic: 'test' },
    });
    if (resUnauthPost.statusCode !== 401) {
      throw new Error(`Sec Test 3 Failed: Unauthenticated POST expected 401, got ${resUnauthPost.statusCode}`);
    }
    testsPassed++;

    // 4. Authenticated identity with the correct scope can access the route (200 OK)
    const resAuthGet = await app.inject({
      method: 'GET',
      url: '/v1/trends',
      headers: {
        'x-dev-subject': 'test_reader',
        'x-dev-scopes': 'trends:read',
      },
    });
    if (resAuthGet.statusCode !== 200) {
      throw new Error(`Sec Test 4 Failed: Authenticated GET with correct scope expected 200, got ${resAuthGet.statusCode}`);
    }
    testsPassed++;

    // 5. Authenticated identity without the required scope receives 403 Forbidden
    const resForbiddenPost = await app.inject({
      method: 'POST',
      url: '/v1/trends',
      headers: {
        'x-dev-subject': 'read_only_user',
        'x-dev-scopes': 'trends:read', // Missing 'trends:write'
      },
      payload: { topic: 'test' },
    });
    if (resForbiddenPost.statusCode !== 403) {
      throw new Error(`Sec Test 5 Failed: Authenticated POST without write scope expected 403, got ${resForbiddenPost.statusCode}`);
    }
    const forbiddenBody = resForbiddenPost.json();
    if (forbiddenBody.error?.code !== 'FORBIDDEN') {
      throw new Error(`Sec Test 5 Failed: Error code was not FORBIDDEN: ${resForbiddenPost.body}`);
    }
    testsPassed++;

    // 6. Different scopes are enforced independently
    const resWrongScopeGet = await app.inject({
      method: 'GET',
      url: '/v1/opportunities',
      headers: {
        'x-dev-subject': 'trends_only_user',
        'x-dev-scopes': 'trends:read,trends:write', // Missing 'opportunities:read'
      },
    });
    if (resWrongScopeGet.statusCode !== 403) {
      throw new Error(`Sec Test 6 Failed: Independent scope check expected 403, got ${resWrongScopeGet.statusCode}`);
    }
    testsPassed++;

    // 7. Development/test authentication cannot be enabled in production mode
    const prodAuthenticator = new DevAuthenticator({ nodeEnv: 'production' });
    const prodApp = await buildServer({
      config: { ...config, NODE_ENV: 'production' },
      dbInstance,
      repositories,
      authenticator: prodAuthenticator,
      logger: false,
      autoInitSchema: false,
    });

    const resProdAttempt = await prodApp.inject({
      method: 'GET',
      url: '/v1/trends',
      headers: {
        'x-dev-subject': 'attacker',
        'x-dev-scopes': '*',
      },
    });
    if (resProdAttempt.statusCode !== 401) {
      throw new Error(`Sec Test 7 Failed: Dev auth in production expected 401, got ${resProdAttempt.statusCode}`);
    }
    await prodApp.close();
    testsPassed++;

    // 8. Authentication failures do not expose credentials/secrets
    if (
      JSON.stringify(unauthGetBody).includes('password') ||
      JSON.stringify(unauthGetBody).includes('secret') ||
      JSON.stringify(unauthGetBody).includes('token')
    ) {
      throw new Error(`Sec Test 8 Failed: Auth error response leaked sensitive tokens/secrets`);
    }
    testsPassed++;

    // 9. Authorization failures do not expose internal implementation details
    if (
      JSON.stringify(forbiddenBody).includes('stack') ||
      JSON.stringify(forbiddenBody).includes('better-sqlite3') ||
      JSON.stringify(forbiddenBody).includes('drizzle')
    ) {
      throw new Error(`Sec Test 9 Failed: Forbidden response leaked internal details`);
    }
    testsPassed++;

    // 10. Bearer dev token authentication works with wildcard '*' scope
    const resBearerWildcard = await app.inject({
      method: 'GET',
      url: '/v1/trends',
      headers: {
        authorization: 'Bearer dev:admin_user:*',
      },
    });
    if (resBearerWildcard.statusCode !== 200) {
      throw new Error(`Sec Test 10 Failed: Bearer dev token with wildcard expected 200, got ${resBearerWildcard.statusCode}: ${resBearerWildcard.body}`);
    }
    testsPassed++;

    // 11. CORS: Hostile origin (https://evil.com) on public endpoint does NOT receive Access-Control-Allow-Origin
    const resEvilCorsHealth = await app.inject({
      method: 'GET',
      url: '/v1/health',
      headers: {
        origin: 'https://evil.com',
      },
    });
    if (resEvilCorsHealth.statusCode !== 200) {
      throw new Error(`Sec Test 11 Failed: Health expected 200, got ${resEvilCorsHealth.statusCode}`);
    }
    if (resEvilCorsHealth.headers['access-control-allow-origin'] !== undefined) {
      throw new Error(
        `Sec Test 11 Failed: Untrusted origin received Access-Control-Allow-Origin header: ${resEvilCorsHealth.headers['access-control-allow-origin']}`
      );
    }
    testsPassed++;

    // 12. CORS: Hostile preflight (OPTIONS with https://evil.com) is rejected without CORS approval
    const resEvilPreflight = await app.inject({
      method: 'OPTIONS',
      url: '/v1/trends',
      headers: {
        origin: 'https://evil.com',
        'access-control-request-method': 'POST',
      },
    });
    if (resEvilPreflight.headers['access-control-allow-origin'] !== undefined) {
      throw new Error(
        `Sec Test 12 Failed: Untrusted origin preflight received Access-Control-Allow-Origin: ${resEvilPreflight.headers['access-control-allow-origin']}`
      );
    }
    testsPassed++;

    // 13. CORS: Hostile origin on protected endpoint does NOT receive Access-Control-Allow-Origin
    const resEvilProtected = await app.inject({
      method: 'GET',
      url: '/v1/trends',
      headers: {
        origin: 'https://evil.com',
      },
    });
    if (resEvilProtected.statusCode !== 401) {
      throw new Error(`Sec Test 13 Failed: Expected 401, got ${resEvilProtected.statusCode}`);
    }
    if (resEvilProtected.headers['access-control-allow-origin'] !== undefined) {
      throw new Error(
        `Sec Test 13 Failed: Untrusted origin received Access-Control-Allow-Origin on 401: ${resEvilProtected.headers['access-control-allow-origin']}`
      );
    }
    testsPassed++;

    // 14. CORS: Approved development origin (http://localhost:5173) receives valid CORS headers
    const resApprovedDevCors = await app.inject({
      method: 'GET',
      url: '/v1/health',
      headers: {
        origin: 'http://localhost:5173',
      },
    });
    if (resApprovedDevCors.statusCode !== 200) {
      throw new Error(`Sec Test 14 Failed: Expected 200, got ${resApprovedDevCors.statusCode}`);
    }
    if (resApprovedDevCors.headers['access-control-allow-origin'] !== 'http://localhost:5173') {
      throw new Error(
        `Sec Test 14 Failed: Expected Access-Control-Allow-Origin 'http://localhost:5173', got '${resApprovedDevCors.headers['access-control-allow-origin']}'`
      );
    }
    if (resApprovedDevCors.headers['access-control-allow-credentials'] !== 'true') {
      throw new Error(`Sec Test 14 Failed: Expected Access-Control-Allow-Credentials 'true'`);
    }
    testsPassed++;

    // 15. CORS: Approved preflight receives allowed methods and requested headers
    const resApprovedPreflight = await app.inject({
      method: 'OPTIONS',
      url: '/v1/trends',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type,x-api-key',
      },
    });
    if (resApprovedPreflight.headers['access-control-allow-origin'] !== 'http://localhost:5173') {
      throw new Error(
        `Sec Test 15 Failed: Preflight expected Access-Control-Allow-Origin 'http://localhost:5173', got '${resApprovedPreflight.headers['access-control-allow-origin']}'`
      );
    }
    const allowMethods = String(resApprovedPreflight.headers['access-control-allow-methods'] || '');
    if (!allowMethods.includes('POST')) {
      throw new Error(`Sec Test 15 Failed: Preflight expected POST in methods, got '${allowMethods}'`);
    }
    const allowHeaders = String(resApprovedPreflight.headers['access-control-allow-headers'] || '').toLowerCase();
    if (!allowHeaders.includes('authorization') || !allowHeaders.includes('content-type')) {
      throw new Error(`Sec Test 15 Failed: Preflight expected authorization/content-type in headers, got '${allowHeaders}'`);
    }
    testsPassed++;

    // 16. CORS: Missing Origin header (same-origin, curl, server-to-server) proceeds without CORS headers
    const resNoOrigin = await app.inject({
      method: 'GET',
      url: '/v1/health',
    });
    if (resNoOrigin.statusCode !== 200) {
      throw new Error(`Sec Test 16 Failed: Expected 200, got ${resNoOrigin.statusCode}`);
    }
    if (resNoOrigin.headers['access-control-allow-origin'] !== undefined) {
      throw new Error(
        `Sec Test 16 Failed: Expected no Access-Control-Allow-Origin header for request without Origin, got '${resNoOrigin.headers['access-control-allow-origin']}'`
      );
    }
    testsPassed++;

    // 17. CORS: Production mode strictly enforces custom allowlist and excludes dev defaults
    const prodCorsApp = await buildServer({
      config: {
        ...config,
        NODE_ENV: 'production',
        INFLOURA_MEDIA_TICKET_SECRET: 'production_valid_test_secret_at_least_32_chars!',
      },
      corsOrigins: ['https://app.infloura.com'],
      dbInstance,
      repositories,
      authenticator: new DevAuthenticator({ nodeEnv: 'production' }),
      logger: false,
      autoInitSchema: false,
    });

    try {
      // Local dev origin must be rejected in production when not in corsOrigins
      const resProdDevAttempt = await prodCorsApp.inject({
        method: 'GET',
        url: '/v1/health',
        headers: { origin: 'http://localhost:5173' },
      });
      if (resProdDevAttempt.headers['access-control-allow-origin'] !== undefined) {
        throw new Error(
          `Sec Test 17 Failed: Dev origin was permitted in production mode without explicit allowlist inclusion`
        );
      }

      // Explicitly allowed origin must succeed in production
      const resProdAllowed = await prodCorsApp.inject({
        method: 'GET',
        url: '/v1/health',
        headers: { origin: 'https://app.infloura.com' },
      });
      if (resProdAllowed.headers['access-control-allow-origin'] !== 'https://app.infloura.com') {
        throw new Error(
          `Sec Test 17 Failed: Configured production origin was not permitted: ${resProdAllowed.headers['access-control-allow-origin']}`
        );
      }
    } finally {
      await prodCorsApp.close();
    }
    testsPassed++;

    // 18. CORS: EnvConfigSchema validation rules enforce safe origin syntax and reject wildcard '*'
    const wildcardCheck = EnvConfigSchema.safeParse({
      CORS_ALLOWED_ORIGINS: '*',
    });
    if (wildcardCheck.success) {
      throw new Error(`Sec Test 18 Failed: EnvConfigSchema permitted wildcard '*' in CORS_ALLOWED_ORIGINS`);
    }

    const malformedCheck = EnvConfigSchema.safeParse({
      CORS_ALLOWED_ORIGINS: 'not-a-valid-url',
    });
    if (malformedCheck.success) {
      throw new Error(`Sec Test 18 Failed: EnvConfigSchema permitted malformed URL in CORS_ALLOWED_ORIGINS`);
    }

    const trailingSlashCheck = EnvConfigSchema.safeParse({
      CORS_ALLOWED_ORIGINS: 'https://example.com/',
    });
    if (trailingSlashCheck.success) {
      throw new Error(`Sec Test 18 Failed: EnvConfigSchema permitted trailing slash in CORS_ALLOWED_ORIGINS`);
    }

    const validCheck = EnvConfigSchema.safeParse({
      CORS_ALLOWED_ORIGINS: 'https://example.com,https://app.infloura.com',
    });
    if (!validCheck.success) {
      throw new Error(`Sec Test 18 Failed: EnvConfigSchema rejected valid origins: ${validCheck.error.message}`);
    }
    testsPassed++;

    return {
      success: true,
      testsPassed,
      totalTests,
    };
  } finally {
    await app.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const walPath = `${testDbPath}-wal`;
      const shmPath = `${testDbPath}-shm`;
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir);
    } catch {
      // Ignore test cleanup errors
    }
  }
}

// Direct execution
if (process.argv[1]?.endsWith('test-security.ts') || process.argv[1]?.endsWith('test-security.js')) {
  runSecurityTests()
    .then((result) => {
      console.log('Security Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Security Tests FAILED:', err);
      process.exit(1);
    });
}
