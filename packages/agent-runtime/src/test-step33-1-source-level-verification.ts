import assert from 'node:assert';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteApprovalRepository,
  SqliteOutboxRepository,
  SqliteLearningRepository,
} from '@infloura/database';
import {
  createApplicationContext,
  ApprovalService,
  ExecutionGateway,
  ExecutionWorker,
  AdapterRegistry,
  MockExecutionAdapter,
  sanitizeLogOutput,
  computeCanonicalApprovalHash,
  computeDeterministicIdempotencyKey,
  AgentSelfApprovalExecutionError,
  ApprovalTamperError,
  UnapprovedActionError,
  AgentSelfApprovalError,
  ApprovalExpiredError,
} from '@infloura/tools';

function makeSnapshot(content: {
  contentId: string;
  version: number;
  title: string;
  hookText?: string;
  primaryBody?: string;
  caption?: string;
  callToActionText?: string;
}) {
  return {
    contentId: content.contentId,
    version: content.version,
    title: content.title,
    hookText: content.hookText ?? '',
    primaryBody: content.primaryBody ?? '',
    caption: content.caption ?? '',
    callToActionText: content.callToActionText ?? '',
  };
}

export async function runStep331SourceLevelVerification(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  console.log('\nRunning Step 33.1: Source-Level Safety Verification Suite...\n');
  let testsPassed = 0;
  const totalTests = 8;

  // ---------------------------------------------------------------------------
  // 1. Production Composition Verification
  // ---------------------------------------------------------------------------
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);

    const context = createApplicationContext({ dbInstance: db });

    assert.ok(
      context.repositories.approvals instanceof SqliteApprovalRepository,
      'Approvals repository must be SqliteApprovalRepository when dbInstance is provided'
    );
    assert.ok(
      context.repositories.outbox instanceof SqliteOutboxRepository,
      'Outbox repository must be SqliteOutboxRepository when dbInstance is provided'
    );
    assert.ok(
      context.repositories.learnings instanceof SqliteLearningRepository,
      'Learnings repository must be SqliteLearningRepository when dbInstance is provided'
    );
    assert.ok(context.orchestrator, 'MarketingOrchestrator must be initialized');
    assert.ok(context.scheduler, 'IntervalScheduler must be initialized');
    assert.ok(context.cycleWorker, 'MarketingCycleWorker must be initialized');
    assert.ok(context.heartbeatService, 'WorkerHeartbeatService must be initialized');

    db.close();
    console.log('  [PASS] 1. Production Composition: Context correctly binds SQLite-backed repositories & core domain engines');
    testsPassed++;
  }

  // ---------------------------------------------------------------------------
  // 2. Approval Integrity — Multi-Vector Security Blocking
  // ---------------------------------------------------------------------------
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);

    const approvalRepo = new SqliteApprovalRepository(db.db);
    const outboxRepo = new SqliteOutboxRepository(db);
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    // Vector A: Pending approval cannot be enqueued
    const pendingReq = await approvalRepo.create({
      draftId: 'draft_pending_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_pending_1', version: 1, title: 'Pending Post' },
      payloadHash: computeCanonicalApprovalHash(makeSnapshot({ contentId: 'draft_pending_1', version: 1, title: 'Pending Post' })),
      status: 'PENDING',
    });

    await assert.rejects(
      () =>
        gateway.enqueueAction({
          approvalId: pendingReq.id,
          contentId: 'draft_pending_1',
          contentVersion: 1,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        }),
      UnapprovedActionError,
      'Pending approval must be blocked from execution'
    );

    // Vector B: Rejected approval cannot be enqueued
    const rejectedReq = await approvalRepo.create({
      draftId: 'draft_rejected_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_rejected_1', version: 1, title: 'Rejected Post' },
      payloadHash: computeCanonicalApprovalHash(makeSnapshot({ contentId: 'draft_rejected_1', version: 1, title: 'Rejected Post' })),
      status: 'REJECTED',
      reviewerFeedback: 'Violates tone guidelines',
      approvedBy: 'reviewer_1',
    });

    await assert.rejects(
      () =>
        gateway.enqueueAction({
          approvalId: rejectedReq.id,
          contentId: 'draft_rejected_1',
          contentVersion: 1,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        }),
      UnapprovedActionError,
      'Rejected approval must be blocked from execution'
    );

    // Vector C: Expired approval cannot be enqueued
    const expiredReq = await approvalRepo.create({
      draftId: 'draft_expired_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_expired_1', version: 1, title: 'Expired Post' },
      payloadHash: computeCanonicalApprovalHash(makeSnapshot({ contentId: 'draft_expired_1', version: 1, title: 'Expired Post' })),
      status: 'EXPIRED',
    });

    await assert.rejects(
      () =>
        gateway.enqueueAction({
          approvalId: expiredReq.id,
          contentId: 'draft_expired_1',
          contentVersion: 1,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        }),
      UnapprovedActionError,
      'Expired approval must be blocked from execution'
    );

    // Vector D: Agent-self-approved action cannot be enqueued
    const agentApprovedReq = await approvalRepo.create({
      draftId: 'draft_agent_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_agent_1', version: 1, title: 'Agent Post' },
      payloadHash: computeCanonicalApprovalHash(makeSnapshot({ contentId: 'draft_agent_1', version: 1, title: 'Agent Post' })),
      status: 'APPROVED',
      approvedBy: 'agent:autonomous_brain',
      approvedAt: new Date().toISOString(),
    });

    await assert.rejects(
      () =>
        gateway.enqueueAction({
          approvalId: agentApprovedReq.id,
          contentId: 'draft_agent_1',
          contentVersion: 1,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        }),
      AgentSelfApprovalExecutionError,
      'Agent self-approved action must be strictly blocked from execution'
    );

    // Vector E: Tampered content / hash mismatch cannot be enqueued
    const tamperedReq = await approvalRepo.create({
      draftId: 'draft_tampered_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_tampered_1', version: 1, title: 'Legitimate Title' },
      payloadHash: 'hash_original_legitimate_content_123',
      status: 'APPROVED',
      approvedBy: 'human_operator_alice',
      approvedAt: new Date().toISOString(),
    });

    await assert.rejects(
      () =>
        gateway.enqueueAction({
          approvalId: tamperedReq.id,
          contentId: 'draft_tampered_1',
          contentVersion: 1,
          actionType: 'PUBLISH_SOCIAL_POST',
          channel: 'INSTAGRAM',
        }),
      ApprovalTamperError,
      'Tampered payload or hash mismatch must trigger ApprovalTamperError'
    );

    db.close();
    console.log('  [PASS] 2. Approval Integrity: Blocked pending, rejected, expired, agent-approved, and tampered actions');
    testsPassed++;
  }

  // ---------------------------------------------------------------------------
  // 3. Approval Service Decision Guardrails
  // ---------------------------------------------------------------------------
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);

    const approvalRepo = new SqliteApprovalRepository(db.db);
    const service = new ApprovalService(approvalRepo);

    const initialHash = computeCanonicalApprovalHash(
      makeSnapshot({
        contentId: 'draft_decide_1',
        version: 1,
        title: 'Valid Hook',
      })
    );

    const req = await approvalRepo.create({
      draftId: 'draft_decide_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_decide_1', version: 1, title: 'Valid Hook' },
      payloadHash: initialHash,
      status: 'PENDING',
      expiresAt: new Date(Date.now() - 10000).toISOString(), // Expired 10s ago
    });

    // Submitting decision on expired request must throw ApprovalExpiredError and mark EXPIRED in DB
    await assert.rejects(
      () =>
        service.submitDecision(
          {
            approvalId: req.id,
            decision: 'APPROVED',
            expectedPayloadHash: initialHash,
            reviewerId: 'reviewer_bob',
          },
          { subject: 'reviewer_bob', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
        ),
      ApprovalExpiredError
    );

    const updated = await approvalRepo.getById(req.id);
    assert.strictEqual(updated?.status, 'EXPIRED', 'Expired approval request must be transitioned to EXPIRED');

    // Agent caller attempting to submit decision must be rejected
    const freshReq = await approvalRepo.create({
      draftId: 'draft_decide_2',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_decide_2', version: 1, title: 'Fresh Post' },
      payloadHash: computeCanonicalApprovalHash(makeSnapshot({ contentId: 'draft_decide_2', version: 1, title: 'Fresh Post' })),
      status: 'PENDING',
    });

    await assert.rejects(
      () =>
        service.submitDecision(
          {
            approvalId: freshReq.id,
            decision: 'APPROVED',
            expectedPayloadHash: freshReq.payloadHash,
            reviewerId: 'agent_bot_99',
          },
          { subject: 'agent:bot_99', actorType: 'AGENT', scopes: ['approvals:write'] }
        ),
      AgentSelfApprovalError
    );

    db.close();
    console.log('  [PASS] 3. Decision Guardrails: Expiration transition & Agent-caller decision blocking verified');
    testsPassed++;
  }

  // ---------------------------------------------------------------------------
  // 4. Transaction & Atomic Compare-And-Set Correctness
  // ---------------------------------------------------------------------------
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);

    const approvalRepo = new SqliteApprovalRepository(db.db);
    const service = new ApprovalService(approvalRepo);

    const hash = computeCanonicalApprovalHash(
      makeSnapshot({
        contentId: 'draft_cas_1',
        version: 1,
        title: 'CAS Concurrency Test',
      })
    );

    const req = await approvalRepo.create({
      draftId: 'draft_cas_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_cas_1', version: 1, title: 'CAS Concurrency Test' },
      payloadHash: hash,
      status: 'PENDING',
    });

    // First decision succeeds
    const firstDecision = await service.submitDecision(
      {
        approvalId: req.id,
        decision: 'APPROVED',
        expectedPayloadHash: hash,
        reviewerId: 'reviewer_alice',
        feedback: 'Looks good',
      },
      { subject: 'reviewer_alice', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
    );
    assert.strictEqual(firstDecision.status, 'APPROVED');

    // Second concurrent decision attempt on now-APPROVED record must throw ApprovalConflictError or InvalidApprovalStateError
    await assert.rejects(
      () =>
        service.submitDecision(
          {
            approvalId: req.id,
            decision: 'REJECTED',
            expectedPayloadHash: hash,
            reviewerId: 'reviewer_charlie',
            feedback: 'Conflicting reject',
          },
          { subject: 'reviewer_charlie', actorType: 'HUMAN_OPERATOR', scopes: ['approvals:write'] }
        )
    );

    // Verify audit log has exactly the creation + 1 decision audit entry
    const auditLogs = await approvalRepo.getAuditHistory(req.id);
    assert.strictEqual(auditLogs.length, 1, 'Audit log must record the approved decision');
    assert.strictEqual(auditLogs[0]?.newStatus, 'APPROVED');
    assert.strictEqual(auditLogs[0]?.actor, 'HUMAN_OPERATOR');

    db.close();
    console.log('  [PASS] 4. Atomic CAS: Concurrent decision conflict detected & immutable audit trail preserved');
    testsPassed++;
  }

  // ---------------------------------------------------------------------------
  // 5. Outbox Deterministic Idempotency & Uncertainty Window Verification
  // ---------------------------------------------------------------------------
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);

    const approvalRepo = new SqliteApprovalRepository(db.db);
    const outboxRepo = new SqliteOutboxRepository(db);
    const gateway = new ExecutionGateway(approvalRepo, outboxRepo);

    const hash = computeCanonicalApprovalHash(
      makeSnapshot({
        contentId: 'draft_idem_1',
        version: 1,
        title: 'Idempotency Test Content',
      })
    );

    const approval = await approvalRepo.create({
      draftId: 'draft_idem_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_idem_1', version: 1, title: 'Idempotency Test Content' },
      payloadHash: hash,
      status: 'APPROVED',
      approvedBy: 'human_operator_dan',
      approvedAt: new Date().toISOString(),
    });

    const expectedKey = computeDeterministicIdempotencyKey({
      approvalId: approval.id,
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    // First enqueue
    const enqueue1 = await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: 'draft_idem_1',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    assert.strictEqual(enqueue1.enqueued, true);
    assert.strictEqual(enqueue1.isDuplicate, false);
    assert.strictEqual(enqueue1.idempotencyKey, expectedKey);

    // Second enqueue with identical input -> Deduplicated, returns existing action
    const enqueue2 = await gateway.enqueueAction({
      approvalId: approval.id,
      contentId: 'draft_idem_1',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
    });

    assert.strictEqual(enqueue2.enqueued, false);
    assert.strictEqual(enqueue2.isDuplicate, true);
    assert.strictEqual(enqueue2.idempotencyKey, expectedKey);
    assert.strictEqual(enqueue2.actionId, enqueue1.actionId);

    // Total events in DB must remain 1
    const allEvents = await outboxRepo.list({ eventType: 'EXECUTE_MARKETING_ACTION' });
    assert.strictEqual(allEvents.length, 1, 'Only one outbox row must exist after duplicate enqueue');

    db.close();
    console.log('  [PASS] 5. Duplicate-Action Safety: Deterministic idempotency key deduplicates outbox enqueue');
    testsPassed++;
  }

  // ---------------------------------------------------------------------------
  // 6. Worker Lease Recovery & Bounded Retry Lifecycle
  // ---------------------------------------------------------------------------
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);

    const approvalRepo = new SqliteApprovalRepository(db.db);
    const outboxRepo = new SqliteOutboxRepository(db);
    const adapterRegistry = new AdapterRegistry();
    adapterRegistry.register(new MockExecutionAdapter('INSTAGRAM'));

    const snapRec = {
      contentId: 'draft_rec_1',
      version: 1,
      title: 'Recovered Action',
      hookText: 'Recovered hook',
      primaryBody: 'Recovered body',
      caption: 'Recovered caption',
      callToActionText: 'Click here',
      keywordTrigger: undefined,
      structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
    };
    await approvalRepo.create({
      id: 'appr_rec_1',
      draftId: 'draft_rec_1',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: snapRec,
      payloadHash: computeCanonicalApprovalHash(snapRec),
      status: 'APPROVED',
      approvedBy: 'human_reviewer',
    });

    const worker1 = new ExecutionWorker(outboxRepo, adapterRegistry, {
      workerId: 'worker_node_1',
      leaseDurationMs: 100, // Very short lease for test
      maxAttempts: 3,
      approvalRepo,
    });

    // Manually insert an expired lease job
    const expiredLeaseDate = new Date(Date.now() - 5000).toISOString();
    await outboxRepo.enqueue({
      id: 'act_recovery_1',
      eventType: 'EXECUTE_MARKETING_ACTION',
      payload: {
        actionId: 'act_recovery_1',
        approvalId: 'appr_rec_1',
        contentId: 'draft_rec_1',
        contentVersion: 1,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        idempotencyKey: 'idem_rec_key_1',
        content: {
          title: snapRec.title,
          hookText: snapRec.hookText,
          primaryBody: snapRec.primaryBody,
          caption: snapRec.caption,
          callToActionText: snapRec.callToActionText,
          hashtags: ['#recovery'],
          structuredContent: snapRec.structuredContent,
        },
        lease: {
          ownerId: 'crashed_worker_dead',
          expiresAt: expiredLeaseDate,
        },
      },
      status: 'PENDING',
      retryCount: 1,
      maxRetries: 3,
    });

    // worker1 claims the job whose lease expired
    const claimed = await worker1.claimEligibleJob();
    assert.ok(claimed, 'Worker 1 should claim the abandoned expired-lease job');
    assert.strictEqual(claimed.id, 'act_recovery_1');
    assert.strictEqual(claimed.retryCount, 2);

    // worker1 executes the job
    const result = await worker1.executeJob(claimed);
    assert.strictEqual(result.status, 'COMPLETED');
    assert.strictEqual(result.success, true);

    // Verify outbox status is SENT and lease is cleared
    const updated = await outboxRepo.getById('act_recovery_1');
    assert.strictEqual(updated?.status, 'SENT');
    const p = updated?.payload as any;
    assert.strictEqual(p.lease, null, 'Lease must be cleared on successful completion');

    db.close();
    console.log('  [PASS] 6. Worker Lease Recovery: Abandoned expired lease claimed, retried, and finalized to SENT');
    testsPassed++;
  }

  // ---------------------------------------------------------------------------
  // 7. Sensitive Credential Sanitization
  // ---------------------------------------------------------------------------
  {
    const rawError1 = 'Authorization failed for Bearer secret_live_token_abcdef123456789 from endpoint';
    const rawError2 = 'InstaFlow error with api_key="secret_prod_key_998877665544" on publish';
    const rawError3 = 'Meta Graph API returned token: EAABwzL1234567890abcdef and password= super_secret_pass_1234';

    const sanitized1 = sanitizeLogOutput(rawError1);
    const sanitized2 = sanitizeLogOutput(rawError2);
    const sanitized3 = sanitizeLogOutput(rawError3);

    assert.ok(!sanitized1.includes('secret_live_token_abcdef123456789'), 'Bearer token must be redacted');
    assert.ok(sanitized1.includes('Bearer [REDACTED]'), 'Sanitized text should contain Bearer [REDACTED]');

    assert.ok(!sanitized2.includes('secret_prod_key_998877665544'), 'API key must be redacted');
    assert.ok(sanitized2.includes('api_key=[REDACTED]'), 'Sanitized text should contain api_key=[REDACTED]');

    assert.ok(!sanitized3.includes('super_secret_pass_1234'), 'Password must be redacted');

    console.log('  [PASS] 7. Secret Sanitization: Bearer tokens, API keys, and passwords completely redacted');
    testsPassed++;
  }

  // ---------------------------------------------------------------------------
  // 8. Dynamic Entity Validation for Polymorphic Approvals
  // ---------------------------------------------------------------------------
  {
    const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(db);

    const approvalRepo = new SqliteApprovalRepository(db.db);

    // Post approval references draft ID
    const postApproval = await approvalRepo.create({
      draftId: 'draft_content_999',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { contentId: 'draft_content_999', version: 1, title: 'Polymorphic Post' },
      payloadHash: computeCanonicalApprovalHash(makeSnapshot({ contentId: 'draft_content_999', version: 1, title: 'Polymorphic Post' })),
      status: 'PENDING',
    });
    assert.strictEqual(postApproval.actionType, 'PUBLISH_SOCIAL_POST');

    // Policy approval references proposal ID
    const policyApproval = await approvalRepo.create({
      draftId: 'prop_opt_budget_rebalance_42',
      actionType: 'UPDATE_MARKETING_POLICY',
      payload: { proposalId: 'prop_opt_budget_rebalance_42', policyKey: 'BUDGET_ALLOCATION', targetValue: 5000 },
      payloadHash: 'hash_policy_payload_123',
      status: 'PENDING',
    });
    assert.strictEqual(policyApproval.actionType, 'UPDATE_MARKETING_POLICY');
    assert.strictEqual(policyApproval.draftId, 'prop_opt_budget_rebalance_42');

    // Both coexist safely in SQLite approval_requests table without FK collisions
    const list = await approvalRepo.list();
    assert.strictEqual(list.length, 2);

    db.close();
    console.log('  [PASS] 8. Dynamic Entity Validation: Polymorphic approval requests (posts & policy updates) stored safely');
    testsPassed++;
  }

  console.log(`\nStep 33.1 Safety Verification Passed: ${testsPassed}/${totalTests} tests passing (100%)\n`);

  return {
    success: testsPassed === totalTests,
    testsPassed,
    totalTests,
  };
}

if (process.argv[1]?.endsWith('test-step33-1-source-level-verification.ts')) {
  runStep331SourceLevelVerification()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
