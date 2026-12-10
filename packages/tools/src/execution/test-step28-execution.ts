import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ExecutionGateway,
  ExecutionWorker,
  AdapterRegistry,
  UnapprovedActionError,
  AgentSelfApprovalExecutionError,
  ApprovalTamperError,
  sanitizeLogOutput,
  sanitizeMetadata,
} from './index.js';
import {
  OutboxClaimFencedError,
  OutboxMutationFencedError,
  createDatabaseClient,
  initializeSchema,
  SqliteOutboxRepository,
  SqliteTelemetryObservationRepository,
} from '@infloura/database';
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

  // =========================================================================
  // Step 70 Unit 5.3: Worker Claim Fencing, Late-Success & Confidentiality
  // =========================================================================

  class SpyExecutionAdapter {
    readonly channelName = 'INSTAGRAM';
    public executeCalls = 0;
    public lastContext: any = null;
    public shouldSucceed = true;
    public externalReferenceId = 'ig_media_spy_123';
    public safeMetadata: Record<string, unknown> = { mode: 'SPY' };
    public onBeforeExecute?: (() => Promise<void> | void) | undefined;
    public isRetryable = false;
    public errorCategory: string = 'ADAPTER_ERROR';
    public errorMessage: string = 'Spy adapter forced failure';

    async execute(context: any): Promise<any> {
      this.executeCalls++;
      this.lastContext = context;
      if (this.onBeforeExecute) {
        await this.onBeforeExecute();
      }
      if (this.shouldSucceed) {
        return {
          success: true,
          externalReferenceId: this.externalReferenceId,
          isRetryable: false,
          safeMetadata: this.safeMetadata,
        };
      }
      return {
        success: false,
        isRetryable: this.isRetryable,
        errorCategory: this.errorCategory,
        errorMessage: this.errorMessage,
      };
    }

    async checkCapability() {
      return 'READY';
    }
  }

  await test('21. Pre-adapter claim validation prevents adapter invocation on missing claim identity', async () => {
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
      correlationId: 'corr_test_21',
    });

    const spyAdapter = new SpyExecutionAdapter();
    const registry = new AdapterRegistry([spyAdapter as any]);
    const worker = new ExecutionWorker(outboxRepo, registry, {
      approvalRepo,
      workerId: 'worker_test_21',
    });

    const claimed = await worker.claimEligibleJob();
    assert.ok(claimed);

    // Corrupt claimToken (empty or missing)
    const corruptedJob = {
      ...claimed!,
      claimToken: '',
    };

    await assert.rejects(
      async () => worker.executeJob(corruptedJob),
      OutboxClaimFencedError
    );

    // Verify adapter was NEVER called
    assert.strictEqual(spyAdapter.executeCalls, 0, 'Adapter must not be invoked when claimToken is missing');
  });

  await test('22. Pre-adapter claim validation rejects invalid claimEpoch values (NaN, Infinity, 0, -1)', async () => {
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
      correlationId: 'corr_test_22',
    });

    const spyAdapter = new SpyExecutionAdapter();
    const registry = new AdapterRegistry([spyAdapter as any]);
    const worker = new ExecutionWorker(outboxRepo, registry, {
      approvalRepo,
      workerId: 'worker_test_22',
    });

    const claimed = await worker.claimEligibleJob();
    assert.ok(claimed);

    const invalidEpochs = [NaN, Infinity, -Infinity, 0, -1, 1.5];

    for (const invalidEpoch of invalidEpochs) {
      const corruptedJob = {
        ...claimed!,
        claimEpoch: invalidEpoch as any,
      };

      await assert.rejects(
        async () => worker.executeJob(corruptedJob),
        OutboxClaimFencedError
      );
    }

    assert.strictEqual(spyAdapter.executeCalls, 0, 'Adapter must not be invoked when claimEpoch is invalid');
  });

  await test('23. Pre-adapter claim validation rejects missing or mismatched ownerInstanceId', async () => {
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
      correlationId: 'corr_test_23',
    });

    const spyAdapter = new SpyExecutionAdapter();
    const registry = new AdapterRegistry([spyAdapter as any]);
    const worker = new ExecutionWorker(outboxRepo, registry, {
      approvalRepo,
      workerId: 'worker_test_23',
    });

    const claimed = await worker.claimEligibleJob();
    assert.ok(claimed);

    // Test missing ownerInstanceId
    await assert.rejects(
      async () => worker.executeJob({ ...claimed!, ownerInstanceId: '' }),
      OutboxClaimFencedError
    );

    // Test mismatched ownerInstanceId
    await assert.rejects(
      async () => worker.executeJob({ ...claimed!, ownerInstanceId: 'foreign_owner_node' }),
      OutboxClaimFencedError
    );

    assert.strictEqual(spyAdapter.executeCalls, 0, 'Adapter must not be invoked when ownerInstanceId is invalid');
  });

  await test('24. Late adapter success after supersession preserves exactly one orphan receipt and returns SUPERSEDED_ORPHAN result', async () => {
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
      correlationId: 'corr_test_24',
    });

    const spyAdapter = new SpyExecutionAdapter();
    spyAdapter.externalReferenceId = 'ig_media_late_u53_24';
    const registry = new AdapterRegistry([spyAdapter as any]);
    const worker = new ExecutionWorker(outboxRepo, registry, {
      approvalRepo,
      workerId: 'worker_test_24',
    });

    const claimed = await worker.claimEligibleJob();
    assert.ok(claimed);

    // Simulate supersession during in-flight adapter execution: claimEpoch is bumped to 2 by another worker / sweeper
    spyAdapter.onBeforeExecute = () => {
      const eventInRepo = (outboxRepo as any).events.get(claimed!.id);
      eventInRepo.claimEpoch = 2;
    };

    const result = await worker.executeJob(claimed!);
    assert.strictEqual(result.status, 'SUPERSEDED_ORPHAN');
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.isRetryable, false);
    assert.strictEqual(result.errorCategory, 'LATE_SUCCESS_SUPERSEDED');
    assert.strictEqual(result.externalReferenceId, 'ig_media_late_u53_24');
    assert.ok(result.safeMetadata.orphanedReceiptId);
    assert.strictEqual(result.safeMetadata.claimEpoch, 1);
    assert.strictEqual((result.safeMetadata as any).claimToken, undefined);

    // Verify exactly 1 orphaned receipt exists in repository
    const orphanMap = (outboxRepo as any).orphanedReceipts as Map<string, any>;
    assert.strictEqual(orphanMap.size, 1);
    const [orphan] = Array.from(orphanMap.values());
    assert.strictEqual(orphan.externalReferenceId, 'ig_media_late_u53_24');
    assert.strictEqual(orphan.outboxEventId, claimed!.id);
  });

  await test('25. Claim-token confidentiality in logs, safeMetadata, error strings, and nested arrays/objects', async () => {
    const secretToken = 'secret_token_hex_9999999999999999';

    // 1. Recursive sanitizeMetadata testing with nested objects and arrays
    const leakyMetadata = {
      claimToken: secretToken,
      channel: 'INSTAGRAM',
      nested: {
        claim_token: secretToken,
        arr: [
          { claimToken: secretToken, message: `Contains ${secretToken} in string` },
          `Raw string with ${secretToken}`,
        ],
      },
    };

    const cleaned = sanitizeMetadata(leakyMetadata, secretToken);
    const jsonStr = JSON.stringify(cleaned);

    assert.strictEqual(jsonStr.includes(secretToken), false, 'Active claimToken must be redacted from metadata strings');
    assert.strictEqual(jsonStr.includes('claimToken'), false, 'claimToken key must be stripped from metadata');
    assert.strictEqual(jsonStr.includes('claim_token'), false, 'claim_token key must be stripped from metadata');
    assert.ok(jsonStr.includes('[REDACTED_CLAIM_TOKEN]'), 'Token string must be replaced with [REDACTED_CLAIM_TOKEN]');

    // 2. sanitizeLogOutput with claimToken
    const logText = `Error during processing claimToken=${secretToken} occurred`;
    const cleanedLog = sanitizeLogOutput(logText, secretToken);
    assert.strictEqual(cleanedLog.includes(secretToken), false);
    assert.ok(cleanedLog.includes('[REDACTED_CLAIM_TOKEN]') || cleanedLog.includes('[REDACTED]'));
  });

  await test('26. Superseded execution strictly omits observation checkpoints, while normal completion schedules them', async () => {
    const approvalRepo = new InMemoryApprovalRepository();
    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    // Mock observation repo to verify checkpoint scheduling
    let checkpointsScheduledCount = 0;
    const mockObsRepo: any = {
      async scheduleCheckpoints(inputs: any[]) {
        checkpointsScheduledCount += inputs.length;
        return inputs;
      },
    };

    // Part A: Normal completion schedules checkpoints
    const { approval: appA, draftId: draftA, version: verA } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: appA.id,
      contentId: draftA,
      contentVersion: verA,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      correlationId: 'corr_test_26_a',
    });

    const spyAdapterA = new SpyExecutionAdapter();
    const workerA = new ExecutionWorker(outboxRepo, new AdapterRegistry([spyAdapterA as any]), {
      approvalRepo,
      observationRepo: mockObsRepo,
      workerId: 'worker_test_26_a',
    });

    const claimedA = await workerA.claimEligibleJob();
    assert.ok(claimedA);
    const resultA = await workerA.executeJob(claimedA!);
    assert.strictEqual(resultA.status, 'COMPLETED');
    assert.ok(checkpointsScheduledCount > 0, 'Normal completion must schedule observation checkpoints');

    // Part B: Superseded completion strictly omits checkpoints
    checkpointsScheduledCount = 0;
    const { approval: appB, draftId: draftB, version: verB } = await createApprovedPostFixture(approvalRepo);
    await gateway.enqueueAction({
      approvalId: appB.id,
      contentId: draftB,
      contentVersion: verB,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      correlationId: 'corr_test_26_b',
    });

    const spyAdapterB = new SpyExecutionAdapter();
    const workerB = new ExecutionWorker(outboxRepo, new AdapterRegistry([spyAdapterB as any]), {
      approvalRepo,
      observationRepo: mockObsRepo,
      workerId: 'worker_test_26_b',
    });

    const claimedB = await workerB.claimEligibleJob();
    assert.ok(claimedB);

    // Simulate supersession during in-flight adapter execution
    spyAdapterB.onBeforeExecute = () => {
      const eventB = (outboxRepo as any).events.get(claimedB!.id);
      eventB.claimEpoch = 2;
    };

    const resultB = await workerB.executeJob(claimedB!);
    assert.strictEqual(resultB.status, 'SUPERSEDED_ORPHAN');
    assert.strictEqual(checkpointsScheduledCount, 0, 'Superseded execution must NOT schedule observation checkpoints');
  });

  await test('27. Immutable owner identity remains consistent across lifecycle mutations without fallback substitution', async () => {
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
      correlationId: 'corr_test_27',
    });

    const fakeProcessLeaseManager: any = {
      instanceId: 'proc_lease_node_omega',
      isFenced: false,
      registerAbortController: () => {},
      unregisterAbortController: () => {},
    };

    const spyAdapter = new SpyExecutionAdapter();
    const worker = new ExecutionWorker(outboxRepo, new AdapterRegistry([spyAdapter as any]), {
      approvalRepo,
      processLeaseManager: fakeProcessLeaseManager,
      workerId: 'worker_fallback_id',
    });

    assert.strictEqual(worker.resolveBoundOwnerInstanceId(), 'proc_lease_node_omega');

    const claimed = await worker.claimEligibleJob();
    assert.ok(claimed);
    assert.strictEqual(claimed!.ownerInstanceId, 'proc_lease_node_omega');

    // If caller attempts to execute a job where ownerInstanceId is tampered, fail closed without fallback
    const tamperedJob = {
      ...claimed!,
      ownerInstanceId: 'tampered_owner_id',
    };

    await assert.rejects(
      async () => worker.executeJob(tamperedJob),
      OutboxClaimFencedError
    );

    // Valid job succeeds with bound ownerInstanceId
    const normalResult = await worker.executeJob(claimed!);
    assert.strictEqual(normalResult.status, 'COMPLETED');
  });

  await test('28. Shared SQLite execution uses repository-level fencing and orphan receipt handling (no raw SQL bypass)', async () => {
    const testDir = path.join(os.tmpdir(), `infloura-test28-sqlite-${Date.now()}`);
    fs.mkdirSync(testDir, { recursive: true });
    const dbPath = path.join(testDir, 'test28-worker.db');
    const dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);

    try {
      const approvalRepo = new InMemoryApprovalRepository();
      const sqliteOutboxRepo = new SqliteOutboxRepository(dbInstance);
      const sqliteObsRepo = new SqliteTelemetryObservationRepository(dbInstance);
      const gateway = new ExecutionGateway(approvalRepo, sqliteOutboxRepo);

      const seedSqliteApproval = (approval: any) => {
        dbInstance.sqlite.prepare(`
          INSERT INTO approval_requests (id, draft_id, action_type, payload, payload_hash, status, approved_by, approved_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        `).run(
          approval.id,
          approval.draftId,
          approval.actionType,
          typeof approval.payload === 'string' ? approval.payload : JSON.stringify(approval.payload),
          approval.payloadHash,
          approval.status,
          approval.approvedBy,
          approval.approvedAt
        );
      };

      // Part A: Normal completion cleans up lease & schedules checkpoints
      const { approval: appA, draftId: draftA, version: verA } = await createApprovedPostFixture(approvalRepo);
      seedSqliteApproval(appA);
      await gateway.enqueueAction({
        approvalId: appA.id,
        contentId: draftA,
        contentVersion: verA,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        correlationId: 'corr_test_28_a',
      });

      const spyAdapterA = new SpyExecutionAdapter();
      const workerA = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapterA as any]), {
        approvalRepo,
        observationRepo: sqliteObsRepo,
        workerId: 'worker_sqlite_28_a',
      });

      const claimedA = await workerA.claimEligibleJob();
      assert.ok(claimedA);
      const resultA = await workerA.executeJob(claimedA!);
      assert.strictEqual(resultA.status, 'COMPLETED');

      // Verify DB row has status=SENT, claim_token=NULL, lease_expires_at=NULL
      const rowA = dbInstance.sqlite.prepare('SELECT * FROM instaflow_outbox_events WHERE id = ?').get(claimedA!.id) as any;
      assert.strictEqual(rowA.status, 'SENT');
      assert.strictEqual(rowA.claim_token, null);
      assert.strictEqual(rowA.lease_expires_at, null);

      // Verify observation schedules exist in SQLite
      const schedulesA = dbInstance.sqlite
        .prepare('SELECT * FROM telemetry_observation_schedules WHERE outbox_event_id = ?')
        .all(claimedA!.id) as any[];
      assert.ok(schedulesA.length > 0, 'Shared SQLite must schedule checkpoints on normal completion');

      // Part B: Superseded completion triggers orphan receipt persistence and skips checkpoints
      const { approval: appB, draftId: draftB, version: verB } = await createApprovedPostFixture(approvalRepo);
      seedSqliteApproval(appB);
      await gateway.enqueueAction({
        approvalId: appB.id,
        contentId: draftB,
        contentVersion: verB,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        correlationId: 'corr_test_28_b',
      });

      const spyAdapterB = new SpyExecutionAdapter();
      spyAdapterB.externalReferenceId = 'ig_media_sqlite_late_28b';
      const workerB = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapterB as any]), {
        approvalRepo,
        observationRepo: sqliteObsRepo,
        workerId: 'worker_sqlite_28_b',
      });

      const claimedB = await workerB.claimEligibleJob();
      assert.ok(claimedB);

      // External supersession during in-flight adapter execution: increment claim_epoch in SQLite directly
      spyAdapterB.onBeforeExecute = () => {
        dbInstance.sqlite.prepare('UPDATE instaflow_outbox_events SET claim_epoch = claim_epoch + 1 WHERE id = ?').run(claimedB!.id);
      };

      const resultB = await workerB.executeJob(claimedB!);
      assert.strictEqual(resultB.status, 'SUPERSEDED_ORPHAN');
      assert.strictEqual(resultB.success, false);
      assert.strictEqual(resultB.externalReferenceId, 'ig_media_sqlite_late_28b');

      // Verify orphaned receipt persisted in outbox_orphaned_receipts
      const orphanRow = dbInstance.sqlite
        .prepare('SELECT * FROM outbox_orphaned_receipts WHERE outbox_event_id = ?')
        .get(claimedB!.id) as any;
      assert.ok(orphanRow, 'Orphan receipt must be persisted in SQLite table');
      assert.strictEqual(orphanRow.external_reference_id, 'ig_media_sqlite_late_28b');

      // Verify zero observation schedules created for the superseded event
      const schedulesB = dbInstance.sqlite
        .prepare('SELECT * FROM telemetry_observation_schedules WHERE outbox_event_id = ?')
        .all(claimedB!.id) as any[];
      assert.strictEqual(schedulesB.length, 0, 'No observation schedules must be created for superseded execution');
    } finally {
      try {
        dbInstance.sqlite.close();
        fs.rmSync(testDir, { recursive: true, force: true });
      } catch {}
    }
  });

  await test('29. Worker tick() absorbs late success supersession cleanly without unhandled promise rejection', async () => {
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
      correlationId: 'corr_test_29',
    });

    const spyAdapter = new SpyExecutionAdapter();
    spyAdapter.externalReferenceId = 'ig_media_tick_late_29';
    spyAdapter.onBeforeExecute = () => {
      // During in-flight adapter execution, claim is superseded in repo
      for (const record of (outboxRepo as any).events.values()) {
        record.claimEpoch = (record.claimEpoch || 1) + 1;
      }
    };
    const worker = new ExecutionWorker(outboxRepo, new AdapterRegistry([spyAdapter as any]), {
      approvalRepo,
      workerId: 'worker_test_29',
    });
    worker.markStarted();

    const tickResult = await worker.tick();
    assert.ok(tickResult);
    assert.strictEqual(tickResult!.status, 'SUPERSEDED_ORPHAN');
    assert.strictEqual(tickResult!.success, false);
    assert.strictEqual(tickResult!.externalReferenceId, 'ig_media_tick_late_29');
  });

  await test('30. Real shared SQLite late success after Branch 1B quarantine persists orphaned receipt without duplicate delivery', async () => {
    const testDir = path.join(os.tmpdir(), `infloura-test30-sqlite-${Date.now()}`);
    fs.mkdirSync(testDir, { recursive: true });
    const dbPath = path.join(testDir, 'test30-worker.db');
    const dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);

    try {
      const approvalRepo = new InMemoryApprovalRepository();
      const sqliteOutboxRepo = new SqliteOutboxRepository(dbInstance);
      const sqliteObsRepo = new SqliteTelemetryObservationRepository(dbInstance);
      const gateway = new ExecutionGateway(approvalRepo, sqliteOutboxRepo);

      const seedSqliteApproval = (approval: any) => {
        dbInstance.sqlite.prepare(`
          INSERT INTO approval_requests (id, draft_id, action_type, payload, payload_hash, status, approved_by, approved_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        `).run(
          approval.id,
          approval.draftId,
          approval.actionType,
          typeof approval.payload === 'string' ? approval.payload : JSON.stringify(approval.payload),
          approval.payloadHash,
          approval.status,
          approval.approvedBy,
          approval.approvedAt
        );
      };

      const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);
      seedSqliteApproval(approval);

      await gateway.enqueueAction({
        approvalId: approval.id,
        contentId: draftId,
        contentVersion: version,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        correlationId: 'corr_test_30',
      });

      let signalAdapterStarted!: () => void;
      const adapterStartedPromise = new Promise<void>((resolve) => {
        signalAdapterStarted = resolve;
      });
      let releaseAdapter!: () => void;
      const releaseAdapterPromise = new Promise<void>((resolve) => {
        releaseAdapter = resolve;
      });

      const spyAdapterA = new SpyExecutionAdapter();
      spyAdapterA.externalReferenceId = 'ig_media_sqlite_late_30';
      spyAdapterA.onBeforeExecute = async () => {
        signalAdapterStarted();
        await releaseAdapterPromise;
      };

      const workerA = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapterA as any]), {
        approvalRepo,
        observationRepo: sqliteObsRepo,
        workerId: 'worker_sqlite_30_a',
      });

      const spyAdapterB = new SpyExecutionAdapter();
      const workerB = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapterB as any]), {
        approvalRepo,
        observationRepo: sqliteObsRepo,
        workerId: 'worker_sqlite_30_b',
      });

      const claimedA = await workerA.claimEligibleJob();
      assert.ok(claimedA);
      assert.strictEqual(claimedA!.claimEpoch, 1);

      const workerAPromise = workerA.executeJob(claimedA!);
      await adapterStartedPromise;

      // Verify dispatchState is durably committed in SQLite while in-flight
      const inFlightRow = dbInstance.sqlite.prepare('SELECT status, payload FROM instaflow_outbox_events WHERE id = ?').get(claimedA!.id) as any;
      assert.strictEqual(inFlightRow.status, 'PENDING');
      const inFlightPayload = JSON.parse(inFlightRow.payload);
      assert.ok(inFlightPayload.dispatchState, 'dispatchState must be durably committed before adapter execution');

      // Advance only lease_expires_at into the past (keeping dispatchState, token, epoch intact)
      dbInstance.sqlite
        .prepare("UPDATE instaflow_outbox_events SET lease_expires_at = datetime('now', '-5 minutes') WHERE id = ?")
        .run(claimedA!.id);

      // Worker B polls: Branch 1B sweeps expired post-dispatch event to QUARANTINED; Worker B receives null
      const claimedB = await workerB.claimEligibleJob();
      assert.strictEqual(claimedB, null, 'Worker B must not claim post-dispatch expired event');

      // Verify Branch 1B quarantined the event
      const quarantinedRow = dbInstance.sqlite
        .prepare('SELECT status, quarantine_reason, payload FROM instaflow_outbox_events WHERE id = ?')
        .get(claimedA!.id) as any;
      assert.strictEqual(quarantinedRow.status, 'QUARANTINED');
      assert.strictEqual(quarantinedRow.quarantine_reason, 'DISPATCH_TIMEOUT_UNCONFIRMED');
      const quarantinedPayload = JSON.parse(quarantinedRow.payload);
      assert.ok(quarantinedPayload.dispatchState, 'dispatchState marker must remain intact after quarantine');

      // Release Worker A's adapter barrier to allow late success completion
      releaseAdapter();
      const resultA = await workerAPromise;

      // Verify NormalizedExecutionResult
      assert.strictEqual(resultA.status, 'SUPERSEDED_ORPHAN');
      assert.strictEqual(resultA.success, false);
      assert.strictEqual(resultA.isRetryable, false);
      assert.strictEqual(resultA.externalReferenceId, 'ig_media_sqlite_late_30');

      // Verify exactly one orphaned receipt exists in SQLite
      const orphanRows = dbInstance.sqlite
        .prepare('SELECT * FROM outbox_orphaned_receipts WHERE outbox_event_id = ?')
        .all(claimedA!.id) as any[];
      assert.strictEqual(orphanRows.length, 1, 'Exactly one orphaned receipt must be persisted');
      assert.strictEqual(orphanRows[0].external_reference_id, 'ig_media_sqlite_late_30');
      assert.strictEqual(orphanRows[0].claim_token, claimedA!.claimToken);

      // Verify outbox event remains QUARANTINED with reason DISPATCH_TIMEOUT_UNCONFIRMED
      const finalRow = dbInstance.sqlite
        .prepare('SELECT status, quarantine_reason FROM instaflow_outbox_events WHERE id = ?')
        .get(claimedA!.id) as any;
      assert.strictEqual(finalRow.status, 'QUARANTINED');
      assert.strictEqual(finalRow.quarantine_reason, 'DISPATCH_TIMEOUT_UNCONFIRMED');

      // Verify zero Worker B dispatches and zero duplicate dispatches
      assert.strictEqual(spyAdapterA.executeCalls, 1, 'Worker A adapter must be called exactly once');
      assert.strictEqual(spyAdapterB.executeCalls, 0, 'Worker B must not execute adapter');

      // Verify zero observation checkpoints scheduled
      const schedules = dbInstance.sqlite
        .prepare('SELECT * FROM telemetry_observation_schedules WHERE outbox_event_id = ?')
        .all(claimedA!.id) as any[];
      assert.strictEqual(schedules.length, 0, 'No observation schedules must be created for superseded late success');
    } finally {
      try {
        dbInstance.sqlite.close();
        fs.rmSync(testDir, { recursive: true, force: true });
      } catch {}
    }
  });

  await test('31. Critical log sanitization and fail-closed error propagation on delivery-receipt persistence failure', async () => {
    interface CapturedLogEntry {
      metadata: Record<string, unknown>;
      message: string;
    }
    const capturedErrorLogs: CapturedLogEntry[] = [];
    const spyLogger = {
      error: (metadata: any, message?: string) => {
        capturedErrorLogs.push({ metadata: metadata as Record<string, unknown>, message: message || '' });
      },
      warn: () => {},
      info: () => {},
      debug: () => {},
    };

    const secretClaimToken = 'secret_claim_token_99999';
    const injectedError = new Error(
      `SQLITE_IOERR: disk I/O failure\r\ntoken=super_secret_key_12345678 and claimToken=${secretClaimToken}\nLine 2 injection`
    );
    const untrustedExternalRef =
      'ig_media_12345\r\nBearer sensitive_bearer_token_xyz8888\nclaimToken=secret_claim_token_99999';

    const approvalRepo = new InMemoryApprovalRepository();
    const { approval, draftId, version } = await createApprovedPostFixture(approvalRepo);

    const outboxRepo = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);
    await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: draftId,
      contentVersion: version,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      correlationId: 'corr_test_31',
    });

    let checkpointScheduleCalls = 0;
    const mockObsRepo = {
      scheduleCheckpoints: async () => {
        checkpointScheduleCalls++;
      },
      getPendingObservations: async () => [],
      recordObservation: async () => {},
      claimDueObservations: async () => [],
      reclaimStaleObservations: async () => 0,
      completeObservation: async () => {},
      failObservation: async () => {},
    };

    const spyAdapter = new SpyExecutionAdapter();
    spyAdapter.externalReferenceId = untrustedExternalRef;

    const worker = new ExecutionWorker(outboxRepo, new AdapterRegistry([spyAdapter as any]), {
      approvalRepo,
      observationRepo: mockObsRepo as any,
      workerId: 'worker_test_31',
      logger: spyLogger,
    });

    const claimedJob = await worker.claimEligibleJob();
    assert.ok(claimedJob);
    (claimedJob as any).claimToken = secretClaimToken;
    const dbRecord = (outboxRepo as any).events.get(claimedJob!.id);
    if (dbRecord) {
      dbRecord.claimToken = secretClaimToken;
    }

    // Simulate database storage failure during markSent
    outboxRepo.markSent = async () => {
      throw injectedError;
    };

    // 1. Error Propagation (Fail-Closed)
    await assert.rejects(async () => worker.executeJob(claimedJob!), (err: any) => err === injectedError);

    // 2. Zero Auto-Redispatch
    assert.strictEqual(spyAdapter.executeCalls, 1, 'Adapter must be executed exactly once');

    // 3. Zero Observation Checkpoints
    assert.strictEqual(checkpointScheduleCalls, 0, 'Observation checkpoints must be skipped on storage failure');

    // 4. Exactly One Critical Error Log
    assert.strictEqual(capturedErrorLogs.length, 1, 'Exactly one critical error log must be emitted');

    const logEntry = capturedErrorLogs[0]!;

    // 5. Formatted Message Prefix
    assert.ok(
      logEntry.message.startsWith('CRITICAL_DELIVERY_RECEIPT_PERSISTENCE_FAILED:'),
      'Log message must start with CRITICAL_DELIVERY_RECEIPT_PERSISTENCE_FAILED:'
    );

    // 6. Claim Token Scrubbed from Entire Log Entry
    const serializedLog = JSON.stringify(logEntry);
    assert.strictEqual(serializedLog.includes(secretClaimToken), false, 'Claim token must be scrubbed from log entry');

    // 7. Credential Patterns Scrubbed
    const errorMeta = String(logEntry.metadata['error'] || '');
    const refMeta = String(logEntry.metadata['externalReferenceId'] || '');

    assert.strictEqual(logEntry.message.includes('super_secret_key_12345678'), false);
    assert.strictEqual(logEntry.message.includes('sensitive_bearer_token_xyz8888'), false);
    assert.strictEqual(errorMeta.includes('super_secret_key_12345678'), false);
    assert.strictEqual(refMeta.includes('sensitive_bearer_token_xyz8888'), false);

    // 8. Newline & Log-Injection Normalization (CWE-117)
    assert.strictEqual(refMeta.includes('\n'), false);
    assert.strictEqual(refMeta.includes('\r'), false);
    assert.strictEqual(errorMeta.includes('\n'), false);
    assert.strictEqual(errorMeta.includes('\r'), false);
    assert.strictEqual(logEntry.message.includes('\n'), false);
    assert.strictEqual(logEntry.message.includes('\r'), false);

    // 9. No Raw Error Object or Stack Leaked
    assert.strictEqual(logEntry.metadata['err'], undefined, 'Must not leak raw err object');
    assert.strictEqual(typeof logEntry.metadata['error'], 'string');
    assert.strictEqual(errorMeta.includes('at '), false, 'Must not leak stack trace');

    // 10. Operational Diagnostics Preserved
    assert.strictEqual(logEntry.metadata['jobId'], claimedJob!.id);
    assert.strictEqual(logEntry.metadata['actionId'], (claimedJob!.payload as any).actionId);
    assert.strictEqual(logEntry.metadata['correlationId'], (claimedJob!.payload as any).correlationId);
    assert.ok(refMeta.startsWith('ig_media_12345'), 'Must preserve sanitized external reference prefix');
  });

  await test('32. Stale worker retryable and permanent mutations are fenced following Branch 1B quarantine (Lifecycle A)', async () => {
    const testDir = path.join(os.tmpdir(), `infloura-test32-sqlite-${Date.now()}`);
    fs.mkdirSync(testDir, { recursive: true });
    const dbPath = path.join(testDir, 'test32-worker.db');
    const dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);

    try {
      const approvalRepo = new InMemoryApprovalRepository();
      const sqliteOutboxRepo = new SqliteOutboxRepository(dbInstance);
      const gateway = new ExecutionGateway(approvalRepo, sqliteOutboxRepo);

      const seedSqliteApproval = (approval: any) => {
        dbInstance.sqlite.prepare(`
          INSERT INTO approval_requests (id, draft_id, action_type, payload, payload_hash, status, approved_by, approved_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        `).run(
          approval.id,
          approval.draftId,
          approval.actionType,
          typeof approval.payload === 'string' ? approval.payload : JSON.stringify(approval.payload),
          approval.payloadHash,
          approval.status,
          approval.approvedBy,
          approval.approvedAt
        );
      };

      // -----------------------------------------------------------------------
      // Sub-case 32A: Retryable failure attempting rescheduleRetryableError
      // -----------------------------------------------------------------------
      {
        const { approval: appA, draftId: draftA, version: verA } = await createApprovedPostFixture(approvalRepo);
        seedSqliteApproval(appA);

        await gateway.enqueueAction({
          approvalId: appA.id,
          contentId: draftA,
          contentVersion: verA,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
          correlationId: 'corr_test_32a',
        });

        let signalStarted32A!: () => void;
        const startedPromise32A = new Promise<void>((resolve) => {
          signalStarted32A = resolve;
        });
        let release32A!: () => void;
        const releasePromise32A = new Promise<void>((resolve) => {
          release32A = resolve;
        });

        const spyAdapter32A = new SpyExecutionAdapter();
        spyAdapter32A.shouldSucceed = false;
        spyAdapter32A.isRetryable = true;
        spyAdapter32A.errorCategory = 'RATE_LIMIT';
        spyAdapter32A.errorMessage = 'Rate limit reached';
        spyAdapter32A.onBeforeExecute = async () => {
          signalStarted32A();
          await releasePromise32A;
        };

        const worker32A = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapter32A as any]), {
          approvalRepo,
          workerId: 'worker_sqlite_32a',
        });

        const spyAdapterB = new SpyExecutionAdapter();
        const workerB = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapterB as any]), {
          approvalRepo,
          workerId: 'worker_sqlite_32_b',
        });

        const claimed32A = await worker32A.claimEligibleJob();
        assert.ok(claimed32A);

        const workerAPromise = worker32A.executeJob(claimed32A!);
        await startedPromise32A;

        // Verify dispatchState durably committed before adapter execution
        const inFlightRow = dbInstance.sqlite.prepare('SELECT status, payload FROM instaflow_outbox_events WHERE id = ?').get(claimed32A!.id) as any;
        assert.strictEqual(inFlightRow.status, 'PENDING');
        const inFlightPayload = JSON.parse(inFlightRow.payload);
        assert.ok(inFlightPayload.dispatchState, 'dispatchState must be durably committed');

        // Advance lease into the past without touching dispatchState
        dbInstance.sqlite
          .prepare("UPDATE instaflow_outbox_events SET lease_expires_at = datetime('now', '-5 minutes') WHERE id = ?")
          .run(claimed32A!.id);

        // Worker B polls: Branch 1B sweeps row to QUARANTINED; Worker B receives null
        const claimedB = await workerB.claimEligibleJob();
        assert.strictEqual(claimedB, null, 'Worker B must not claim post-dispatch expired row');

        const quarantinedRow = dbInstance.sqlite
          .prepare('SELECT status, quarantine_reason, payload FROM instaflow_outbox_events WHERE id = ?')
          .get(claimed32A!.id) as any;
        assert.strictEqual(quarantinedRow.status, 'QUARANTINED');
        assert.strictEqual(quarantinedRow.quarantine_reason, 'DISPATCH_TIMEOUT_UNCONFIRMED');

        // Release Worker A: attempts rescheduleRetryableError on quarantined row -> OutboxMutationFencedError
        release32A();
        await assert.rejects(async () => await workerAPromise, OutboxMutationFencedError);

        // Verify quarantine state and dispatchState preserved intact; zero writes from Worker A
        const afterRowA = dbInstance.sqlite
          .prepare('SELECT status, quarantine_reason, payload FROM instaflow_outbox_events WHERE id = ?')
          .get(claimed32A!.id) as any;
        assert.strictEqual(afterRowA.status, 'QUARANTINED');
        assert.strictEqual(afterRowA.quarantine_reason, 'DISPATCH_TIMEOUT_UNCONFIRMED');
        assert.ok(JSON.parse(afterRowA.payload).dispatchState);
      }

      // -----------------------------------------------------------------------
      // Sub-case 32B: Permanent failure attempting failJobPermanently
      // -----------------------------------------------------------------------
      {
        const { approval: appB, draftId: draftB, version: verB } = await createApprovedPostFixture(approvalRepo);
        seedSqliteApproval(appB);

        await gateway.enqueueAction({
          approvalId: appB.id,
          contentId: draftB,
          contentVersion: verB,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
          correlationId: 'corr_test_32b',
        });

        let signalStarted32B!: () => void;
        const startedPromise32B = new Promise<void>((resolve) => {
          signalStarted32B = resolve;
        });
        let release32B!: () => void;
        const releasePromise32B = new Promise<void>((resolve) => {
          release32B = resolve;
        });

        const spyAdapter32B = new SpyExecutionAdapter();
        spyAdapter32B.shouldSucceed = false;
        spyAdapter32B.isRetryable = false;
        spyAdapter32B.errorCategory = 'PERMANENT_ERROR';
        spyAdapter32B.errorMessage = 'Fatal error occurred';
        spyAdapter32B.onBeforeExecute = async () => {
          signalStarted32B();
          await releasePromise32B;
        };

        const worker32B = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapter32B as any]), {
          approvalRepo,
          workerId: 'worker_sqlite_32b',
        });

        const spyAdapterB2 = new SpyExecutionAdapter();
        const workerB2 = new ExecutionWorker(sqliteOutboxRepo, new AdapterRegistry([spyAdapterB2 as any]), {
          approvalRepo,
          workerId: 'worker_sqlite_32_b2',
        });

        const claimed32B = await worker32B.claimEligibleJob();
        assert.ok(claimed32B);

        const workerBPromise = worker32B.executeJob(claimed32B!);
        await startedPromise32B;

        // Verify dispatchState durably committed
        const inFlightRowB = dbInstance.sqlite.prepare('SELECT status, payload FROM instaflow_outbox_events WHERE id = ?').get(claimed32B!.id) as any;
        assert.strictEqual(inFlightRowB.status, 'PENDING');
        const inFlightPayloadB = JSON.parse(inFlightRowB.payload);
        assert.ok(inFlightPayloadB.dispatchState);

        // Advance lease into the past without touching dispatchState
        dbInstance.sqlite
          .prepare("UPDATE instaflow_outbox_events SET lease_expires_at = datetime('now', '-5 minutes') WHERE id = ?")
          .run(claimed32B!.id);

        // Worker B2 polls: Branch 1B sweeps row to QUARANTINED
        const claimedB2 = await workerB2.claimEligibleJob();
        assert.strictEqual(claimedB2, null);

        const quarantinedRowB = dbInstance.sqlite
          .prepare('SELECT status, quarantine_reason, payload FROM instaflow_outbox_events WHERE id = ?')
          .get(claimed32B!.id) as any;
        assert.strictEqual(quarantinedRowB.status, 'QUARANTINED');
        assert.strictEqual(quarantinedRowB.quarantine_reason, 'DISPATCH_TIMEOUT_UNCONFIRMED');

        // Release Worker 32B: attempts failJobPermanently on quarantined row -> OutboxMutationFencedError
        release32B();
        await assert.rejects(async () => await workerBPromise, OutboxMutationFencedError);

        // Verify quarantine state and dispatchState preserved intact; zero writes
        const afterRowB = dbInstance.sqlite
          .prepare('SELECT status, quarantine_reason, payload FROM instaflow_outbox_events WHERE id = ?')
          .get(claimed32B!.id) as any;
        assert.strictEqual(afterRowB.status, 'QUARANTINED');
        assert.strictEqual(afterRowB.quarantine_reason, 'DISPATCH_TIMEOUT_UNCONFIRMED');
        assert.ok(JSON.parse(afterRowB.payload).dispatchState);
      }
    } finally {
      try {
        dbInstance.sqlite.close();
        fs.rmSync(testDir, { recursive: true, force: true });
      } catch {}
    }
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
