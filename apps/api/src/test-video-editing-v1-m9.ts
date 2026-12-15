import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoEditingJobRepository,
  SqliteWorkspaceMembershipRepository,
} from '@infloura/database';
import {
  AiScenePlanningEngine,
  AiVideoProviderRegistry,
  FfmpegBinaryResolver,
  FfmpegFrameExtractor,
  FrameExtractionUnavailableError,
  MockScenePlannerProvider,
  VideoProjectRenderService,
  VideoRenderError,
  type IFfmpegBinaryResolver,
  type ResolvedFfmpegBinaries,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import { createMediaRuntimeServices } from './media-runtime.js';
import {
  ApiKeyAuthenticator,
  CompositeAuthenticator,
  SqliteWorkspaceAuthorizationService,
  type IAuthenticator,
} from './security/index.js';

function buildValidPng1080x1920(): Buffer {
  // Minimal valid PNG signature + IHDR chunk (width=1080, height=1920, bitDepth=8, colorType=2) + trailing padding
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1080, 0);
  ihdrData.writeUInt32BE(1920, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

function buildSampleMp4Bytes(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes123456', 'binary'),
  ]);
}

function createStubBinaryResolver(): IFfmpegBinaryResolver {
  return {
    async resolveBinaries(): Promise<ResolvedFfmpegBinaries> {
      return {
        ffmpegPath: 'C:\\mock\\ffmpeg.exe',
        ffprobePath: 'C:\\mock\\ffprobe.exe',
        source: 'EXPLICIT',
      };
    },
    async checkAvailability() {
      return {
        isAvailable: true,
        binaries: {
          ffmpegPath: 'C:\\mock\\ffmpeg.exe',
          ffprobePath: 'C:\\mock\\ffprobe.exe',
          source: 'EXPLICIT',
        },
      };
    },
  };
}

