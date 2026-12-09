import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  isCanonicalUtcTimestamp,
  UtcIsoTimestampSchema,
} from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteContentDraftRepository,
  SqliteWorkspaceMembershipRepository,
  SqliteVideoProjectRepository,
  SqliteVideoEditingJobRepository,
  DraftNotFoundError,
  DraftWorkspaceUnassignedError,
  CrossWorkspaceDraftLinkError,
  VideoProjectStateConflictError,
  VideoProjectVersionConflictError,
  VideoJobIdempotencyConflictError,
  InvalidCanonicalTimestampError,
} from './index.js';

export async function runVideoEditingV1M1DbTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 12;

  console.log('\nRunning AI Video Editing V1 Milestone 1 DB & Migration 61 Tests...\n');

  // 1. Migration 61 & backward compatibility with legacy NULL-owned drafts
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);
  {
    const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.ok(ver.user_version >= 61);
    const fk = db.sqlite.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    assert.equal(fk.foreign_keys, 1);

    const draftRepo = new SqliteContentDraftRepository(db.db);
    const legacyDraft = await draftRepo.create({
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Legacy Hook' },
      body: 'Legacy Body',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_legacy',
    });
    assert.equal(legacyDraft.workspaceId, null);

    // Re-running initializeSchema is idempotent and preserves legacy NULL draft
    initializeSchema(db);
    const fetched = await draftRepo.getById(legacyDraft.id);
    assert.equal(fetched?.workspaceId, null);
    testsPassed++;
    console.log('  [PASS] 1. Migration 61 sets user_version>=61 and preserves legacy NULL drafts');
  }

  // 2. Bootstrap memberships & preservation of revoked/modified roles
  {
    const membershipRepo = new SqliteWorkspaceMembershipRepository(db);
    const admin = await membershipRepo.getMembership('default', 'admin_operator');
    const op = await membershipRepo.getMembership('default', 'human_operator');
    const viewer = await membershipRepo.getMembership('default', 'readonly_viewer');
    assert.equal(admin?.role, 'ADMIN');
    assert.equal(admin?.isActive, true);
    assert.equal(op?.role, 'OPERATOR');
    assert.equal(viewer?.role, 'VIEWER');

    // Revoke human_operator and downgrade readonly_viewer -> re-running initializeSchema MUST NOT restore
    await membershipRepo.upsertMembership({
      workspaceId: 'default',
      principalSubject: 'human_operator',
      role: 'OPERATOR',
      isActive: false,
    });
    await membershipRepo.upsertMembership({
      workspaceId: 'default',
      principalSubject: 'admin_operator',
      role: 'OPERATOR',
      isActive: true,
    });
    initializeSchema(db);

    const opAfter = await membershipRepo.getMembership('default', 'human_operator');
    const adminAfter = await membershipRepo.getMembership('default', 'admin_operator');
    assert.equal(opAfter?.isActive, false, 'INSERT OR IGNORE must not reactivate revoked membership');
    assert.equal(adminAfter?.role, 'OPERATOR', 'INSERT OR IGNORE must not overwrite changed role');

    // Restore for subsequent tests
    await membershipRepo.upsertMembership({
      workspaceId: 'default',
      principalSubject: 'human_operator',
      role: 'OPERATOR',
      isActive: true,
    });
    await membershipRepo.upsertMembership({
      workspaceId: 'default',
      principalSubject: 'admin_operator',
      role: 'ADMIN',
      isActive: true,
    });

    testsPassed++;
    console.log('  [PASS] 2. Bootstrap seeds fixed default principals without reactivating revoked/changed roles');
  }

  const draftRepo = new SqliteContentDraftRepository(db.db);
  const projectRepo = new SqliteVideoProjectRepository(db);
  const jobRepo = new SqliteVideoEditingJobRepository(db);

  const ws1Draft = await draftRepo.create({
    workspaceId: 'ws_alpha',
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    status: 'DRAFT',
    hook: { hookText: 'Alpha Hook' },
    body: 'Alpha Body',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_alpha',
  });
  const ws2Draft = await draftRepo.create({
    workspaceId: 'ws_beta',
    platform: 'YOUTUBE_SHORTS',
    format: 'SHORT_VIDEO_SCRIPT',
    status: 'DRAFT',
    hook: { hookText: 'Beta Hook' },
    body: 'Beta Body',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_beta',
  });
  const nullDraft = await draftRepo.create({
    platform: 'LINKEDIN',
    format: 'POST',
    status: 'DRAFT',
    hook: { hookText: 'Null Hook' },
    body: 'Null Body',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_null',
  });

  // 3. Project/draft workspace matching in repository
  {
    const p1 = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      contentDraftId: ws1Draft.id,
      title: 'Alpha Reel',
      createdBy: 'human_operator',
    });
    assert.equal(p1.workspaceId, 'ws_alpha');
    assert.equal(p1.contentDraftId, ws1Draft.id);

    const pNull = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      contentDraftId: null,
      title: 'Standalone Project',
      createdBy: 'human_operator',
    });
    assert.equal(pNull.contentDraftId, null);

    await assert.rejects(
      () =>
        projectRepo.createProject({
          workspaceId: 'ws_alpha',
          contentDraftId: ws2Draft.id,
          title: 'Cross WS',
          createdBy: 'human_operator',
        }),
      (e: unknown) => e instanceof CrossWorkspaceDraftLinkError
    );

    await assert.rejects(
      () =>
        projectRepo.createProject({
          workspaceId: 'ws_alpha',
          contentDraftId: nullDraft.id,
          title: 'Null Draft Link',
          createdBy: 'human_operator',
        }),
      (e: unknown) => e instanceof DraftWorkspaceUnassignedError
    );

    await assert.rejects(
      () =>
        projectRepo.createProject({
          workspaceId: 'ws_alpha',
          contentDraftId: 'drf_missing',
          title: 'Missing Draft',
          createdBy: 'human_operator',
        }),
      (e: unknown) => e instanceof DraftNotFoundError
    );

    testsPassed++;
    console.log('  [PASS] 3. Repository enforces same-workspace draft linking and rejects NULL/cross-WS/missing');
  }

  // 4. Direct-SQL ownership & immutability triggers (Finding 1)
  {
    const now = new Date().toISOString();

    // Direct SQL INSERT with cross-workspace draft must fail
    assert.throws(
      () =>
        db.sqlite
          .prepare(
            `INSERT INTO video_projects (id, workspace_id, content_draft_id, title, status, version, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'DRAFT', 1, 'attacker', ?, ?)`
          )
          .run(`vproj_${crypto.randomUUID()}`, 'ws_alpha', ws2Draft.id, 'Bad Insert', now, now),
      /INVALID_DRAFT_WORKSPACE_OWNERSHIP/
    );

    // Direct SQL INSERT with NULL-workspace draft must fail
    assert.throws(
      () =>
        db.sqlite
          .prepare(
            `INSERT INTO video_projects (id, workspace_id, content_draft_id, title, status, version, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'DRAFT', 1, 'attacker', ?, ?)`
          )
          .run(`vproj_${crypto.randomUUID()}`, 'ws_alpha', nullDraft.id, 'Null Draft Insert', now, now),
      /INVALID_DRAFT_WORKSPACE_OWNERSHIP/
    );

    const linkedProj = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      contentDraftId: ws1Draft.id,
      title: 'Trigger Guarded',
      createdBy: 'human_operator',
    });

    // Direct SQL UPDATE of project.content_draft_id to another workspace's draft must fail
    assert.throws(
      () =>
        db.sqlite
          .prepare('UPDATE video_projects SET content_draft_id = ? WHERE id = ?')
          .run(ws2Draft.id, linkedProj.id),
      /INVALID_DRAFT_WORKSPACE_OWNERSHIP/
    );

    // Direct SQL UPDATE of project.workspace_id must fail (immutable)
    assert.throws(
      () =>
        db.sqlite
          .prepare('UPDATE video_projects SET workspace_id = ? WHERE id = ?')
          .run('ws_beta', linkedProj.id),
      /VIDEO_PROJECT_WORKSPACE_ID_IS_IMMUTABLE/
    );

    // Direct SQL UPDATE of linked content_drafts.workspace_id must fail
    assert.throws(
      () =>
        db.sqlite
          .prepare('UPDATE content_drafts SET workspace_id = ? WHERE id = ?')
          .run('ws_beta', ws1Draft.id),
      /CANNOT_CHANGE_DRAFT_WORKSPACE_WHILE_LINKED_TO_VIDEO_PROJECT/
    );
    assert.throws(
      () =>
        db.sqlite
          .prepare('UPDATE content_drafts SET workspace_id = NULL WHERE id = ?')
          .run(ws1Draft.id),
      /CANNOT_CHANGE_DRAFT_WORKSPACE_WHILE_LINKED_TO_VIDEO_PROJECT/
    );

    testsPassed++;
    console.log('  [PASS] 4. Direct-SQL triggers block cross-WS/NULL links, project workspace mutation, and draft reassignment');
  }

  // 5. ON DELETE SET NULL remains valid when linked draft is deleted
  {
    const tempDraft = await draftRepo.create({
      workspaceId: 'ws_alpha',
      platform: 'INSTAGRAM',
      format: 'SHORT_VIDEO_SCRIPT',
      status: 'DRAFT',
      hook: { hookText: 'Temp Hook' },
      body: 'Temp Body',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_temp',
    });
    const proj = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      contentDraftId: tempDraft.id,
      title: 'Delete Draft Test',
      createdBy: 'human_operator',
    });
    const deleted = await draftRepo.delete(tempDraft.id);
    assert.equal(deleted, true);

    const reloaded = await projectRepo.getByIdInWorkspace(proj.id, 'ws_alpha');
    assert.equal(reloaded?.contentDraftId, null);

    testsPassed++;
    console.log('  [PASS] 5. Deleting linked content draft cleanly applies ON DELETE SET NULL');
  }

  // 6. Composite FK & CHECK constraints
  {
    const now = new Date().toISOString();
    const proj = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      title: 'Constraint Project',
      createdBy: 'human_operator',
    });

    // Composite FK rejects mismatched workspace_id on video_editing_jobs
    assert.throws(
      () =>
        db.sqlite
          .prepare(
            `INSERT INTO video_editing_jobs (
              id, video_project_id, workspace_id, status, idempotency_key, request_hash,
              attempt_count, max_attempts, total_attempts, retry_generation, lease_epoch, version,
              available_at, created_at, updated_at
            ) VALUES (?, ?, 'ws_beta', 'QUEUED', 'idem_12345678', 'reqhash', 0, 5, 0, 0, 0, 1, ?, ?, ?)`
          )
          .run(`vjob_${crypto.randomUUID()}`, proj.id, now, now, now),
      /FOREIGN KEY constraint failed/
    );

    // CHECK constraints reject invalid counters & is_active
    const badJobSql = `INSERT INTO video_editing_jobs (
      id, video_project_id, workspace_id, status, idempotency_key, request_hash,
      attempt_count, max_attempts, total_attempts, retry_generation, lease_epoch, version,
      available_at, created_at, updated_at
    ) VALUES (?, ?, 'ws_alpha', 'QUEUED', ?, 'reqhash', ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    // attempt_count < 0
    assert.throws(() => db.sqlite.prepare(badJobSql).run(`j_${crypto.randomUUID()}`, proj.id, 'k1_12345678', -1, 5, 0, 0, 0, 1, now, now, now), /CHECK constraint/);
    // max_attempts <= 0
    assert.throws(() => db.sqlite.prepare(badJobSql).run(`j_${crypto.randomUUID()}`, proj.id, 'k2_12345678', 0, 0, 0, 0, 0, 1, now, now, now), /CHECK constraint/);
    // attempt_count > max_attempts
    assert.throws(() => db.sqlite.prepare(badJobSql).run(`j_${crypto.randomUUID()}`, proj.id, 'k3_12345678', 4, 3, 4, 0, 0, 1, now, now, now), /CHECK constraint/);
    // total_attempts < attempt_count
    assert.throws(() => db.sqlite.prepare(badJobSql).run(`j_${crypto.randomUUID()}`, proj.id, 'k4_12345678', 2, 5, 1, 0, 0, 1, now, now, now), /CHECK constraint/);
    // retry_generation < 0
    assert.throws(() => db.sqlite.prepare(badJobSql).run(`j_${crypto.randomUUID()}`, proj.id, 'k5_12345678', 0, 5, 0, -1, 0, 1, now, now, now), /CHECK constraint/);
    // lease_epoch < 0
    assert.throws(() => db.sqlite.prepare(badJobSql).run(`j_${crypto.randomUUID()}`, proj.id, 'k6_12345678', 0, 5, 0, 0, -1, 1, now, now, now), /CHECK constraint/);
    // is_active IN (0, 1)
    assert.throws(
      () =>
        db.sqlite
          .prepare(
            `INSERT INTO workspace_memberships (workspace_id, principal_subject, role, is_active, created_at, updated_at)
             VALUES ('ws_alpha', 'user1', 'OPERATOR', 2, ?, ?)`
          )
          .run(now, now),
      /CHECK constraint/
    );

    testsPassed++;
    console.log('  [PASS] 6. Composite FK and CHECK constraints enforce counter, epoch, and membership invariants');
  }

  // 7. Timestamp validation (Finding 2: numeric GLOB + canonical calendar validation)
  {
    assert.equal(isCanonicalUtcTimestamp('2026-11-25T21:50:00.123Z'), true);
    assert.equal(UtcIsoTimestampSchema.safeParse('2026-11-25T21:50:00.123Z').success, true);

    // Invalid calendar/time values rejected by UtcIsoTimestampSchema
    for (const badTs of [
      '2026-02-30T00:00:00.000Z',
      '2026-13-01T00:00:00.000Z',
      '2026-11-25T25:00:00.000Z',
      '2026-11-25T21:50:00.12Z',
      '2026-11-25T21:50:00.123+05:30',
      '2026-11-25T21:50:00.abcZ',
    ]) {
      assert.equal(isCanonicalUtcTimestamp(badTs), false, `Expected invalid timestamp: ${badTs}`);
    }

    // Direct SQL GLOB rejects alphabetic chars, bad fractional seconds, and non-Z suffixes
    const now = new Date().toISOString();
    for (const badDbTs of [
      '2026-11-25T21:50:00.abcZ',
      '2026-11-25T21:50:00.1Z',
      '2026-11-25T21:50:00.123+00:00',
      'not-a-timestamp-at-all!!',
    ]) {
      assert.throws(
        () =>
          db.sqlite
            .prepare(
              `INSERT INTO video_projects (id, workspace_id, title, status, version, created_by, created_at, updated_at)
               VALUES (?, 'ws_alpha', 'Bad TS', 'DRAFT', 1, 'u1', ?, ?)`
            )
            .run(`vproj_${crypto.randomUUID()}`, badDbTs, now),
        /CHECK constraint/
      );
    }

    // Repository rejects invalid clock output
    const badClockProjectRepo = new SqliteVideoProjectRepository(db, {
      clock: () => '2026-02-30T00:00:00.000Z',
    });
    await assert.rejects(
      () =>
        badClockProjectRepo.createProject({
          workspaceId: 'ws_alpha',
          title: 'Bad Clock',
          createdBy: 'human_operator',
        }),
      (e: unknown) => e instanceof InvalidCanonicalTimestampError
    );

    testsPassed++;
    console.log('  [PASS] 7. Numeric GLOB CHECK and canonical UTC calendar validation reject malformed timestamps');
  }

  // 8. Project lifecycle, optimistic version concurrency, and job enqueue idempotency
  {
    const proj = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      title: 'Lifecycle Project',
      createdBy: 'human_operator',
    });

    // Cannot enqueue job while DRAFT
    await assert.rejects(
      () =>
        jobRepo.enqueueJob({
          videoProjectId: proj.id,
          workspaceId: 'ws_alpha',
          idempotencyKey: 'idem_key_0001',
          requestHash: 'hash_a',
        }),
      (e: unknown) => e instanceof VideoProjectStateConflictError
    );

    // Version mismatch fails
    await assert.rejects(
      () => projectRepo.transitionToReady(proj.id, 'ws_alpha', 99),
      (e: unknown) => e instanceof VideoProjectVersionConflictError
    );

    const readyProj = await projectRepo.transitionToReady(proj.id, 'ws_alpha', proj.version);
    assert.equal(readyProj.status, 'READY');
    assert.equal(readyProj.version, 2);

    const firstEnqueue = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'ws_alpha',
      idempotencyKey: 'idem_key_0001',
      requestHash: 'hash_a',
    });
    assert.equal(firstEnqueue.idempotentReplay, false);
    assert.equal(firstEnqueue.job.status, 'QUEUED');

    // Replay with identical payload
    const replay = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'ws_alpha',
      idempotencyKey: 'idem_key_0001',
      requestHash: 'hash_a',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.job.id, firstEnqueue.job.id);

    // Conflict with different payload
    await assert.rejects(
      () =>
        jobRepo.enqueueJob({
          videoProjectId: proj.id,
          workspaceId: 'ws_alpha',
          idempotencyKey: 'idem_key_0001',
          requestHash: 'hash_different',
        }),
      (e: unknown) => e instanceof VideoJobIdempotencyConflictError
    );

    // Cannot archive while QUEUED job exists
    await assert.rejects(
      () => projectRepo.archiveProject(proj.id, 'ws_alpha', readyProj.version),
      (e: unknown) => e instanceof VideoProjectStateConflictError
    );

    testsPassed++;
    console.log('  [PASS] 8. Project DRAFT->READY, version concurrency, idempotency, and active-job archive guard verified');
  }

  // 9. Workspace-scoped lookups & job events persistence
  {
    const proj = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      title: 'Event Project',
      createdBy: 'human_operator',
    });
    const ready = await projectRepo.transitionToReady(proj.id, 'ws_alpha', proj.version);
    const { job } = await jobRepo.enqueueJob({
      videoProjectId: proj.id,
      workspaceId: 'ws_alpha',
      idempotencyKey: 'idem_evt_0001',
      requestHash: 'hash_evt',
    });

    assert.equal(await projectRepo.getByIdInWorkspace(proj.id, 'ws_beta'), null);
    assert.equal(await jobRepo.getByIdInWorkspace(job.id, 'ws_beta'), null);

    const evt = await jobRepo.recordEvent({
      jobId: job.id,
      workspaceId: 'ws_alpha',
      eventType: 'JOB_ENQUEUED',
      actorSubject: 'human_operator',
      retryGeneration: 0,
      previousStatus: 'QUEUED',
      newStatus: 'QUEUED',
    });
    assert.equal(evt.jobId, job.id);
    const events = await jobRepo.listEventsByJobInWorkspace(job.id, 'ws_alpha');
    assert.equal(events.length, 1);
    assert.equal((await jobRepo.listEventsByJobInWorkspace(job.id, 'ws_beta')).length, 0);

    // Archive standalone project with zero jobs
    const noJobProj = await projectRepo.createProject({
      workspaceId: 'ws_alpha',
      title: 'Archivable',
      createdBy: 'human_operator',
    });
    const archived = await projectRepo.archiveProject(noJobProj.id, 'ws_alpha', noJobProj.version);
    assert.equal(archived.status, 'ARCHIVED');

    // Archived project cannot be updated or transitioned
    await assert.rejects(
      () => projectRepo.updateProject({ id: archived.id, workspaceId: 'ws_alpha', expectedVersion: archived.version, title: 'Nope' }),
      (e: unknown) => e instanceof VideoProjectStateConflictError
    );
    void ready;

    testsPassed++;
    console.log('  [PASS] 9. Workspace-scoped lookups, job events, and archived project immutability verified');
  }

  // 10. Migration failure rollback safety (atomic .immediate() transaction)
  {
    const badDb = createDatabaseClient({ dbPath: ':memory:', wal: false });
    initializeSchema(badDb);
    assert.throws(() => {
      const tx = badDb.sqlite.transaction(() => {
        badDb.sqlite.exec(`INSERT INTO video_projects (id, workspace_id, title, status, version, created_by, created_at, updated_at) VALUES ('vp_rb', 'default', 'Rollback', 'DRAFT', 1, 'u1', '${new Date().toISOString()}', '${new Date().toISOString()}')`);
        badDb.sqlite.exec('INVALID SQL SYNTAX THAT FAILS;');
      });
      tx.immediate();
    });
    const check = badDb.sqlite.prepare('SELECT * FROM video_projects WHERE id = ?').get('vp_rb');
    assert.equal(check, undefined);
    badDb.close();

    testsPassed++;
    console.log('  [PASS] 10. Failed .immediate() transaction rolls back cleanly');
  }

  // 11. PRAGMA foreign_key_check passes cleanly
  {
    const fkErrors = db.sqlite.prepare('PRAGMA foreign_key_check').all();
    assert.equal(fkErrors.length, 0);
    testsPassed++;
    console.log('  [PASS] 11. PRAGMA foreign_key_check passes with zero violations');
  }

  // 12. Clean close
  {
    db.close();
    testsPassed++;
    console.log('  [PASS] 12. Database connection closes cleanly');
  }

  console.log(`\nAI Video Editing V1 M1 DB Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m1.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m1.js')
) {
  runVideoEditingV1M1DbTests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('AI Video Editing V1 M1 DB Tests failed:', err);
      process.exit(1);
    });
}
