import fs from 'node:fs';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteBaselineRepository,
  SqliteExperimentRepository,
} from '@infloura/database';
import { createApplicationContext } from './app-container.js';
import {
  InMemoryBaselineRepository,
  InMemoryExperimentRepository,
} from './analytics/mock-analytics-repository.js';

/**
 * Step 47 Verification Test Suite
 * Validates SQLite persistence for Baseline Benchmarks & Marketing Experiments,
 * dependency injection in createApplicationContext, and restart persistence.
 */
export async function runStep47Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 6;

  const testDir = path.resolve('./.infloura/test-step47-db');
  const testDbPath = path.join(testDir, `step47-test-${Date.now()}.db`);

  let dbInstance: ReturnType<typeof createDatabaseClient> | null = null;

  try {
    // -------------------------------------------------------------------------
    // Test 1: In-memory fallback when dbInstance is omitted
    // -------------------------------------------------------------------------
    const memoryCtx = createApplicationContext();
    if (!(memoryCtx.repositories.baselines instanceof InMemoryBaselineRepository)) {
      throw new Error(
        `Test 1 failed: Expected InMemoryBaselineRepository when dbInstance is omitted, got ${memoryCtx.repositories.baselines.constructor.name}`
      );
    }
    if (!(memoryCtx.repositories.experiments instanceof InMemoryExperimentRepository)) {
      throw new Error(
        `Test 1 failed: Expected InMemoryExperimentRepository when dbInstance is omitted, got ${memoryCtx.repositories.experiments.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 1 Passed: InMemory fallback selected for baselines and experiments when dbInstance is omitted');

    // -------------------------------------------------------------------------
    // Test 2: Sqlite repositories selected when dbInstance is supplied
    // -------------------------------------------------------------------------
    dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const sqliteCtx = createApplicationContext({ dbInstance });
    if (!(sqliteCtx.repositories.baselines instanceof SqliteBaselineRepository)) {
      throw new Error(
        `Test 2 failed: Expected SqliteBaselineRepository when dbInstance is supplied, got ${sqliteCtx.repositories.baselines.constructor.name}`
      );
    }
    if (!(sqliteCtx.repositories.experiments instanceof SqliteExperimentRepository)) {
      throw new Error(
        `Test 2 failed: Expected SqliteExperimentRepository when dbInstance is supplied, got ${sqliteCtx.repositories.experiments.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 2 Passed: Sqlite repositories selected for baselines and experiments when dbInstance is supplied');

    // -------------------------------------------------------------------------
    // Test 3: Explicit options override takes precedence
    // -------------------------------------------------------------------------
    const customBase = new InMemoryBaselineRepository();
    const customExp = new InMemoryExperimentRepository();
    const overriddenCtx = createApplicationContext({
      dbInstance,
      baselineRepo: customBase,
      experimentRepo: customExp,
    });
    if (overriddenCtx.repositories.baselines !== customBase) {
      throw new Error('Test 3 failed: Explicit baselineRepo option was not respected');
    }
    if (overriddenCtx.repositories.experiments !== customExp) {
      throw new Error('Test 3 failed: Explicit experimentRepo option was not respected');
    }
    passed++;
    console.log('✓ Test 3 Passed: Explicit dependency injection overrides take precedence');

    // -------------------------------------------------------------------------
    // Test 4: Write baseline & experiment records via application context
    // -------------------------------------------------------------------------
    const baseline = await sqliteCtx.repositories.baselines.saveBaseline({
      id: 'base_step47_app_001',
      baselineType: 'CONTENT_PILLAR',
      channel: 'INSTAGRAM',
      cohortKey: 'INSTAGRAM::REEL::GROWTH_HACKS',
      sampleCount: 35,
      windowDays: 30,
      metrics: {
        medianEngagementRate: 0.061,
        medianViews: 7200,
        medianClickThroughRate: 0.022,
      },
      calculatedAt: new Date().toISOString(),
    });

    if (!baseline.id || baseline.sampleCount !== 35) {
      throw new Error('Test 4 failed: Failed to write baseline through application context');
    }

    const experiment = await sqliteCtx.repositories.experiments.createExperiment({
      name: 'Carousel Cover Test Step 47',
      hypothesis: 'Bold high-contrast text cover increases carousel swipe rate by 15%',
      primaryMetric: 'SWIPE_RATE',
      secondaryMetrics: ['SAVES', 'REACH'],
      funnelStage: 'MID_FUNNEL',
      channel: 'INSTAGRAM',
      minimumSampleSize: 45,
      variants: [
        {
          variantId: 'var_cover_control',
          name: 'Original Photo Cover',
          contentId: 'draft_carousel_ctrl',
          isControl: true,
        },
        {
          variantId: 'var_cover_bold',
          name: 'High-Contrast Text Cover',
          contentId: 'draft_carousel_challenger',
          isControl: false,
        },
      ],
    });

    if (!experiment.id || experiment.status !== 'DRAFT') {
      throw new Error('Test 4 failed: Failed to write experiment through application context');
    }

    // Update status to CONCLUDED_WINNER
    const concludedExp = await sqliteCtx.repositories.experiments.updateStatus(
      experiment.id,
      'CONCLUDED_WINNER',
      {
        winnerVariantId: 'var_cover_bold',
        outcomeConfidence: 'HIGH_CONFIDENCE',
        summary: { lift: 0.21, confidence: 0.98 },
      }
    );

    if (!concludedExp || concludedExp.status !== 'CONCLUDED_WINNER') {
      throw new Error('Test 4 failed: Failed to update experiment status via application context');
    }
    passed++;
    console.log('✓ Test 4 Passed: Baseline and experiment records successfully written and updated via application context');

    // -------------------------------------------------------------------------
    // Test 5: Verify disk persistence across complete connection restart
    // -------------------------------------------------------------------------
    dbInstance.close();
    dbInstance = null;

    // Simulate process restart: create fresh database client & fresh application context
    const restartedDbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    dbInstance = restartedDbInstance;
    const restartedCtx = createApplicationContext({ dbInstance: restartedDbInstance });

    const loadedBaseline = await restartedCtx.repositories.baselines.getByCohort(
      'INSTAGRAM',
      'INSTAGRAM::REEL::GROWTH_HACKS'
    );
    if (!loadedBaseline) {
      throw new Error('Test 5 failed: Baseline benchmark not found after database restart');
    }
    if (loadedBaseline.sampleCount !== 35 || loadedBaseline.metrics.medianViews !== 7200) {
      throw new Error('Test 5 failed: Baseline benchmark data corrupted across restart');
    }

    const loadedExp = await restartedCtx.repositories.experiments.getById(experiment.id);
    if (!loadedExp) {
      throw new Error(`Test 5 failed: Marketing experiment ${experiment.id} not found after restart`);
    }
    if (loadedExp.status !== 'CONCLUDED_WINNER') {
      throw new Error(`Test 5 failed: Experiment status corrupted across restart: got ${loadedExp.status}`);
    }
    if (loadedExp.winnerVariantId !== 'var_cover_bold') {
      throw new Error('Test 5 failed: Experiment winnerVariantId corrupted across restart');
    }
    if (loadedExp.outcomeConfidence !== 'HIGH_CONFIDENCE') {
      throw new Error('Test 5 failed: Experiment outcomeConfidence corrupted across restart');
    }
    if (loadedExp.variants.length !== 2 || loadedExp.variants[1]!.name !== 'High-Contrast Text Cover') {
      throw new Error('Test 5 failed: Experiment variants JSON corrupted across restart');
    }
    if ((loadedExp.summary as Record<string, unknown>).lift !== 0.21) {
      throw new Error('Test 5 failed: Experiment summary JSON corrupted across restart');
    }
    passed++;
    console.log('✓ Test 5 Passed: Baseline and experiment data survives database connection restart');

    // -------------------------------------------------------------------------
    // Test 6: List queries return correct counts after restart
    // -------------------------------------------------------------------------
    const allBaselines = await restartedCtx.repositories.baselines.list();
    if (allBaselines.length !== 1 || allBaselines[0]!.id !== baseline.id) {
      throw new Error('Test 6 failed: list() for baselines returned unexpected results after restart');
    }

    const allExps = await restartedCtx.repositories.experiments.list();
    if (allExps.length !== 1 || allExps[0]!.id !== experiment.id) {
      throw new Error('Test 6 failed: list() for experiments returned unexpected results after restart');
    }
    passed++;
    console.log('✓ Test 6 Passed: Listing queries function correctly across restart');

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
  process.argv[1]?.endsWith('test-step47-sqlite-persistence.ts') ||
  process.argv[1]?.endsWith('test-step47-sqlite-persistence.js')
) {
  runStep47Tests()
    .then((result) => {
      console.log('Step 47 Verification Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 47 Verification Tests FAILED:', err);
      process.exit(1);
    });
}
