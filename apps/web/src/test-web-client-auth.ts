import assert from 'node:assert/strict';
import {
  buildAuthHeaders,
  getStoredApiKey,
  setStoredApiKey,
  clearStoredApiKey,
  getSessionEpoch,
  advanceSessionEpoch,
  onUnauthorized,
  notifyUnauthorized,
  request,
  requestDirect,
  ApiClientError,
} from './api/client.js';
import { healthApi, type LivenessResponse, type ReadinessResponse } from './api/health.js';
import { authApi } from './api/auth.js';
import {
  DEFAULT_INSTAFLOW_WINDOW_MS,
  createDefaultInstaFlowWindow,
  intelligenceApi,
} from './api/intelligence.js';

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

  // 12. Delayed HTTP 401 from an older session does not notify after token rotation
  await test('12. Delayed HTTP 401 from an older session is suppressed after setStoredApiKey() rotation', async () => {
    const originalFetch = globalThis.fetch;
    let unauthorizedCalls = 0;
    const unsub = onUnauthorized(() => {
      unauthorizedCalls++;
    });

    try {
      setStoredApiKey('key_session_1');
      const session1Epoch = getSessionEpoch();

      let resolveDelayed401!: (res: Response) => void;
      const delayedPromise = new Promise<Response>((resolve) => {
        resolveDelayed401 = resolve;
      });

      globalThis.fetch = (async () => delayedPromise) as typeof globalThis.fetch;

      // Start request during Session 1
      const inFlight = request('/runs').catch((err) => err);

      // Operator rotates/authenticates into Session 2 before Session 1's 401 arrives
      setStoredApiKey('key_session_2');
      const session2Epoch = getSessionEpoch();
      assert.ok(session2Epoch > session1Epoch, 'setStoredApiKey must advance session epoch');

      resolveDelayed401(
        new Response(JSON.stringify({ message: 'Expired Session 1' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const err = await inFlight;
      assert.ok(err instanceof ApiClientError && err.status === 401);
      assert.strictEqual(unauthorizedCalls, 0, 'Stale Session 1 401 must not trigger onUnauthorized');
      assert.strictEqual(getSessionEpoch(), session2Epoch);
    } finally {
      unsub();
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 13. Delayed HTTP 401 is suppressed after same-key re-authentication
  await test('13. Delayed HTTP 401 is suppressed after same-key re-authentication via setStoredApiKey()', async () => {
    const originalFetch = globalThis.fetch;
    let unauthorizedCalls = 0;
    const unsub = onUnauthorized(() => {
      unauthorizedCalls++;
    });

    try {
      setStoredApiKey('same_operator_key_A');
      const firstEpoch = getSessionEpoch();

      let resolveDelayed401!: (res: Response) => void;
      const delayedPromise = new Promise<Response>((resolve) => {
        resolveDelayed401 = resolve;
      });

      globalThis.fetch = (async () => delayedPromise) as typeof globalThis.fetch;
      const inFlight = request('/approvals').catch((err) => err);

      // Re-authenticate with the exact same API key before the delayed 401 settles
      setStoredApiKey('same_operator_key_A');
      const reAuthEpoch = getSessionEpoch();
      assert.ok(reAuthEpoch > firstEpoch, 'Same-key re-auth must still advance session epoch');

      resolveDelayed401(
        new Response(JSON.stringify({ message: 'Stale same-key 401' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const err = await inFlight;
      assert.ok(err instanceof ApiClientError && err.status === 401);
      assert.strictEqual(unauthorizedCalls, 0, 'Delayed 401 before same-key re-auth must be ignored');
    } finally {
      unsub();
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 14. Active-session 401 triggers listeners, and concurrent 401 burst only triggers once after epoch advance
  await test('14. Current-session 401 notifies listeners, while concurrent 401 burst is deduplicated once epoch advances', async () => {
    const originalFetch = globalThis.fetch;
    let unauthorizedCalls = 0;
    const observedEpochs: Array<number | undefined> = [];
    const unsub = onUnauthorized((originEpoch) => {
      unauthorizedCalls++;
      observedEpochs.push(originEpoch);
      // Mirrors resetSessionState() advancing epoch synchronously on first 401 handling
      advanceSessionEpoch();
    });

    try {
      setStoredApiKey('active_session_key');
      const activeEpoch = getSessionEpoch();

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof globalThis.fetch;

      const results = await Promise.all([
        request('/runs').catch((e) => e),
        request('/approvals').catch((e) => e),
        request('/channels').catch((e) => e),
      ]);

      for (const err of results) {
        assert.ok(err instanceof ApiClientError && err.status === 401);
      }
      assert.strictEqual(unauthorizedCalls, 1, 'First 401 advances epoch; remaining two in-flight 401s are ignored');
      assert.deepStrictEqual(observedEpochs, [activeEpoch]);
      assert.strictEqual(getSessionEpoch(), activeEpoch + 1);
    } finally {
      unsub();
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 15. Delayed 401 after clearStoredApiKey/advanceSessionEpoch is ignored; zero-arg notifyUnauthorized stays valid
  await test('15. Delayed 401 after clearStoredApiKey/advanceSessionEpoch is ignored and zero-arg notifyUnauthorized remains compatible', async () => {
    const originalFetch = globalThis.fetch;
    let unauthorizedCalls = 0;
    const unsub = onUnauthorized(() => {
      unauthorizedCalls++;
    });

    try {
      setStoredApiKey('ephemeral_session_key');
      const reqEpoch = getSessionEpoch();

      let resolveDelayed401!: (res: Response) => void;
      const delayedPromise = new Promise<Response>((resolve) => {
        resolveDelayed401 = resolve;
      });
      globalThis.fetch = (async () => delayedPromise) as typeof globalThis.fetch;

      const inFlight = request('/schedules').catch((e) => e);
      clearStoredApiKey();
      const afterClearEpoch = getSessionEpoch();
      assert.ok(afterClearEpoch > reqEpoch);

      resolveDelayed401(
        new Response(JSON.stringify({ message: 'Late 401' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      await inFlight;
      assert.strictEqual(unauthorizedCalls, 0);

      // Direct mismatched epoch ignored, explicit zero-arg notifyUnauthorized() still notifies
      notifyUnauthorized(reqEpoch);
      assert.strictEqual(unauthorizedCalls, 0);

      notifyUnauthorized();
      assert.strictEqual(unauthorizedCalls, 1);
    } finally {
      unsub();
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 16. createDefaultInstaFlowWindow builds valid UTC 24h windows and rejects invalid inputs
  await test('16. createDefaultInstaFlowWindow enforces finite timestamps, positive duration, and 24h UTC ISO bounds', () => {
    assert.strictEqual(DEFAULT_INSTAFLOW_WINDOW_MS, 24 * 60 * 60 * 1000);
    const fixedNow = Date.UTC(2026, 11, 7, 16, 30, 0);
    const win = createDefaultInstaFlowWindow(fixedNow);
    assert.strictEqual(win.windowStart, '2026-12-06T16:30:00.000Z');
    assert.strictEqual(win.windowEnd, '2026-12-07T16:30:00.000Z');
    assert.ok(win.windowStart.endsWith('Z') && win.windowEnd.endsWith('Z'));

    assert.throws(() => createDefaultInstaFlowWindow(Number.NaN), RangeError);
    assert.throws(() => createDefaultInstaFlowWindow(Number.POSITIVE_INFINITY), RangeError);
    assert.throws(() => createDefaultInstaFlowWindow(fixedNow, 0), RangeError);
    assert.throws(() => createDefaultInstaFlowWindow(fixedNow, -1000), RangeError);
    assert.throws(() => createDefaultInstaFlowWindow(1e18), RangeError);
  });

  // 17. intelligenceApi metrics and attribution send valid windows for omitted/blank inputs and preserve overrides
  await test('17. getInstaFlowMetrics and getInstaFlowAttribution send valid windowStart/windowEnd and preserve overrides', async () => {
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];

    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        const payload = url.includes('/instaflow/attribution')
          ? { source: 'mock', apiVersion: 'v1', events: [] }
          : { source: 'mock', apiVersion: 'v1', metrics: [] };
        return new Response(
          JSON.stringify({
            success: true,
            data: payload,
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof globalThis.fetch;

      // 17a. Omitted args -> default 24h UTC ISO window
      await intelligenceApi.getInstaFlowMetrics();
      await intelligenceApi.getInstaFlowAttribution();

      const metricsDefaultUrl = new URL(requestedUrls[0]!, 'http://localhost');
      const attrDefaultUrl = new URL(requestedUrls[1]!, 'http://localhost');
      for (const u of [metricsDefaultUrl, attrDefaultUrl]) {
        const ws = u.searchParams.get('windowStart');
        const we = u.searchParams.get('windowEnd');
        assert.ok(ws && ws.trim().length > 0 && ws.endsWith('Z'));
        assert.ok(we && we.trim().length > 0 && we.endsWith('Z'));
        assert.strictEqual(Date.parse(we) - Date.parse(ws), DEFAULT_INSTAFLOW_WINDOW_MS);
      }

      // 17b. Whitespace-empty params -> replaced by valid defaults; explicit channel preserved
      await intelligenceApi.getInstaFlowMetrics({
        channel: 'INSTAGRAM',
        windowStart: '   ',
        windowEnd: '',
      });
      await intelligenceApi.getInstaFlowAttribution({
        windowStart: ' ',
        windowEnd: '  ',
      });

      const metricsBlankUrl = new URL(requestedUrls[2]!, 'http://localhost');
      const attrBlankUrl = new URL(requestedUrls[3]!, 'http://localhost');
      assert.strictEqual(metricsBlankUrl.searchParams.get('channel'), 'INSTAGRAM');
      assert.ok(metricsBlankUrl.searchParams.get('windowStart')!.trim().length > 0);
      assert.ok(metricsBlankUrl.searchParams.get('windowEnd')!.trim().length > 0);
      assert.ok(attrBlankUrl.searchParams.get('windowStart')!.trim().length > 0);
      assert.ok(attrBlankUrl.searchParams.get('windowEnd')!.trim().length > 0);

      // 17c. Malformed nonblank boundaries are replaced, rather than forwarding values the API only rejects as empty.
      await intelligenceApi.getInstaFlowMetrics({
        windowStart: 'not-a-timestamp',
        windowEnd: '2026-02-30T00:00:00Z',
      });
      const metricsInvalidUrl = new URL(requestedUrls[4]!, 'http://localhost');
      const invalidStart = metricsInvalidUrl.searchParams.get('windowStart');
      const invalidEnd = metricsInvalidUrl.searchParams.get('windowEnd');
      assert.ok(invalidStart && invalidStart.endsWith('Z') && invalidStart !== 'not-a-timestamp');
      assert.ok(invalidEnd && invalidEnd.endsWith('Z') && invalidEnd !== '2026-02-30T00:00:00Z');

      // 17d. Explicit caller boundaries + channel preserved verbatim
      const customStart = '2026-10-01T00:00:00Z';
      const customEnd = '2026-10-02T00:00:00Z';
      await intelligenceApi.getInstaFlowMetrics({
        channel: 'YOUTUBE',
        windowStart: customStart,
        windowEnd: customEnd,
      });
      await intelligenceApi.getInstaFlowAttribution({
        windowStart: customStart,
        windowEnd: customEnd,
      });

      const metricsCustomUrl = new URL(requestedUrls[5]!, 'http://localhost');
      const attrCustomUrl = new URL(requestedUrls[6]!, 'http://localhost');
      assert.strictEqual(metricsCustomUrl.searchParams.get('windowStart'), customStart);
      assert.strictEqual(metricsCustomUrl.searchParams.get('windowEnd'), customEnd);
      assert.strictEqual(metricsCustomUrl.searchParams.get('channel'), 'YOUTUBE');
      assert.strictEqual(attrCustomUrl.searchParams.get('windowStart'), customStart);
      assert.strictEqual(attrCustomUrl.searchParams.get('windowEnd'), customEnd);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // 18. Explicit invalid API key returning 401 clears rejected stored credentials
  await test('18. authApi.verifyOperatorAccess clears explicit invalid API key on 401 failure', async () => {
    const originalFetch = globalThis.fetch;
    try {
      clearStoredApiKey();
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'Invalid API key' },
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      let caught: unknown = null;
      try {
        await authApi.verifyOperatorAccess('bad_forged_key_401');
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof ApiClientError && caught.status === 401);
      assert.strictEqual(getStoredApiKey(), null, 'Rejected 401 key must be cleared from storage');
    } finally {
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 19. Explicit key with insufficient role (403 INSUFFICIENT_ROLE) or server 500 clears rejected credentials
  await test('19. authApi.verifyOperatorAccess clears explicit key on 403 INSUFFICIENT_ROLE and 500 errors', async () => {
    const originalFetch = globalThis.fetch;
    try {
      clearStoredApiKey();

      // 19a. 403 INSUFFICIENT_ROLE (READONLY identity without operator access)
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              subject: 'readonly_viewer',
              role: 'READONLY',
              scopes: ['approvals:read'],
              hasOperatorAccess: false,
            },
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      let roleErr: unknown = null;
      try {
        await authApi.verifyOperatorAccess('readonly_key_403');
      } catch (err) {
        roleErr = err;
      }
      assert.ok(roleErr instanceof ApiClientError && roleErr.status === 403 && roleErr.code === 'INSUFFICIENT_ROLE');
      assert.strictEqual(getStoredApiKey(), null, 'Insufficient-role key must be cleared from storage');

      // 19b. 500 server error during /approvals?limit=1 probe
      let callIndex = 0;
      globalThis.fetch = (async () => {
        callIndex++;
        if (callIndex === 1) {
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                subject: 'operator_1',
                role: 'OPERATOR',
                scopes: ['approvals:write', 'cycles:write'],
                hasOperatorAccess: true,
              },
              timestamp: new Date().toISOString(),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'DB unavailable' } }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof globalThis.fetch;

      let serverErr: unknown = null;
      try {
        await authApi.verifyOperatorAccess('valid_key_during_500');
      } catch (err) {
        serverErr = err;
      }
      assert.ok(serverErr instanceof ApiClientError && serverErr.status === 500);
      assert.strictEqual(getStoredApiKey(), null, 'Unverified key on 500 failure must be cleared from storage');
    } finally {
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 20. Delayed failure from an older verifyOperatorAccess() never clears a newer session key
  await test('20. Delayed failure from an older verifyOperatorAccess() preserves newer active session credentials', async () => {
    const originalFetch = globalThis.fetch;
    try {
      clearStoredApiKey();
      let resolveOldAttempt!: (res: Response) => void;
      const oldPromise = new Promise<Response>((resolve) => {
        resolveOldAttempt = resolve;
      });

      let attempt = 0;
      globalThis.fetch = (async () => {
        attempt++;
        if (attempt === 1) {
          return oldPromise;
        }
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              subject: 'operator_2',
              role: 'ADMIN',
              scopes: ['*'],
              hasOperatorAccess: true,
            },
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof globalThis.fetch;

      const oldAttemptPromise = authApi.verifyOperatorAccess('older_attempt_key').catch((e) => e);
      const epochAfterOld = getSessionEpoch();

      // Newer session starts while old verification is pending
      const newResult = await authApi.verifyOperatorAccess('newer_valid_session_key');
      assert.strictEqual(newResult.verified, true);
      const epochAfterNew = getSessionEpoch();
      assert.ok(epochAfterNew > epochAfterOld);
      assert.strictEqual(getStoredApiKey(), 'newer_valid_session_key');

      // Now old verification fails with 401 -> must NOT clear newer_valid_session_key
      resolveOldAttempt(
        new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Expired' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      const oldErr = await oldAttemptPromise;
      assert.ok(oldErr instanceof ApiClientError && oldErr.status === 401);
      assert.strictEqual(getStoredApiKey(), 'newer_valid_session_key', 'Newer session key must remain intact');
      assert.strictEqual(getSessionEpoch(), epochAfterNew);
    } finally {
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 21. Demo read-only probe returns null immediately when backend reports demoReadOnlyEnabled: false
  await test('21. authApi.verifyDemoReadOnlySession returns null when demo mode is disabled', async () => {
    const originalFetch = globalThis.fetch;
    try {
      clearStoredApiKey();
      const urls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response(
          JSON.stringify({
            success: true,
            data: { demoReadOnlyEnabled: false },
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof globalThis.fetch;

      const identity = await authApi.verifyDemoReadOnlySession();
      assert.strictEqual(identity, null);
      assert.strictEqual(urls.length, 1);
      assert.ok(urls[0]!.endsWith('/auth/demo-status'));
    } finally {
      clearStoredApiKey();
      globalThis.fetch = originalFetch;
    }
  });

  // 22. Demo read-only probe returns READONLY identity when explicitly enabled and verified
  await test('22. authApi.verifyDemoReadOnlySession resolves READONLY identity cleanly without API key', async () => {
    const originalFetch = globalThis.fetch;
    try {
      clearStoredApiKey();
      let step = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        step++;
        const url = String(input);
        if (step === 1 && url.endsWith('/auth/demo-status')) {
          return new Response(
            JSON.stringify({
              success: true,
              data: { demoReadOnlyEnabled: true },
              timestamp: new Date().toISOString(),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (step === 2 && url.endsWith('/auth/me')) {
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                subject: 'demo_readonly_viewer',
                role: 'READONLY',
                scopes: ['approvals:read', 'cycles:read'],
                hasOperatorAccess: false,
              },
              timestamp: new Date().toISOString(),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            data: [],
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof globalThis.fetch;

      const identity = await authApi.verifyDemoReadOnlySession();
      assert.ok(identity !== null);
      assert.strictEqual(identity!.role, 'READONLY');
      assert.strictEqual(identity!.hasOperatorAccess, false);
      assert.strictEqual(identity!.subject, 'demo_readonly_viewer');
    } finally {
      clearStoredApiKey();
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

if (
  process.argv[1]?.endsWith('test-web-client-auth.ts') ||
  process.argv[1]?.endsWith('test-web-client-auth.js')
) {
  runWebClientAuthTests()
    .then((result) => {
      console.log('Web Client Auth Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Web Client Auth Tests FAILED:', err);
      process.exit(1);
    });
}
