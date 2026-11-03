import {
  loadInstaFlowConfig,
  createInstaFlowClient,
  MockInstaFlowClient,
  HttpInstaFlowClient,
  normalizeInstaFlowMetrics,
  normalizeInstaFlowAttribution,
  InstaFlowAuthError,
  InstaFlowForbiddenError,
  InstaFlowRateLimitedError,
  InstaFlowUnavailableError,
  InstaFlowResponseValidationError,
  InstaFlowConfigError,
} from './index.js';
import { AnalyticsEngine } from '../analytics/analytics-engine.js';
import { InMemoryMeasurementRepository, InMemoryBaselineRepository } from '../analytics/mock-analytics-repository.js';

/**
 * Deterministic Test Suite for InstaFlow Integration & Controlled API Boundary (Step 21)
 */
export async function runInstaFlowIntegrationTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 26;

  // =========================================================================
  // 1. CONFIGURATION TESTS
  // =========================================================================

  // 1. Default config loading
  const defaultConfig = loadInstaFlowConfig({}, {});
  if (
    defaultConfig.provider !== 'mock' ||
    defaultConfig.baseUrl !== 'http://localhost:3000' ||
    defaultConfig.timeoutMs !== 15000 ||
    defaultConfig.maxRetries !== 2
  ) {
    throw new Error(`Test 1 Failed: Default config mismatch: ${JSON.stringify(defaultConfig)}`);
  }
  testsPassed++;

  // 2. Custom environment config loading
  const customConfig = loadInstaFlowConfig(
    {},
    {
      INFLOURA_INSTAFLOW_PROVIDER: 'http',
      INFLOURA_INSTAFLOW_BASE_URL: 'https://api.instaflow.io',
      INFLOURA_INSTAFLOW_API_KEY: 'sec_test_instaflow_key_999',
    }
  );
  if (
    customConfig.provider !== 'http' ||
    customConfig.baseUrl !== 'https://api.instaflow.io' ||
    customConfig.apiKey !== 'sec_test_instaflow_key_999'
  ) {
    throw new Error(`Test 2 Failed: Custom config mismatch: ${JSON.stringify(customConfig)}`);
  }
  testsPassed++;

  // 3. Provider Factory: mock provider instantiation
  const factoryMock = createInstaFlowClient({ provider: 'mock' }, {});
  if (!(factoryMock instanceof MockInstaFlowClient)) {
    throw new Error('Test 3 Failed: Factory did not instantiate MockInstaFlowClient');
  }
  testsPassed++;

  // 4. Provider Factory: HTTP provider instantiation in non-prod
  const factoryHttp = createInstaFlowClient(
    {
      provider: 'http',
      baseUrl: 'http://localhost:3000',
      apiKey: 'test_key',
    },
    { NODE_ENV: 'development' }
  );
  if (!(factoryHttp instanceof HttpInstaFlowClient)) {
    throw new Error('Test 4 Failed: Factory did not instantiate HttpInstaFlowClient');
  }
  testsPassed++;

  // 5. Provider Factory: Fail-closed when API key is missing in production
  let missingKeyCaught = false;
  try {
    createInstaFlowClient(
      {
        provider: 'http',
        baseUrl: 'https://api.instaflow.io',
      },
      { NODE_ENV: 'production' }
    );
  } catch (err: any) {
    if (err instanceof InstaFlowConfigError && err.message.includes('API_KEY')) {
      missingKeyCaught = true;
    }
  }
  if (!missingKeyCaught) {
    throw new Error('Test 5 Failed: Missing API key in production did not throw InstaFlowConfigError');
  }
  testsPassed++;

  // 6. Provider Factory: Fail-closed on unsupported provider name
  let unknownProviderCaught = false;
  try {
    createInstaFlowClient({ provider: 'unsupported' as any }, {});
  } catch (err: any) {
    if (err instanceof InstaFlowConfigError || err.name === 'ZodError') {
      unknownProviderCaught = true;
    }
  }
  if (!unknownProviderCaught) {
    throw new Error('Test 6 Failed: Unsupported provider did not throw fail-closed error');
  }
  testsPassed++;

  // =========================================================================
  // 2. MOCK CLIENT TESTS
  // =========================================================================

  const mockClient = new MockInstaFlowClient();

  // 7. Mock checkHealth
  const healthResult = await mockClient.checkHealth();
  if (healthResult.status !== 'HEALTHY' || !healthResult.apiVersion) {
    throw new Error(`Test 7 Failed: Mock health check failed: ${JSON.stringify(healthResult)}`);
  }
  testsPassed++;

  // 8. Mock getProductInfo
  const productInfo = await mockClient.getProductInfo();
  if (
    productInfo.productName !== 'InstaFlow' ||
    !Array.isArray(productInfo.capabilities) ||
    productInfo.capabilities.length < 2 ||
    !productInfo.supportedChannels.includes('INSTAGRAM')
  ) {
    throw new Error(`Test 8 Failed: Mock getProductInfo failed: ${JSON.stringify(productInfo)}`);
  }
  testsPassed++;

  // 9. Mock getGrowthMetrics
  const growthMetrics = await mockClient.getGrowthMetrics({
    windowStart: '2026-10-01T00:00:00Z',
    windowEnd: '2026-10-07T00:00:00Z',
  });
  if (
    growthMetrics.source !== 'INSTAFLOW_API_V1' ||
    growthMetrics.metrics.length === 0 ||
    !growthMetrics.metrics.some((m) => m.metricName === 'signups')
  ) {
    throw new Error(`Test 9 Failed: Mock getGrowthMetrics failed: ${JSON.stringify(growthMetrics)}`);
  }
  testsPassed++;

  // 10. Mock getAttributionMetrics
  const attributionData = await mockClient.getAttributionMetrics({
    windowStart: '2026-10-01T00:00:00Z',
    windowEnd: '2026-10-07T00:00:00Z',
  });
  if (
    attributionData.source !== 'INSTAFLOW_API_V1' ||
    attributionData.attributions.length === 0 ||
    attributionData.attributions[0]?.attributedSignups === undefined
  ) {
    throw new Error(`Test 10 Failed: Mock getAttributionMetrics failed: ${JSON.stringify(attributionData)}`);
  }
  testsPassed++;

  // 11. Mock error simulation and caller abort
  const failingMock = new MockInstaFlowClient({ shouldFail: true });
  let mockFailCaught = false;
  try {
    await failingMock.checkHealth();
  } catch {
    mockFailCaught = true;
  }
  if (!mockFailCaught) {
    throw new Error('Test 11 Failed: Failing mock did not throw error');
  }

  const abortCtrl11 = new AbortController();
  abortCtrl11.abort();
  let mockAbortCaught = false;
  try {
    await mockClient.checkHealth(abortCtrl11.signal);
  } catch (err: any) {
    if (err.name === 'AbortError') {
      mockAbortCaught = true;
    }
  }
  if (!mockAbortCaught) {
    throw new Error('Test 11 Failed: Mock client did not handle caller abort');
  }
  testsPassed++;

  // =========================================================================
  // 3. HTTP CLIENT & MOCKED FETCH INTEGRATION TESTS
  // =========================================================================

  const originalFetch = globalThis.fetch;

  // 12. HTTP Client: Successful health probe with schema validation
  const mockHealthPayload = {
    status: 'HEALTHY',
    apiVersion: '1.2.0',
    timestamp: '2026-10-07T12:00:00.000Z',
  };

  let capturedHeaders: Record<string, string> = {};
  globalThis.fetch = async (_input: unknown, init?: RequestInit): Promise<Response> => {
    capturedHeaders = (init?.headers as Record<string, string>) || {};
    return new Response(JSON.stringify(mockHealthPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const httpClient = new HttpInstaFlowClient({
    baseUrl: 'https://api.instaflow.io',
    apiKey: 'sec_service_token_12345',
    timeoutMs: 5000,
    maxRetries: 1,
  });

  const httpHealth = await httpClient.checkHealth();
  if (
    httpHealth.status !== 'HEALTHY' ||
    httpHealth.apiVersion !== '1.2.0' ||
    capturedHeaders['Authorization'] !== 'Bearer sec_service_token_12345' ||
    capturedHeaders['X-InstaFlow-Service-Key'] !== 'sec_service_token_12345'
  ) {
    throw new Error(`Test 12 Failed: HTTP checkHealth or auth header verification failed: ${JSON.stringify(httpHealth)}`);
  }
  testsPassed++;

  // 13. HTTP Client: Successful getProductInfo
  const mockProductInfoPayload = {
    productName: 'InstaFlow Production',
    version: '2.5.0',
    supportedChannels: ['INSTAGRAM'],
    supportedAutomationTypes: ['KEYWORD_DM_TRIGGER', 'STORY_REPLY_AUTOMATION'],
    capabilities: [
      {
        featureId: 'feat_auto_reply',
        featureName: 'Automated DM Replies',
        status: 'ACTIVE',
        verifiedDescription: 'Meta-compliant automated DM responses.',
      },
    ],
    retrievedAt: '2026-10-07T12:00:00.000Z',
  };

  globalThis.fetch = async (): Promise<Response> => {
    return new Response(JSON.stringify(mockProductInfoPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const httpProductInfo = await httpClient.getProductInfo();
  if (
    httpProductInfo.productName !== 'InstaFlow Production' ||
    httpProductInfo.capabilities.length !== 1 ||
    httpProductInfo.capabilities[0]?.featureId !== 'feat_auto_reply'
  ) {
    throw new Error(`Test 13 Failed: HTTP getProductInfo failed: ${JSON.stringify(httpProductInfo)}`);
  }
  testsPassed++;

  // 14. HTTP Client: Successful getGrowthMetrics
  const mockGrowthPayload = {
    metrics: [
      {
        metricName: 'signups',
        value: 230,
        unit: 'COUNT',
        windowStart: '2026-10-01T00:00:00.000Z',
        windowEnd: '2026-10-07T00:00:00.000Z',
        channel: 'INSTAGRAM',
        campaignId: 'camp_dm_scale_001',
      },
      {
        metricName: 'paid_conversions',
        value: 45,
        unit: 'COUNT',
        windowStart: '2026-10-01T00:00:00.000Z',
        windowEnd: '2026-10-07T00:00:00.000Z',
        channel: 'INSTAGRAM',
        campaignId: 'camp_dm_scale_001',
      },
    ],
    retrievedAt: '2026-10-07T12:00:00.000Z',
    source: 'INSTAFLOW_API_V1',
  };

  globalThis.fetch = async (): Promise<Response> => {
    return new Response(JSON.stringify(mockGrowthPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const httpMetrics = await httpClient.getGrowthMetrics({
    windowStart: '2026-10-01T00:00:00Z',
    windowEnd: '2026-10-07T00:00:00Z',
  });
  if (httpMetrics.metrics.length !== 2 || httpMetrics.source !== 'INSTAFLOW_API_V1') {
    throw new Error(`Test 14 Failed: HTTP getGrowthMetrics failed: ${JSON.stringify(httpMetrics)}`);
  }
  testsPassed++;

  // 15. HTTP Client: Successful getAttributionMetrics
  const mockAttrPayload = {
    attributions: [
      {
        actionId: 'act_reel_funnel_001',
        campaignId: 'camp_dm_scale_001',
        referralCode: 'SCALE',
        conversionsCount: 12,
        attributedSignups: 55,
        attributedRevenueInr: 60000,
        lastEventAt: '2026-10-07T11:45:00.000Z',
      },
    ],
    retrievedAt: '2026-10-07T12:00:00.000Z',
    source: 'INSTAFLOW_API_V1',
  };

  globalThis.fetch = async (): Promise<Response> => {
    return new Response(JSON.stringify(mockAttrPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const httpAttr = await httpClient.getAttributionMetrics({
    windowStart: '2026-10-01T00:00:00Z',
    windowEnd: '2026-10-07T00:00:00Z',
  });
  if (httpAttr.attributions.length !== 1 || httpAttr.attributions[0]?.attributedRevenueInr !== 60000) {
    throw new Error(`Test 15 Failed: HTTP getAttributionMetrics failed: ${JSON.stringify(httpAttr)}`);
  }
  testsPassed++;

  // 16. HTTP Client: 401 Unauthorized -> InstaFlowAuthError (non-retryable)
  globalThis.fetch = async (): Promise<Response> => {
    return new Response('Invalid credentials or expired API key', { status: 401 });
  };

  let authErrorCaught = false;
  try {
    await httpClient.checkHealth();
  } catch (err: any) {
    if (err instanceof InstaFlowAuthError) {
      authErrorCaught = true;
    }
  }
  if (!authErrorCaught) {
    throw new Error('Test 16 Failed: HTTP 401 did not throw InstaFlowAuthError');
  }
  testsPassed++;

  // 17. HTTP Client: 403 Forbidden -> InstaFlowForbiddenError (non-retryable)
  globalThis.fetch = async (): Promise<Response> => {
    return new Response('Missing required scope: instaflow:metrics:read', { status: 403 });
  };

  let forbiddenErrorCaught = false;
  try {
    await httpClient.getGrowthMetrics({ windowStart: '2026-10-01T00:00:00Z', windowEnd: '2026-10-07T00:00:00Z' });
  } catch (err: any) {
    if (err instanceof InstaFlowForbiddenError) {
      forbiddenErrorCaught = true;
    }
  }
  if (!forbiddenErrorCaught) {
    throw new Error('Test 17 Failed: HTTP 403 did not throw InstaFlowForbiddenError');
  }
  testsPassed++;

  // 18. HTTP Client: 429 Rate Limited -> InstaFlowRateLimitedError with Retry-After header
  globalThis.fetch = async (): Promise<Response> => {
    return new Response('Rate limit exceeded. Try again in 60 seconds.', {
      status: 429,
      headers: { 'Retry-After': '60' },
    });
  };

  let rateLimitCaught = false;
  try {
    await httpClient.checkHealth();
  } catch (err: any) {
    if (err instanceof InstaFlowRateLimitedError && err.retryAfterSeconds === 60) {
      rateLimitCaught = true;
    }
  }
  if (!rateLimitCaught) {
    throw new Error('Test 18 Failed: HTTP 429 did not throw InstaFlowRateLimitedError with Retry-After');
  }
  testsPassed++;

  // 19. HTTP Client: 503 Service Unavailable -> InstaFlowUnavailableError
  globalThis.fetch = async (): Promise<Response> => {
    return new Response('InstaFlow database maintenance in progress', { status: 503 });
  };

  let unavailableCaught = false;
  try {
    await httpClient.checkHealth();
  } catch (err: any) {
    if (err instanceof InstaFlowUnavailableError) {
      unavailableCaught = true;
    }
  }
  if (!unavailableCaught) {
    throw new Error('Test 19 Failed: HTTP 503 did not throw InstaFlowUnavailableError');
  }
  testsPassed++;

  // 20. HTTP Client: 500 Server Error retry and eventual recovery
  let attemptCount = 0;
  globalThis.fetch = async (): Promise<Response> => {
    attemptCount++;
    if (attemptCount === 1) {
      return new Response('Transient Internal Server Error', { status: 500 });
    }
    return new Response(JSON.stringify(mockHealthPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const retryClient = new HttpInstaFlowClient({
    baseUrl: 'https://api.instaflow.io',
    apiKey: 'sec_key',
    timeoutMs: 5000,
    maxRetries: 2,
    retryBaseDelayMs: 10,
    retryMaxDelayMs: 50,
  });

  const recoveredHealth = await retryClient.checkHealth();
  if (attemptCount !== 2 || recoveredHealth.status !== 'HEALTHY') {
    throw new Error(`Test 20 Failed: Retry on 500 failed (attempts: ${attemptCount})`);
  }
  testsPassed++;

  // 21. HTTP Client: Malformed JSON response rejection -> InstaFlowResponseValidationError
  globalThis.fetch = async (): Promise<Response> => {
    return new Response('<html><body>502 Bad Gateway</body></html>', {
      status: 200, // Misconfigured proxy returning 200 with HTML
      headers: { 'Content-Type': 'text/html' },
    });
  };

  let malformedJsonCaught = false;
  try {
    await httpClient.checkHealth();
  } catch (err: any) {
    if (err instanceof InstaFlowResponseValidationError) {
      malformedJsonCaught = true;
    }
  }
  if (!malformedJsonCaught) {
    throw new Error('Test 21 Failed: Malformed JSON did not throw InstaFlowResponseValidationError');
  }
  testsPassed++;

  // 22. HTTP Client: Schema validation failure (missing required fields)
  globalThis.fetch = async (): Promise<Response> => {
    return new Response(
      JSON.stringify({
        productName: 'InstaFlow Incomplete',
        // Missing version, supportedChannels, capabilities, retrievedAt
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  let schemaFailureCaught = false;
  try {
    await httpClient.getProductInfo();
  } catch (err: any) {
    if (err instanceof InstaFlowResponseValidationError) {
      schemaFailureCaught = true;
    }
  }
  if (!schemaFailureCaught) {
    throw new Error('Test 22 Failed: Incomplete product info did not throw InstaFlowResponseValidationError');
  }
  testsPassed++;

  // 23. HTTP Client: Caller AbortSignal cancellation
  const abortController = new AbortController();
  abortController.abort(new Error('Caller cancelled request'));

  globalThis.fetch = async (): Promise<Response> => {
    throw new Error('Should not be executed when aborted');
  };

  let callerAbortHandled = false;
  try {
    await httpClient.checkHealth(abortController.signal);
  } catch (err: any) {
    if (err.name === 'AbortError' || err.message?.includes('cancelled')) {
      callerAbortHandled = true;
    }
  }
  if (!callerAbortHandled) {
    throw new Error('Test 23 Failed: Caller abort signal was not handled');
  }
  testsPassed++;

  // Restore global fetch
  globalThis.fetch = originalFetch;

  // =========================================================================
  // 4. NORMALIZER & ANALYTICS INTEGRATION TESTS
  // =========================================================================

  // 24. Normalizer: normalizeInstaFlowMetrics category & unit mapping
  const normalizedObservations = normalizeInstaFlowMetrics(mockGrowthPayload as any, 'act_test_growth_001');
  if (
    normalizedObservations.length !== 2 ||
    normalizedObservations[0]?.metricCategory !== 'FUNNEL' ||
    normalizedObservations[0]?.unit !== 'COUNT' ||
    normalizedObservations[1]?.metricCategory !== 'BUSINESS' ||
    normalizedObservations[0]?.provenance.provider !== 'INSTAFLOW_TELEMETRY'
  ) {
    throw new Error(`Test 24 Failed: normalizeInstaFlowMetrics mapping failed: ${JSON.stringify(normalizedObservations)}`);
  }
  testsPassed++;

  // 25. Normalizer: normalizeInstaFlowAttribution mapping
  const normalizedAttr = normalizeInstaFlowAttribution(
    mockAttrPayload as any,
    '2026-10-01T00:00:00.000Z',
    '2026-10-07T00:00:00.000Z'
  );
  if (
    normalizedAttr.length !== 3 ||
    !normalizedAttr.some((o) => o.metricName === 'attributed_signups' && o.metricCategory === 'FUNNEL') ||
    !normalizedAttr.some((o) => o.metricName === 'attributed_conversions' && o.metricCategory === 'BUSINESS') ||
    !normalizedAttr.some((o) => o.metricName === 'attributed_revenue' && o.unit === 'CURRENCY_INR')
  ) {
    throw new Error(`Test 25 Failed: normalizeInstaFlowAttribution mapping failed: ${JSON.stringify(normalizedAttr)}`);
  }
  testsPassed++;

  // 26. End-to-End Analytics Ingestion Integration
  const measurementRepo = new InMemoryMeasurementRepository();
  const baselineRepo = new InMemoryBaselineRepository();
  const analyticsEngine = new AnalyticsEngine(measurementRepo, baselineRepo);

  const ingestResults = await Promise.all(
    normalizedObservations.map((obs) => analyticsEngine.ingestObservation(obs))
  );
  if (
    ingestResults.length !== 2 ||
    ingestResults[0]?.qualityStatus !== 'VALID' ||
    ingestResults[0]?.isDuplicate !== false
  ) {
    throw new Error(`Test 26 Failed: AnalyticsEngine failed to ingest normalized InstaFlow observations: ${JSON.stringify(ingestResults)}`);
  }
  testsPassed++;

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}

// Direct execution
if (
  process.argv[1]?.endsWith('test-instaflow.ts') ||
  process.argv[1]?.endsWith('test-instaflow.js')
) {
  runInstaFlowIntegrationTests()
    .then((result) => {
      console.log('InstaFlow Integration Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('InstaFlow Integration Tests FAILED:', err);
      process.exit(1);
    });
}
