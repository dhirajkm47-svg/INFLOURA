import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from './client.js';
import {
  SqliteOptimizationRepository,
  SqliteBaselineRepository,
  SqliteApprovalRepository,
} from './repositories/index.js';
import * as schema from './schema/index.js';

/**
 * Step 51 Verification Suite: SQLite Integrity and Atomicity Fixes
 * 
 * Verifies:
 * 1. Policy version uniqueness and sequential allocation under atomic transactions.
 * 2. Baseline cohort uniqueness and idempotent upsert behavior.
 * 3. Approval status update + audit-entry atomicity and rollback on error.
 */
export async function runStep51Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 7;

  const testDir = path.resolve('./.infloura/test-step51-db');
  const testDbPath = path.join(testDir, `step51-test-${Date.now()}.db`);

  let client = createDatabaseClient({ dbPath: testDbPath, wal: true });
  initializeSchema(client);

  try {
    const optRepo = new SqliteOptimizationRepository(client.db);
    const baselineRepo = new SqliteBaselineRepository(client.db);
    const approvalRepo = new SqliteApprovalRepository(client.db);

    // -------------------------------------------------------------------------
    // Test 1: Policy version sequential allocation
    // -------------------------------------------------------------------------
    const v1 = await optRepo.createPolicyVersion({
      targetType: 'OPPORTUNITY_SCORING',
      scope: { channel: 'INSTAGRAM' },
      configuration: { weight: 0.5 },
      configurationHash: 'hash_v1',
      activatedBy: 'human_operator_step51',
    });
    assert.strictEqual(v1.versionNumber, 1, 'First policy version must be 1');

    const v2 = await optRepo.createPolicyVersion({
      targetType: 'OPPORTUNITY_SCORING',
      scope: { channel: 'INSTAGRAM' },
      configuration: { weight: 0.6 },
      configurationHash: 'hash_v2',
      activatedBy: 'human_operator_step51',
    });
    assert.strictEqual(v2.versionNumber, 2, 'Second policy version must be 2');

    const v3 = await optRepo.createPolicyVersion({
      targetType: 'OPPORTUNITY_SCORING',
      scope: { channel: 'INSTAGRAM' },
      configuration: { weight: 0.7 },
      configurationHash: 'hash_v3',
      activatedBy: 'human_operator_step51',
    });
    assert.strictEqual(v3.versionNumber, 3, 'Third policy version must be 3');

    passed++;
    console.log('✓ Test 1 Passed: Policy version sequential allocation allocates 1, 2, 3 atomically');

    // -------------------------------------------------------------------------
    // Test 2: Database-level uniqueness enforcement for policy versions
    // -------------------------------------------------------------------------
    let duplicateRejected = false;
    try {
      // Explicitly attempt to insert a duplicate version number (versionNumber: 2) for OPPORTUNITY_SCORING
      await optRepo.createPolicyVersion({
        targetType: 'OPPORTUNITY_SCORING',
        versionNumber: 2, // Collides with existing v2!
        scope: { channel: 'INSTAGRAM' },
        configuration: { weight: 0.99 },
        configurationHash: 'hash_dup',
        activatedBy: 'attacker_or_bug',
      });
    } catch (err: any) {
      if (err.message.includes('UNIQUE constraint failed') || err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'SQLITE_CONSTRAINT') {
        duplicateRejected = true;
      } else {
        throw err;
      }
    }
    assert.ok(duplicateRejected, 'Database must reject duplicate (targetType, versionNumber) with UNIQUE constraint violation');
    passed++;
    console.log('✓ Test 2 Passed: Database enforces UNIQUE constraint on (target_type, version_number)');

    // -------------------------------------------------------------------------
    // Test 3: Policy version collision-retry resilience
    // -------------------------------------------------------------------------
    // Another targetType starts at 1 independently
    const promptPol1 = await optRepo.createPolicyVersion({
      targetType: 'HOOK_SELECTION',
      scope: { channel: 'INSTAGRAM' },
      configuration: { directive: 'Direct hook' },
      configurationHash: 'hash_p1',
      activatedBy: 'human_operator_step51',
    });
    assert.strictEqual(promptPol1.versionNumber, 1, 'Separate targetType starts at version 1');

    // Verify OPPORTUNITY_SCORING next version is 4
    const v4 = await optRepo.createPolicyVersion({
      targetType: 'OPPORTUNITY_SCORING',
      scope: { channel: 'INSTAGRAM' },
      configuration: { weight: 0.8 },
      configurationHash: 'hash_v4',
      activatedBy: 'human_operator_step51',
    });
    assert.strictEqual(v4.versionNumber, 4, 'Sequential allocation continues uninterrupted');
    passed++;
    console.log('✓ Test 3 Passed: Target types have independent, collision-resistant sequences');

    // -------------------------------------------------------------------------
    // Test 4: Baseline cohort uniqueness and idempotent upsert behavior
    // -------------------------------------------------------------------------
    const base1 = await baselineRepo.saveBaseline({
      id: 'base_step51_001',
      baselineType: 'FORMAT_SPECIFIC',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::CAROUSEL::EDUCATIONAL',
      sampleCount: 15,
      windowDays: 30,
      metrics: { medianEngagementRate: 0.045 },
      calculatedAt: new Date().toISOString(),
    });

    assert.strictEqual(base1.sampleCount, 15);

    // Save updated benchmark for same cohort (channel, cohortKey)
    const baseUpdated = await baselineRepo.saveBaseline({
      id: 'base_step51_different_id', // Different ID passed in
      baselineType: 'FORMAT_SPECIFIC',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::CAROUSEL::EDUCATIONAL',
      sampleCount: 25,
      windowDays: 30,
      metrics: { medianEngagementRate: 0.058 },
      calculatedAt: new Date().toISOString(),
    });

    assert.strictEqual(baseUpdated.sampleCount, 25, 'Sample count must be updated');
    assert.strictEqual(baseUpdated.id, base1.id, 'Idempotent upsert preserves existing row ID');

    // Verify only ONE row exists in database for this cohort
    const allBaselines = await baselineRepo.list();
    const matches = allBaselines.filter((b) => b.channel === 'INSTAGRAM' && b.cohortKey === 'INSTAGRAM::CAROUSEL::EDUCATIONAL');
    assert.strictEqual(matches.length, 1, 'Exactly one row must exist for the cohort');
    passed++;
    console.log('✓ Test 4 Passed: Baseline cohort updates in place without duplicate row creation');

    // -------------------------------------------------------------------------
    // Test 5: Baseline cohort database-level uniqueness enforcement
    // -------------------------------------------------------------------------
    let baselineDupRejected = false;
    try {
      // Directly attempt raw insert with same channel and cohortKey
      client.db.insert(schema.baselineBenchmarks).values({
        id: 'base_raw_dup',
        baselineType: 'FORMAT_SPECIFIC',
        channel: 'INSTAGRAM',
        cohortKey: 'INSTAGRAM::CAROUSEL::EDUCATIONAL',
        sampleCount: 99,
        windowDays: 30,
        metrics: {},
        calculatedAt: new Date().toISOString(),
      }).run();
    } catch (err: any) {
      if (err.message.includes('UNIQUE constraint failed') || err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'SQLITE_CONSTRAINT') {
        baselineDupRejected = true;
      } else {
        throw err;
      }
    }
    assert.ok(baselineDupRejected, 'Database must reject duplicate (channel, cohort_key) with UNIQUE constraint violation');
    passed++;
    console.log('✓ Test 5 Passed: Database enforces UNIQUE constraint on baseline (channel, cohort_key)');

    // -------------------------------------------------------------------------
    // Test 6: Approval status update plus audit-entry atomicity on success
    // -------------------------------------------------------------------------
    const approval = await approvalRepo.create({
      draftId: 'draft_step51_001',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { title: 'Step 51 Test Draft', version: 1 },
      payloadHash: 'hash_step51_approval',
      status: 'PENDING',
    });

    // Execute decision transition inside transaction
    const decided = await approvalRepo.executeTransaction(async (repo) => {
      const updated = await repo.compareAndSetStatus(
        approval.id,
        'PENDING',
        approval.payloadHash,
        'APPROVED',
        {
          reviewerFeedback: 'Approved by human reviewer',
          approvedBy: 'operator_step51',
          approvedAt: new Date().toISOString(),
        }
      );
      assert.ok(updated, 'compareAndSetStatus must succeed');

      await repo.appendAuditEntry({
        approvalId: approval.id,
        previousStatus: 'PENDING',
        newStatus: 'APPROVED',
        actor: 'HUMAN_OPERATOR',
        metadata: { operator: 'operator_step51' },
      });

      return updated;
    });

    assert.strictEqual(decided?.status, 'APPROVED');
    const auditHistory = await approvalRepo.getAuditHistory(approval.id);
    assert.strictEqual(auditHistory.length, 1);
    assert.strictEqual(auditHistory[0]!.newStatus, 'APPROVED');
    passed++;
    console.log('✓ Test 6 Passed: Approval decision and audit entry committed atomically');

    // -------------------------------------------------------------------------
    // Test 7: Approval transaction rollback when an audit write fails
    // -------------------------------------------------------------------------
    const approval2 = await approvalRepo.create({
      draftId: 'draft_step51_002',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: { title: 'Rollback Test Draft', version: 1 },
      payloadHash: 'hash_step51_rollback',
      status: 'PENDING',
    });

    let rollbackErrorCaught = false;
    try {
      await approvalRepo.executeTransaction(async (repo) => {
        // Step 1: Status is updated to REJECTED
        await repo.compareAndSetStatus(
          approval2.id,
          'PENDING',
          approval2.payloadHash,
          'REJECTED',
          {
            reviewerFeedback: 'Rejected',
            approvedBy: 'operator_step51',
          }
        );

        // Step 2: Audit recording fails (simulated crash/disk error/schema violation)
        throw new Error('SIMULATED_AUDIT_LOG_FAILURE');
      });
    } catch (err: any) {
      if (err.message === 'SIMULATED_AUDIT_LOG_FAILURE') {
        rollbackErrorCaught = true;
      } else {
        throw err;
      }
    }

    assert.ok(rollbackErrorCaught, 'Transaction failure must propagate');

    // Verify ROLLBACK: status must still be PENDING, and zero audit entries must exist!
    const reloadedApproval2 = await approvalRepo.getById(approval2.id);
    assert.strictEqual(
      reloadedApproval2?.status,
      'PENDING',
      'Approval status must roll back to PENDING when transaction fails'
    );

    const reloadedAuditHistory = await approvalRepo.getAuditHistory(approval2.id);
    assert.strictEqual(
      reloadedAuditHistory.length,
      0,
      'No orphaned audit entries must exist after rollback'
    );

    passed++;
    console.log('✓ Test 7 Passed: Rollback verified: status remained PENDING and zero audit entries created');

    return { passed, total };
  } finally {
    client.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const walPath = `${testDbPath}-wal`;
      const shmPath = `${testDbPath}-shm`;
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir);
    } catch {
      // Ignore cleanup error
    }
  }
}

// Direct execution
if (
  process.argv[1]?.endsWith('test-step51-integrity-atomicity.ts') ||
  process.argv[1]?.endsWith('test-step51-integrity-atomicity.js')
) {
  runStep51Tests()
    .then((result) => {
      console.log('\nStep 51 Integrity & Atomicity Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('\nStep 51 Integrity & Atomicity Tests FAILED:', err);
      process.exit(1);
    });
}
