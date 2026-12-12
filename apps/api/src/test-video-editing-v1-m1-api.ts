import assert from 'node:assert/strict';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteWorkspaceMembershipRepository,
  SqliteVideoProjectRepository,
  DraftWorkspaceUnassignedError,
} from '@infloura/database';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import {
  ApiKeyAuthenticator,
  SqliteWorkspaceAuthorizationService,
  ForbiddenWorkspaceAccessError,
} from './security/index.js';

export async function runVideoEditingV1M1ApiTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 6;

  console.log('\nRunning AI Video Editing V1 Milestone 1 Workspace Auth & Draft Ownership API Tests...\n');

  const dbInstance = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(dbInstance);
  const membershipRepo = new SqliteWorkspaceMembershipRepository(dbInstance);
  const projectRepo = new SqliteVideoProjectRepository(dbInstance);

  const authService = new SqliteWorkspaceAuthorizationService(membershipRepo, { nodeEnv: 'production' });

  // 1. Production principals authorized via persistent SQLite memberships; missing/inactive/dev rejected
  {
    const opAccess = await authService.assertWorkspaceAccess(
      { subject: 'human_operator', authMethod: 'api_key_operator', scopes: ['content:write'] },
      'default',
      'OPERATOR'
    );
    assert.equal(opAccess.role, 'OPERATOR');

    const viewerAccess = await authService.assertWorkspaceAccess(
      { subject: 'readonly_viewer', authMethod: 'api_key_readonly', scopes: ['content:read'] },
      'default',
      'VIEWER'
    );
    assert.equal(viewerAccess.role, 'VIEWER');

    // Viewer cannot satisfy OPERATOR
    await assert.rejects(
      () =>
        authService.assertWorkspaceAccess(
          { subject: 'readonly_viewer', authMethod: 'api_key_readonly', scopes: ['content:write'] },
          'default',
          'OPERATOR'
        ),
      (e: unknown) => e instanceof ForbiddenWorkspaceAccessError
    );

    // Wildcard scope without membership row in target workspace fails closed
    await assert.rejects(
      () =>
        authService.assertWorkspaceAccess(
          { subject: 'admin_operator', authMethod: 'api_key_admin', scopes: ['*'] },
          'ws_unassigned',
          'ADMIN'
        ),
      (e: unknown) => e instanceof ForbiddenWorkspaceAccessError
    );

    // Dev identity rejected in production
    await assert.rejects(
      () =>
        authService.assertWorkspaceAccess(
          { subject: 'admin_operator', authMethod: 'dev_header', scopes: ['*'] },
          'default',
          'VIEWER'
        ),
      (e: unknown) => e instanceof ForbiddenWorkspaceAccessError
    );

    testsPassed++;
    console.log('  [PASS] 1. SqliteWorkspaceAuthorizationService enforces persisted roles and blocks dev/wildcard bypass');
  }

  // 2. Fail-closed when membership DB query fails
  {
    const brokenService = new SqliteWorkspaceAuthorizationService({
      getActiveMembershipsForSubject: async () => {
        throw new Error('DB unavailable');
      },
      getMembership: async () => {
        throw new Error('DB unavailable');
      },
      upsertMembership: async () => {
        throw new Error('DB unavailable');
      },
    });
    await assert.rejects(
      () =>
        brokenService.assertWorkspaceAccess(
          { subject: 'admin_operator', authMethod: 'api_key_admin', scopes: ['*'] },
          'default',
          'VIEWER'
        ),
      (e: unknown) => e instanceof ForbiddenWorkspaceAccessError
    );
    testsPassed++;
    console.log('  [PASS] 2. Authorization service fails closed on database error');
  }

  const adminKey = 'test_admin_key_v1_m1_12345';
  const operatorKey = 'test_operator_key_v1_m1_12345';
  const readOnlyKey = 'test_readonly_key_v1_m1_12345';

  const app = await buildServer({
    config: loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
    }),
    dbInstance,
    autoInitSchema: false,
    authenticator: new ApiKeyAuthenticator({ adminKey: operatorKey, readOnlyKey }),
    workspaceAuthService: authService,
  });

  const baseDraftBody = {
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    status: 'DRAFT',
    hook: { hookText: 'API Hook' },
    body: 'API Body copy',
    hashtags: ['#infloura'],
    visualSuggestions: ['Scene 1'],
    payloadHash: 'hash_api_v1',
  };

  // 3. Workspace-scoped POST /v1/content-drafts persists verified workspaceId
  {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/content-drafts',
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'default',
      },
      payload: baseDraftBody,
    });
    assert.equal(res.statusCode, 201);
    const json = res.json();
    assert.equal(json.success, true);
    assert.equal(json.data.workspaceId, 'default');

    // Can be linked to a video project in 'default'
    const proj = await projectRepo.createProject({
      workspaceId: 'default',
      contentDraftId: json.data.id,
      title: 'Workspace Draft Project',
      createdBy: 'human_operator',
    });
    assert.equal(proj.contentDraftId, json.data.id);

    testsPassed++;
    console.log('  [PASS] 3. POST /v1/content-drafts with verified x-workspace-id persists workspaceId');
  }

  // 4. Untrusted body workspaceId cannot override verified context or assign workspace without membership
  {
    const resNoHeader = await app.inject({
      method: 'POST',
      url: '/v1/content-drafts',
      headers: {
        authorization: `Bearer ${operatorKey}`,
      },
      payload: {
        ...baseDraftBody,
        workspaceId: 'ws_hijack',
      },
    });
    assert.equal(resNoHeader.statusCode, 201);
    const jsonNoHeader = resNoHeader.json();
    assert.equal(jsonNoHeader.data.workspaceId, null, 'Body workspaceId must never grant workspace ownership');

    // Legacy NULL draft cannot be linked to a workspace project
    await assert.rejects(
      () =>
        projectRepo.createProject({
          workspaceId: 'default',
          contentDraftId: jsonNoHeader.data.id,
          title: 'Cannot Link Null',
          createdBy: 'human_operator',
        }),
      (e: unknown) => e instanceof DraftWorkspaceUnassignedError
    );

    testsPassed++;
    console.log('  [PASS] 4. Untrusted body workspaceId ignored and legacy NULL drafts stay isolated');
  }

  // 5. Unauthorized workspace header returns 403
  {
    const resForbidden = await app.inject({
      method: 'POST',
      url: '/v1/content-drafts',
      headers: {
        authorization: `Bearer ${operatorKey}`,
        'x-workspace-id': 'ws_forbidden',
      },
      payload: baseDraftBody,
    });
    assert.equal(resForbidden.statusCode, 403);

    testsPassed++;
    console.log('  [PASS] 5. Unauthorized x-workspace-id on POST /v1/content-drafts rejected with 403');
  }

  // 6. Clean shutdown
  {
    await app.close();
    dbInstance.close();
    testsPassed++;
    console.log('  [PASS] 6. Server and database closed cleanly');
  }

  console.log(`\nAI Video Editing V1 M1 API Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  process.argv[1]?.endsWith('test-video-editing-v1-m1-api.ts') ||
  process.argv[1]?.endsWith('test-video-editing-v1-m1-api.js')
) {
  runVideoEditingV1M1ApiTests()
    .then((res) => process.exit(res.success ? 0 : 1))
    .catch((err) => {
      console.error('AI Video Editing V1 M1 API Tests failed:', err);
      process.exit(1);
    });
}
