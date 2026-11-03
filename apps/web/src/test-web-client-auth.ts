import assert from 'node:assert/strict';
import {
  buildAuthHeaders,
  getStoredApiKey,
  setStoredApiKey,
  clearStoredApiKey,
  onUnauthorized,
  notifyUnauthorized,
  request,
  requestDirect,
  ApiClientError,
} from './api/client.js';
import { healthApi, type LivenessResponse, type ReadinessResponse } from './api/health.js';

export async function runWebClientAuthTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Step 52: Web Client Authentication & Header Security Suite...\n');

  const test = async (name: string, fn: () => void | Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  // 1. In dev mode without key, supply dev headers
  await test('1. buildAuthHeaders in dev mode without key attaches x-dev-subject and x-dev-scopes', () => {
    const headers = buildAuthHeaders(undefined, null, true);
    assert.strictEqual(headers['x-dev-subject'], 'operator_local');
    assert.strictEqual(headers['x-dev-scopes'], '*');
    assert.strictEqual(headers['Authorization'], undefined);
    assert.strictEqual(headers['x-api-key'], undefined);
  });

  // 2. In production mode without key, strictly omit dev headers
  await test('2. buildAuthHeaders in production mode strictly omits dev identity headers', () => {
    const headers = buildAuthHeaders(undefined, null, false);
    assert.strictEqual(headers['x-dev-subject'], undefined);
    assert.strictEqual(headers['x-dev-scopes'], undefined);
    assert.strictEqual(headers['Authorization'], undefined);
    assert.strictEqual(headers['x-api-key'], undefined);
  });

  // 3. In production mode with key, attach Bearer and x-api-key without dev headers
  await test('3. buildAuthHeaders in production mode with API key attaches Bearer and x-api-key without dev headers', () => {
    const testKey = 'op_live_secret_key_889900';
    const headers = buildAuthHeaders(undefined, testKey, false);
    assert.strictEqual(headers['Authorization'], `Bearer ${testKey}`);
    assert.strictEqual(headers['x-api-key'], testKey);
    assert.strictEqual(headers['x-dev-subject'], undefined);
    assert.strictEqual(headers['x-dev-scopes'], undefined);
  });

  // 4. Client credential storage sets, retrieves, and clears active API key
  await test('4. Client credential storage sets, retrieves, and clears active API key', () => {
    clearStoredApiKey();
    assert.strictEqual(getStoredApiKey(), null);

    setStoredApiKey('  op_my_active_token_1122  ');
    assert.strictEqual(getStoredApiKey(), 'op_my_active_token_1122');

    clearStoredApiKey();
    assert.strictEqual(getStoredApiKey(), null);
  });

  // 5. onUnauthorized listener triggers on notifyUnauthorized and cleanly unsubscribes
  await test('5. onUnauthorized listener triggers on notifyUnauthorized and cleanly unsubscribes', () => {
    let callCount = 0;
    const unsub = onUnauthorized(() => {
      callCount++;
    });

    notifyUnauthorized();
    assert.strictEqual(callCount, 1);

    notifyUnauthorized();
    assert.strictEqual(callCount, 2);

    unsub();
    notifyUnauthorized();
    assert.strictEqual(callCount, 2); // Unsubscribed, count remains unchanged
  });

  // 6. Custom correlation ID and headers are preserved
  await test('6. buildAuthHeaders preserves custom headers and correlation ID', () => {
    const headers = buildAuthHeaders({ 'x-custom-header': 'infloura-test' }, 'key_123', false);
    assert.strictEqual(headers['x-custom-header'], 'infloura-test');
    assert.ok(headers['x-correlation-id']?.startsWith('ui_'));
  });

  // 7. requestDirect correctly parses direct un-enveloped /v1/health response
  await test('7. requestDirect correctly parses direct un-enveloped /v1/health response', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            status: 'ok',
            service: 'infloura-api',
            version: '0.1.0',
            uptimeSeconds: 120,
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      const res = await requestDirect<LivenessResponse>('/health');
      assert.strictEqual(res.status, 'ok');
      assert.strictEqual(res.service, 'infloura-api');
      assert.strictEqual(res.uptimeSeconds, 120);

      // Verify healthApi.getLiveness() produces valid dashboard status
      const live = await healthApi.getLiveness().catch(() => null);
      assert.ok(live !== null, 'Live probe must not be null');
      assert.strictEqual(live?.status === 'ok', true, 'Dashboard must register API ONLINE');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // 8. requestDirect backward-compatibly unwraps wrapped envelope if present
  await test('8. requestDirect backward-compatibly unwraps wrapped envelope if present', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              status: 'ok',
              service: 'infloura-api',
              version: '0.1.0',
              uptimeSeconds: 300,
              timestamp: new Date().toISOString(),
            },
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      const res = await requestDirect<LivenessResponse>('/health');
      assert.strictEqual(res.status, 'ok');
      assert.strictEqual(res.uptimeSeconds, 300);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // 9. Failed health request fails closed and produces API OFFLINE
  await test('9. Failed health request fails closed and produces API OFFLINE in dashboard', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // 9a. Server error (500)
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: false,
            error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      let caught: ApiClientError | null = null;
      try {
        await requestDirect('/health');
      } catch (err: any) {
        caught = err;
      }
      assert.ok(caught instanceof ApiClientError);
      assert.strictEqual(caught?.status, 500);

      // Verify dashboard check evaluates to false (API OFFLINE)
      const offlineLive: LivenessResponse | null = await healthApi.getLiveness().catch(() => null);
      assert.strictEqual(offlineLive, null);
      const isOfflineHealthy = offlineLive ? (offlineLive as LivenessResponse).status === 'ok' : false;
      assert.strictEqual(isOfflineHealthy, false);

      // 9b. Network partition / connection error
      globalThis.fetch = (async () => {
        throw new Error('fetch failed (ECONNREFUSED)');
      }) as typeof globalThis.fetch;

      const networkLive: LivenessResponse | null = await healthApi.getLiveness().catch(() => null);
      assert.strictEqual(networkLive, null);
      const isNetworkHealthy = networkLive ? (networkLive as LivenessResponse).status === 'ok' : false;
      assert.strictEqual(isNetworkHealthy, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // 10. requestDirect parses structured readiness probe on HTTP 200 and HTTP 503
  await test('10. requestDirect parses structured readiness probe on HTTP 200 and HTTP 503', async () => {
    const originalFetch = globalThis.fetch;
    try {
      // 10a. HTTP 200 READY
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            status: 'READY',
            service: 'infloura-api',
            version: '0.1.0',
            timestamp: new Date().toISOString(),
            checks: {
              database: { status: 'OK', driver: 'better-sqlite3', walEnabled: true },
              orchestrator: { status: 'OK' },
              workers: { status: 'OK', activeWorkersCount: 3 },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      const readyRes: ReadinessResponse = await healthApi.getReadiness();
      assert.strictEqual(readyRes.status, 'READY');
      assert.strictEqual(readyRes.checks.database.status, 'OK');
      assert.strictEqual(readyRes.checks.workers?.activeWorkersCount, 3);

      // 10b. HTTP 503 NOT_READY with structured checks
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            status: 'NOT_READY',
            service: 'infloura-api',
            version: '0.1.0',
            timestamp: new Date().toISOString(),
            checks: {
              database: { status: 'OK' },
              orchestrator: { status: 'ERROR' },
              workers: { status: 'ERROR', message: 'Heartbeat stale' },
            },
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      const degradedRes: ReadinessResponse = await healthApi.getReadiness();
      assert.strictEqual(degradedRes.status, 'NOT_READY');
      assert.strictEqual(degradedRes.checks.orchestrator.status, 'ERROR');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // 11. Generic request<T> helper preserves standard enveloped API response handling
  await test('11. Generic request<T> helper preserves standard enveloped API response handling', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { testPayloadId: 'test_123', totalCount: 42 },
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      const data = await request<{ testPayloadId: string; totalCount: number }>('/test-route');
      assert.strictEqual(data.testPayloadId, 'test_123');
      assert.strictEqual(data.totalCount, 42);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  console.log(`\nWeb Client Auth Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}
