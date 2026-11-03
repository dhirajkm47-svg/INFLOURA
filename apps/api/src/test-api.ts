import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import { createRepositories } from './plugins/container.js';

/**
 * Fastify API Test Suite (Uses inject() without binding a network port)
 */
export async function runApiTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  const testDir = path.resolve('./.infloura/test-api-db');
  const testDbPath = path.join(testDir, `api-test-${Date.now()}.db`);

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
  const totalTests = 13;
  const authHeaders = { 'x-dev-subject': 'test_admin', 'x-dev-scopes': '*' };

  try {
    // 1. GET /v1/health returns 200 (public liveness)
    const resHealth = await app.inject({
      method: 'GET',
      url: '/v1/health',
    });
    if (resHealth.statusCode !== 200) {
      throw new Error(`Test 1 Failed: GET /v1/health expected 200, got ${resHealth.statusCode}`);
    }
    const healthJson = resHealth.json();
    if (healthJson.status !== 'ok' || typeof healthJson.uptimeSeconds !== 'number') {
      throw new Error(`Test 1 Failed: Health payload unexpected: ${resHealth.body}`);
    }
    testsPassed++;

    // Pre-requisite: create a raw signal for trend foreign key
    const rawSignal = await repositories.signals.create({
      sourceType: 'RSS',
      sourceUrl: 'https://example.com/signals/1',
      title: 'Signal for Trend Test',
      content: 'Signal content payload',
    });

    // 2. POST /v1/trends with valid data returns 201
    const trendPayload = {
      signalId: rawSignal.id,
      status: 'RAW',
      topic: 'B2B Creator Marketing Strategy',
      summary: 'Automating high-conversion creator workflows.',
      keywords: ['creator', 'marketing', 'b2b'],
      score: {
        keywordVelocity: 0.8,
        audienceRelevance: 0.9,
        freshnessDecay: 0.85,
        compositeScore: 0.85,
      },
    };

    const resPostTrend = await app.inject({
      method: 'POST',
      url: '/v1/trends',
      headers: authHeaders,
      payload: trendPayload,
    });
    if (resPostTrend.statusCode !== 201) {
      throw new Error(
        `Test 2 Failed: POST /v1/trends expected 201, got ${resPostTrend.statusCode}: ${resPostTrend.body}`
      );
    }
    const createdTrend = resPostTrend.json().data;
    if (!createdTrend?.id || createdTrend.topic !== trendPayload.topic) {
      throw new Error(`Test 2 Failed: Trend creation response invalid`);
    }
    testsPassed++;

    // 3. GET /v1/trends/:id returns the created trend
    const resGetTrend = await app.inject({
      method: 'GET',
      url: `/v1/trends/${createdTrend.id}`,
      headers: authHeaders,
    });
    if (resGetTrend.statusCode !== 200) {
      throw new Error(`Test 3 Failed: GET /v1/trends/:id expected 200, got ${resGetTrend.statusCode}`);
    }
    if (resGetTrend.json().data.id !== createdTrend.id) {
      throw new Error(`Test 3 Failed: GET /v1/trends/:id returned mismatched id`);
    }
    testsPassed++;

    // 4. GET /v1/trends/:id for an unknown ID returns 404
    const resGetUnknownTrend = await app.inject({
      method: 'GET',
      url: '/v1/trends/non_existent_trend_id',
      headers: authHeaders,
    });
    if (resGetUnknownTrend.statusCode !== 404) {
      throw new Error(
        `Test 4 Failed: GET /v1/trends/:id expected 404, got ${resGetUnknownTrend.statusCode}`
      );
    }
    testsPassed++;

    // 5. Invalid trend input is rejected (400)
    const resInvalidTrend = await app.inject({
      method: 'POST',
      url: '/v1/trends',
      headers: authHeaders,
      payload: {
        signalId: rawSignal.id,
        // Missing required fields: topic, summary, keywords, score
      },
    });
    if (resInvalidTrend.statusCode !== 400) {
      throw new Error(
        `Test 5 Failed: Invalid POST /v1/trends expected 400, got ${resInvalidTrend.statusCode}`
      );
    }
    testsPassed++;

    // 6. POST /v1/opportunities with valid data returns 201
    const oppPayload = {
      trendId: createdTrend.id,
      status: 'IDENTIFIED',
      title: 'How InstaFlow Scaled Creator Growth',
      angle: 'Case study angle for B2B SaaS',
      targetAudience: 'Marketing Directors',
      contentPillar: 'PRODUCT_LED_GROWTH',
      scoring: {
        relevance: 0.9,
        instaFlowAlignment: 0.95,
        viralityPotential: 0.75,
        executionFeasibility: 0.8,
        compositeScore: 0.86,
      },
    };
    const resPostOpp = await app.inject({
      method: 'POST',
      url: '/v1/opportunities',
      headers: authHeaders,
      payload: oppPayload,
    });
    if (resPostOpp.statusCode !== 201) {
      throw new Error(
        `Test 6 Failed: POST /v1/opportunities expected 201, got ${resPostOpp.statusCode}: ${resPostOpp.body}`
      );
    }
    const createdOpp = resPostOpp.json().data;
    if (!createdOpp?.id || createdOpp.title !== oppPayload.title) {
      throw new Error(`Test 6 Failed: Opportunity creation response invalid`);
    }
    testsPassed++;

    // 7. GET /v1/opportunities/:id returns the created opportunity
    const resGetOpp = await app.inject({
      method: 'GET',
      url: `/v1/opportunities/${createdOpp.id}`,
      headers: authHeaders,
    });
    if (resGetOpp.statusCode !== 200 || resGetOpp.json().data.id !== createdOpp.id) {
      throw new Error(`Test 7 Failed: GET /v1/opportunities/:id failed`);
    }
    testsPassed++;

    // 8. POST /v1/content-drafts with valid data returns 201
    const draftPayload = {
      opportunityId: createdOpp.id,
      platform: 'LINKEDIN',
      format: 'POST',
      status: 'DRAFT',
      hook: {
        hookText: 'Most marketing strategies fail because of inconsistent execution.',
        hookPattern: 'Contrarian Truth',
      },
      body: 'Here is how to structure automated campaigns that run on autopilot...',
      callToAction: 'Read the full guide on InstaFlow.',
      hashtags: ['growth', 'marketingautomation'],
      visualSuggestions: ['Diagram of autonomous marketing loop'],
      payloadHash: 'hash_draft_123456789',
    };
    const resPostDraft = await app.inject({
      method: 'POST',
      url: '/v1/content-drafts',
      headers: authHeaders,
      payload: draftPayload,
    });
    if (resPostDraft.statusCode !== 201) {
      throw new Error(
        `Test 8 Failed: POST /v1/content-drafts expected 201, got ${resPostDraft.statusCode}: ${resPostDraft.body}`
      );
    }
    const createdDraft = resPostDraft.json().data;
    if (!createdDraft?.id || createdDraft.platform !== 'LINKEDIN') {
      throw new Error(`Test 8 Failed: Content draft creation response invalid`);
    }
    testsPassed++;

    // 9. GET /v1/content-drafts/:id returns the created draft
    const resGetDraft = await app.inject({
      method: 'GET',
      url: `/v1/content-drafts/${createdDraft.id}`,
      headers: authHeaders,
    });
    if (resGetDraft.statusCode !== 200 || resGetDraft.json().data.id !== createdDraft.id) {
      throw new Error(`Test 9 Failed: GET /v1/content-drafts/:id failed`);
    }
    testsPassed++;

    // 10. GET /v1/approvals/:id returns 404 for an unknown approval
    const resGetUnknownApproval = await app.inject({
      method: 'GET',
      url: '/v1/approvals/non_existent_approval_id',
      headers: authHeaders,
    });
    if (resGetUnknownApproval.statusCode !== 404) {
      throw new Error(
        `Test 10 Failed: GET /v1/approvals/:id expected 404, got ${resGetUnknownApproval.statusCode}`
      );
    }
    testsPassed++;

    // 11. GET /v1/approvals/:id/audit returns an appropriate response for an existing approval
    const approvalRecord = await repositories.approvals.create({
      draftId: createdDraft.id,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { draftId: createdDraft.id, text: createdDraft.body },
      payloadHash: createdDraft.payloadHash,
      status: 'PENDING',
    });
    await repositories.approvals.appendAuditEntry({
      approvalId: approvalRecord.id,
      previousStatus: 'DRAFT',
      newStatus: 'PENDING',
      actor: 'AGENT',
      metadata: { reason: 'Submitted for human review' },
    });
    const resGetApprovalAudit = await app.inject({
      method: 'GET',
      url: `/v1/approvals/${approvalRecord.id}/audit`,
      headers: authHeaders,
    });
    if (resGetApprovalAudit.statusCode !== 200) {
      throw new Error(
        `Test 11 Failed: GET /v1/approvals/:id/audit expected 200, got ${resGetApprovalAudit.statusCode}`
      );
    }
    const auditData = resGetApprovalAudit.json().data;
    if (!Array.isArray(auditData) || auditData.length !== 1 || auditData[0]?.newStatus !== 'PENDING') {
      throw new Error(`Test 11 Failed: Audit history response invalid`);
    }
    testsPassed++;

    // 12. POST /v1/outbox creates an outbox event successfully
    const outboxPayload = {
      eventType: 'REFERRAL_LINK_REGISTERED',
      payload: { referralId: 'ref_999', code: 'GROWTH2026' },
      maxRetries: 3,
    };
    const resPostOutbox = await app.inject({
      method: 'POST',
      url: '/v1/outbox',
      headers: authHeaders,
      payload: outboxPayload,
    });
    if (resPostOutbox.statusCode !== 201) {
      throw new Error(
        `Test 12 Failed: POST /v1/outbox expected 201, got ${resPostOutbox.statusCode}: ${resPostOutbox.body}`
      );
    }
    const createdOutbox = resPostOutbox.json().data;
    if (!createdOutbox?.id || createdOutbox.eventType !== 'REFERRAL_LINK_REGISTERED') {
      throw new Error(`Test 12 Failed: Outbox response invalid`);
    }
    testsPassed++;

    // 13. Unexpected errors are handled by the centralized error handler
    // We create a server with a faulty repository that throws an unexpected error
    const faultyApp = await buildServer({
      config,
      dbInstance,
      repositories: {
        ...repositories,
        trends: {
          ...repositories.trends,
          list: async () => {
            throw new Error('Simulated internal database failure');
          },
        },
      },
      logger: false,
      autoInitSchema: false,
    });

    const resFaulty = await faultyApp.inject({
      method: 'GET',
      url: '/v1/trends',
      headers: authHeaders,
    });
    if (resFaulty.statusCode !== 500) {
      throw new Error(`Test 13 Failed: Faulty route expected 500, got ${resFaulty.statusCode}`);
    }
    const errorBody = resFaulty.json();
    if (errorBody.success !== false || errorBody.error?.code !== 'INTERNAL_SERVER_ERROR') {
      throw new Error(`Test 13 Failed: Centralized error envelope invalid: ${resFaulty.body}`);
    }
    await faultyApp.close();
    testsPassed++;

    return {
      success: true,
      testsPassed,
      totalTests,
    };
  } finally {
    // Teardown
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
if (process.argv[1]?.endsWith('test-api.ts') || process.argv[1]?.endsWith('test-api.js')) {
  runApiTests()
    .then((result) => {
      console.log('API Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('API Tests FAILED:', err);
      process.exit(1);
    });
}
