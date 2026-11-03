import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import type { DatabaseInstance, IApprovalRepository } from '@infloura/database';
import {
  createDatabaseClient,
  initializeSchema,
} from '@infloura/database';
import {
  createApplicationContext,
  ExecutionGateway,
  ExecutionWorker,
  AdapterRegistry,
  computeCanonicalApprovalHash,
} from '@infloura/tools';
import { InstaFlowOutboxEventSchema } from '@infloura/schemas';
import { createUnifiedLauncher } from './launcher.js';

export interface Step57ApprovalRevocationResult {
  success: boolean;
  testsPassed: number;
  totalTests: number;
}

/**
 * Helper to seed a valid approved outbox event with full 9-field canonical snapshot
 */
async function seedApprovedOutboxAction(
  context: any,
  actionId: string,
  overrides?: {
    caption?: string;
    channel?: string;
    status?: 'APPROVED' | 'PENDING' | 'REJECTED' | 'EXPIRED';
    approvedBy?: string | null;
    expiresAt?: string | null;
    version?: number;
    title?: string;
    hookText?: string;
    primaryBody?: string;
    callToActionText?: string;
    keywordTrigger?: string;
    structuredContent?: Record<string, unknown> | null;
  }
) {
  const contentId = `draft_${actionId}`;
  const version = overrides?.version ?? 1;

  const draftPayload = {
    contentId,
    version,
    title: overrides?.title ?? `Title for ${actionId}`,
    hookText: overrides?.hookText ?? 'Attention hook text',
    primaryBody: overrides?.primaryBody ?? 'Main content primary body',
    caption: overrides?.caption ?? 'Caption text for marketing reel',
    callToActionText: overrides?.callToActionText ?? 'Click link in bio',
    keywordTrigger: overrides?.keywordTrigger ?? undefined,
    hashtags: ['#infloura'],
    structuredContent:
      overrides?.structuredContent !== undefined
        ? overrides.structuredContent
        : { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
  };

  const canonicalHash = computeCanonicalApprovalHash({
    contentId: draftPayload.contentId,
    version: draftPayload.version,
    title: draftPayload.title,
    hookText: draftPayload.hookText,
    primaryBody: draftPayload.primaryBody,
    caption: draftPayload.caption,
    callToActionText: draftPayload.callToActionText,
    keywordTrigger: draftPayload.keywordTrigger,
    structuredContent: draftPayload.structuredContent as any,
  });

  const approval = await context.repositories.approvals.create({
    draftId: contentId,
    actionType: 'PUBLISH_SOCIAL_POST',
    payload: draftPayload,
    payloadHash: canonicalHash,
    status: overrides?.status ?? 'APPROVED',
    approvedBy: overrides?.approvedBy !== undefined ? overrides.approvedBy : 'human_marketing_lead',
    approvedAt: new Date().toISOString(),
    expiresAt: overrides?.expiresAt ?? null,
  });

  const gateway = new ExecutionGateway(
    context.repositories.approvals,
    context.repositories.outbox,
    async () => ({ isValid: true })
  );

  const enqueueResult = await gateway.enqueueAction({
    approvalId: approval.id,
    contentId,
    contentVersion: version,
    actionType: 'PUBLISH_SOCIAL_POST',
    channel: overrides?.channel ?? 'MOCK_SOCIAL',
    cycleId: undefined,
  });

  return { approval, event: enqueueResult.event, draftPayload, canonicalHash };
}

/**
 * Step 57.10: Execution-Time Approval Revocation Protection Test Suite
 */
export async function runStep57ApprovalRevocationTests(): Promise<Step57ApprovalRevocationResult> {
  console.log('\nRunning Step 57.10: Execution-Time Approval Revocation Protection Suite...\n');

  let testsPassed = 0;
  const totalTests = 14;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step57-10-revocation-'));
  const dbPath = path.join(tempDir, 'step57-10-revocation.db');

  let dbInstance!: DatabaseInstance;

  try {
    dbInstance = createDatabaseClient({ dbPath, wal: true });
    initializeSchema(dbInstance);

    const context = createApplicationContext({ dbInstance });

    // --------------------------------------------------------------------------
    // Scenario 1: Valid Active Approval Dispatches Cleanly & Transitions to SENT
    // --------------------------------------------------------------------------
    {
      dbInstance.sqlite.exec('DELETE FROM instaflow_outbox_events; DELETE FROM approval_requests;');
      const { event } = await seedApprovedOutboxAction(context, 'scen1_valid');

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return {
            success: true,
            externalReferenceId: 'ext_ref_scen1',
            safeMetadata: {},
          };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen1',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed, 'Job must be claimable');
      assert.strictEqual(claimed.id, event.id);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'COMPLETED');
      assert.strictEqual(result.success, true);
      assert.strictEqual(adapterCallCount, 1, 'Adapter must be dispatched once');

      const updatedRow = await context.repositories.outbox.getById(event.id);
      assert.ok(updatedRow);
      assert.strictEqual(updatedRow.status, 'SENT');
      assert.strictEqual((updatedRow.payload as any).lease, null, 'Lease must be cleared');

      testsPassed++;
      console.log('  [PASS] 1. Valid Active Approval Dispatches Cleanly & Transitions to SENT (1/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 2: Missing approvalRepo Configuration Fails Closed to DEAD_LETTER
    // --------------------------------------------------------------------------
    {
      const { event } = await seedApprovedOutboxAction(context, 'scen2_no_repo');

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen2', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      // Explicitly instantiate worker WITHOUT approvalRepo
      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen2',
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'CONFIGURATION_ERROR');
      assert.strictEqual(adapterCallCount, 0, 'Adapter dispatch strictly barred on unconfigured approvalRepo');

      const updatedRow = await context.repositories.outbox.getById(event.id);
      assert.ok(updatedRow);
      assert.strictEqual(updatedRow.status, 'DEAD_LETTER');
      assert.strictEqual((updatedRow.payload as any).lease, null, 'Lease cleared on configuration failure');

      testsPassed++;
      console.log('  [PASS] 2. Missing approvalRepo Configuration Fails Closed to DEAD_LETTER (2/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 3: Missing Approval Record Fails Closed to DEAD_LETTER (UNAPPROVED_ACTION)
    // --------------------------------------------------------------------------
    {
      const { approval, event } = await seedApprovedOutboxAction(context, 'scen3_missing_appr');

      // Delete this specific approval record from SQLite after enqueueing
      dbInstance.sqlite.prepare('DELETE FROM approval_requests WHERE id = ?').run(approval.id);

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen3', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen3',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'UNAPPROVED_ACTION');
      assert.strictEqual(adapterCallCount, 0, 'Adapter dispatch strictly barred on missing approval record');

      const updatedRow = await context.repositories.outbox.getById(event.id);
      assert.ok(updatedRow);
      assert.strictEqual(updatedRow.status, 'DEAD_LETTER');

      testsPassed++;
      console.log('  [PASS] 3. Missing Approval Record Fails Closed to DEAD_LETTER (3/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 4: Post-Enqueue Approval Rejection Transitions to DEAD_LETTER (APPROVAL_REVOKED)
    // --------------------------------------------------------------------------
    {
      const { approval, event } = await seedApprovedOutboxAction(context, 'scen4_rejected');

      // Human operator revokes approval after outbox enqueue
      dbInstance.sqlite
        .prepare("UPDATE approval_requests SET status = 'REJECTED', reviewer_feedback = 'Revoked by operator' WHERE id = ?")
        .run(approval.id);

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen4', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen4',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'APPROVAL_REVOKED');
      assert.strictEqual(adapterCallCount, 0, 'Adapter dispatch strictly barred on REJECTED status');

      const updatedRow = await context.repositories.outbox.getById(event.id);
      assert.ok(updatedRow);
      assert.strictEqual(updatedRow.status, 'DEAD_LETTER');

      testsPassed++;
      console.log('  [PASS] 4. Post-Enqueue Approval Rejection Transitions to DEAD_LETTER (4/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 5: Post-Enqueue Approval Expiration Via Re-render (Step 57.6 Parity)
    // --------------------------------------------------------------------------
    {
      const { approval, event } = await seedApprovedOutboxAction(context, 'scen5_rerender_expired');

      // Invalidate approval via EXPIRED state (as triggered by media re-render in Step 57.6)
      dbInstance.sqlite
        .prepare("UPDATE approval_requests SET status = 'EXPIRED', reviewer_feedback = 'Invalidated by reel re-render' WHERE id = ?")
        .run(approval.id);

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen5', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen5',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'APPROVAL_EXPIRED');
      assert.strictEqual(adapterCallCount, 0, 'Adapter dispatch strictly barred on EXPIRED status');

      const updatedRow = await context.repositories.outbox.getById(event.id);
      assert.ok(updatedRow);
      assert.strictEqual(updatedRow.status, 'DEAD_LETTER');

      testsPassed++;
      console.log('  [PASS] 5. Post-Enqueue Approval Expiration Via Re-render Transitions to DEAD_LETTER (5/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 6: Approval Timestamp Expired in Queue Fails Closed to DEAD_LETTER
    // --------------------------------------------------------------------------
    {
      const { approval } = await seedApprovedOutboxAction(context, 'scen6_time_expired', {
        expiresAt: new Date(Date.now() + 10_000).toISOString(),
      });

      // Elapse timestamp while sitting in queue
      dbInstance.sqlite
        .prepare('UPDATE approval_requests SET expires_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 5000).toISOString(), approval.id);

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen6', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen6',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'APPROVAL_EXPIRED');
      assert.strictEqual(adapterCallCount, 0, 'Adapter dispatch strictly barred on elapsed expiresAt');

      testsPassed++;
      console.log('  [PASS] 6. Approval Timestamp Expired in Queue Fails Closed to DEAD_LETTER (6/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 7: Agent Self-Approval Attempt Blocked at Dispatch (AGENT_SELF_APPROVAL)
    // --------------------------------------------------------------------------
    {
      const { approval } = await seedApprovedOutboxAction(context, 'scen7_agent_actor');

      // Manipulate approvedBy directly in DB to simulate rogue autonomous approval record
      dbInstance.sqlite
        .prepare("UPDATE approval_requests SET approved_by = 'agent:autonomous_marketer_ai' WHERE id = ?")
        .run(approval.id);

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen7', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen7',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'AGENT_SELF_APPROVAL');
      assert.strictEqual(adapterCallCount, 0, 'Adapter dispatch strictly barred on agent: actor');

      testsPassed++;
      console.log('  [PASS] 7. Agent Self-Approval Attempt Blocked at Dispatch (7/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 8: Draft Version Superseded / Mismatch Fails Closed (APPROVAL_TAMPERED)
    // --------------------------------------------------------------------------
    {
      const { approval } = await seedApprovedOutboxAction(context, 'scen8_version_mismatch');

      // Update approval record to version 2 (simulating draft update while v1 was queued)
      const currentPayload = (await context.repositories.approvals.getById(approval.id))!.payload as any;
      const v2Payload = { ...currentPayload, version: 2 };
      const v2Hash = computeCanonicalApprovalHash(v2Payload);

      dbInstance.sqlite
        .prepare('UPDATE approval_requests SET payload = ?, payload_hash = ? WHERE id = ?')
        .run(JSON.stringify(v2Payload), v2Hash, approval.id);

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen8', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen8',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'APPROVAL_TAMPERED');
      assert.strictEqual(adapterCallCount, 0, 'Adapter dispatch strictly barred on version mismatch');

      testsPassed++;
      console.log('  [PASS] 8. Draft Version Superseded / Mismatch Fails Closed (8/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 9: Malformed Snapshot Rejection (Zero Fallbacks across 9 Canonical Fields)
    // --------------------------------------------------------------------------
    {
      // 9a: Queued event with empty string title
      const { event: evtEmptyTitle } = await seedApprovedOutboxAction(context, 'scen9a_empty_title');
      const p1 = (await context.repositories.outbox.getById(evtEmptyTitle.id))!.payload as any;
      p1.content.title = '';
      dbInstance.sqlite
        .prepare('UPDATE instaflow_outbox_events SET payload = ? WHERE id = ?')
        .run(JSON.stringify(p1), evtEmptyTitle.id);

      // 9b: Queued event with non-object structuredContent
      const { event: evtBadStructured } = await seedApprovedOutboxAction(context, 'scen9b_bad_structured');
      const p2 = (await context.repositories.outbox.getById(evtBadStructured.id))!.payload as any;
      p2.content.structuredContent = ['invalid_array_not_object'];
      dbInstance.sqlite
        .prepare('UPDATE instaflow_outbox_events SET payload = ? WHERE id = ?')
        .run(JSON.stringify(p2), evtBadStructured.id);

      const registry = new AdapterRegistry();
      registry.register({
        channelName: 'MOCK_SOCIAL',
        execute: async () => ({ success: true, externalReferenceId: 'bad', safeMetadata: {} }),
      } as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen9',
        approvalRepo: context.repositories.approvals,
      });

      // Claim and execute 9a
      const job9a = await worker.claimEligibleJob();
      assert.ok(job9a);
      const res9a = await worker.executeJob(job9a);
      assert.strictEqual(res9a.status, 'DEAD_LETTER');
      assert.strictEqual(res9a.errorCategory, 'INVALID_PAYLOAD');

      // Claim and execute 9b
      const job9b = await worker.claimEligibleJob();
      assert.ok(job9b);
      const res9b = await worker.executeJob(job9b);
      assert.strictEqual(res9b.status, 'DEAD_LETTER');
      assert.strictEqual(res9b.errorCategory, 'INVALID_PAYLOAD');

      testsPassed++;
      console.log('  [PASS] 9. Malformed Snapshot Rejection with Zero Fallbacks Verified (9/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 10: Payload Hash Tamper Detection (Queued Content Alteration)
    // --------------------------------------------------------------------------
    {
      const { event } = await seedApprovedOutboxAction(context, 'scen10_tamper');

      // Tamper caption in queued outbox event payload after approval record was sealed
      const row = (await context.repositories.outbox.getById(event.id))!;
      const tamperedPayload = row.payload as any;
      tamperedPayload.content.caption = 'Tampered caption injected into outbox after human review!';

      dbInstance.sqlite
        .prepare('UPDATE instaflow_outbox_events SET payload = ? WHERE id = ?')
        .run(JSON.stringify(tamperedPayload), event.id);

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen10', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen10',
        approvalRepo: context.repositories.approvals,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.errorCategory, 'APPROVAL_TAMPERED');
      assert.strictEqual(adapterCallCount, 0, 'Tampered outbox payload blocked before adapter dispatch');

      testsPassed++;
      console.log('  [PASS] 10. Payload Hash Tamper Detection Blocks Execution (10/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 11: Driver-Level Transient Error Backoff (SQLITE_BUSY)
    // --------------------------------------------------------------------------
    {
      const { event } = await seedApprovedOutboxAction(context, 'scen11_sqlite_busy');

      let adapterCallCount = 0;
      const mockAdapter = {
        channelName: 'MOCK_SOCIAL' as const,
        execute: async () => {
          adapterCallCount++;
          return { success: true, externalReferenceId: 'ext_ref_scen11', safeMetadata: {} };
        },
      };

      const registry = new AdapterRegistry();
      registry.register(mockAdapter as any);

      // Create an approval repository wrapper that injects SQLITE_BUSY on getById
      let errorInjected = true;
      const transientApprovalRepo: IApprovalRepository = {
        ...context.repositories.approvals,
        getById: async (id: string) => {
          if (errorInjected) {
            const err: any = new Error('database is locked');
            err.code = 'SQLITE_BUSY';
            throw err;
          }
          return await context.repositories.approvals.getById(id);
        },
      };

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen11',
        approvalRepo: transientApprovalRepo,
        maxAttempts: 3,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);
      assert.strictEqual(claimed.retryCount, 1, 'Claim increments attempt to 1');

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'RETRY_SCHEDULED');
      assert.strictEqual(result.isRetryable, true);
      assert.strictEqual(result.errorCategory, 'DATABASE_LOCKED');
      assert.strictEqual(adapterCallCount, 0, 'Transient DB lock must not dispatch adapter');

      // Verify row state in SQLite WAL: status = PENDING, lease = null, retryCount preserved
      const updatedRow = (await context.repositories.outbox.getById(event.id))!;
      assert.strictEqual(updatedRow.status, 'PENDING');
      assert.strictEqual(updatedRow.retryCount, 1, 'Single attempt increment preserved exactly once');
      assert.ok(updatedRow.nextAttemptAt, 'nextAttemptAt must be scheduled in the future');
      assert.strictEqual((updatedRow.payload as any).lease, null, 'Lease cleared for subsequent retry');

      testsPassed++;
      console.log('  [PASS] 11. Driver-Level Transient Error Backoff (SQLITE_BUSY) Verified (11/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 12: Driver-Level Retry Exhaustion & Persistence Safety
    // --------------------------------------------------------------------------
    {
      const { event } = await seedApprovedOutboxAction(context, 'scen12_exhausted');

      // Set attempt count in SQLite so claim brings it to maxAttempts (2 -> 3)
      dbInstance.sqlite
        .prepare('UPDATE instaflow_outbox_events SET retry_count = 2, max_retries = 3 WHERE id = ?')
        .run(event.id);

      const registry = new AdapterRegistry();
      registry.register({
        channelName: 'MOCK_SOCIAL',
        execute: async () => ({ success: true, externalReferenceId: 'ext', safeMetadata: {} }),
      } as any);

      // Inject persistent database failure on approval query
      const failingRepo: IApprovalRepository = {
        ...context.repositories.approvals,
        getById: async () => {
          const err: any = new Error('database is locked permanently');
          err.code = 'SQLITE_BUSY';
          throw err;
        },
      };

      const worker = new ExecutionWorker(context.repositories.outbox, registry, {
        workerId: 'worker_scen12',
        approvalRepo: failingRepo,
        maxAttempts: 3,
      });

      const claimed = await worker.claimEligibleJob();
      assert.ok(claimed);

      const result = await worker.executeJob(claimed);
      assert.strictEqual(result.status, 'DEAD_LETTER');
      assert.strictEqual(result.isRetryable, false);
      assert.strictEqual(result.errorCategory, 'DATABASE_ERROR');

      const updatedRow = (await context.repositories.outbox.getById(event.id))!;
      assert.strictEqual(updatedRow.status, 'DEAD_LETTER');

      testsPassed++;
      console.log('  [PASS] 12. Driver-Level Retry Exhaustion & Persistence Safety Verified (12/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 13: Dual Runtime DI Parity (launcher.ts and apps/worker/src/index.ts)
    // --------------------------------------------------------------------------
    {
      const launcherDbPath = path.join(tempDir, 'launcher-di-parity.db');
      const launcherDbInstance = createDatabaseClient({ dbPath: launcherDbPath, wal: true });
      initializeSchema(launcherDbInstance);

      const launcher = await createUnifiedLauncher({
        apiConfig: {
          NODE_ENV: 'test',
          PORT: 0,
          HOST: '127.0.0.1',
          INFLOURA_DB_PATH: launcherDbPath,
          LOG_LEVEL: 'silent',
        },
        workerConfig: {
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          INFLOURA_DB_PATH: launcherDbPath,
          WORKER_POLL_INTERVAL_MS: 10000,
          WORKER_CONCURRENCY_LIMIT: 1,
          WORKER_LEASE_DURATION_MS: 60000,
          WORKER_SHUTDOWN_TIMEOUT_MS: 1000,
          INSTAGRAM_EXECUTION_MODE: 'MOCK',
          INSTAGRAM_EXECUTION_ENABLED: false,
          INFLOURA_INSTAFLOW_PROVIDER: 'mock',
          INFLOURA_INSTAFLOW_BASE_URL: 'http://localhost:3000',
        },
        dbInstance: launcherDbInstance,
      });

      // 1. Assert launcher.outboxWorker has approvalRepo configured
      assert.ok(launcher.outboxWorker.approvalRepo, 'launcher outboxWorker must have approvalRepo configured');
      assert.strictEqual(
        launcher.outboxWorker.approvalRepo,
        launcher.context.repositories.approvals,
        'launcher outboxWorker must bind shared composition root approval repository'
      );

      // 2. Assert standalone worker daemon source code explicitly injects approvalRepo
      const workerSourcePath = path.resolve('apps/worker/src/index.ts');
      const workerSource = await fs.readFile(workerSourcePath, 'utf8');
      assert.ok(
        workerSource.includes('approvalRepo: context.repositories.approvals'),
        'apps/worker/src/index.ts must configure approvalRepo: context.repositories.approvals on ExecutionWorker'
      );

      testsPassed++;
      console.log('  [PASS] 13. Dual Runtime DI Parity Verified across API launcher and standalone worker daemon (13/14)');
    }

    // --------------------------------------------------------------------------
    // Scenario 14: Outbox Schema & Zod Invariant Verification (Zero CANCELLED rows)
    // --------------------------------------------------------------------------
    {
      // 1. Assert: CANCELLED status was NEVER written to the SQLite database
      const rawRows = dbInstance.sqlite.prepare('SELECT id, status FROM instaflow_outbox_events').all() as any[];
      assert.ok(rawRows.length >= 10, 'Must have accumulated multiple event rows during test execution');

      for (const row of rawRows) {
        assert.notStrictEqual(
          row.status,
          'CANCELLED',
          `Invariant violation: status CANCELLED found on event "${row.id}". Must only use standard statuses.`
        );
      }

      // 2. Assert: every row passes InstaFlowOutboxEventSchema validation 100%
      const domainEvents = await context.repositories.outbox.list();
      assert.ok(domainEvents.length >= 10, 'Must have accumulated multiple domain events');

      for (const event of domainEvents) {
        const parseResult = InstaFlowOutboxEventSchema.safeParse(event);
        assert.ok(
          parseResult.success,
          `Invariant violation: event "${event.id}" failed OutboxEventSchema: ${JSON.stringify(parseResult.error)}`
        );
      }

      testsPassed++;
      console.log('  [PASS] 14. Outbox Schema & Zod Invariant Verification: 0 CANCELLED rows, 100% schema parse rate (14/14)');
    }

    console.log(`\nStep 57.10: ${testsPassed}/${totalTests} tests passed successfully.\n`);
    return { success: true, testsPassed, totalTests };
  } finally {
    if (dbInstance?.sqlite?.open) {
      dbInstance.sqlite.close();
    }
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Direct script execution
if (process.argv[1] && process.argv[1].endsWith('test-step57-approval-revocation.ts')) {
  runStep57ApprovalRevocationTests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('Test suite execution failed:', err);
      process.exit(1);
    });
}
