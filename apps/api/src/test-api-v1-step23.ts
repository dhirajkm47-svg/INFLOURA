import path from 'node:path';
import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';

/**
 * Deterministic Test Suite for Step 23 — Application API Surface & Orchestrator Endpoints
 */
export async function runApiStep23Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-api-db');
  const testDbPath = path.join(testDir, `api-step23-test-${Date.now()}.db`);

  const dbInstance = createDatabaseClient({
    dbPath: testDbPath,
    wal: true,
  });

  initializeSchema(dbInstance);

  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 300_000).toISOString();
  dbInstance.sqlite.prepare(`
    INSERT INTO worker_process_leases (
      role, owner_instance_id, process_id, hostname,
      lease_epoch, lease_expires_at, created_at, updated_at
    ) VALUES ('EXECUTION_WORKER', 'inst_orchestrator', 1, 'localhost', 1, ?, ?, ?)
  `).run(expiresIso, nowIso, nowIso);

  const context = createApplicationContext({ dbInstance });

  const config = loadConfig({
    INFLOURA_DB_PATH: testDbPath,
    LOG_LEVEL: 'silent',
    NODE_ENV: 'test',
  });

  const app = await buildServer({
    config,
    dbInstance,
    context,
    logger: false,
    autoInitSchema: false,
  });

  let testsPassed = 0;
  const totalTests = 24;

  const adminHeaders = { 'x-dev-subject': 'operator_alice', 'x-dev-scopes': '*' };
  const readOnlyHeaders = { 'x-dev-subject': 'analyst_bob', 'x-dev-scopes': 'cycles:read,analytics:read,optimization:read,instaflow:read,health:read' };
  const agentHeaders = { 'x-dev-subject': 'agent:marketing_bot', 'x-dev-scopes': '*' };

  // =========================================================================
  // 1. AUTHENTICATION & AUTHORIZATION
  // =========================================================================

  // Test 1: Unauthenticated request to protected endpoint returns 401
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/cycles',
    });
    assert.equal(res.statusCode, 401);
    const json = res.json();
    assert.equal(json.error.code, 'UNAUTHORIZED');
    testsPassed++;
  }

  // Test 2: Request with insufficient scope returns 403
  {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/cycles',
      headers: { 'x-dev-subject': 'guest', 'x-dev-scopes': 'trends:read' },
      payload: {
        scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      },
    });
    assert.equal(res.statusCode, 403);
    const json = res.json();
    assert.equal(json.error.code, 'FORBIDDEN');
    testsPassed++;
  }

  // =========================================================================
  // 2. MARKETING CYCLES API (/v1/cycles)
  // =========================================================================

  let createdCycleId = '';

  // Test 3: POST /v1/cycles creates a durable cycle and starts execution
  {
    const payload = {
      triggerType: 'MANUAL_OPERATOR',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      idempotencyKey: 'idem_api_test_cycle_01',
    };

    const res = await app.inject({
      method: 'POST',
      url: '/v1/cycles',
      headers: adminHeaders,
      payload,
    });

    assert.equal(res.statusCode, 201);
    const json = res.json();
    assert.equal(json.success, true);
    assert.ok(json.data.id);
    createdCycleId = json.data.id;
    assert.equal(json.data.scope.channel, 'INSTAGRAM');
    testsPassed++;
  }

  // Test 4: Idempotent POST /v1/cycles with same idempotency key returns existing cycle
  {
    const payload = {
      triggerType: 'MANUAL_OPERATOR',
      scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
      idempotencyKey: 'idem_api_test_cycle_01',
    };

    const res = await app.inject({
      method: 'POST',
      url: '/v1/cycles',
      headers: adminHeaders,
      payload,
    });

    assert.equal(res.statusCode, 201);
    const json = res.json();
    assert.equal(json.data.id, createdCycleId);
    testsPassed++;
  }

  // Test 5: GET /v1/cycles lists cycles with pagination
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/cycles?limit=10',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.ok(Array.isArray(json.data));
    assert.ok(json.data.length >= 1);
    testsPassed++;
  }

  // Test 6: GET /v1/cycles/:id retrieves cycle status
  {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/cycles/${createdCycleId}`,
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.data.id, createdCycleId);
    assert.ok(json.data.currentStage);
    testsPassed++;
  }

  // Test 7: GET /v1/cycles/:id for nonexistent cycle returns 404
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/cycles/cyc_nonexistent_999',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 404);
    testsPassed++;
  }

  // Test 8: GET /v1/cycles/:id/stages returns 11 stage checkpoints
  {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/cycles/${createdCycleId}/stages`,
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.ok(Array.isArray(json.data));
    assert.equal(json.data.length, 11);
    testsPassed++;
  }

  // Test 9: POST /v1/cycles/:id/pause pauses a running cycle
  {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/cycles/${createdCycleId}/pause`,
      headers: adminHeaders,
      payload: { reason: 'Operator manual pause for review' },
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.data.state, 'PAUSED');
    testsPassed++;
  }

  // Test 10: POST /v1/cycles/:id/resume resumes paused cycle
  {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/cycles/${createdCycleId}/resume`,
      headers: adminHeaders,
      payload: {},
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.ok(json.data.state === 'RUNNING' || json.data.state === 'WAITING_FOR_APPROVAL');
    testsPassed++;
  }

  // Test 11: POST /v1/cycles/:id/cancel cancels active cycle
  {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/cycles/${createdCycleId}/cancel`,
      headers: adminHeaders,
      payload: { reason: 'Test complete cancellation' },
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.data.state, 'CANCELLED');
    testsPassed++;
  }

  // Test 12: Invalid state transition on terminal cycle returns 409 Conflict
  {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/cycles/${createdCycleId}/pause`,
      headers: adminHeaders,
      payload: { reason: 'Cannot pause cancelled cycle' },
    });

    assert.equal(res.statusCode, 409);
    testsPassed++;
  }

  // =========================================================================
  // 3. ANALYTICS & ATTRIBUTION API (/v1/analytics)
  // =========================================================================

  // Pre-seed an observation & learning in context
  await context.repositories.measurements.recordObservation({
    actionId: 'act_api_test_01',
    channel: 'INSTAGRAM',
    metricName: 'signups',
    metricCategory: 'BUSINESS',
    metricValue: 75,
    unit: 'COUNT',
    qualityStatus: 'VALID',
    rawPayload: { signups: 75 },
    provenance: {
      sourceType: 'INTERNAL_TELEMETRY',
      provider: 'INSTAFLOW_TELEMETRY',
      sourceReferenceId: 'src_api_test_1',
      retrievedAt: new Date().toISOString(),
      observationPeriodStart: new Date(Date.now() - 86400000).toISOString(),
      observationPeriodEnd: new Date().toISOString(),
      reliabilityTier: 'AUTHORITATIVE_VERIFIED',
      isDerived: false,
      rawPayloadHash: 'hash_api_1',
    },
  });

  await context.repositories.learnings.saveLearning({
    learningCategory: 'AUDIENCE_PAIN_POINT',
    scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    observationSummary: 'Keyword DM automation increases conversion',
    insightStatement: 'Direct CTA triggers perform 400% better',
    recommendationStatement: 'Use keyword triggers in reel captions',
    confidenceLevel: 'HIGH',
    sampleSize: 5,
    supportingEvaluationIds: ['eval_seed_01'],
    validUntil: new Date(Date.now() + 86400000 * 30).toISOString(),
  });

  // Test 13: GET /v1/analytics/observations returns observations with provenance
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/analytics/observations?actionId=act_api_test_01',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.ok(Array.isArray(json.data));
    assert.equal(json.data.length, 1);
    assert.equal(json.data[0].metricName, 'signups');
    assert.equal(json.data[0].provenance.provider, 'INSTAFLOW_TELEMETRY');
    testsPassed++;
  }

  // Test 14: GET /v1/analytics/learnings returns validated learnings
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/analytics/learnings?channel=INSTAGRAM',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.ok(Array.isArray(json.data));
    assert.ok(json.data.length >= 1);
    assert.equal(json.data[0].confidenceLevel, 'HIGH');
    testsPassed++;
  }

  // =========================================================================
  // 4. OPTIMIZATION & POLICY API (/v1/optimization)
  // =========================================================================

  // Pre-seed a proposal
  const seedProposal = await context.repositories.policies.createProposal({
    targetType: 'OPPORTUNITY_SCORING',
    targetScope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
    currentConfiguration: {
      relevance: 0.2,
      audienceFit: 0.2,
      confidence: 0.2,
      urgency: 0.2,
      feasibility: 0.2,
    },
    proposedConfiguration: {
      relevance: 0.3,
      audienceFit: 0.3,
      confidence: 0.2,
      urgency: 0.1,
      feasibility: 0.1,
    },
    supportingLearningIds: ['lrn_seed_01'],
    supportingEvaluationIds: ['eval_seed_01'],
    evidenceSummary: 'Alignment weight increase based on recent outperformer',
    rationale: 'Aligning scoring weights with verified conversion data',
    expectedImpact: 'Improves BOFU conversion by 15%',
    confidence: 'HIGH',
    riskLevel: 'LOW',
    rollbackConfiguration: {
      relevance: 0.2,
      audienceFit: 0.2,
      confidence: 0.2,
      urgency: 0.2,
      feasibility: 0.2,
    },
  });

  // Test 15: GET /v1/optimization/proposals lists proposals
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/optimization/proposals',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.ok(Array.isArray(json.data));
    assert.ok(json.data.length >= 1);
    testsPassed++;
  }

  // Test 16: Agent identity attempting proposal approval is rejected with 403
  {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/optimization/proposals/${seedProposal.id}/approve`,
      headers: agentHeaders,
      payload: { feedback: 'Agent auto-approve' },
    });

    assert.equal(res.statusCode, 403);
    const json = res.json();
    assert.equal(json.error.code, 'FORBIDDEN_AGENT_SELF_APPROVAL');
    testsPassed++;
  }

  // Test 17: Human operator approves proposal, delegating to ApprovalService & activating policy
  {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/optimization/proposals/${seedProposal.id}/approve`,
      headers: adminHeaders,
      payload: { feedback: 'Approved by human operator' },
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.data.status, 'ACTIVATED');
    testsPassed++;
  }

  // Test 18: GET /v1/optimization/policies lists active policy rules
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/optimization/policies?channel=INSTAGRAM',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.ok(Array.isArray(json.data));
    testsPassed++;
  }

  // =========================================================================
  // 5. CONTROLLED INSTAFLOW API (/v1/instaflow)
  // =========================================================================

  // Test 19: GET /v1/instaflow/health returns healthy probe
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/instaflow/health',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.data.status, 'HEALTHY');
    assert.ok(json.data.apiVersion);
    testsPassed++;
  }

  // Test 20: GET /v1/instaflow/product returns product capabilities
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/instaflow/product',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.data.productName, 'InstaFlow');
    assert.ok(json.data.capabilities.length > 0);
    testsPassed++;
  }

  // Test 21: GET /v1/instaflow/metrics fetches growth metrics
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/instaflow/metrics?windowStart=2026-10-01T00:00:00Z&windowEnd=2026-10-02T00:00:00Z&channel=INSTAGRAM',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.data.source, 'INSTAFLOW_API_V1');
    assert.ok(json.data.metrics.length > 0);
    testsPassed++;
  }

  // Test 22: POST /v1/instaflow/sync triggers on-demand telemetry ingestion into AnalyticsService
  {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/instaflow/sync',
      headers: adminHeaders,
      payload: {
        actionId: 'act_sync_test_01',
        channel: 'INSTAGRAM',
        funnelStage: 'BOFU_CONVERSION',
        keywordTrigger: 'START',
      },
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.success, true);
    assert.ok(json.data.ingestedCount > 0);
    testsPassed++;
  }

  // =========================================================================
  // 6. HEALTH & DIAGNOSTICS PROBES (/v1/health)
  // =========================================================================

  // Test 23: GET /v1/health is true process liveness probe (public, returns 200)
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/health',
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.status, 'ok');
    assert.ok(json.uptimeSeconds >= 0);
    testsPassed++;
  }

  // Test 24: GET /v1/health/readiness returns dependency-aware readiness status
  {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/health/readiness',
      headers: readOnlyHeaders,
    });

    assert.equal(res.statusCode, 200);
    const json = res.json();
    assert.equal(json.status, 'READY');
    assert.equal(json.checks.database.status, 'OK');
    assert.equal(json.checks.orchestrator.status, 'OK');
    testsPassed++;
  }

  return {
    success: testsPassed === totalTests,
    testsPassed,
    totalTests,
  };
}

if (process.argv[1]?.includes('test-api-v1-step23')) {
  runApiStep23Tests()
    .then((res) => {
      console.log(`[API V1 Step 23 Tests] Passed ${res.testsPassed}/${res.totalTests}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[API V1 Step 23 Tests] Failed:', err);
      process.exit(1);
    });
}
