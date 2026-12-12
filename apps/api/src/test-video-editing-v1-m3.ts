import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteWorkspaceMembershipRepository,
  SqliteContentDraftRepository,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
} from '@infloura/database';
import { VideoEditingWorker } from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import {
  ApiKeyAuthenticator,
  SqliteWorkspaceAuthorizationService,
} from './security/index.js';

export async function runVideoEditingV1M3Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 20;

  console.log('\nRunning AI Video Editing V1 Milestone 3 API, Idempotency, Cancel & Retry Tests...\n');

  let nowMs = Date.parse('2026-11-26T10:00:00.000Z');
  const clock = () => new Date(nowMs).toISOString();
  const advanceMs = (ms: number) => {
    nowMs += ms;
  };

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);

  const membershipRepo = new SqliteWorkspaceMembershipRepository(dbInstance, { clock });
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'human_operator',
    role: 'OPERATOR',
    isActive: true,
  });

  const draftRepo = new SqliteContentDraftRepository(dbInstance.db);
  const projectRepo = new SqliteVideoProjectRepository(dbInstance, { clock });
  const jobRepo = new SqliteVideoEditingJobRepository(dbInstance, { clock });
  const authService = new SqliteWorkspaceAuthorizationService(membershipRepo, { nodeEnv: 'production' });

  const adminKey = 'm3_admin_key_12345678';
  const operatorKey = 'm3_operator_key_12345678';
  const readOnlyKey = 'm3_readonly_key_12345678';

  const app = await buildServer({
    config: loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    dbInstance,
    autoInitSchema: false,
    authenticator: new ApiKeyAuthenticator({ adminKey, operatorKey, readOnlyKey }),
    workspaceAuthService: authService,
    videoProjectOptions: {
      videoProjectRepo: projectRepo,
      videoEditingJobRepo: jobRepo,
    },
  });

  const defaultDraft = await draftRepo.create({
    workspaceId: 'default',
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    status: 'APPROVED',
    hook: { hookText: 'M3 Hook' },
    body: 'M3 Body',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_m3_default',
  });
  const otherDraft = await draftRepo.create({
    workspaceId: 'ws_other',
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    status: 'APPROVED',
    hook: { hookText: 'Other Hook' },
    body: 'Other Body',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_m3_other',
  });
  const nullDraft = await draftRepo.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    status: 'DRAFT',
    hook: { hookText: 'Null Hook' },
    body: 'Null Body',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_m3_null',
  });

  // 1. Unauthenticated & VIEWER rejected; OPERATOR creates project; body workspaceId cannot override
  let projectId = '';
  {
    const unauth = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      payload: { title: 'No Auth' },
    });
    assert.equal(unauth.statusCode, 401);

    const viewerRes = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'Viewer Create' },
    });
    assert.equal(viewerRes.statusCode, 403);

    const opRes = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: {
        title: 'M3 Primary Project',
        contentDraftId: defaultDraft.id,
        workspaceId: 'ws_other', // untrusted body field must be ignored
      },
    });
    assert.equal(opRes.statusCode, 201);
    const body = opRes.json();
    assert.equal(body.data.workspaceId, 'default');
    assert.equal(body.data.status, 'DRAFT');
    assert.equal(body.data.createdBy, 'human_operator');
    projectId = body.data.id;
    testsPassed++;
    console.log('  [PASS] 1. Auth, VIEWER block, OPERATOR create, and untrusted body workspaceId isolation');
  }

  // 2. NULL-owned draft and cross-workspace draft linking rejected
  {
    const nullLink = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'Null Draft', contentDraftId: nullDraft.id },
    });
    assert.equal(nullLink.statusCode, 422);

    const crossLink = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'Cross Draft', contentDraftId: otherDraft.id },
    });
    assert.equal(crossLink.statusCode, 403);
    testsPassed++;
    console.log('  [PASS] 2. NULL-owned and cross-workspace draft linking rejected');
  }

  // 3. Cross-workspace project access denied; VIEWER can read in authorized workspace
  {
    const viewerGet = await app.inject({
      method: 'GET',
      url: `/v1/video-projects/${projectId}`,
      headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(viewerGet.statusCode, 200);

    const crossGet = await app.inject({
      method: 'GET',
      url: `/v1/video-projects/${projectId}`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
    });
    assert.equal(crossGet.statusCode, 404);

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.json().data.length, 1);
    testsPassed++;
    console.log('  [PASS] 3. Workspace-scoped GET/list and cross-workspace isolation verified');
  }

  // 4. PATCH update & DRAFT -> READY; render rejected while DRAFT
  {
    const draftRender = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/render`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_draft_reject_1',
      },
      payload: {},
    });
    assert.equal(draftRender.statusCode, 409);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/video-projects/${projectId}`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { expectedVersion: 1, title: 'M3 Primary Project Updated' },
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.json().data.version, 2);

    const readyRes = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/ready`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { expectedVersion: 2 },
    });
    assert.equal(readyRes.statusCode, 200);
    assert.equal(readyRes.json().data.status, 'READY');
    testsPassed++;
    console.log('  [PASS] 4. PATCH update, DRAFT->READY, and DRAFT render rejection verified');
  }

  // 5-7. Render enqueue (202), idempotent replay, 409 payload conflict, invalid key, concurrent duplicate
  let jobId1 = '';
  {
    const badKey = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/render`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'short',
      },
      payload: {},
    });
    assert.equal(badKey.statusCode, 400);

    const r1 = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/render`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_render_0001',
      },
      payload: { profile: 'REEL_9_16', maxAttempts: 3 },
    });
    assert.equal(r1.statusCode, 202);
    const j1 = r1.json().data;
    assert.equal(j1.status, 'QUEUED');
    assert.equal(j1.idempotentReplay, false);
    // Must not expose internal lease/hash fields
    assert.equal((j1 as any).leaseOwner, undefined);
    assert.equal((j1 as any).leaseEpoch, undefined);
    assert.equal((j1 as any).requestHash, undefined);
    jobId1 = j1.id;

    // Replay with same key & same payload
    const rReplay = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/render`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_render_0001',
      },
      payload: { maxAttempts: 3, profile: 'REEL_9_16' },
    });
    assert.equal(rReplay.statusCode, 202);
    assert.equal(rReplay.json().data.id, jobId1);
    assert.equal(rReplay.json().data.idempotentReplay, true);

    // Conflict with different payload
    const rConflict = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/render`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_render_0001',
      },
      payload: { profile: 'YOUTUBE_16_9', maxAttempts: 3 },
    });
    assert.equal(rConflict.statusCode, 409);

    // Concurrent identical requests create only 1 job
    const [cA, cB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_concurrent_1',
        },
        payload: { profile: 'SHORT_9_16' },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_concurrent_1',
        },
        payload: { profile: 'SHORT_9_16' },
      }),
    ]);
    assert.equal(cA.statusCode, 202);
    assert.equal(cB.statusCode, 202);
    assert.equal(cA.json().data.id, cB.json().data.id);

    testsPassed += 3;
    console.log('  [PASS] 5-7. Render 202, idempotent replay, 409 conflict, key validation & concurrent dedupe');
  }

  // 8-9. Job status DTO redaction, cross-workspace deny, archive blocked by active job
  {
    const viewerJob = await app.inject({
      method: 'GET',
      url: `/v1/video-editing-jobs/${jobId1}`,
      headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(viewerJob.statusCode, 200);
    assert.equal(viewerJob.json().data.leaseOwner, undefined);

    const crossJob = await app.inject({
      method: 'GET',
      url: `/v1/video-editing-jobs/${jobId1}`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
    });
    assert.equal(crossJob.statusCode, 404);

    const archiveBlocked = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/archive`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { expectedVersion: 3 },
    });
    assert.equal(archiveBlocked.statusCode, 409);

    testsPassed += 2;
    console.log('  [PASS] 8-9. Job status DTO redaction, cross-WS deny, and active-job archive guard');
  }

  // 10-12. Cancellation: QUEUED, RETRY_WAIT, RUNNING->409, terminal->409, concurrent cancel, atomic event
  {
    // Cancel jobId1 (QUEUED)
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/v1/video-editing-jobs/${jobId1}/cancel`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(cancelRes.statusCode, 200);
    assert.equal(cancelRes.json().data.status, 'CANCELLED');

    // Terminal job cannot be cancelled again
    const cancelAgain = await app.inject({
      method: 'POST',
      url: `/v1/video-editing-jobs/${jobId1}/cancel`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(cancelAgain.statusCode, 409);

    const events = await jobRepo.listEventsByJobInWorkspace(jobId1, 'default');
    assert.ok(events.some((e) => e.eventType === 'JOB_CANCELLED' && e.newStatus === 'CANCELLED'));

    // Claim the concurrent job -> RUNNING -> cancel returns 409 -> fail retryable -> RETRY_WAIT -> concurrent cancel
    const claimed = await jobRepo.claimNextDueJob('test_worker', 60_000);
    assert.ok(claimed !== null);
    const cancelRunning = await app.inject({
      method: 'POST',
      url: `/v1/video-editing-jobs/${claimed!.id}/cancel`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(cancelRunning.statusCode, 409);

    await jobRepo.failOrRetryJob(claimed!.id, 'test_worker', claimed!.leaseEpoch, 'NET_ERR', true, 1_000);
    const [can1, can2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/video-editing-jobs/${claimed!.id}/cancel`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/video-editing-jobs/${claimed!.id}/cancel`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      }),
    ]);
    assert.equal([can1.statusCode, can2.statusCode].sort().join(','), '200,409');

    testsPassed += 3;
    console.log('  [PASS] 10-12. Cancellation for QUEUED/RETRY_WAIT, RUNNING 409, terminal 409 & concurrent safety');
  }

  // 13-17. Operator Retry: FAILED->QUEUED, non-FAILED->409, counter/epoch/idempotency invariants, audit rollback, concurrent retry, ARCHIVED reject
  {
    const rFail = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/render`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_retry_target_1',
      },
      payload: { profile: 'REEL_9_16', maxAttempts: 2 },
    });
    const retryTargetId = rFail.json().data.id;

    // Non-FAILED job retry rejected
    const retryQueued = await app.inject({
      method: 'POST',
      url: `/v1/video-editing-jobs/${retryTargetId}/retry`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
    });
    assert.equal(retryQueued.statusCode, 409);

    // Exhaust job to FAILED
    const c1 = await jobRepo.claimNextDueJob('w_r', 10_000);
    await jobRepo.failOrRetryJob(retryTargetId, 'w_r', c1!.leaseEpoch, 'FAIL_PERM', false);
    const failedJob = await jobRepo.getByIdInWorkspace(retryTargetId, 'default');
    assert.equal(failedJob?.status, 'FAILED');
    assert.equal(failedJob?.totalAttempts, 1);

    // Audit failure rolls back retry transition
    await assert.rejects(() =>
      jobRepo.retryFailedJob(retryTargetId, 'default', 'human_operator', {
        beforeEventInsertHook: () => {
          throw new Error('Simulated audit insert failure');
        },
      })
    );
    const afterRollback = await jobRepo.getByIdInWorkspace(retryTargetId, 'default');
    assert.equal(afterRollback?.status, 'FAILED');
    assert.equal(afterRollback?.retryGeneration, 0);

    // Concurrent operator retry -> 1 succeeds (200), 1 gets 409
    const [rt1, rt2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/video-editing-jobs/${retryTargetId}/retry`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/video-editing-jobs/${retryTargetId}/retry`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      }),
    ]);
    assert.equal([rt1.statusCode, rt2.statusCode].sort().join(','), '200,409');

    const retried = await jobRepo.getByIdInWorkspace(retryTargetId, 'default');
    assert.equal(retried?.status, 'QUEUED');
    assert.equal(retried?.attemptCount, 0);
    assert.equal(retried?.retryGeneration, 1);
    assert.equal(retried?.totalAttempts, 1);
    assert.equal(retried?.leaseEpoch, 2);
    assert.equal(retried?.leaseOwner, null);
    assert.equal(retried?.idempotencyKey, 'idem_retry_target_1');

    const evts = await jobRepo.listEventsByJobInWorkspace(retryTargetId, 'default');
    assert.ok(evts.some((e) => e.eventType === 'OPERATOR_RETRY' && e.actorSubject === 'human_operator'));

    // Cancel retried job -> archive project -> verify archived project rejects render & retry
    await jobRepo.cancelJob(retryTargetId, 'default', 'human_operator');
    const archRes = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/archive`,
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { expectedVersion: 3 },
    });
    assert.equal(archRes.statusCode, 200);

    const archivedRender = await app.inject({
      method: 'POST',
      url: `/v1/video-projects/${projectId}/render`,
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
        'idempotency-key': 'idem_after_arch_1',
      },
      payload: {},
    });
    assert.equal(archivedRender.statusCode, 409);

    testsPassed += 5;
    console.log('  [PASS] 13-17. Operator retry counters/epoch/audit rollback, concurrent retry, and archived reject');
  }

  // 18-20. Disabled worker invariant, Instagram safety & clean shutdown
  {
    const worker = new VideoEditingWorker({ jobRepo });
    assert.equal(worker.enabled, false);
    assert.equal(worker.getStatus().isRunning, false);

    assert.notEqual(process.env['INSTAGRAM_EXECUTION_ENABLED'], 'true');
    assert.notEqual(process.env['INSTAGRAM_EXECUTION_MODE'], 'LIVE');

    await app.close();
    dbInstance.close();
    void advanceMs;

    testsPassed += 3;
    console.log('  [PASS] 18-20. Disabled worker invariant, Instagram safety & clean shutdown verified');
  }

  console.log(`\nAI Video Editing V1 M3 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m3.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m3.js')
) {
  runVideoEditingV1M3Tests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('AI Video Editing V1 M3 Tests failed:', err);
      process.exit(1);
    });
}
