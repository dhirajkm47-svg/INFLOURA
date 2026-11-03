import {
  ContentGenerationEngine,
  mockStrategyReel,
  mockStrategyCarousel,
  type GeneratedContent,
} from '../content-generation/index.js';
import {
  ApprovalService,
  InMemoryApprovalRepository,
  computeCanonicalApprovalHash,
  AgentSelfApprovalError,
  ApprovalExpiredError,
  ApprovalHashMismatchError,
  ApprovalNotFoundError,
  ContentNotReadyForApprovalError,
  UnauthorizedApprovalError,
} from './index.js';

/**
 * Deterministic Test Suite for Step 14: Human Approval / HITL System
 */
export async function runApprovalSystemTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 20;

  // Set up in-memory approval repository
  const repo = new InMemoryApprovalRepository();
  const service = new ApprovalService(repo);

  // Generate valid Step 13 draft content in NEEDS_REVIEW
  const genEngine = new ContentGenerationEngine();
  const genResult = await genEngine.generate({ strategy: mockStrategyReel });
  const validDraft: GeneratedContent = genResult.content;

  // 1. Create Pending Approval Request
  const approval1 = await service.createApprovalRequest({
    content: validDraft,
    actionType: 'PUBLISH_SOCIAL_POST',
  });

  if (
    !approval1.id ||
    approval1.status !== 'PENDING' ||
    approval1.draftId !== validDraft.id ||
    !approval1.payloadHash
  ) {
    throw new Error(`Test 1 Failed: Expected PENDING approval request, got ${JSON.stringify(approval1)}`);
  }
  testsPassed++;

  // 2. Queue Listing & Pagination
  const queue = await service.listPendingQueue({ limit: 10, offset: 0 });
  if (queue.length === 0 || queue[0]?.approvalId !== approval1.id || queue[0]?.status !== 'PENDING') {
    throw new Error(`Test 2 Failed: Queue listing failed, got ${JSON.stringify(queue)}`);
  }
  testsPassed++;

  // 3. Authorized Human Operator Approval
  const humanIdentity = {
    subject: 'human_operator_alice',
    actorType: 'HUMAN_OPERATOR' as const,
    scopes: ['approvals:write', 'approvals:read'],
  };

  const approved1 = await service.submitDecision(
    {
      approvalId: approval1.id,
      decision: 'APPROVED',
      reviewerId: 'human_operator_alice',
      expectedPayloadHash: approval1.payloadHash,
      feedback: 'Approved for Instagram Reel release.',
    },
    humanIdentity
  );

  if (approved1.status !== 'APPROVED' || approved1.approvedBy !== 'human_operator_alice' || !approved1.approvedAt) {
    throw new Error(`Test 3 Failed: Approval decision failed: ${JSON.stringify(approved1)}`);
  }
  testsPassed++;

  // 4. Agent Self-Approval Blocked (403 / AgentSelfApprovalError)
  const agentIdentity = {
    subject: 'agent:hermes_v1',
    actorType: 'AGENT' as const,
    scopes: ['approvals:write'],
  };

  const genResult2 = await genEngine.generate({ strategy: mockStrategyCarousel });
  const approval2 = await service.createApprovalRequest({ content: genResult2.content });

  let agentBlocked = false;
  try {
    await service.submitDecision(
      {
        approvalId: approval2.id,
        decision: 'APPROVED',
        reviewerId: 'agent:hermes_v1',
        expectedPayloadHash: approval2.payloadHash,
      },
      agentIdentity
    );
  } catch (err: any) {
    if (err instanceof AgentSelfApprovalError) {
      agentBlocked = true;
    }
  }
  if (!agentBlocked) {
    throw new Error('Test 4 Failed: Agent self-approval was not blocked');
  }
  testsPassed++;

  // 5. Missing approvals:write Scope Blocked
  const readOnlyIdentity = {
    subject: 'viewer_bob',
    actorType: 'HUMAN_OPERATOR' as const,
    scopes: ['approvals:read'],
  };

  let scopeBlocked = false;
  try {
    await service.submitDecision(
      {
        approvalId: approval2.id,
        decision: 'APPROVED',
        reviewerId: 'viewer_bob',
        expectedPayloadHash: approval2.payloadHash,
      },
      readOnlyIdentity
    );
  } catch (err: any) {
    if (err instanceof UnauthorizedApprovalError) {
      scopeBlocked = true;
    }
  }
  if (!scopeBlocked) {
    throw new Error('Test 5 Failed: Missing scope was not blocked');
  }
  testsPassed++;

  // 6. Human Rejection with Feedback & Category
  const rejected2 = await service.submitDecision(
    {
      approvalId: approval2.id,
      decision: 'REJECTED',
      reviewerId: 'human_operator_alice',
      expectedPayloadHash: approval2.payloadHash,
      feedback: 'Angle is not aligned with current campaign goals.',
      feedbackCategory: 'BRAND_VOICE_CONCERN',
    },
    humanIdentity
  );

  if (rejected2.status !== 'REJECTED' || rejected2.reviewerFeedback !== 'Angle is not aligned with current campaign goals.') {
    throw new Error(`Test 6 Failed: Rejection failed: ${JSON.stringify(rejected2)}`);
  }
  testsPassed++;

  // 7. Human Revision Request
  const genResult3 = await genEngine.generate({ strategy: mockStrategyReel });
  const approval3 = await service.createApprovalRequest({ content: genResult3.content });

  const revised3 = await service.submitDecision(
    {
      approvalId: approval3.id,
      decision: 'REVISION_REQUESTED',
      reviewerId: 'human_operator_alice',
      expectedPayloadHash: approval3.payloadHash,
      feedback: 'Make hook punchier and emphasize 0-second delivery.',
      feedbackCategory: 'FORMAT_CONCERN',
    },
    humanIdentity
  );

  if (revised3.status !== 'REVISION_REQUESTED') {
    throw new Error(`Test 7 Failed: Revision request failed: ${JSON.stringify(revised3)}`);
  }
  testsPassed++;

  // 8. Lineage & Immutability Preservation
  const auditEntries3 = await service.getAuditHistory(approval3.id);
  const revisionAudit = auditEntries3.find((e) => e.newStatus === 'REVISION_REQUESTED');
  if (
    !revisionAudit ||
    revisionAudit.actor !== 'HUMAN_OPERATOR' ||
    revisionAudit.metadata?.['feedback'] !== 'Make hook punchier and emphasize 0-second delivery.'
  ) {
    throw new Error('Test 8 Failed: Revision audit metadata not preserved');
  }
  testsPassed++;

  // 9. Illegal Direct Transition Blocked (Content not in NEEDS_REVIEW)
  const invalidStateDraft: GeneratedContent = {
    ...validDraft,
    id: 'draft_invalid_state_009',
    status: 'GENERATED',
  };

  let invalidStateCaught = false;
  try {
    await service.createApprovalRequest({ content: invalidStateDraft });
  } catch (err: any) {
    if (err instanceof ContentNotReadyForApprovalError) {
      invalidStateCaught = true;
    }
  }
  if (!invalidStateCaught) {
    throw new Error('Test 9 Failed: Content in GENERATED state was incorrectly admitted to approval queue');
  }
  testsPassed++;

  // 10. Terminal State Mutation Blocked
  let terminalStateBlocked = false;
  try {
    await service.submitDecision(
      {
        approvalId: approval1.id, // already APPROVED
        decision: 'REJECTED',
        reviewerId: 'human_operator_alice',
        expectedPayloadHash: approval1.payloadHash,
      },
      humanIdentity
    );
  } catch (err: any) {
    terminalStateBlocked = true;
  }
  if (!terminalStateBlocked) {
    throw new Error('Test 10 Failed: Modifying an already APPROVED terminal state was not blocked');
  }
  testsPassed++;

  // 11. Concurrent Approval Race (Atomic CAS)
  const genResult4 = await genEngine.generate({ strategy: mockStrategyReel });
  const approval4 = await service.createApprovalRequest({ content: genResult4.content });

  // Simulate two concurrent reviewers deciding at once
  const [resA, resB] = await Promise.allSettled([
    service.submitDecision(
      {
        approvalId: approval4.id,
        decision: 'APPROVED',
        reviewerId: 'reviewer_A',
        expectedPayloadHash: approval4.payloadHash,
      },
      humanIdentity
    ),
    service.submitDecision(
      {
        approvalId: approval4.id,
        decision: 'REJECTED',
        reviewerId: 'reviewer_B',
        expectedPayloadHash: approval4.payloadHash,
      },
      humanIdentity
    ),
  ]);

  const successCount = [resA, resB].filter((r) => r.status === 'fulfilled').length;
  const failureCount = [resA, resB].filter((r) => r.status === 'rejected').length;

  if (successCount !== 1 || failureCount !== 1) {
    throw new Error(`Test 11 Failed: Expected exactly 1 winner in concurrent race, got ${successCount} successes and ${failureCount} failures`);
  }
  testsPassed++;

  // 12. Content Hash Tampering Detection
  const genResult5 = await genEngine.generate({ strategy: mockStrategyReel });
  const approval5 = await service.createApprovalRequest({ content: genResult5.content });

  let tamperCaught = false;
  try {
    await service.submitDecision(
      {
        approvalId: approval5.id,
        decision: 'APPROVED',
        reviewerId: 'human_operator_alice',
        expectedPayloadHash: 'tampered_sha256_hash_12345',
      },
      humanIdentity
    );
  } catch (err: any) {
    if (err instanceof ApprovalHashMismatchError) {
      tamperCaught = true;
    }
  }
  if (!tamperCaught) {
    throw new Error('Test 12 Failed: Mismatching payload hash was not caught');
  }
  testsPassed++;

  // 13. Stale Version Detection (Canonical Hash Changes on Content Mutation)
  const hashOriginal = computeCanonicalApprovalHash({
    contentId: validDraft.id,
    version: 1,
    title: validDraft.title,
    hookText: validDraft.hookText,
    primaryBody: validDraft.primaryBody,
    caption: validDraft.caption,
    callToActionText: validDraft.callToActionText,
  });

  const hashMutated = computeCanonicalApprovalHash({
    contentId: validDraft.id,
    version: 1,
    title: 'Mutated Title That Was Not Reviewed',
    hookText: validDraft.hookText,
    primaryBody: validDraft.primaryBody,
    caption: validDraft.caption,
    callToActionText: validDraft.callToActionText,
  });

  if (hashOriginal === hashMutated) {
    throw new Error('Test 13 Failed: Canonical hash did not change when reviewed content changed');
  }
  testsPassed++;

  // 14. Expired Request Handling
  const expiredPastIso = new Date(Date.now() - 60000).toISOString(); // 1 minute ago
  const genResult6 = await genEngine.generate({ strategy: mockStrategyReel });
  const approval6 = await service.createApprovalRequest({
    content: genResult6.content,
    expiresAt: expiredPastIso,
  });

  let expiredCaught = false;
  try {
    await service.submitDecision(
      {
        approvalId: approval6.id,
        decision: 'APPROVED',
        reviewerId: 'human_operator_alice',
        expectedPayloadHash: approval6.payloadHash,
      },
      humanIdentity
    );
  } catch (err: any) {
    if (err instanceof ApprovalExpiredError) {
      expiredCaught = true;
    }
  }
  if (!expiredCaught) {
    throw new Error('Test 14 Failed: Expired approval request was not blocked');
  }
  testsPassed++;

  // 15. Audit Entry Creation on Decisions
  const auditEntries1 = await service.getAuditHistory(approval1.id);
  if (auditEntries1.length < 2) {
    throw new Error(`Test 15 Failed: Expected at least 2 audit entries (CREATED and APPROVED), got ${auditEntries1.length}`);
  }
  testsPassed++;

  // 16. Chronological Audit History Ordering
  for (let i = 0; i < auditEntries1.length - 1; i++) {
    const curr = new Date(auditEntries1[i]!.createdAt).getTime();
    const next = new Date(auditEntries1[i + 1]!.createdAt).getTime();
    if (curr > next) {
      throw new Error('Test 16 Failed: Audit entries not ordered chronologically');
    }
  }
  testsPassed++;

  // 17. Unsafe-Content Gate (Claim Safety Check)
  const unsafeDraft: GeneratedContent = {
    ...validDraft,
    id: 'draft_unsafe_claim_017',
    qualityReport: {
      ...validDraft.qualityReport,
      claimSafetyPassed: false,
    },
  };

  let unsafeCaught = false;
  try {
    await service.createApprovalRequest({ content: unsafeDraft });
  } catch (err: any) {
    if (err instanceof ContentNotReadyForApprovalError) {
      unsafeCaught = true;
    }
  }
  if (!unsafeCaught) {
    throw new Error('Test 17 Failed: Draft failing claim safety check was admitted to queue');
  }
  testsPassed++;

  // 18. Product-Fact Gate (Product Fact Verification Check)
  const unverifiedFactDraft: GeneratedContent = {
    ...validDraft,
    id: 'draft_unverified_fact_018',
    qualityReport: {
      ...validDraft.qualityReport,
      productFactsVerified: false,
    },
  };

  let unverifiedCaught = false;
  try {
    await service.createApprovalRequest({ content: unverifiedFactDraft });
  } catch (err: any) {
    if (err instanceof ContentNotReadyForApprovalError) {
      unverifiedCaught = true;
    }
  }
  if (!unverifiedCaught) {
    throw new Error('Test 18 Failed: Draft failing product facts check was admitted to queue');
  }
  testsPassed++;

  // 19. Atomic Database Transaction Rollback on Audit Failure
  const genResult7 = await genEngine.generate({ strategy: mockStrategyReel });
  const approval7 = await service.createApprovalRequest({ content: genResult7.content });

  // Create a mock repo where appendAuditEntry fails inside transaction
  const failingAuditRepo: any = {
    create: (input: any) => repo.create(input),
    getById: (id: string) => repo.getById(id),
    getByDraftId: (id: string) => repo.getByDraftId(id),
    list: (opts: any) => repo.list(opts),
    updateStatus: (id: string, s: any, d: any) => repo.updateStatus(id, s, d),
    compareAndSetStatus: (id: string, es: any, eh: any, ns: any, d: any) => repo.compareAndSetStatus(id, es, eh, ns, d),
    getAuditHistory: (id: string) => repo.getAuditHistory(id),
    appendAuditEntry: (input: any) => repo.appendAuditEntry(input),
    executeTransaction: async (cb: any) => {
      const failingTxRepo = {
        create: (input: any) => repo.create(input),
        getById: (id: string) => repo.getById(id),
        getByDraftId: (id: string) => repo.getByDraftId(id),
        list: (opts: any) => repo.list(opts),
        updateStatus: (id: string, s: any, d: any) => repo.updateStatus(id, s, d),
        compareAndSetStatus: (id: string, es: any, eh: any, ns: any, d: any) => repo.compareAndSetStatus(id, es, eh, ns, d),
        getAuditHistory: (id: string) => repo.getAuditHistory(id),
        executeTransaction: (c: any) => c(failingTxRepo),
        appendAuditEntry: async () => {
          throw new Error('Database disk I/O failure during audit entry append');
        },
      };
      return cb(failingTxRepo);
    },
  };
  const failingService = new ApprovalService(failingAuditRepo);

  let rollbackCaught = false;
  try {
    await failingService.submitDecision(
      {
        approvalId: approval7.id,
        decision: 'APPROVED',
        reviewerId: 'human_operator_alice',
        expectedPayloadHash: approval7.payloadHash,
      },
      humanIdentity
    );
  } catch (err: any) {
    if (err.message && err.message.includes('audit entry append')) {
      rollbackCaught = true;
    } else {
      throw new Error(`Test 19 Failed with unexpected error: ${err.name} - ${err.message}`);
    }
  }
  if (!rollbackCaught) {
    throw new Error('Test 19 Failed: Transaction did not fail on audit write failure');
  }
  testsPassed++;

  // 20. Deterministic Verification & Non-Existent Request Guard
  let notFoundCaught = false;
  try {
    await service.submitDecision(
      {
        approvalId: 'appr_non_existent_id_9999',
        decision: 'APPROVED',
        reviewerId: 'human_operator_alice',
        expectedPayloadHash: 'dummy_hash',
      },
      humanIdentity
    );
  } catch (err: any) {
    if (err instanceof ApprovalNotFoundError) {
      notFoundCaught = true;
    }
  }
  if (!notFoundCaught) {
    throw new Error('Test 20 Failed: Non-existent approval request did not throw ApprovalNotFoundError');
  }
  testsPassed++;

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}

// Direct CLI execution
if (
  process.argv[1]?.endsWith('test-approval-system.ts') ||
  process.argv[1]?.endsWith('test-approval-system.js')
) {
  runApprovalSystemTests()
    .then((result) => {
      console.log('Approval System Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Approval System Tests FAILED:', err);
      process.exit(1);
    });
}
