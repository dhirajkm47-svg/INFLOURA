import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  ExecutionGateway,
  ExecutionWorker,
  AdapterRegistry,
  UnapprovedActionError,
  AgentSelfApprovalExecutionError,
  ApprovalTamperError,
  sanitizeLogOutput,
} from './index.js';
import { InMemoryOutboxRepository } from './mock-outbox-repository.js';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import {
  InstagramExecutionAdapter,
  validateMediaUrl,
} from './instagram/index.js';
import {
  MockInstaFlowClient,
  InstaFlowRateLimitedError,
  InstaFlowUnavailableError,
  InstaFlowTimeoutError,
  InstaFlowAuthError,
  InstaFlowForbiddenError,
  InstaFlowResponseValidationError,
} from '../instaflow/index.js';
import { InMemoryApprovalRepository } from '../approval/mock-repository.js';

/**
 * Step 28: Live Instagram / Meta Execution Integration Test Suite
 * Evaluates 20 behavior-based execution, safety, SSRF, idempotency, and resilience scenarios.
 */
export async function runStep28ExecutionTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  const test = async (name: string, fn: () => Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      // console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  const createApprovedPostFixture = async (
    approvalRepo: InMemoryApprovalRepository,
    overrides?: {
      caption?: string;
      mediaUrl?: string;
      approvedBy?: string;
      status?: 'PENDING' | 'APPROVED' | 'REJECTED';
      version?: number;
    }
  ) => {
    const draftId = `draft_${crypto.randomUUID()}`;
    const version = overrides?.version ?? 1;
    const caption =
      overrides?.caption ??
      'Stop losing 80% of your Instagram leads! Comment PLAYBOOK to receive our free creator conversion guide.';
    const mediaUrl = overrides?.mediaUrl ?? 'https://assets.infloura.com/posts/playbook_cover.jpg';

    const payload = {
      contentId: draftId,
      version,
      title: 'Creator Playbook Lead Post',
      hookText: 'Stop losing leads',
      primaryBody: 'Automated comment to DM resource delivery.',
      caption,
      callToActionText: 'Comment PLAYBOOK',
      keywordTrigger: 'PLAYBOOK',
      channel: 'INSTAGRAM',
      mediaUrl,
      structuredContent: {
        mediaUrl,
        targetAccountRef: 'act_primary_instagram',
      },
    };

    const payloadHash = computeCanonicalApprovalHash({
      contentId: draftId,
      version,
      title: payload.title,
      hookText: payload.hookText,
      primaryBody: payload.primaryBody,
      caption: payload.caption,
      callToActionText: payload.callToActionText,
      keywordTrigger: payload.keywordTrigger,
      structuredContent: payload.structuredContent,
    });

    const approval = await approvalRepo.create({
      draftId,
      actionType: 'PUBLISH_SOCIAL_POST',
      payload,
      payloadHash,
      status: overrides?.status ?? 'APPROVED',
      reviewerFeedback: 'Approved for production publishing',
      approvedBy: overrides?.approvedBy ?? 'human_marketing_lead',
      approvedAt: new Date().toISOString(),
      expiresAt: null,
    });

    return { approval, payload, payloadHash, draftId, version };
  };

  // =========================================================================
  // 1. Valid Execution in MOCK & CONTROLLED Modes
  // =========================================================================
  await test('01. Valid approved post execution in MOCK mode succeeds with synthetic externalReferenceId', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);

    // Enqueue
    const enqueueRes = await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      correlationId: 'corr_test_01',
    });

    assert.strictEqual(enqueueRes.enqueued, true);

    // Worker Execution
    const mockClient = new MockInstaFlowClient();
    const instagramAdapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'MOCK' },
    });

    const registry = new AdapterRegistry([instagramAdapter]);
    const worker = new ExecutionWorker(outboxRepo, registry, { approvalRepo });

    const claimed = await worker.claimEligibleJob();
    assert.ok(claimed);

    const execResult = await worker.executeJob(claimed!);
    assert.strictEqual(execResult.status, 'COMPLETED');
    assert.strictEqual(execResult.success, true);
    assert.ok(execResult.externalReferenceId?.startsWith('ig_media_mock_'));

    const eventInDb = await outboxRepo.getById(claimed!.id);
    assert.strictEqual(eventInDb?.status, 'SENT');
  });

  await test('02. Valid approved post in CONTROLLED_INTEGRATION calls InstaFlow boundary and returns externalMediaId', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);

    const enqueueRes = await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });
    assert.strictEqual(enqueueRes.enqueued, true);

    const mockClient = new MockInstaFlowClient({
      publishResponse: {
        success: true,
        externalMediaId: 'ig_media_live_17982348923489',
        publishedAt: new Date().toISOString(),
        channel: 'INSTAGRAM',
        safeMetadata: { containerId: 'ig_container_998877' },
      },
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });
    const registry = new AdapterRegistry([adapter]);
    const worker = new ExecutionWorker(outboxRepo, registry, { approvalRepo });

    const claimed = await worker.claimEligibleJob();
    const result = await worker.executeJob(claimed!);

    assert.strictEqual(result.status, 'COMPLETED');
    assert.strictEqual(result.externalReferenceId, 'ig_media_live_17982348923489');
  });

  // =========================================================================
  // 2. HITL Approval & Tamper Enforcement
  // =========================================================================
  await test('03. Missing human approval (status=PENDING) is rejected by ExecutionGateway', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo, {
      status: 'PENDING',
    });

    await assert.rejects(
      async () => {
        await gateway.enqueueAction({
          approvalId: approval.id,
          contentId: draftId,
          contentVersion: version,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        });
      },
      (err: any) => err instanceof UnapprovedActionError
    );
  });

  await test('04. Agent self-approval attempt (approvedBy=agent:react) is strictly rejected', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo, {
      approvedBy: 'agent:react-governed-brain',
    });

    await assert.rejects(
      async () => {
        await gateway.enqueueAction({
          approvalId: approval.id,
          contentId: draftId,
          contentVersion: version,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        });
      },
      (err: any) => err instanceof AgentSelfApprovalExecutionError
    );
  });

  await test('05. Stale / tampered payload hash triggers ApprovalTamperError', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);

    // Tamper with payload in DB without updating payloadHash
    (approval.payload as any).caption = 'TAMPERED CAPTION WITH UNAPPROVED URL';
    await approvalRepo.updateStatus(approval.id, 'APPROVED');

    await assert.rejects(
      async () => {
        await gateway.enqueueAction({
          approvalId: approval.id,
          contentId: draftId,
          contentVersion: version,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        });
      },
      (err: any) => err instanceof ApprovalTamperError
    );
  });

  await test('06. Changed content version (requested v=2, approved v=1) triggers ApprovalTamperError', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId } = await createApprovedPostFixture(approvalRepo, { version: 1 });

    await assert.rejects(
      async () => {
        await gateway.enqueueAction({
          approvalId: approval.id,
          contentId: draftId,
          contentVersion: 2, // Requesting v2 when approval is v1
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        });
      },
      (err: any) => err instanceof ApprovalTamperError
    );
  });

  // =========================================================================
  // 3. Idempotency & Worker Leases
  // =========================================================================
  await test('07. Duplicate enqueue request with identical idempotency key returns existing job without duplicate insertion', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);

    const first = await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    const second = await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    assert.strictEqual(first.enqueued, true);
    assert.strictEqual(first.isDuplicate, false);
    assert.strictEqual(second.enqueued, false);
    assert.strictEqual(second.isDuplicate, true);
    assert.strictEqual(first.idempotencyKey, second.idempotencyKey);

    const list = await outboxRepo.list({ eventType: 'EXECUTE_MARKETING_ACTION' });
    assert.strictEqual(list.length, 1);
  });

  await test('08. Active worker lease is protected; expired lease is safely reclaimed', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    const mockClient = new MockInstaFlowClient();
    const adapter = new InstagramExecutionAdapter(mockClient, { config: { executionMode: 'MOCK' } });
    const registry = new AdapterRegistry([adapter]);

    // Worker 1 claims with short lease (20ms)
    const worker1 = new ExecutionWorker(outboxRepo, registry, { workerId: 'worker_1', leaseDurationMs: 20 });
    const claimed1 = await worker1.claimEligibleJob();
    assert.ok(claimed1);

    // Worker 2 attempts claim while lease is active
    const worker2 = new ExecutionWorker(outboxRepo, registry, { workerId: 'worker_2', leaseDurationMs: 5000 });
    const claimedTooEarly = await worker2.claimEligibleJob();
    assert.strictEqual(claimedTooEarly, null);

    // Wait 30ms for worker1's lease to expire
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Worker 2 claims expired lease
    const claimedAfterExpiry = await worker2.claimEligibleJob();
    assert.ok(claimedAfterExpiry);
    assert.strictEqual((claimedAfterExpiry!.payload as any).lease.ownerId, 'worker_2');
  });

  // =========================================================================
  // 4. Error Classifications & Resilient Retries
  // =========================================================================
  await test('09. Temporary network failure triggers retryable backoff schedule', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    const mockClient = new MockInstaFlowClient({
      shouldFail: true,
      failureError: new InstaFlowUnavailableError('503 Service Unavailable: Gateway Offline'),
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });
    const registry = new AdapterRegistry([adapter]);
    const worker = new ExecutionWorker(outboxRepo, registry, { approvalRepo });

    const claimed = await worker.claimEligibleJob();
    const result = await worker.executeJob(claimed!);

    assert.strictEqual(result.status, 'RETRY_SCHEDULED');
    assert.strictEqual(result.isRetryable, true);
    assert.strictEqual(result.errorCategory, 'SERVICE_UNAVAILABLE');

    const job = await outboxRepo.getById(claimed!.id);
    assert.strictEqual(job?.status, 'PENDING');
    assert.ok(job?.nextAttemptAt);
  });

  await test('10. HTTP 429 Rate Limit triggers RATE_LIMITED classification with exponential backoff', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    const mockClient = new MockInstaFlowClient({
      shouldFail: true,
      failureError: new InstaFlowRateLimitedError('Instagram publish rate limit reached', 60),
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });
    const worker = new ExecutionWorker(outboxRepo, new AdapterRegistry([adapter]), { approvalRepo });

    const claimed = await worker.claimEligibleJob();
    const result = await worker.executeJob(claimed!);

    assert.strictEqual(result.status, 'RETRY_SCHEDULED');
    assert.strictEqual(result.errorCategory, 'RATE_LIMITED');
    assert.strictEqual(result.isRetryable, true);
  });

  await test('11. HTTP 5xx temporary server outage triggers SERVICE_UNAVAILABLE backoff', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    const mockClient = new MockInstaFlowClient({
      shouldFail: true,
      failureError: new InstaFlowUnavailableError('Meta Graph API 500 Internal Server Error'),
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });
    const worker = new ExecutionWorker(outboxRepo, new AdapterRegistry([adapter]), { approvalRepo });

    const claimed = await worker.claimEligibleJob();
    const result = await worker.executeJob(claimed!);

    assert.strictEqual(result.status, 'RETRY_SCHEDULED');
    assert.strictEqual(result.errorCategory, 'SERVICE_UNAVAILABLE');
  });

  await test('12. Authentication failure (401) triggers non-retryable DEAD_LETTER state', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    const mockClient = new MockInstaFlowClient({
      shouldFail: true,
      failureError: new InstaFlowAuthError('Invalid or expired Meta OAuth token'),
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });
    const worker = new ExecutionWorker(outboxRepo, new AdapterRegistry([adapter]), { approvalRepo });

    const claimed = await worker.claimEligibleJob();
    const result = await worker.executeJob(claimed!);

    assert.strictEqual(result.status, 'DEAD_LETTER');
    assert.strictEqual(result.errorCategory, 'AUTHENTICATION_FAILED');
    assert.strictEqual(result.isRetryable, false);

    const job = await outboxRepo.getById(claimed!.id);
    assert.strictEqual(job?.status, 'DEAD_LETTER');
  });

  await test('13. Missing permission (403) triggers non-retryable POLICY_VIOLATION', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    const mockClient = new MockInstaFlowClient({
      shouldFail: true,
      failureError: new InstaFlowForbiddenError('Missing instagram_content_publish permission'),
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });
    const worker = new ExecutionWorker(outboxRepo, new AdapterRegistry([adapter]), { approvalRepo });

    const claimed = await worker.claimEligibleJob();
    const result = await worker.executeJob(claimed!);

    assert.strictEqual(result.status, 'DEAD_LETTER');
    assert.strictEqual(result.errorCategory, 'POLICY_VIOLATION');
    assert.strictEqual(result.isRetryable, false);
  });

  // =========================================================================
  // 5. Security & SSRF Defense
  // =========================================================================
  await test('14. SSRF Defense: Localhost and loopback IPs (127.0.0.1, ::1) are strictly rejected', async () => {
    const check1 = validateMediaUrl('http://127.0.0.1:8080/secret.jpg');
    assert.strictEqual(check1.isValid, false);
    assert.ok(check1.error?.includes('SSRF Violation'));

    const check2 = validateMediaUrl('http://localhost:3000/image.png');
    assert.strictEqual(check2.isValid, false);

    const check3 = validateMediaUrl('http://[::1]:5000/pic.jpg');
    assert.strictEqual(check3.isValid, false);
  });

  await test('15. SSRF Defense: Cloud metadata (169.254.169.254) and private subnets (10.0.0.1, 192.168.1.1) are blocked', async () => {
    const checkMeta = validateMediaUrl('http://169.254.169.254/latest/meta-data/');
    assert.strictEqual(checkMeta.isValid, false);
    assert.ok(checkMeta.error?.includes('SSRF Violation'));

    const check10 = validateMediaUrl('https://10.0.0.5/asset.jpg');
    assert.strictEqual(check10.isValid, false);

    const check192 = validateMediaUrl('http://192.168.1.100/graphic.png');
    assert.strictEqual(check192.isValid, false);
  });

  await test('16. Unauthorized Instagram target account fails account isolation check', async () => {
    const mockClient = new MockInstaFlowClient();
    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
      authorizedAccounts: ['act_authorized_workspace_1'],
    });

    const context = {
      actionId: 'act_test_16',
      idempotencyKey: 'idem_16',
      correlationId: 'corr_16',
      channel: 'INSTAGRAM',
      actionType: 'PUBLISH_SOCIAL_POST',
      content: {
        title: 'Title',
        hookText: 'Hook',
        primaryBody: 'Body',
        caption: 'Caption text',
        callToActionText: 'CTA',
        hashtags: [],
        structuredContent: {
          mediaUrl: 'https://assets.infloura.com/posts/sample.jpg',
          targetAccountRef: 'act_unauthorized_attacker_account',
        },
      },
      attemptNumber: 1,
      maxAttempts: 5,
    };

    const output = await adapter.execute(context);
    assert.strictEqual(output.success, false);
    assert.strictEqual(output.errorCategory, 'POLICY_VIOLATION');
    assert.ok(output.errorMessage?.includes('not authorized'));
  });

  await test('17. Malformed provider response is trapped cleanly as UNKNOWN_ERROR without process crash', async () => {
    const mockClient = new MockInstaFlowClient({
      shouldFail: true,
      failureError: new InstaFlowResponseValidationError('Malformed JSON from Meta', ['invalid json structure']),
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });

    const context = {
      actionId: 'act_test_17',
      idempotencyKey: 'idem_17',
      correlationId: 'corr_17',
      channel: 'INSTAGRAM',
      actionType: 'PUBLISH_SOCIAL_POST',
      content: {
        title: 'Title',
        hookText: 'Hook',
        primaryBody: 'Body',
        caption: 'Caption text',
        callToActionText: 'CTA',
        hashtags: [],
        structuredContent: {
          mediaUrl: 'https://assets.infloura.com/posts/sample.jpg',
        },
      },
      attemptNumber: 1,
      maxAttempts: 5,
    };

    const output = await adapter.execute(context);
    assert.strictEqual(output.success, false);
    assert.strictEqual(output.errorCategory, 'UNKNOWN_ERROR');
  });

  // =========================================================================
  // 6. Ambiguous Outcomes, Secret Redaction & Kill Switch
  // =========================================================================
  await test('18. Ambiguous post-send timeout fails closed without blindly retrying', async () => {
    const mockClient = new MockInstaFlowClient({
      shouldFail: true,
      failureError: new InstaFlowTimeoutError('Socket hang up after POST /v1/channels/instagram/publish sent'),
    });

    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: { executionMode: 'CONTROLLED_INTEGRATION', executionEnabled: true },
    });

    const context = {
      actionId: 'act_test_18',
      idempotencyKey: 'idem_18',
      correlationId: 'corr_18',
      channel: 'INSTAGRAM',
      actionType: 'PUBLISH_SOCIAL_POST',
      content: {
        title: 'Title',
        hookText: 'Hook',
        primaryBody: 'Body',
        caption: 'Caption text',
        callToActionText: 'CTA',
        hashtags: [],
        structuredContent: {
          mediaUrl: 'https://assets.infloura.com/posts/sample.jpg',
        },
      },
      attemptNumber: 1,
      maxAttempts: 5,
    };

    const output = await adapter.execute(context);
    assert.strictEqual(output.success, false);
    assert.strictEqual(output.isRetryable, false); // Fails closed to avoid duplicate post
    assert.strictEqual(output.errorCategory, 'NETWORK_TIMEOUT');
    assert.ok(output.errorMessage?.includes('Ambiguous outcome'));
  });

  await test('19. Secret leakage prevention: zero access tokens or Bearer headers in execution logs & errors', async () => {
    const rawError = '401 Unauthorized: Authorization Bearer EAABsb12345secretTokenABCDE failed with api_key=sk-live-1234567890abcdef';
    const sanitized = sanitizeLogOutput(rawError);

    assert.strictEqual(sanitized.includes('EAABsb12345secretTokenABCDE'), false);
    assert.strictEqual(sanitized.includes('sk-live-1234567890abcdef'), false);
    assert.ok(sanitized.includes('Bearer [REDACTED]'));
    assert.ok(sanitized.includes('api_key=[REDACTED]'));
  });

  await test('20. Kill Switch activation (INSTAGRAM_EXECUTION_ENABLED=false) immediately rejects live dispatch', async () => {
    const mockClient = new MockInstaFlowClient();
    const adapter = new InstagramExecutionAdapter(mockClient, {
      config: {
        executionMode: 'LIVE',
        executionEnabled: false, // Kill Switch Active
      },
    });

    const context = {
      actionId: 'act_test_20',
      idempotencyKey: 'idem_20',
      correlationId: 'corr_20',
      channel: 'INSTAGRAM',
      actionType: 'PUBLISH_SOCIAL_POST',
      content: {
        title: 'Title',
        hookText: 'Hook',
        primaryBody: 'Body',
        caption: 'Caption text',
        callToActionText: 'CTA',
        hashtags: [],
        structuredContent: {
          mediaUrl: 'https://assets.infloura.com/posts/sample.jpg',
        },
      },
      attemptNumber: 1,
      maxAttempts: 5,
    };

    const output = await adapter.execute(context);
    assert.strictEqual(output.success, false);
    assert.strictEqual(output.errorCategory, 'POLICY_VIOLATION');
    assert.ok(output.errorMessage?.includes('Kill Switch is active'));

    const capability = await adapter.checkCapability();
    assert.strictEqual(capability, 'NOT_READY');
  });

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

// Standalone runner
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  runStep28ExecutionTests()
    .then((res) => {
      console.log(`\nStep 28 Execution Suite: ${res.testsPassed}/${res.totalTests} tests passed.`);
      process.exit(res.success ? 0 : 1);
    })
    .catch((err) => {
      console.error('Step 28 test runner failed:', err);
      process.exit(1);
    });
}
