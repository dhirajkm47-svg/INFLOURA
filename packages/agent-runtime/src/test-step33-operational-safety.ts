import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteOutboxRepository,
  SqliteApprovalRepository,
  SqliteCycleRepository,
  SqliteWorkerHeartbeatRepository,
  SqliteContentDraftRepository,
} from '@infloura/database';
import {
  ExecutionGateway,
  ExecutionWorker,
  AdapterRegistry,
  MockExecutionAdapter,
  InstagramExecutionAdapter,
  computeCanonicalApprovalHash,
  UnapprovedActionError,
  AgentSelfApprovalExecutionError,
  ApprovalTamperError,
  MockInstaFlowClient,
  sanitizeLogOutput,
  createInstaFlowClient,
  InstaFlowConfigError,
  WorkerHeartbeatService,
} from '@infloura/tools';

export async function runOperationalSafetyTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passedCount = 0;
  const totalTests = 8;

  const testDir = path.resolve('./.infloura/test-step33-safety-db');
  const testDbPath = path.join(testDir, `step33-safety-${Date.now()}.db`);

  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  let dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(dbInstance);

  const runTest = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      passedCount++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}:`, err);
      throw err;
    }
  };

  console.log('\nRunning Step 33: Production Readiness & Operational Safety Audit Suite...\n');

  try {
    // -----------------------------------------------------------------------
    // Test 1: Configuration Safety & Fail-Closed Startup Validation
    // -----------------------------------------------------------------------
    await runTest('1. Startup Configuration Safety: Fail-closed on invalid configs & live mode requirements', async () => {
      // 1.1 Live mode with missing API key in production must throw
      assert.throws(
        () => {
          createInstaFlowClient(
            {
              provider: 'http',
              baseUrl: 'https://instaflow.example.com',
              apiKey: '',
            },
            { NODE_ENV: 'production' } as any
          );
        },
        (err: any) => err instanceof InstaFlowConfigError && err.message.includes('INFLOURA_INSTAFLOW_API_KEY is required')
      );

      // 1.2 Unknown provider must throw
      assert.throws(
        () => {
          createInstaFlowClient({ provider: 'unsupported_provider' as any });
        },
        /Invalid enum value|Unsupported provider/i
      );

      // 1.3 Instagram Execution Adapter Kill Switch check
      const killSwitchAdapter = new InstagramExecutionAdapter(new MockInstaFlowClient(), {
        config: {
          executionMode: 'LIVE',
          executionEnabled: false,
        },
      });

      const killSwitchExecResult = await killSwitchAdapter.execute({
        actionId: 'act_kill_01',
        idempotencyKey: 'idemp_kill_01',
        correlationId: 'corr_kill_01',
        channel: 'INSTAGRAM',
        actionType: 'PUBLISH_SOCIAL_POST',
        content: {
          title: 'Kill switch test',
          hookText: 'Hook',
          primaryBody: 'Body',
          caption: 'Caption',
          callToActionText: 'CTA',
          hashtags: [],
        },
        attemptNumber: 1,
        maxAttempts: 5,
      });

      assert.strictEqual(killSwitchExecResult.success, false);
      assert.strictEqual(killSwitchExecResult.errorCategory, 'POLICY_VIOLATION');
      assert.ok(killSwitchExecResult.errorMessage?.includes('Kill Switch is active'));

      // 1.4 Sensitive token log sanitization check
      const dirtyLog = 'Failed request with token Bearer secret_token_123456789 and api_key="secret_key_abcdef123"';
      const cleanLog = sanitizeLogOutput(dirtyLog);
      assert.strictEqual(cleanLog.includes('secret_token_123456789'), false);
      assert.strictEqual(cleanLog.includes('secret_key_abcdef123'), false);
      assert.ok(cleanLog.includes('Bearer [REDACTED]'));
    });

    // -----------------------------------------------------------------------
    // Test 2: SQLite Pragmas, WAL Mode, and Client Restart Durability
    // -----------------------------------------------------------------------
    await runTest('2. Database Resilience: WAL mode, busy timeout, and schema integrity across restart', async () => {
      // 2.1 Verify SQLite PRAGMAs
      const journalMode = dbInstance.sqlite.pragma('journal_mode', { simple: true });
      assert.strictEqual(journalMode, 'wal');

      const foreignKeys = dbInstance.sqlite.pragma('foreign_keys', { simple: true });
      assert.strictEqual(foreignKeys, 1);

      // 2.2 Insert an outbox record into SQLite
      const outboxRepo = new SqliteOutboxRepository(dbInstance);
      const enqueued = await outboxRepo.enqueue({
        eventType: 'EXECUTE_MARKETING_ACTION',
        payload: { testData: 'persistence_check_step33' },
        status: 'PENDING',
      });
      assert.ok(enqueued.id);

      // 2.3 Simulate hard process restart / close database connection
      dbInstance.close();

      // 2.4 Reopen database from disk and verify durability
      dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
      const reopenedRepo = new SqliteOutboxRepository(dbInstance);
      const retrieved = await reopenedRepo.getById(enqueued.id);

      assert.ok(retrieved);
      assert.strictEqual(retrieved.id, enqueued.id);
      assert.strictEqual((retrieved.payload as any).testData, 'persistence_check_step33');
      await reopenedRepo.markSent(enqueued.id);
    });

    // -----------------------------------------------------------------------
    // Test 3: Outbox Lease Management & Expired Lease Recovery
    // -----------------------------------------------------------------------
    await runTest('3. Outbox Reliability: Durable lease persistence and expired lease recovery', async () => {
      const outboxRepo = new SqliteOutboxRepository(dbInstance);
      const adapterRegistry = new AdapterRegistry();
      adapterRegistry.register(new MockExecutionAdapter('MOCK_SOCIAL'));

      const workerA = new ExecutionWorker(outboxRepo, adapterRegistry, {
        workerId: 'worker_safety_A',
        leaseDurationMs: 1000, // 1 second lease for deterministic testing
      });

      const workerB = new ExecutionWorker(outboxRepo, adapterRegistry, {
        workerId: 'worker_safety_B',
        leaseDurationMs: 5000,
      });

      // 3.1 Enqueue outbox item
      const job = await outboxRepo.enqueue({
        eventType: 'EXECUTE_MARKETING_ACTION',
        payload: {
          actionId: 'act_safety_001',
          idempotencyKey: 'idemp_safety_001',
          channel: 'MOCK_SOCIAL',
          actionType: 'PUBLISH_POST',
          content: {
            title: 'Safety test',
            hookText: 'Hook',
            primaryBody: 'Body',
            caption: 'Safety test caption',
            callToActionText: 'CTA',
            hashtags: [],
          },
        },
        status: 'PENDING',
      });

      // 3.2 Worker A claims job
      const claimedByA = await workerA.claimEligibleJob();
      assert.ok(claimedByA);
      assert.strictEqual(claimedByA.id, job.id);
      const payloadA = claimedByA.payload as any;
      assert.strictEqual(payloadA.lease?.ownerId, 'worker_safety_A');

      // 3.3 Worker B immediately attempts to claim; MUST be rejected due to active lease
      const claimedByBBeforeExpiry = await workerB.claimEligibleJob();
      assert.strictEqual(claimedByBBeforeExpiry, null);

      // 3.4 Wait for Worker A's 1-second lease to expire
      await new Promise((resolve) => setTimeout(resolve, 1100));

      // 3.5 Worker B claims now-expired job; MUST succeed and establish lease for B
      const claimedByBAfterExpiry = await workerB.claimEligibleJob();
      assert.ok(claimedByBAfterExpiry);
      assert.strictEqual(claimedByBAfterExpiry.id, job.id);
      const payloadB = claimedByBAfterExpiry.payload as any;
      assert.strictEqual(payloadB.lease?.ownerId, 'worker_safety_B');
      await outboxRepo.markSent(job.id, {
        claimToken: claimedByBAfterExpiry.claimToken!,
        expectedClaimEpoch: claimedByBAfterExpiry.claimEpoch!,
      });
    });

    // -----------------------------------------------------------------------
    // Test 4: Bounded Retries & Dead Letter Queue (DLQ) Transition
    // -----------------------------------------------------------------------
    await runTest('4. Job Reliability: Bounded retries and deterministic Dead Letter Queue transition', async () => {
      const approvalRepo = new SqliteApprovalRepository(dbInstance.db);
      const outboxRepo = new SqliteOutboxRepository(dbInstance);
      const adapterRegistry = new AdapterRegistry();

      // Register failing adapter that marks errors as retryable
      adapterRegistry.register({
        channelName: 'FAILING_CHANNEL',
        execute: async () => ({
          success: false,
          isRetryable: true,
          errorCategory: 'NETWORK_TIMEOUT',
          errorMessage: 'Simulated downstream timeout error',
        }),
      });

      const snapDlq = {
        contentId: 'draft_dlq_001',
        version: 1,
        title: 'DLQ test',
        hookText: 'Hook',
        primaryBody: 'Body',
        caption: 'DLQ test caption',
        callToActionText: 'CTA',
        keywordTrigger: undefined,
        structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
      };
      await approvalRepo.create({
        id: 'appr_dlq_001',
        draftId: 'draft_dlq_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: snapDlq,
        payloadHash: computeCanonicalApprovalHash(snapDlq),
        status: 'APPROVED',
        approvedBy: 'human_operator_charlie',
      });

      const maxAttempts = 3;
      const worker = new ExecutionWorker(outboxRepo, adapterRegistry, {
        workerId: 'worker_dlq_test',
        maxAttempts,
        approvalRepo,
      });

      const dlqJob = await outboxRepo.enqueue({
        eventType: 'EXECUTE_MARKETING_ACTION',
        payload: {
          actionId: 'act_dlq_001',
          approvalId: 'appr_dlq_001',
          contentId: 'draft_dlq_001',
          contentVersion: 1,
          idempotencyKey: 'idemp_dlq_001',
          channel: 'FAILING_CHANNEL',
          actionType: 'PUBLISH_POST',
          content: {
            title: snapDlq.title,
            hookText: snapDlq.hookText,
            primaryBody: snapDlq.primaryBody,
            caption: snapDlq.caption,
            callToActionText: snapDlq.callToActionText,
            hashtags: [],
            structuredContent: snapDlq.structuredContent,
          },
        },
        status: 'PENDING',
        maxRetries: maxAttempts,
      });

      // Attempt 1 -> RETRY_SCHEDULED
      let claimed = await worker.claimEligibleJob();
      assert.ok(claimed);
      let res = await worker.executeJob(claimed);
      assert.strictEqual(res.status, 'RETRY_SCHEDULED');
      assert.strictEqual(res.attemptNumber, 1);

      // Fast-forward nextAttemptAt to make it immediately eligible for Attempt 2
      await outboxRepo.rescheduleRetry(dlqJob.id, new Date(Date.now() - 1000).toISOString());

      // Attempt 2 -> RETRY_SCHEDULED
      claimed = await worker.claimEligibleJob();
      assert.ok(claimed);
      res = await worker.executeJob(claimed);
      assert.strictEqual(res.status, 'RETRY_SCHEDULED');
      assert.strictEqual(res.attemptNumber, 2);

      // Fast-forward nextAttemptAt for Attempt 3 (Final attempt)
      await outboxRepo.rescheduleRetry(dlqJob.id, new Date(Date.now() - 1000).toISOString());

      // Attempt 3 -> DEAD_LETTER
      claimed = await worker.claimEligibleJob();
      assert.ok(claimed);
      res = await worker.executeJob(claimed);
      assert.strictEqual(res.status, 'DEAD_LETTER');
      assert.strictEqual(res.attemptNumber, 3);

      // Verify SQLite state is DEAD_LETTER
      const finalDbRecord = await outboxRepo.getById(dlqJob.id);
      assert.ok(finalDbRecord);
      assert.strictEqual(finalDbRecord.status, 'DEAD_LETTER');
      assert.strictEqual(finalDbRecord.retryCount, 3);
      assert.ok(finalDbRecord.errorLog?.includes('Simulated downstream timeout error'));
    });

    // -----------------------------------------------------------------------
    // Test 5: Approval Security & Execution Gateway Tamper Defense
    // -----------------------------------------------------------------------
    await runTest('5. Execution Security: Strict human approval check and cryptographic payload tamper defense', async () => {
      const draftRepo = new SqliteContentDraftRepository(dbInstance.db);
      const approvalRepo = new SqliteApprovalRepository(dbInstance.db);
      const outboxRepo = new SqliteOutboxRepository(dbInstance);
      const execGateway = new ExecutionGateway(approvalRepo, outboxRepo);

      const contentPayload = {
        contentId: 'draft_safety_001',
        version: 1,
        title: 'Safety Post',
        hookText: 'Safety hook',
        primaryBody: 'Safety body',
        caption: 'Safety caption',
        callToActionText: 'Click here',
      };
      const validHash = computeCanonicalApprovalHash(contentPayload);

      await draftRepo.create({
        id: 'draft_safety_001',
        platform: 'INSTAGRAM',
        format: 'POST',
        status: 'PENDING_APPROVAL',
        hook: { hookText: 'Safety hook' },
        body: 'Safety body',
        callToAction: 'Click here',
        hashtags: ['#safety'],
        visualSuggestions: ['image.jpg'],
        payloadHash: validHash,
      });

      // 5.1 Rejected action cannot execute
      const rejectedAppr = await approvalRepo.create({
        draftId: 'draft_safety_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: contentPayload,
        payloadHash: validHash,
        status: 'REJECTED',
      });

      await assert.rejects(
        async () => {
          await execGateway.enqueueAction({
            actionType: 'PUBLISH_SOCIAL_POST',
            approvalId: rejectedAppr.id,
            contentId: 'draft_safety_001',
            contentVersion: 1,
            channel: 'INSTAGRAM',
          });
        },
        UnapprovedActionError
      );

      // 5.2 Agent self-approval cannot execute
      const agentApproved = await approvalRepo.create({
        draftId: 'draft_safety_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: contentPayload,
        payloadHash: validHash,
        status: 'APPROVED',
        approvedBy: 'agent:autonomous_orchestrator',
      });

      await assert.rejects(
        async () => {
          await execGateway.enqueueAction({
            actionType: 'PUBLISH_SOCIAL_POST',
            approvalId: agentApproved.id,
            contentId: 'draft_safety_001',
            contentVersion: 1,
            channel: 'INSTAGRAM',
          });
        },
        AgentSelfApprovalExecutionError
      );

      // 5.3 Tampered payload hash cannot execute
      const tamperedApproved = await approvalRepo.create({
        draftId: 'draft_safety_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: contentPayload,
        payloadHash: 'forged_tampered_payload_hash_value',
        status: 'APPROVED',
        approvedBy: 'human_operator_reviewer',
      });

      await assert.rejects(
        async () => {
          await execGateway.enqueueAction({
            actionType: 'PUBLISH_SOCIAL_POST',
            approvalId: tamperedApproved.id,
            contentId: 'draft_safety_001',
            contentVersion: 1,
            channel: 'INSTAGRAM',
          });
        },
        ApprovalTamperError
      );

      // 5.4 Valid human approval executes cleanly
      const validApproved = await approvalRepo.create({
        draftId: 'draft_safety_001',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: contentPayload,
        payloadHash: validHash,
        status: 'APPROVED',
        approvedBy: 'human_operator_reviewer',
      });

      const enqueued = await execGateway.enqueueAction({
        actionType: 'PUBLISH_SOCIAL_POST',
        approvalId: validApproved.id,
        contentId: 'draft_safety_001',
        contentVersion: 1,
        channel: 'INSTAGRAM',
      });

      assert.ok(enqueued.actionId);
      assert.strictEqual(enqueued.status, 'PENDING');
    });

    // -----------------------------------------------------------------------
    // Test 6: Mock Safety (Zero Fake Live Production Claims)
    // -----------------------------------------------------------------------
    await runTest('6. Mock Safety: Mock Instagram adapter explicitly flags MOCK mode and never claims live publishing', async () => {
      const mockClient = new MockInstaFlowClient();
      const adapter = new InstagramExecutionAdapter(mockClient, {
        config: {
          executionMode: 'MOCK',
          executionEnabled: false,
        },
      });

      const capability = await adapter.checkCapability();
      assert.strictEqual(capability, 'AVAILABLE');

      const result = await adapter.execute({
        actionId: 'act_mock_safety_01',
        idempotencyKey: 'idemp_mock_safety_01',
        correlationId: 'corr_mock_safety_01',
        channel: 'INSTAGRAM',
        actionType: 'PUBLISH_SOCIAL_POST',
        content: {
          title: 'Mock safety post',
          hookText: 'Hook',
          primaryBody: 'Body',
          caption: 'Mock safety verification',
          callToActionText: 'CTA',
          hashtags: ['#safety'],
        },
        attemptNumber: 1,
        maxAttempts: 5,
      });

      assert.strictEqual(result.success, true);
      assert.ok(result.externalReferenceId?.startsWith('ig_media_mock_'));
      assert.strictEqual(result.safeMetadata?.mode, 'MOCK');
    });

    // -----------------------------------------------------------------------
    // Test 7: Worker Heartbeat & Graceful Shutdown State Transitions
    // -----------------------------------------------------------------------
    await runTest('7. Worker Lifecycle: Heartbeat service registers ALIVE and transitions cleanly to SHUTTING_DOWN', async () => {
      const heartbeatRepo = new SqliteWorkerHeartbeatRepository(dbInstance.db);
      const heartbeatService = new WorkerHeartbeatService(heartbeatRepo, {
        workerId: 'worker_lifecycle_test',
        heartbeatIntervalMs: 500,
      });

      // Start heartbeat service
      heartbeatService.start();
      await new Promise((resolve) => setTimeout(resolve, 600));

      const activeRecord = await heartbeatRepo.getHeartbeat('worker_lifecycle_test');
      assert.ok(activeRecord);
      assert.strictEqual(activeRecord.status, 'ONLINE');

      // Stop heartbeat service (Graceful shutdown simulation)
      await heartbeatService.stop();

      const stoppedRecord = await heartbeatRepo.getHeartbeat('worker_lifecycle_test');
      assert.ok(stoppedRecord);
      assert.strictEqual(stoppedRecord.status, 'SHUTTING_DOWN');
    });

    // -----------------------------------------------------------------------
    // Test 8: Concurrency & Duplicate Worker Isolation
    // -----------------------------------------------------------------------
    await runTest('8. Concurrency Safety: Simultaneous workers cannot execute the same cycle or outbox item', async () => {
      const cycleRepo = new SqliteCycleRepository(dbInstance.db);
      const lockKey = 'scope_lock_INSTAGRAM_CREATORS_TOFU';

      // Worker 1 acquires lock
      const acquired1 = await cycleRepo.acquireLock(lockKey, 'cycle_safety_001', 5000);
      assert.strictEqual(acquired1, true);

      // Worker 2 attempts to acquire same scope lock; MUST fail
      const acquired2 = await cycleRepo.acquireLock(lockKey, 'cycle_safety_002', 5000);
      assert.strictEqual(acquired2, false);

      // Release lock for cycle 1
      await cycleRepo.releaseLock(lockKey, 'cycle_safety_001');

      // Now Worker 2 can acquire lock
      const acquired2AfterRelease = await cycleRepo.acquireLock(lockKey, 'cycle_safety_002', 5000);
      assert.strictEqual(acquired2AfterRelease, true);
    });

    console.log(`\nStep 33 Operational Safety Audit Suite Passed: ${passedCount}/${totalTests} tests passing (100%)\n`);

    return {
      success: passedCount === totalTests,
      testsPassed: passedCount,
      totalTests,
    };
  } finally {
    dbInstance.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const walPath = `${testDbPath}-wal`;
      const shmPath = `${testDbPath}-shm`;
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir);
    } catch {
      // Ignore test cleanup error
    }
  }
}

if (
  process.argv[1] &&
  (process.argv[1].includes('test-step33-operational-safety') ||
    process.argv[1].endsWith('test-step33-operational-safety.ts'))
) {
  runOperationalSafetyTests().catch((err) => {
    console.error('Test execution failed:', err);
    process.exit(1);
  });
}
