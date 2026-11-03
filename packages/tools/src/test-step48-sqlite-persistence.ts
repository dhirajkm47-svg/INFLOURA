import fs from 'node:fs';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteOptimizationRepository,
} from '@infloura/database';
import { createApplicationContext } from './app-container.js';
import { InMemoryOptimizationRepository } from './optimization/mock-optimization-repository.js';
import { computeCanonicalConfigurationHash } from './optimization/hasher.js';

/**
 * Step 48 Verification Test Suite
 * Validates SQLite persistence for Optimization Governance (Proposals, Policy Versions, Audits),
 * dependency injection in createApplicationContext, PolicyRegistry integration, and restart persistence.
 */
export async function runStep48Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 6;

  const testDir = path.resolve('./.infloura/test-step48-db');
  const testDbPath = path.join(testDir, `step48-test-${Date.now()}.db`);

  let dbInstance: ReturnType<typeof createDatabaseClient> | null = null;

  try {
    // -------------------------------------------------------------------------
    // Test 1: In-memory fallback when dbInstance is omitted
    // -------------------------------------------------------------------------
    const memoryCtx = createApplicationContext();
    if (!(memoryCtx.repositories.policies instanceof InMemoryOptimizationRepository)) {
      throw new Error(
        `Test 1 failed: Expected InMemoryOptimizationRepository when dbInstance is omitted, got ${memoryCtx.repositories.policies.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 1 Passed: InMemory fallback selected for policies when dbInstance is omitted');

    // -------------------------------------------------------------------------
    // Test 2: Sqlite repository selected when dbInstance is supplied
    // -------------------------------------------------------------------------
    dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const sqliteCtx = createApplicationContext({ dbInstance });
    if (!(sqliteCtx.repositories.policies instanceof SqliteOptimizationRepository)) {
      throw new Error(
        `Test 2 failed: Expected SqliteOptimizationRepository when dbInstance is supplied, got ${sqliteCtx.repositories.policies.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 2 Passed: SqliteOptimizationRepository selected when dbInstance is supplied');

    // -------------------------------------------------------------------------
    // Test 3: Explicit options override takes precedence
    // -------------------------------------------------------------------------
    const customPolicyRepo = new InMemoryOptimizationRepository();
    const overriddenCtx = createApplicationContext({
      dbInstance,
      policyRepo: customPolicyRepo,
    });
    if (overriddenCtx.repositories.policies !== customPolicyRepo) {
      throw new Error('Test 3 failed: Explicit policyRepo option was not respected');
    }
    passed++;
    console.log('✓ Test 3 Passed: Explicit dependency injection overrides take precedence');

    // -------------------------------------------------------------------------
    // Test 4: Write proposal and policy version via application context
    // -------------------------------------------------------------------------
    const proposal = await sqliteCtx.repositories.policies.createProposal({
      targetType: 'OPPORTUNITY_SCORING',
      targetScope: { channel: 'INSTAGRAM', contentFormat: 'CAROUSEL' },
      currentConfiguration: { relevance: 0.35, audienceFit: 0.25 },
      proposedConfiguration: { relevance: 0.20, audienceFit: 0.40 },
      supportingLearningIds: ['lrn_step48_test'],
      supportingEvaluationIds: ['eval_step48_test'],
      evidenceSummary: 'Carousel format rewards deep audience fit engagement',
      rationale: 'Adjust weights to prioritize high-affinity creator audiences',
      expectedImpact: '+22% bookmark rate',
      confidence: 'HIGH',
      riskLevel: 'LOW',
      rollbackConfiguration: { relevance: 0.35, audienceFit: 0.25 },
    });

    if (!proposal.id || proposal.status !== 'DRAFT') {
      throw new Error('Test 4 failed: Failed to create proposal through application context');
    }

    const updatedProp = await sqliteCtx.repositories.policies.updateProposalStatus(
      proposal.id,
      'PENDING_APPROVAL',
      { approvalRequestId: 'appr_req_step48_app' }
    );
    if (!updatedProp || updatedProp.status !== 'PENDING_APPROVAL' || updatedProp.approvalRequestId !== 'appr_req_step48_app') {
      throw new Error('Test 4 failed: Failed to update proposal status');
    }

    const customWeights = {
      relevance: 0.20,
      audienceFit: 0.40,
      confidence: 0.15,
      urgency: 0.10,
      feasibility: 0.15,
    };
    const configHash = computeCanonicalConfigurationHash(customWeights);

    const policyVersion = await sqliteCtx.repositories.policies.createPolicyVersion({
      targetType: 'OPPORTUNITY_SCORING',
      scope: { channel: 'INSTAGRAM', contentFormat: 'CAROUSEL' },
      configuration: customWeights,
      configurationHash: configHash,
      proposalId: proposal.id,
      activatedBy: 'human_operator_step48',
    });

    if (!policyVersion.id || policyVersion.versionNumber !== 1 || policyVersion.status !== 'ACTIVE') {
      throw new Error('Test 4 failed: Failed to create policy version');
    }

    // Verify PolicyRegistry resolves this active policy through domain engine
    const resolved = await sqliteCtx.policyRegistry.resolveScoringWeights({
      channel: 'INSTAGRAM',
      contentFormat: 'CAROUSEL',
    });
    if (resolved.policyVersionId !== policyVersion.id || resolved.configuration.audienceFit !== 0.40) {
      throw new Error('Test 4 failed: PolicyRegistry failed to resolve active SQLite policy');
    }
    passed++;
    console.log('✓ Test 4 Passed: Proposal and policy version written and verified through PolicyRegistry');

    // -------------------------------------------------------------------------
    // Test 5: Verify disk persistence across complete connection restart
    // -------------------------------------------------------------------------
    dbInstance.close();
    dbInstance = null;

    // Simulate process restart: create fresh database client & fresh application context
    const restartedDbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    dbInstance = restartedDbInstance;
    const restartedCtx = createApplicationContext({ dbInstance: restartedDbInstance });

    const loadedProp = await restartedCtx.repositories.policies.getProposalById(proposal.id);
    if (!loadedProp) {
      throw new Error(`Test 5 failed: Proposal ${proposal.id} not found after restart`);
    }
    if (loadedProp.status !== 'PENDING_APPROVAL' || loadedProp.approvalRequestId !== 'appr_req_step48_app') {
      throw new Error('Test 5 failed: Proposal data corrupted across restart');
    }
    if (loadedProp.supportingLearningIds[0] !== 'lrn_step48_test') {
      throw new Error('Test 5 failed: Proposal supportingLearningIds corrupted across restart');
    }

    const loadedPolicy = await restartedCtx.repositories.policies.getPolicyById(policyVersion.id);
    if (!loadedPolicy) {
      throw new Error(`Test 5 failed: Policy version ${policyVersion.id} not found after restart`);
    }
    if (loadedPolicy.versionNumber !== 1 || loadedPolicy.status !== 'ACTIVE') {
      throw new Error('Test 5 failed: Policy version corrupted across restart');
    }
    if ((loadedPolicy.configuration as Record<string, unknown>).audienceFit !== 0.40) {
      throw new Error('Test 5 failed: Policy configuration corrupted across restart');
    }

    // Verify PolicyRegistry resolves the persisted policy from the reopened database!
    const reloadedResolved = await restartedCtx.policyRegistry.resolveScoringWeights({
      channel: 'INSTAGRAM',
      contentFormat: 'CAROUSEL',
    });
    if (reloadedResolved.policyVersionId !== policyVersion.id || reloadedResolved.configuration.audienceFit !== 0.40) {
      throw new Error('Test 5 failed: PolicyRegistry failed to resolve persisted policy after restart');
    }
    passed++;
    console.log('✓ Test 5 Passed: Optimization data and PolicyRegistry resolution survive database restart');

    // -------------------------------------------------------------------------
    // Test 6: Audit logs recording and query after restart
    // -------------------------------------------------------------------------
    await restartedCtx.repositories.policies.recordAuditEntry({
      proposalId: proposal.id,
      policyId: policyVersion.id,
      actionType: 'POLICY_ACTIVATED',
      actorType: 'HUMAN_OPERATOR',
      actorId: 'human_operator_step48',
      details: { environment: 'test-step48' },
    });

    const audits = await restartedCtx.repositories.policies.listAuditEntries(proposal.id);
    if (audits.length !== 1 || audits[0]!.actorId !== 'human_operator_step48') {
      throw new Error('Test 6 failed: Audit logs failed after restart');
    }
    passed++;
    console.log('✓ Test 6 Passed: Audit logging functions cleanly on restarted instance');

    return { passed, total };
  } finally {
    if (dbInstance) {
      try {
        dbInstance.close();
      } catch {
        // Ignore
      }
    }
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
if (
  process.argv[1]?.endsWith('test-step48-sqlite-persistence.ts') ||
  process.argv[1]?.endsWith('test-step48-sqlite-persistence.js')
) {
  runStep48Tests()
    .then((result) => {
      console.log('Step 48 Verification Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 48 Verification Tests FAILED:', err);
      process.exit(1);
    });
}
