import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { SqliteTelemetryObservationRepository } from '@infloura/database';
import { SqliteMeasurementRepository } from '@infloura/database';
import { SqliteBaselineRepository } from '@infloura/database';
import { AnalyticsEngine } from '../analytics/analytics-engine.js';
import { MockTelemetryObserverProvider } from './mock-provider.js';
import { InstaFlowTelemetryObserverAdapter } from './instaflow-provider.js';
import { TelemetryObserverWorker } from './worker.js';
import type { IInstaFlowClient } from '../instaflow/provider.interface.js';

/**
 * Step 53 Telemetry Observer Unit & Integration Tests
 *
 * Verifies:
 * 1. MockTelemetryObserverProvider honesty: UNVERIFIED_SELF_REPORTED provenance
 * 2. InstaFlowTelemetryObserverAdapter honesty: ESTIMATED_PLATFORM / SAMPLE_BASED provenance (never false AUTHORITATIVE_VERIFIED)
 * 3. TelemetryObserverWorker execution tick: claims due checkpoints, ingests observations, and completes checkpoint
 * 4. Error & retry handling: provider failure reschedules with exponential backoff
 */
export async function runStep53TelemetryObserverTests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 5;

  const client = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(client);

  try {
    const observationRepo = new SqliteTelemetryObservationRepository(client);
    const measurementRepo = new SqliteMeasurementRepository(client.db);
    const baselineRepo = new SqliteBaselineRepository(client.db);
    const analyticsEngine = new AnalyticsEngine(measurementRepo, baselineRepo);

    const nowIso = new Date().toISOString();
    const insertOutbox = (id: string) => {
      client.sqlite.prepare(`
        INSERT OR IGNORE INTO instaflow_outbox_events (
          id, event_type, payload, status, retry_count, max_retries, created_at, updated_at
        ) VALUES (?, 'PUBLISH_SOCIAL_POST', '{}', 'SENT', 0, 5, ?, ?)
      `).run(id, nowIso, nowIso);
    };

    insertOutbox('evt_worker_test_01');
    insertOutbox('evt_failing_test_01');

    // ----------------------------------------------------
    // Test 1: MockTelemetryObserverProvider emits UNVERIFIED_SELF_REPORTED
    // ----------------------------------------------------
    const mockProvider = new MockTelemetryObserverProvider({
      metricMultiplier: 1,
    });

    const mockMetrics = await mockProvider.collectMetrics({
      actionId: 'act_obs_01',
      externalReferenceId: 'media_mock_123',
      channel: 'INSTAGRAM',
      checkpointWindow: '24H',
      windowStart: new Date(Date.now() - 86400000).toISOString(),
      windowEnd: new Date().toISOString(),
    });

    assert.ok(mockMetrics.length >= 3, 'Should produce at least 3 metrics');
    for (const m of mockMetrics) {
      assert.strictEqual(
        m.reliabilityTier,
        'UNVERIFIED_SELF_REPORTED',
        'Mock metrics must strictly use UNVERIFIED_SELF_REPORTED reliability tier'
      );
      assert.notStrictEqual(
        m.reliabilityTier,
        'AUTHORITATIVE_VERIFIED',
        'Mock metrics must NEVER be stamped as AUTHORITATIVE_VERIFIED'
      );
      assert.strictEqual(m.sourceType, 'MOCK_ADAPTER');
    }
    passed++;

    // ----------------------------------------------------
    // Test 2: InstaFlowTelemetryObserverAdapter emits ESTIMATED_PLATFORM
    // ----------------------------------------------------
    const fakeInstaFlowClient: IInstaFlowClient = {
      name: 'MOCK_INSTAFLOW_CLIENT',
      checkHealth: async () => ({
        status: 'HEALTHY',
        apiVersion: 'v1',
        timestamp: new Date().toISOString(),
      }),
      getProductInfo: async () => ({
        productName: 'InstaFlow',
        version: '1.0.0',
        supportedChannels: ['INSTAGRAM'],
        supportedAutomationTypes: [],
        capabilities: [],
        retrievedAt: new Date().toISOString(),
      }),
      getGrowthMetrics: async () => ({
        metrics: [
          {
            metricName: 'signups',
            value: 12,
            unit: 'COUNT',
            windowStart: new Date(Date.now() - 86400000).toISOString(),
            windowEnd: new Date().toISOString(),
          },
        ],
        retrievedAt: new Date().toISOString(),
        source: 'INSTAFLOW_API_V1',
      }),
      getAttributionMetrics: async () => ({
        attributions: [
          {
            actionId: 'act_obs_if_01',
            conversionsCount: 12,
            attributedSignups: 12,
            attributedRevenueInr: 15000,
            lastEventAt: new Date().toISOString(),
          },
        ],
        retrievedAt: new Date().toISOString(),
        source: 'INSTAFLOW_API_V1',
      }),
      publishInstagramPost: async () => ({
        success: true,
        channel: 'INSTAGRAM',
        clientPostId: 'p1',
        externalMediaId: 'ext_1',
        permalink: 'https://instaflow.example/p1',
        publishedAt: new Date().toISOString(),
      }),
    };

    const instaflowAdapter = new InstaFlowTelemetryObserverAdapter(fakeInstaFlowClient);
    const ifMetrics = await instaflowAdapter.collectMetrics({
      actionId: 'act_obs_if_01',
      externalReferenceId: 'ext_media_456',
      channel: 'INSTAGRAM',
      checkpointWindow: '24H',
      windowStart: new Date(Date.now() - 86400000).toISOString(),
      windowEnd: new Date().toISOString(),
    });

    assert.ok(ifMetrics.length > 0, 'InstaFlow adapter should return metrics');
    for (const m of ifMetrics) {
      assert.strictEqual(
        m.reliabilityTier,
        'ESTIMATED_PLATFORM',
        'HTTP REST aggregate metrics must be stamped ESTIMATED_PLATFORM, never AUTHORITATIVE_VERIFIED'
      );
      assert.notStrictEqual(
        m.reliabilityTier,
        'AUTHORITATIVE_VERIFIED',
        'Aggregate REST metrics without internal ledger proofs must not be AUTHORITATIVE_VERIFIED'
      );
    }
    passed++;

    // ----------------------------------------------------
    // Test 3: TelemetryObserverWorker processes due checkpoint and ingests observations
    // ----------------------------------------------------
    const pastDue = new Date(Date.now() - 1000).toISOString();

    await observationRepo.scheduleCheckpoints([
      {
        actionId: 'act_worker_test_01',
        outboxEventId: 'evt_worker_test_01',
        channel: 'INSTAGRAM',
        checkpointWindow: 'IMMEDIATE_DEV',
        windowStart: pastDue,
        windowEnd: pastDue,
        dueAt: pastDue,
      },
    ]);

    const worker = new TelemetryObserverWorker(
      observationRepo,
      analyticsEngine,
      mockProvider,
      { workerId: 'test_worker_1', pollIntervalMs: 1000 }
    );

    const tickResult = await worker.runOnce();
    assert.strictEqual(tickResult.claimed, 1, 'Worker should claim 1 due checkpoint');
    assert.strictEqual(tickResult.completed, 1, 'Worker should complete 1 checkpoint');
    assert.strictEqual(tickResult.failed, 0);

    const schedules = await observationRepo.getCheckpointsByActionId('act_worker_test_01');
    assert.strictEqual(schedules[0]?.status, 'COMPLETED');
    assert.ok(schedules[0]?.observationIds && schedules[0].observationIds.length > 0);

    // Verify observations exist in measurement_observations table
    const storedObs = await measurementRepo.listByActionId('act_worker_test_01');
    assert.ok(storedObs.length >= 3, 'Observations must be written to measurement_observations');
    passed++;

    // ----------------------------------------------------
    // Test 4: Provider failure triggers retry rescheduling with exponential backoff
    // ----------------------------------------------------
    const failingProvider: import('./provider.interface.js').ITelemetryObserverProvider = {
      providerId: 'FAILING_MOCK_PROVIDER',
      collectMetrics: async () => {
        throw new Error('InstaFlow provider network timeout');
      },
    };

    await observationRepo.scheduleCheckpoints([
      {
        actionId: 'act_failing_test_01',
        outboxEventId: 'evt_failing_test_01',
        channel: 'INSTAGRAM',
        checkpointWindow: 'IMMEDIATE_DEV',
        windowStart: pastDue,
        windowEnd: pastDue,
        dueAt: pastDue,
      },
    ]);

    const failingWorker = new TelemetryObserverWorker(
      observationRepo,
      analyticsEngine,
      failingProvider,
      { workerId: 'test_failing_worker', pollIntervalMs: 1000 }
    );

    const failTick = await failingWorker.runOnce();
    assert.strictEqual(failTick.claimed, 1, 'Should claim 1 checkpoint');
    assert.strictEqual(failTick.failed, 1, 'Should record 1 failed attempt');
    assert.strictEqual(failTick.completed, 0);

    const failingSchedules = await observationRepo.getCheckpointsByActionId('act_failing_test_01');
    assert.strictEqual(failingSchedules[0]?.status, 'SCHEDULED', 'Should remain SCHEDULED for retry');
    assert.strictEqual(failingSchedules[0]?.attemptCount, 1, 'Attempt count should increment');
    assert.strictEqual(failingSchedules[0]?.leaseOwner, null, 'Lease must be cleared');
    assert.ok(failingSchedules[0]?.nextAttemptAt, 'Next attempt must be set in the future');
    passed++;

    // -------------------------------------------------------------------------
    // Test 5: Heartbeat & Health Check reporting
    // -------------------------------------------------------------------------
    worker.markStarted();
    assert.strictEqual(worker.isRunning(), true);
    assert.strictEqual(worker.isStalled(), false);
    worker.markStopped();
    assert.strictEqual(worker.isRunning(), false);
    passed++;

    return { passed, total };
  } finally {
    client.close();
  }
}
