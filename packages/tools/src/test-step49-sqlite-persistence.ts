import fs from 'node:fs';
import path from 'node:path';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteAttributionRepository,
} from '@infloura/database';
import { createApplicationContext } from './app-container.js';
import { InMemoryAttributionRepository } from './analytics/mock-analytics-repository.js';

/**
 * Step 49 Verification Test Suite
 * Validates SQLite persistence for Attribution data,
 * dependency injection in createApplicationContext, AttributionEngine integration,
 * and persistence across complete database connection restarts.
 */
export async function runStep49Tests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 6;

  const testDir = path.resolve('./.infloura/test-step49-db');
  const testDbPath = path.join(testDir, `step49-test-${Date.now()}.db`);

  let dbInstance: ReturnType<typeof createDatabaseClient> | null = null;

  try {
    // -------------------------------------------------------------------------
    // Test 1: In-memory fallback when dbInstance is omitted
    // -------------------------------------------------------------------------
    const memoryCtx = createApplicationContext();
    if (!(memoryCtx.repositories.attributions instanceof InMemoryAttributionRepository)) {
      throw new Error(
        `Test 1 failed: Expected InMemoryAttributionRepository when dbInstance is omitted, got ${memoryCtx.repositories.attributions.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 1 Passed: InMemory fallback selected for attributions when dbInstance is omitted');

    // -------------------------------------------------------------------------
    // Test 2: Sqlite repository selected when dbInstance is supplied
    // -------------------------------------------------------------------------
    dbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    initializeSchema(dbInstance);

    const sqliteCtx = createApplicationContext({ dbInstance });
    if (!(sqliteCtx.repositories.attributions instanceof SqliteAttributionRepository)) {
      throw new Error(
        `Test 2 failed: Expected SqliteAttributionRepository when dbInstance is supplied, got ${sqliteCtx.repositories.attributions.constructor.name}`
      );
    }
    passed++;
    console.log('✓ Test 2 Passed: SqliteAttributionRepository selected when dbInstance is supplied');

    // -------------------------------------------------------------------------
    // Test 3: Explicit options override takes precedence
    // -------------------------------------------------------------------------
    const customAttrRepo = new InMemoryAttributionRepository();
    const overriddenCtx = createApplicationContext({
      dbInstance,
      attributionRepo: customAttrRepo,
    });
    if (overriddenCtx.repositories.attributions !== customAttrRepo) {
      throw new Error('Test 3 failed: Explicit attributionRepo option was not respected');
    }
    passed++;
    console.log('✓ Test 3 Passed: Explicit dependency injection overrides take precedence');

    // -------------------------------------------------------------------------
    // Test 4: Write attribution record via application context repository
    // -------------------------------------------------------------------------
    const directAttr = await sqliteCtx.repositories.attributions.recordAttribution({
      id: 'attr_step49_direct_001',
      actionId: 'action_step49_direct',
      contentId: 'draft_step49_direct',
      conversionEvent: 'SIGNUP',
      attributionType: 'DIRECTLY_OBSERVED',
      evidenceStrength: 'HIGH',
      attributionModel: 'DIRECT_UTM_MATCH',
      supportingObservationIds: ['obs_step49_001'],
      conversionTimestamp: new Date().toISOString(),
      metadata: { utm_source: 'instagram', utm_medium: 'reel', campaign: 'spring_2026' },
    });

    if (!directAttr.id || directAttr.conversionEvent !== 'SIGNUP') {
      throw new Error('Test 4 failed: Attribution record mismatch');
    }

    const fetchedDirect = await sqliteCtx.repositories.attributions.getById(directAttr.id);
    if (!fetchedDirect || fetchedDirect.id !== directAttr.id) {
      throw new Error('Test 4 failed: Failed to fetch attribution by ID');
    }
    if (fetchedDirect.metadata.campaign !== 'spring_2026') {
      throw new Error('Test 4 failed: Metadata JSON field corrupted');
    }
    passed++;
    console.log('✓ Test 4 Passed: Direct attribution record saved and read back via context repository');

    // -------------------------------------------------------------------------
    // Test 5: Resolve attribution via AttributionEngine and verify persistence
    // -------------------------------------------------------------------------
    const resolutionResult = await sqliteCtx.attributionEngine.resolveAttribution({
      actionId: 'action_step49_engine',
      contentId: 'draft_step49_engine',
      conversionEvent: 'INSTAGRAM_CONNECT',
      utmContent: 'action_step49_engine', // Triggers DIRECT_UTM_MATCH
      supportingObservationIds: ['obs_step49_002'],
      conversionTimestamp: new Date().toISOString(),
      metadata: { source: 'bio_link', followerCount: 1250 },
    });

    if (
      resolutionResult.attributionType !== 'DIRECTLY_OBSERVED' ||
      resolutionResult.attributionModel !== 'DIRECT_UTM_MATCH' ||
      resolutionResult.evidenceStrength !== 'HIGH'
    ) {
      throw new Error('Test 5 failed: AttributionEngine failed to resolve DIRECT_UTM_MATCH');
    }

    // Verify record was written to the underlying SQLite repository by AttributionEngine
    const savedEngineAttr = await sqliteCtx.repositories.attributions.getById(resolutionResult.record.id);
    if (!savedEngineAttr) {
      throw new Error('Test 5 failed: AttributionEngine did not persist record in SQLite repository');
    }
    if (savedEngineAttr.actionId !== 'action_step49_engine') {
      throw new Error('Test 5 failed: Persisted engine attribution actionId mismatch');
    }

    const actionRecords = await sqliteCtx.repositories.attributions.listByActionId('action_step49_engine');
    if (actionRecords.length !== 1 || actionRecords[0]!.id !== savedEngineAttr.id) {
      throw new Error('Test 5 failed: listByActionId returned unexpected results');
    }
    passed++;
    console.log('✓ Test 5 Passed: AttributionEngine resolves and persists records to SQLite');

    // -------------------------------------------------------------------------
    // Test 6: Verify disk persistence across complete connection restart
    // -------------------------------------------------------------------------
    dbInstance.close();
    dbInstance = null;

    // Simulate complete process restart: fresh database client & fresh application context
    const restartedDbInstance = createDatabaseClient({ dbPath: testDbPath, wal: true });
    dbInstance = restartedDbInstance;
    const restartedCtx = createApplicationContext({ dbInstance: restartedDbInstance });

    // Verify Direct Record survived restart
    const reloadedDirect = await restartedCtx.repositories.attributions.getById(directAttr.id);
    if (!reloadedDirect) {
      throw new Error(`Test 6 failed: Direct attribution record ${directAttr.id} missing after restart`);
    }
    if (reloadedDirect.attributionModel !== 'DIRECT_UTM_MATCH') {
      throw new Error(`Test 6 failed: attributionModel mismatch after restart: ${reloadedDirect.attributionModel}`);
    }
    if (reloadedDirect.evidenceStrength !== 'HIGH') {
      throw new Error(`Test 6 failed: evidenceStrength mismatch after restart: ${reloadedDirect.evidenceStrength}`);
    }
    if (
      reloadedDirect.supportingObservationIds.length !== 1 ||
      reloadedDirect.supportingObservationIds[0] !== 'obs_step49_001'
    ) {
      throw new Error('Test 6 failed: supportingObservationIds JSON corrupted across restart');
    }
    if (reloadedDirect.metadata.campaign !== 'spring_2026') {
      throw new Error('Test 6 failed: metadata JSON corrupted across restart');
    }

    // Verify Engine Record survived restart
    const reloadedEngine = await restartedCtx.repositories.attributions.getById(savedEngineAttr.id);
    if (!reloadedEngine) {
      throw new Error(`Test 6 failed: Engine attribution record ${savedEngineAttr.id} missing after restart`);
    }
    if (reloadedEngine.conversionEvent !== 'INSTAGRAM_CONNECT') {
      throw new Error(`Test 6 failed: conversionEvent mismatch after restart: ${reloadedEngine.conversionEvent}`);
    }
    if (reloadedEngine.metadata.followerCount !== 1250) {
      throw new Error('Test 6 failed: metadata followerCount corrupted across restart');
    }

    // Verify list() returns all persisted records
    const allRecords = await restartedCtx.repositories.attributions.list();
    if (allRecords.length !== 2) {
      throw new Error(`Test 6 failed: Expected 2 attribution records after restart, got ${allRecords.length}`);
    }

    passed++;
    console.log('✓ Test 6 Passed: Complete disk persistence verified across database restart');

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
  process.argv[1]?.endsWith('test-step49-sqlite-persistence.ts') ||
  process.argv[1]?.endsWith('test-step49-sqlite-persistence.js')
) {
  runStep49Tests()
    .then((result) => {
      console.log('Step 49 Verification Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Step 49 Verification Tests FAILED:', err);
      process.exit(1);
    });
}
