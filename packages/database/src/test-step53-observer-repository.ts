import assert from 'node:assert/strict';
import { createDatabaseClient, initializeSchema } from './client.js';
import { SqliteTelemetryObservationRepository } from './repositories/observer.repository.js';
import { SqliteCycleRepository } from './repositories/cycle.repository.js';

/**
 * Step 53 Observer Repository Verification Test Suite
 *
 * Verifies:
 * 1. Schema creation & unique constraint on (action_id, checkpoint_window)
 * 2. Schedule creation idempotency (ON CONFLICT DO NOTHING)
 * 3. Atomic claim rules: due_at <= :now enforcement, backoff enforcement, and lease fencing tokens
 * 4. Fencing token protection against stale workers
 * 5. Zombie lease recovery (recoverExhaustedExpiredLeases)
 * 6. Foreign key ON DELETE SET NULL when cycle is deleted
 */
export async function runStep53ObserverRepoTests(): Promise<{ passed: number; total: number }> {
  let passed = 0;
  const total = 7;

  // Use an ephemeral in-memory database
  const client = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(client);

  try {
    const repo = new SqliteTelemetryObservationRepository(client);

    // -------------------------------------------------------------------------
    // Test 1: Schedule creation & unique constraint idempotency
    // -------------------------------------------------------------------------
    const nowIso = new Date().toISOString();
    const futureDue = new Date(Date.now() + 86400000).toISOString();

    const insertOutbox = (id: string) => {
      client.sqlite.prepare(`
        INSERT OR IGNORE INTO instaflow_outbox_events (
          id, event_type, payload, status, retry_count, max_retries, created_at, updated_at
        ) VALUES (?, 'PUBLISH_SOCIAL_POST', '{}', 'SENT', 0, 5, ?, ?)
      `).run(id, nowIso, nowIso);
    };

    insertOutbox('evt_step53_test_01');
    insertOutbox('evt_step53_due_01');
    insertOutbox('evt_fk_test');

    const created = await repo.scheduleCheckpoints([
      {
        actionId: 'act_step53_test_01',
        outboxEventId: 'evt_step53_test_01',
        channel: 'INSTAGRAM',
        checkpointWindow: '24H',
        windowStart: nowIso,
        windowEnd: futureDue,
        dueAt: futureDue,
      },
      {
        actionId: 'act_step53_test_01',
        outboxEventId: 'evt_step53_test_01',
        channel: 'INSTAGRAM',
        checkpointWindow: '48H',
        windowStart: nowIso,
        windowEnd: new Date(Date.now() + 172800000).toISOString(),
        dueAt: new Date(Date.now() + 172800000).toISOString(),
      },
    ]);

    assert.strictEqual(created.length, 2, 'Should create 2 schedules');
    assert.strictEqual(created[0]?.status, 'SCHEDULED');
    assert.strictEqual(created[0]?.leaseGeneration, 0);

    // Idempotent duplicate insert
    const duplicateInsert = await repo.scheduleCheckpoints([
      {
        actionId: 'act_step53_test_01',
        outboxEventId: 'evt_step53_test_01',
        channel: 'INSTAGRAM',
        checkpointWindow: '24H',
        windowStart: nowIso,
        windowEnd: futureDue,
        dueAt: futureDue,
      },
    ]);
    assert.strictEqual(duplicateInsert.length, 0, 'Duplicate checkpoint must not be re-inserted');

    const allSchedules = await repo.getCheckpointsByActionId('act_step53_test_01');
    assert.strictEqual(allSchedules.length, 2, 'Total schedules for action must remain 2');
    passed++;

    // -------------------------------------------------------------------------
    // Test 2: Future-due checkpoints cannot be claimed early
    // -------------------------------------------------------------------------
    const earlyClaim = await repo.claimEligibleCheckpoints({
      workerId: 'worker_alpha',
      leaseDurationMs: 60000,
      batchSize: 5,
      nowIso,
    });
    assert.strictEqual(
      earlyClaim.length,
      0,
      'Checkpoints with due_at in the future must NOT be claimed'
    );
    passed++;

    // -------------------------------------------------------------------------
    // Test 3: Due checkpoints are claimed atomically with lease generation increment
    // -------------------------------------------------------------------------
    const pastIso = new Date(Date.now() - 10000).toISOString();
    await repo.scheduleCheckpoints([
      {
        actionId: 'act_step53_due_01',
        outboxEventId: 'evt_step53_due_01',
        channel: 'INSTAGRAM',
        checkpointWindow: 'IMMEDIATE_DEV',
        windowStart: pastIso,
        windowEnd: pastIso,
        dueAt: pastIso,
      },
    ]);

    const claimed = await repo.claimEligibleCheckpoints({
      workerId: 'worker_alpha',
      leaseDurationMs: 60000,
      batchSize: 5,
    });

    assert.strictEqual(claimed.length, 1, 'Due checkpoint must be claimed');
    assert.strictEqual(claimed[0]?.actionId, 'act_step53_due_01');
    assert.strictEqual(claimed[0]?.status, 'COLLECTING');
    assert.strictEqual(claimed[0]?.leaseOwner, 'worker_alpha');
    assert.strictEqual(claimed[0]?.leaseGeneration, 1, 'Lease generation must increment to 1');
    assert.strictEqual(claimed[0]?.attemptCount, 1, 'Attempt count must increment to 1');
    passed++;

    // -------------------------------------------------------------------------
    // Test 4: Retry backoff enforcement
    // -------------------------------------------------------------------------
    // Worker alpha fails retryably and reschedules retry with backoff 10s into future
    const backoffTime = new Date(Date.now() + 10000).toISOString();
    const reschedSuccess = await repo.rescheduleRetry(
      claimed[0]!.id,
      'worker_alpha',
      claimed[0]!.leaseGeneration,
      backoffTime,
      'Temporary network timeout'
    );
    assert.strictEqual(reschedSuccess, true, 'Reschedule must succeed for matching lease');

    // Attempting to claim immediately should yield 0 because next_attempt_at is in the future
    const backoffClaim = await repo.claimEligibleCheckpoints({
      workerId: 'worker_beta',
      leaseDurationMs: 60000,
      batchSize: 5,
    });
    assert.strictEqual(
      backoffClaim.length,
      0,
      'Checkpoints in active backoff (next_attempt_at > now) must NOT be claimed'
    );
    passed++;

    // -------------------------------------------------------------------------
    // Test 5: Lease generation fencing prevents stale worker updates
    // -------------------------------------------------------------------------
    // Manually expire backoff so beta can claim
    const targetScheduleId = claimed[0]!.id;
    client.sqlite
      .prepare(`UPDATE telemetry_observation_schedules SET next_attempt_at = ? WHERE id = ?`)
      .run(new Date(Date.now() - 5000).toISOString(), targetScheduleId);

    const betaClaim = await repo.claimEligibleCheckpoints({
      workerId: 'worker_beta',
      leaseDurationMs: 60000,
      batchSize: 5,
    });
    assert.strictEqual(betaClaim.length, 1, 'Beta should claim checkpoint after backoff expiry');
    assert.strictEqual(betaClaim[0]?.leaseGeneration, 2, 'Lease generation must increment to 2');

    // Worker alpha (with stale generation 1) tries to complete
    const staleCompletion = await repo.completeCheckpoint(
      targetScheduleId,
      'worker_alpha', // Wrong owner & stale gen
      1,
      ['obs_stale_1']
    );
    assert.strictEqual(
      staleCompletion,
      false,
      'Stale worker with generation 1 must be rejected by fencing'
    );

    // Worker beta completes with correct generation 2
    const validCompletion = await repo.completeCheckpoint(
      targetScheduleId,
      'worker_beta',
      2,
      ['obs_valid_1', 'obs_valid_2']
    );
    assert.strictEqual(validCompletion, true, 'Worker beta with generation 2 must succeed');

    const completedSched = await repo.getById(targetScheduleId);
    assert.strictEqual(completedSched?.status, 'COMPLETED');
    assert.strictEqual(completedSched?.leaseOwner, null);
    assert.deepStrictEqual(completedSched?.observationIds, ['obs_valid_1', 'obs_valid_2']);
    passed++;

    // -------------------------------------------------------------------------
    // Test 6: Zombie lease recovery (recoverExhaustedExpiredLeases)
    // -------------------------------------------------------------------------
    // Create an expired COLLECTING record with attempt_count >= max_attempts
    const expiredPast = new Date(Date.now() - 120000).toISOString();
    const zombieId = 'sched_zombie_001';
    insertOutbox('evt_zombie');
    client.sqlite
      .prepare(
        `INSERT INTO telemetry_observation_schedules (
          id, action_id, outbox_event_id, channel, checkpoint_window,
          window_start, window_end, due_at, status, lease_owner, lease_expires_at,
          lease_generation, attempt_count, max_attempts, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'COLLECTING', 'dead_worker', ?, 5, 5, 5, ?, ?)`
      )
      .run(
        zombieId,
        'act_zombie',
        'evt_zombie',
        'INSTAGRAM',
        '24H',
        expiredPast,
        expiredPast,
        expiredPast,
        expiredPast,
        expiredPast,
        expiredPast
      );

    const recoveredCount = await repo.recoverExhaustedExpiredLeases();
    assert.strictEqual(recoveredCount, 1, 'Should recover exactly 1 exhausted expired lease');

    const recovered = await repo.getById(zombieId);
    assert.strictEqual(recovered?.status, 'FAILED', 'Zombie lease must transition to FAILED');
    assert.strictEqual(recovered?.leaseOwner, null, 'Lease owner must be cleared');
    assert.ok(
      recovered?.errorLog?.includes('recovered and marked FAILED'),
      'Error log must indicate zombie sweep recovery'
    );
    passed++;

    // -------------------------------------------------------------------------
    // Test 7: Foreign key integrity: cycle deletion sets cycle_id = NULL
    // -------------------------------------------------------------------------
    const cycleId = 'cycle_step53_fk_test';
    const cycleRepo = new SqliteCycleRepository(client.db);
    await cycleRepo.createCycle({
      id: cycleId,
      triggerType: 'MANUAL_OPERATOR',
      idempotencyKey: 'idem_fk_1',
      correlationId: 'corr_fk_1',
      scope: { channel: 'INSTAGRAM' },
    });

    // Schedule checkpoint linked to cycle
    await repo.scheduleCheckpoints([
      {
        cycleId,
        actionId: 'act_fk_test',
        outboxEventId: 'evt_fk_test',
        channel: 'INSTAGRAM',
        checkpointWindow: '7D',
        windowStart: nowIso,
        windowEnd: futureDue,
        dueAt: futureDue,
      },
    ]);

    // Delete cycle
    client.sqlite.prepare(`DELETE FROM marketing_cycles WHERE id = ?`).run(cycleId);

    const fkSchedules = await repo.getCheckpointsByActionId('act_fk_test');
    assert.strictEqual(fkSchedules.length, 1, 'Checkpoint schedule must survive cycle deletion');
    assert.strictEqual(
      fkSchedules[0]?.cycleId,
      null,
      'cycle_id must be set to NULL on cycle deletion (ON DELETE SET NULL)'
    );
    passed++;

    return { passed, total };
  } finally {
    client.close();
  }
}