export async function runVideoEditingV1M9Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 6;

  console.log('\nRunning AI Video Editing V1 Milestone 9 Production Validation & Studio E2E Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m9-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);
  const adminKey = 'm9_admin_key_secret_987654';
  const operatorKey = 'm9_operator_key_secret_987654';
  const readOnlyKey = 'm9_readonly_key_secret_987654';

  const membershipRepo = new SqliteWorkspaceMembershipRepository(db);
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'human_operator',
    role: 'OPERATOR',
    isActive: true,
  });
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'admin_operator',
    role: 'OPERATOR',
    isActive: true,
  });

  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    INFLOURA_MANAGED_MEDIA_DIR: tmpRoot,
  });
  const mediaRuntime = await createMediaRuntimeServices({ config, dbInstance: db });
  const jobRepo = new SqliteVideoEditingJobRepository(db);

  const secretKey = 'sk-m9-redaction-probe-secret';
  const aiRegistry = new AiVideoProviderRegistry({
    fetchFn: async () => {
      throw new Error(`Probe failed with secret ${secretKey}`);
    },
  });

  const app = await buildServer({
    config,
    dbInstance: db,
    autoInitSchema: false,
    mediaRuntime,
    videoProjectOptions: {
      aiProviderRegistry: aiRegistry,
      binaryResolver: new FfmpegBinaryResolver({
        env: {},
        fileExistsFn: async () => false,
        pathLookupFn: async () => null,
      }),
    },
    authenticator: new CompositeAuthenticator([
      new ApiKeyAuthenticator({ adminKey, readOnlyKey }),
      {
        name: 'test_operator_stub',
        async authenticate(req) {
          const auth = req.headers.authorization;
          const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : (req.headers['x-api-key'] as string | undefined)?.trim();
          if (token !== operatorKey) return null;
          return {
            subject: 'human_operator',
            authMethod: 'api_key_operator',
            scopes: ['content:read', 'content:write', 'cycles:read', 'cycles:write', 'approvals:read', 'approvals:write'],
            metadata: { role: 'OPERATOR' },
          };
        },
      } satisfies IAuthenticator,
    ]),
    workspaceAuthService: new SqliteWorkspaceAuthorizationService(membershipRepo, { nodeEnv: 'production' }),
  });
  await app.ready();

  try {
    // 1. Auth, RBAC, Cross-Workspace Isolation & Real Empty Capabilities Check
    {
      const unauth = await app.inject({ method: 'GET', url: '/v1/video-projects' });
      assert.equal(unauth.statusCode, 401);

      const viewerBlocked = await app.inject({
        method: 'POST',
        url: '/v1/video-projects',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
        payload: { title: 'Blocked' },
      });
      assert.equal(viewerBlocked.statusCode, 403);

      const unmembered = await app.inject({
        method: 'GET',
        url: '/v1/video-projects',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(unmembered.statusCode, 403);

      const capRes = await app.inject({
        method: 'GET',
        url: '/v1/video-projects/media-capabilities',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(capRes.statusCode, 200);
      assert.equal(capRes.json().data.ffmpegAvailable, false);
      assert.equal(capRes.json().data.ffprobeAvailable, false);
      testsPassed++;
    }

    // 2. Project Creation, Real Binary HTTP Streaming Upload, Validation & Asset Linking
    let projectId = '';
    let imageAssetId = '';
    {
      const createRes = await app.inject({
        method: 'POST',
        url: '/v1/video-projects',
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { title: 'M9 E2E Studio Validation Project', description: 'Production audit E2E' },
      });
      assert.equal(createRes.statusCode, 201);
      projectId = createRes.json().data.id as string;

      const listProjectsRes = await app.inject({
        method: 'GET',
        url: '/v1/video-projects',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(listProjectsRes.statusCode, 200);
      assert.ok((listProjectsRes.json().data as any[]).some((p) => p.id === projectId));

      // Real HTTP raw binary PNG upload -> validates synchronously in-process without mocks
      const pngBytes = buildValidPng1080x1920();
      const initRes = await app.inject({
        method: 'POST',
        url: '/v1/media-assets/uploads',
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m9_png_upload_1',
        },
        payload: {
          mediaKind: 'IMAGE',
          originalFilename: 'm9-slide.png',
          declaredMimeType: 'image/png',
          expectedSizeBytes: pngBytes.length,
        },
      });
      assert.equal(initRes.statusCode, 201);
      imageAssetId = initRes.json().data.asset.id as string;

      const putRes = await app.inject({
        method: 'PUT',
        url: `/v1/media-assets/uploads/${imageAssetId}/content`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'content-type': 'application/octet-stream',
        },
        payload: pngBytes,
      });
      assert.equal(putRes.statusCode, 200);
      assert.equal(putRes.json().data.status, 'VALIDATED');
      assert.equal(putRes.json().data.storageState, 'COMMITTED');

      const libRes = await app.inject({
        method: 'GET',
        url: '/v1/media-assets?status=VALIDATED',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(libRes.statusCode, 200);
      assert.equal(libRes.json().data.assets.length, 1);
      assert.ok(libRes.json().data.quota.usedBytes >= pngBytes.length);

      const linkRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/assets`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { assetId: imageAssetId, role: 'SOURCE', sortOrder: 0 },
      });
      assert.equal(linkRes.statusCode, 201);
      testsPassed++;
    }

    // 3. AI Scene Planning (MOCKED provider), Candidate Review/Approval, & Separate Render Authorization Gate
    let scenePlanId = '';
    {
      const planJobRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/generate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m9_plan_gen_1',
        },
        payload: {
          profile: 'REEL_9_16',
          targetDurationMs: 6000,
          brief: 'Show high-contrast editorial visual slide with clear hook caption.',
        },
      });
      assert.equal(planJobRes.statusCode, 202);

      const claimedPlan = await mediaRuntime.aiPlanningJobRepo.claimNextDueJob('m9_plan_worker', 30_000);
      assert.ok(claimedPlan);
      const engine = new AiScenePlanningEngine({
        projectRepo: mediaRuntime.projectRepo,
        assetRepo: mediaRuntime.assetRepo,
        scenePlanRepo: mediaRuntime.scenePlanRepo,
        provider: new MockScenePlannerProvider(), // Explicitly MOCKED provider
        store: mediaRuntime.store,
      });
      const executedPlan = await engine.executePlanningJob(claimedPlan);
      assert.ok(executedPlan.planRecord.id);
      scenePlanId = executedPlan.planRecord.id;
      await mediaRuntime.aiPlanningJobRepo.completeJob(claimedPlan.id, 'm9_plan_worker', claimedPlan.leaseEpoch);

      // Human acceptance validates candidate EDL cleanly without auto-approving or auto-rendering
      const acceptRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${scenePlanId}/accept`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(acceptRes.statusCode, 200);

      // Explicit human approval commits EDL rev 1 (zero render jobs created)
      const approveRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${scenePlanId}/approve-edl`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m9_approve_edl_1',
        },
        payload: {},
      });
      assert.equal(approveRes.statusCode, 200);

      // Verify explicit EDL revision via PUT -> revision 2
      const currentEdl = await mediaRuntime.edlRepo.getCurrentRevision(projectId, 'default');
      assert.ok(currentEdl && currentEdl.revision === 1);
      const rev2Res = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/edl`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {
          expectedRevision: 1,
          edl: {
            ...currentEdl.edlJson,
            edlRevision: 2,
          },
        },
      });
      assert.equal(rev2Res.statusCode, 200);
      assert.equal(rev2Res.json().data.revision, 2);

      // Approval must NOT enqueue render jobs automatically
      const jobsBefore = await jobRepo.listByProjectInWorkspace(projectId, 'default');
      assert.equal(jobsBefore.length, 0);
      testsPassed++;
    }

    // 4. Separate Explicit Render Authorization, Binary-Unavailable Failure Cleanup & MOCKED Render Execution
    let renderOutputId = '';
    {
      const projNow = await mediaRuntime.projectRepo.getByIdInWorkspace(projectId, 'default');
      assert.ok(projNow);
      const readyRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ready`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedVersion: projNow.version },
      });
      assert.equal(readyRes.statusCode, 200);

      // Explicit render authorization #1: fail cleanly when FFmpeg binaries are absent without leaving staging objects
      const enqFail = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m9_render_fail',
        },
        payload: {},
      });
      assert.equal(enqFail.statusCode, 202);
      const failJob = await jobRepo.claimNextDueJob('m9_worker_missing_bin', 30_000);
      assert.ok(failJob);

      const failSvc = new VideoProjectRenderService({
        edlRepo: mediaRuntime.edlRepo,
        outputRepo: mediaRuntime.outputRepo,
        assetRepo: mediaRuntime.assetRepo,
        store: mediaRuntime.store,
        binaryResolver: new FfmpegBinaryResolver({
          env: {},
          fileExistsFn: async () => false,
          pathLookupFn: async () => null,
        }),
        statfsFn: async () => ({ bavail: 10_000_000, bsize: 4096 }),
      });
      await assert.rejects(
        () => failSvc.renderJob(failJob),
        (err: unknown) => err instanceof VideoRenderError && err.code === 'BINARY_NOT_FOUND'
      );
      await jobRepo.failOrRetryJob(
        failJob.id,
        'm9_worker_missing_bin',
        failJob.leaseEpoch,
        'BINARY_NOT_FOUND',
        false
      );

      // Also verify FrameExtractor fails cleanly with FFMPEG_UNAVAILABLE
      const frameExtractor = new FfmpegFrameExtractor({
        binaryResolver: new FfmpegBinaryResolver({
          env: {},
          fileExistsFn: async () => false,
          pathLookupFn: async () => null,
        }),
      });
      const imgAsset = await mediaRuntime.assetRepo.getByIdInWorkspace(imageAssetId, 'default');
      assert.ok(imgAsset);
      await assert.rejects(
        () =>
          frameExtractor.sampleFrames({
            asset: imgAsset,
            maxFrames: 2,
            maxImageBytes: 250_000,
            store: mediaRuntime.store,
          }),
        (err: unknown) => err instanceof FrameExtractionUnavailableError && err.code === 'FFMPEG_UNAVAILABLE'
      );

      // Explicit render authorization #2: MOCKED spawnFn/probeFn pipeline completes render output
      const enqOk = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m9_render_ok',
        },
        payload: {},
      });
      assert.equal(enqOk.statusCode, 202);
      const okJob = await jobRepo.claimNextDueJob('m9_worker_mock', 30_000);
      assert.ok(okJob);
      const mp4Bytes = buildSampleMp4Bytes();

      const mockRenderSvc = new VideoProjectRenderService({
        edlRepo: mediaRuntime.edlRepo,
        outputRepo: mediaRuntime.outputRepo,
        assetRepo: mediaRuntime.assetRepo,
        store: mediaRuntime.store,
        binaryResolver: createStubBinaryResolver(),
        spawnFn: (_cmd, args) => {
          const proc = new EventEmitter() as any;
          proc.stdout = new EventEmitter();
          proc.stderr = new EventEmitter();
          proc.kill = () => true;
          const outPath = args[args.length - 1]!;
          queueMicrotask(async () => {
            await fs.writeFile(outPath, mp4Bytes);
            proc.emit('exit', 0, null);
            proc.emit('close', 0, null);
          });
          return proc as ChildProcess;
        },
        probeFn: async (filePath) => {
          const st = await fs.stat(filePath);
          return {
            formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
            durationMs: 6000,
            sizeBytes: st.size,
            streams: [
              { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
              { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
            ],
          };
        },
        statfsFn: async () => ({ bavail: 10_000_000, bsize: 4096 }),
      });

      const out = await mockRenderSvc.renderJob(okJob);
      assert.equal(out.status, 'COMMITTED');
      renderOutputId = out.id;
      await jobRepo.completeJob(okJob.id, 'm9_worker_mock', okJob.leaseEpoch);
      testsPassed++;
    }

    // 5. Playback Streaming (200/206/416/?download), Post-Render Evaluation, & Controlled Revision Non-Mutation
    {
      const playFull = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/content`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(playFull.statusCode, 200);
      assert.equal(playFull.headers['accept-ranges'], 'bytes');

      const playRange = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/content`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default', range: 'bytes=0-9' },
      });
      assert.equal(playRange.statusCode, 206);
      assert.equal(playRange.headers['content-length'], '10');

      const playInvalid = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/content`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default', range: 'bytes=999999-' },
      });
      assert.equal(playInvalid.statusCode, 416);

      const dlRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/content?download=true`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(dlRes.statusCode, 200);
      assert.ok(String(dlRes.headers['content-disposition']).startsWith('attachment'));

      const evalRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m9_posteval_1',
        },
        payload: { baseScenePlanId: scenePlanId, proposeControlledRevision: true, cycleKey: 'm9-cycle' },
      });
      assert.equal(evalRes.statusCode, 201);
      const proposal = evalRes.json().data.revisionProposal;
      if (proposal?.id) {
        const rejRes = await app.inject({
          method: 'POST',
          url: `/v1/video-projects/${projectId}/revision-proposals/${proposal.id}/reject`,
          headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
          payload: { expectedVersion: proposal.version, decisionNotes: 'Preserve approved rev 2' },
        });
        assert.equal(rejRes.statusCode, 200);
      }

      const curEdl = await mediaRuntime.edlRepo.getCurrentRevision(projectId, 'default');
      assert.equal(curEdl!.revision, 2);
      const crossPlay = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/content`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(crossPlay.statusCode, 404);
      testsPassed++;
    }

    // 6. AI Provider Secret Redaction, Orphan Storage Recovery, & DB Foreign Key Integrity
    {
      const cfgRes = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/configure',
        headers: { authorization: `Bearer ${adminKey}`, 'x-workspace-id': 'default' },
        payload: {
          providerKind: 'VISION',
          enabled: true,
          baseUrl: 'https://api.example.com/v1',
          apiKey: secretKey,
          model: 'gpt-4o-mini',
          enforceHttps: true,
        },
      });
      assert.equal(cfgRes.statusCode, 200);
      assert.equal(cfgRes.json().data.connectionStatus, 'CONFIGURED_UNVERIFIED');
      assert.ok(!JSON.stringify(cfgRes.json()).includes(secretKey));

      const probeRes = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/test',
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { providerKind: 'VISION' },
      });
      assert.equal(probeRes.statusCode, 200);
      assert.equal(probeRes.json().data.connectionStatus, 'CONNECTION_FAILED');
      assert.ok(!JSON.stringify(probeRes.json()).includes(secretKey));

      const orphanFile = path.join(tmpRoot, '.tmp', 'default', 'renders', 'orphan_m9', 'tmp.mp4');
      await fs.mkdir(path.dirname(orphanFile), { recursive: true });
      await fs.writeFile(orphanFile, Buffer.from('orphan'));
      const oldTime = new Date(Date.now() - 10 * 60_000);
      await fs.utimes(orphanFile, oldTime, oldTime);

      const recSummary = await mediaRuntime.reconciler.reconcileAbandonedOrphanFiles({
        orphanAgeThresholdMs: 300_000,
      });
      assert.ok(recSummary.deleted >= 1);
      await assert.rejects(() => fs.stat(orphanFile));

      const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.ok(ver.user_version >= 69, `Expected user_version >= 69, got ${ver.user_version}`);
      const fk = db.sqlite.prepare('PRAGMA foreign_key_check').all();
      assert.equal(fk.length, 0);
      testsPassed++;
    }

    console.log(`\nM9 Production Validation & Studio E2E Tests PASSED: ${testsPassed}/${totalTests}\n`);
    return {
      success: testsPassed === totalTests,
      testsPassed,
      totalTests,
    };
  } finally {
    await app.close();
    db.sqlite.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

const executedDirectly =
  process.argv[1] &&
  import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href;

if (executedDirectly) {
  runVideoEditingV1M9Tests()
    .then((res) => {
      console.log('M9 Result:', JSON.stringify(res, null, 2));
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('M9 Failed:', err);
      process.exit(1);
    });
}
