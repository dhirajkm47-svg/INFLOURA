import fs from 'node:fs';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteMeasurementRepository,
  SqlitePerformanceEvaluationRepository,
} from '@infloura/database';
import { createApplicationContext } from './app-container.js';
import {
  InMemoryMeasurementRepository,
  InMemoryPerformanceEvaluationRepository,
} from './analytics/mock-analytics-repository.js';

/**
 * Step 46 Verification Test Suite
 * Validates SQLite persistence for Measurement Observations & Performance Evaluations,
 * dependency injection in createApplicationContext, and restart persistence.
 */
export async function runStep46Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 6;

  const testDir = path.resolve('./.infloura/test-step46-db');
  const testDbPath = path.join(testDir, `step46-test-${Date.now()}.db`);

  let dbInstance: ReturnType<typeof createDatabaseClient> | null = null;

  try {
    // -------------------------------------------------------------------------
    // Test 1: In-memory fallback when dbInstance is omitted
    // -------------------------------------------------------------------------
    const memoryCtx = createApplicationContext();
    if (!(memoryCtx.repositories.measurements instanceof InMemoryMeasurementRepository)) {
      throw new Error(
        `Test 1 failed: Expected InMemoryMeasurementRepository when dbInstance is omitted, got ${memoryCtx.repositories.measurements.constructor.name}`
      );
    }
    if (!(memoryCtx.repositories.evaluations instanceof InMemoryPerformanceEvaluationRepository)) {
      throw new Error(
        `Test 1 failed: Expected InMemoryPerformanceEvaluationRepository when dbInstance is omitted, got ${memoryCtx.repositories.evaluations.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 1 Passed: InMemory fallback selected when dbInstance is omitted');

    // -------------------------------------------------------------------------
    // Test 2: Sqlite repositories selected when dbInstance is supplied
    // -------------------------------------------------------------------------
    dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const sqliteCtx = createApplicationContext({ dbInstance });
    if (!(sqliteCtx.repositories.measurements instanceof SqliteMeasurementRepository)) {
      throw new Error(
        `Test 2 failed: Expected SqliteMeasurementRepository when dbInstance is supplied, got ${sqliteCtx.repositories.measurements.constructor.name}`
      );
    }
    if (!(sqliteCtx.repositories.evaluations instanceof SqlitePerformanceEvaluationRepository)) {
      throw new Error(
        `Test 2 failed: Expected SqlitePerformanceEvaluationRepository when dbInstance is supplied, got ${sqliteCtx.repositories.evaluations.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 2 Passed: Sqlite repositories selected when dbInstance is supplied');

    // -------------------------------------------------------------------------
    // Test 3: Explicit options override takes precedence
    // -------------------------------------------------------------------------
    const customMeas = new InMemoryMeasurementRepository();
    const customEval = new InMemoryPerformanceEvaluationRepository();
    const overriddenCtx = createApplicationContext({
      dbInstance,
      measurementRepo: customMeas,
      evaluationRepo: customEval,
    });
    if (overriddenCtx.repositories.measurements !== customMeas) {
      throw new Error('Test 3 failed: Explicit measurementRepo option was not respected');
    }
    if (overriddenCtx.repositories.evaluations !== customEval) {
      throw new Error('Test 3 failed: Explicit evaluationRepo option was not respected');
    }
    passed++;
    console.log('✓ Test 3 Passed: Explicit dependency injection overrides take precedence');

    // -------------------------------------------------------------------------
    // Test 4: Write measurement & evaluation records via application context
    // -------------------------------------------------------------------------
    const obs = await sqliteCtx.repositories.measurements.recordObservation({
      actionId: 'act_step46_app_test',
      externalReferenceId: 'ext_step46_app_ref',
      channel: 'INSTAGRAM',
      metricName: 'REEL_PLAYS',
      metricCategory: 'ENGAGEMENT',
      metricValue: 8450,
      unit: 'COUNT',
      provenance: {
        sourceType: 'PLATFORM_API',
        provider: 'INSTAGRAM_INSIGHTS',
        sourceReferenceId: 'reel_12345',
        retrievedAt: new Date().toISOString(),
        observationPeriodStart: '2026-10-10T00:00:00.000Z',
        observationPeriodEnd: '2026-10-11T00:00:00.000Z',
        reliabilityTier: 'AUTHORITATIVE_VERIFIED',
        isDerived: false,
        rawPayloadHash: 'hash_step46_app_obs',
      },
      qualityStatus: 'VALID',
      rawPayload: { plays: 8450, likes: 420 },
    });

    if (!obs.id || obs.metricValue !== 8450) {
      throw new Error('Test 4 failed: Failed to write measurement observation through application context');
    }

    const evalRecord = await sqliteCtx.repositories.evaluations.saveEvaluation({
      actionId: 'act_step46_app_test',
      contentId: 'draft_reel_12345',
      contentVersion: 1,
      strategyId: 'strat_reel_12345',
      opportunityId: 'opp_reel_12345',
      funnelStage: 'MID_FUNNEL',
      primaryMetric: 'REEL_PLAYS',
      primaryMetricValue: 8450,
      baselineValue: 6000,
      relativeLift: 0.4083,
      performanceGrade: 'STRONG_OUTPERFORMER',
      evidenceStrength: 'STRONG',
      supportingObservationIds: [obs.id],
    });

    if (!evalRecord.id || evalRecord.primaryMetricValue !== 8450) {
      throw new Error('Test 4 failed: Failed to write performance evaluation through application context');
    }
    passed++;
    console.log('✓ Test 4 Passed: Records successfully written via application context');

    // -------------------------------------------------------------------------
    // Test 5: Verify disk persistence across complete connection restart
    // -------------------------------------------------------------------------
    dbInstance.close();
    dbInstance = null;

    // Simulate process restart: create fresh database client & fresh application context
    const restartedDbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    dbInstance = restartedDbInstance;
    const restartedCtx = createApplicationContext({ dbInstance: restartedDbInstance });

    const loadedObs = await restartedCtx.repositories.measurements.getById(obs.id);
    if (!loadedObs) {
      throw new Error(`Test 5 failed: Measurement observation ${obs.id} not found after restart`);
    }
    if (loadedObs.metricValue !== 8450 || loadedObs.channel !== 'INSTAGRAM') {
      throw new Error('Test 5 failed: Measurement observation corrupted across restart');
    }
    if ((loadedObs.rawPayload as Record<string, unknown>).plays !== 8450) {
      throw new Error('Test 5 failed: Measurement rawPayload corrupted across restart');
    }

    const loadedEval = await restartedCtx.repositories.evaluations.getById(evalRecord.id);
    if (!loadedEval) {
      throw new Error(`Test 5 failed: Performance evaluation ${evalRecord.id} not found after restart`);
    }
    if (loadedEval.relativeLift !== 0.4083 || loadedEval.performanceGrade !== 'STRONG_OUTPERFORMER') {
      throw new Error('Test 5 failed: Performance evaluation fields corrupted across restart');
    }
    if (loadedEval.supportingObservationIds[0] !== obs.id) {
      throw new Error('Test 5 failed: Supporting observation IDs corrupted across restart');
    }
    passed++;
    console.log('✓ Test 5 Passed: Data survives database connection restart and reads back cleanly');

    // -------------------------------------------------------------------------
    // Test 6: Querying lists and relations after restart
    // -------------------------------------------------------------------------
    const actionObsList = await restartedCtx.repositories.measurements.listByActionId('act_step46_app_test');
    if (actionObsList.length !== 1 || actionObsList[0]!.id !== obs.id) {
      throw new Error('Test 6 failed: listByActionId returned unexpected results after restart');
    }

    const actionEvalList = await restartedCtx.repositories.evaluations.listByActionId('act_step46_app_test');
    if (actionEvalList.length !== 1 || actionEvalList[0]!.id !== evalRecord.id) {
      throw new Error('Test 6 failed: listByActionId for evaluations returned unexpected results after restart');
    }

    passed++;
    console.log('✓ Test 6 Passed: Filtered and relational queries function correctly across restart');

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
  process.argv[1]?.endsWith('test-step46-sqlite-persistence.ts') ||
  process.argv[1]?.endsWith('test-step46-sqlite-persistence.js')
) {
  runStep46Tests()
    .then((result) => {
      console.log('Step 46 Verification Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 46 Verification Tests FAILED:', err);
      process.exit(1);
    });
}
