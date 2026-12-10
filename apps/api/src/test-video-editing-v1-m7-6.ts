import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoEditingJobRepository,
  SqliteWorkspaceMembershipRepository,
} from '@infloura/database';
import {
  MultimodalAssetAnalysisResultV1Schema,
  AudioIntelligenceReportV1Schema,
} from '@infloura/schemas';
import {
  AiScenePlanningEngine,
  AiScenePlanningWorker,
  AssetIntelligenceService,
  EvidenceGroundedDirector,
  FfmpegFrameExtractor,
  FrameExtractionUnavailableError,
  IntelligentEditingOrchestrator,
  MockScenePlannerProvider,
  OpenAICompatibleVisionProvider,
  VideoEditingWorker,
  VideoProjectRenderService,
  VideoRenderError,
  VisionTransportError,
  validateEdlSubtitleAndAudioSync,
  type IFfmpegBinaryResolver,
  type ResolvedFfmpegBinaries,
} from '@infloura/tools';
import { buildServer } from './server.js';
import { loadConfig } from './config/index.js';
import { createMediaRuntimeServices } from './media-runtime.js';
import {
  ApiKeyAuthenticator,
  SqliteWorkspaceAuthorizationService,
} from './security/index.js';

function buildValidMp4(): Buffer {
  return Buffer.concat([
    Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom', 'binary'),
    Buffer.from('\x00\x00\x00\x10moovpayload!', 'binary'),
    Buffer.from('\x00\x00\x00\x14mdatmediabytes12', 'binary'),
  ]);
}

function createStubResolver(available: boolean): IFfmpegBinaryResolver {
  return {
    async resolveBinaries(): Promise<ResolvedFfmpegBinaries> {
      if (!available) throw new Error('Binaries unavailable');
      return {
        ffmpegPath: 'C:\\mock\\ffmpeg.exe',
        ffprobePath: 'C:\\mock\\ffprobe.exe',
        source: 'EXPLICIT',
      };
    },
    async checkAvailability() {
      if (!available) return { isAvailable: false, error: 'missing' };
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

export async function runVideoEditingV1M76Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  console.log('\nRunning AI Video Editing V1 Milestone 7.6 Integrated Runtime Reliability & Readiness E2E Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m76-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);

  const adminKey = 'm76_admin_key_secret_987654';
  const operatorKey = 'm76_operator_key_secret_987654';
  const readOnlyKey = 'm76_readonly_key_secret_987654';

  const membershipRepo = new SqliteWorkspaceMembershipRepository(db);
  await membershipRepo.upsertMembership({
    workspaceId: 'ws_other',
    principalSubject: 'human_operator',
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

  const app = await buildServer({
    config,
    dbInstance: db,
    autoInitSchema: false,
    mediaRuntime,
    authenticator: new ApiKeyAuthenticator({ adminKey, operatorKey, readOnlyKey }),
    workspaceAuthService: new SqliteWorkspaceAuthorizationService(membershipRepo, { nodeEnv: 'production' }),
  });
  await app.ready();

  const seenResponses: string[] = [];

  try {
    // 1. Schema integrity & GET /v1/video-projects/media-capabilities safe response
    {
      const ver = db.sqlite.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.ok(ver.user_version >= 69, `Expected user_version >= 69, got ${ver.user_version}`);
      const fk = db.sqlite.prepare('PRAGMA foreign_key_check').all();
      assert.equal(fk.length, 0);

      const capRes = await app.inject({
        method: 'GET',
        url: '/v1/video-projects/media-capabilities',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(capRes.statusCode, 200);
      const bodyStr = JSON.stringify(capRes.json());
      seenResponses.push(bodyStr);
      assert.equal(typeof capRes.json().data.ffmpegAvailable, 'boolean');
      assert.ok(!bodyStr.includes(tmpRoot));
      testsPassed++;
    }

    // Seed project + 2 validated video assets
    const projRes = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'M7.6 Complete Runtime Project' },
    });
    assert.equal(projRes.statusCode, 201);
    const projectId = projRes.json().data.id as string;

    async function seedVideo(suffix: string) {
      const bytes = buildValidMp4();
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      const init = await mediaRuntime.assetRepo.initiateUpload({
        workspaceId: 'default',
        mediaKind: 'VIDEO',
        originalFilename: `m76_${suffix}.mp4`,
        declaredMimeType: 'video/mp4',
        expectedSizeBytes: bytes.length,
        idempotencyKey: `idem_m76_${suffix}`,
        requestHash: `hash_m76_${suffix}`,
        createdBy: 'human_operator',
      });
      const claim = await mediaRuntime.assetRepo.claimUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        writerInstanceId: mediaRuntime.writerRegistry.bootId,
        uploadAttemptToken: `tok_m76_${suffix}`,
        actorSubject: 'human_operator',
      });
      await mediaRuntime.store.putStreamToStaging({
        stagingKey: claim.stagingKey,
        stream: Readable.from(bytes),
        maxBytes: 100_000,
        expectedBytes: bytes.length,
      });
      await mediaRuntime.store.commitStagedObject({
        stagingKey: claim.stagingKey,
        storageKey: claim.storageKey,
        contentType: 'video/mp4',
        expectedSizeBytes: bytes.length,
      });
      await mediaRuntime.assetRepo.completeUploadPut({
        assetId: init.asset.id,
        workspaceId: 'default',
        uploadAttemptToken: `tok_m76_${suffix}`,
        expectedUploadVersion: claim.uploadVersion,
        actualSizeBytes: bytes.length,
        sha256Hex: sha,
        detectedMimeType: 'video/mp4',
        actorSubject: 'human_operator',
      });
      await mediaRuntime.assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'human_operator');
      const val = await mediaRuntime.assetRepo.claimForValidation(init.asset.id, 'default', 'validator');
      assert.ok(val);
      const fin = await mediaRuntime.assetRepo.finishValidationSuccess({
        assetId: init.asset.id,
        workspaceId: 'default',
        validationEpoch: val.validationEpoch,
        detectedMimeType: 'video/mp4',
        metadata: {
          containerFormat: 'mp4',
          mediaKind: 'VIDEO',
          durationMs: 12_000,
          width: 1080,
          height: 1920,
          fps: 30,
          videoCodec: 'h264',
          audioCodec: 'aac',
          audioChannels: 2,
          sampleRate: 48000,
          sizeBytes: bytes.length,
          sha256Hex: sha,
        },
        actorSubject: 'validator',
      });
      await mediaRuntime.assetRepo.linkAssetToProject({
        videoProjectId: projectId,
        assetId: fin.id,
        workspaceId: 'default',
        role: 'SOURCE',
        sortOrder: 0,
      });
      return fin;
    }

    const v1 = await seedVideo('v1');
    const v2 = await seedVideo('v2');
    assert.ok(v2.id);

    // 2. Intelligent workflow -> AWAITING_HUMAN_REVIEW with zero auto EDL/jobs
    let workflowId = '';
    let scenePlanId = '';
    let evalId = '';
    {
      const provider = new MockScenePlannerProvider();
      const engine = new AiScenePlanningEngine({
        projectRepo: mediaRuntime.projectRepo,
        assetRepo: mediaRuntime.assetRepo,
        scenePlanRepo: mediaRuntime.scenePlanRepo,
        provider,
        store: mediaRuntime.store,
      });
      const orchestrator = new IntelligentEditingOrchestrator({
        workflowRepo: mediaRuntime.intelligentWorkflowRepo,
        projectRepo: mediaRuntime.projectRepo,
        assetRepo: mediaRuntime.assetRepo,
        aiPlanningJobRepo: mediaRuntime.aiPlanningJobRepo,
        scenePlanRepo: mediaRuntime.scenePlanRepo,
        edlRepo: mediaRuntime.edlRepo,
        outputRepo: mediaRuntime.outputRepo,
        qualityEvalRepo: mediaRuntime.qualityEvalRepo,
        revisionRepo: mediaRuntime.revisionProposalRepo,
        store: mediaRuntime.store,
        provider,
      });

      const wfPost = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/intelligent-workflows`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_wf_1',
          'x-correlation-id': 'corr_m76_e2e',
        },
        payload: {
          brief: {
            profile: 'REEL_9_16',
            targetDurationMs: 6000,
            brief: 'M7.6 Product Demo Launch Reel',
            script: 'Watch this demo! Try it today!',
          },
          autoProposeRevisions: false,
        },
      });
      assert.equal(wfPost.statusCode, 202);
      workflowId = wfPost.json().data.id as string;

      const worker = new AiScenePlanningWorker({
        jobRepo: mediaRuntime.aiPlanningJobRepo,
        engine,
        workflowRepo: mediaRuntime.intelligentWorkflowRepo,
        orchestrator,
        enabled: true,
        workerId: 'm76_worker',
      });
      assert.equal(await worker.pollOnce(), 1);
      await worker.stop();

      const wfGet = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(wfGet.statusCode, 200);
      assert.equal(wfGet.json().data.workflow.status, 'AWAITING_HUMAN_REVIEW');
      scenePlanId = wfGet.json().data.workflow.scenePlanId as string;
      evalId = wfGet.json().data.workflow.qualityEvaluationId as string;
      seenResponses.push(JSON.stringify(wfGet.json()));

      assert.equal(await mediaRuntime.edlRepo.getCurrentRevision(projectId, 'default'), null);
      testsPassed++;
    }

    // 3. M7.2 Frame extraction absent-FFmpeg honesty + SSRF/default-disabled Vision guard
    {
      const extractor = new FfmpegFrameExtractor({ binaryResolver: createStubResolver(false) });
      await assert.rejects(
        () => extractor.sampleFrames({ asset: v1, maxFrames: 2, maxImageBytes: 65_536, store: mediaRuntime.store }),
        (err: unknown) => err instanceof FrameExtractionUnavailableError && err.code === 'FFMPEG_UNAVAILABLE'
      );

      const visionDisabled = new OpenAICompatibleVisionProvider({ enabled: false });
      assert.equal(visionDisabled.enabled, false);
      await assert.rejects(
        () =>
          visionDisabled.analyzeVisualSamples({
            assetId: v1.id,
            workspaceId: 'default',
            frames: [],
            correlationId: 'corr_disabled',
          }),
        (err: unknown) => err instanceof VisionTransportError && err.code === 'DISABLED'
      );

      assert.throws(
        () =>
          new OpenAICompatibleVisionProvider({
            enabled: true,
            baseUrl: 'http://169.254.169.254/latest',
            apiKey: 'secret-token',
            model: 'test-vision-model',
          }),
        (err: unknown) => err instanceof VisionTransportError && err.code === 'UNSAFE_URL'
      );
      assert.throws(
        () =>
          new OpenAICompatibleVisionProvider({
            enabled: true,
            baseUrl: 'http://vision.example.com/v1',
            apiKey: 'secret-token',
            model: 'test-vision-model',
            enforceHttps: true,
          }),
        (err: unknown) => err instanceof VisionTransportError && err.code === 'UNSAFE_URL'
      );
      testsPassed++;
    }

    // 4. M7.3/M7.4 EvidenceGroundedDirector provenance checks
    {
      const planRec = await mediaRuntime.scenePlanRepo.getByIdInWorkspace(scenePlanId, 'default');
      const evalRec = await mediaRuntime.qualityEvalRepo.getByIdInWorkspace(evalId, 'default');
      assert.ok(planRec && evalRec);

      const assetIntel = new AssetIntelligenceService({
        assetRepo: mediaRuntime.assetRepo,
        store: mediaRuntime.store,
      });
      const director = new EvidenceGroundedDirector({ assetIntel });

      const unavailBundle = await director.generateEvidenceGroundedPlan({
        projectId,
        workspaceId: 'default',
        scenePlan: planRec.scenePlanJson,
        qualityEvaluationId: evalRec.id,
        qualityReport: evalRec.reportJson,
      });
      assert.equal(unavailBundle.visualEvidenceAvailable, false);
      assert.equal(unavailBundle.acousticEvidenceAvailable, false);
      assert.ok(unavailBundle.unavailableEvidenceNotes.length >= 2);

      const groundedBundle = await director.generateEvidenceGroundedPlan({
        projectId,
        workspaceId: 'default',
        scenePlan: planRec.scenePlanJson,
        qualityEvaluationId: evalRec.id,
        qualityReport: evalRec.reportJson,
        visualAnalyses: [
          MultimodalAssetAnalysisResultV1Schema.parse({
            schemaVersion: '1.0',
            assetId: v1.id,
            workspaceId: 'default',
            mediaKind: 'VIDEO',
            analysisMode: 'VISUAL_FRAMES_AND_METADATA',
            evidenceOrigin: 'ACTUAL_VISUAL_ANALYSIS',
            isMetadataOnlyFallback: false,
            providerName: 'test-vision',
            resultStatus: 'ACTUAL_VISUAL_ANALYSIS',
            submittedImageEvidenceToProvider: true,
            capabilities: {
              supportsImages: true,
              supportsVideoFrames: true,
              textTransportOnly: false,
              maxImagesPerRequest: 4,
              maxImageBytes: 524_288,
            },
            frameSamples: [
              {
                assetId: v1.id,
                timestampMs: 500,
                frameIndex: 0,
                mimeType: 'image/png',
                byteSize: 64,
                sha256Hex: 'a'.repeat(64),
                extractionMethod: 'LOCAL_FRAME_SAMPLE',
              },
            ],
            visualObservations: [
              {
                timestampMs: 500,
                frameIndex: 0,
                evidenceOrigin: 'ACTUAL_VISUAL_ANALYSIS',
                summary: 'Slightly dark intro',
                detectedSubjects: ['dark ui screen'],
                confidence: 0.78,
              },
            ],
            unavailableReasons: [],
            correlationId: 'c1',
            latencyMs: 12,
            analyzedAt: new Date().toISOString(),
          }),
        ],
        audioAnalyses: [
          AudioIntelligenceReportV1Schema.parse({
            schemaVersion: '1.0',
            assetId: v1.id,
            workspaceId: 'default',
            hasAudioStream: true,
            durationMs: 12000,
            sampleRateHz: 48000,
            channels: 2,
            codecName: 'aac',
            metadataOrigin: 'MEASURED',
            silenceSegments: [{ startMs: 1500, endMs: 3100, durationMs: 1600, origin: 'MEASURED' }],
            silenceDetectionOrigin: 'MEASURED',
            integratedLufs: -15,
            loudnessRangeLu: 4,
            truePeakDbtp: 0.4,
            clippingDetected: true,
            loudnessOrigin: 'MEASURED',
            speechActivityBasis: 'UNAVAILABLE',
            transcriptSegments: [],
            transcriptionExecuted: false,
            unavailableReasons: [],
            correlationId: 'c2',
            analyzedAt: new Date().toISOString(),
          }),
        ],
      });
      assert.equal(groundedBundle.visualEvidenceAvailable, true);
      assert.equal(groundedBundle.acousticEvidenceAvailable, true);
      assert.ok(groundedBundle.recommendations.some((r) => r.evidenceProvenance === 'MEASURED_AUDIO_EVIDENCE'));
      testsPassed++;
    }

    // 5. Explicit candidate EDL validation + human approval (EDL rev 1) -> HUMAN_APPROVED -> separate explicit authorize-render -> 202
    let renderJobId = '';
    {
      const valEdlRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${scenePlanId}/accept`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {},
      });
      assert.equal(valEdlRes.statusCode, 200);

      const appEdlRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ai-plans/${scenePlanId}/approve-edl`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_approve_edl_1',
        },
        payload: { expectedEdlRevision: 0 },
      });
      assert.equal(appEdlRes.statusCode, 200);

      const decRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}/human-decision`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { decision: 'HUMAN_APPROVED', approvedEdlRevision: 1 },
      });
      assert.equal(decRes.statusCode, 200);
      assert.equal(decRes.json().data.status, 'HUMAN_APPROVED');

      const curEdl = await mediaRuntime.edlRepo.getCurrentRevision(projectId, 'default');
      assert.ok(curEdl);
      const syncRep = validateEdlSubtitleAndAudioSync({ edl: curEdl.edlJson });
      assert.equal(syncRep.projectId, projectId);

      // Zero jobs before explicit authorize-render
      const jobsBefore = await jobRepo.listByProjectInWorkspace(projectId, 'default');
      assert.equal(jobsBefore.length, 0);

      const projBeforeReady = await mediaRuntime.projectRepo.getByIdInWorkspace(projectId, 'default');
      assert.ok(projBeforeReady);
      const readyRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ready`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedVersion: projBeforeReady.version },
      });
      assert.equal(readyRes.statusCode, 200);

      const authRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/intelligent-workflows/${workflowId}/authorize-render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_auth_1',
        },
        payload: {},
      });
      assert.equal(authRes.statusCode, 202);
      renderJobId = authRes.json().data.renderJob.id as string;
      seenResponses.push(JSON.stringify(authRes.json()));
      testsPassed++;
    }

    // 6. Simulated real-binary render via VideoProjectRenderService -> COMMITTED render output
    let renderOutputId = '';
    {
      const claimed = await jobRepo.claimNextDueJob('m76_render_worker', 30_000);
      assert.ok(claimed && claimed.id === renderJobId);

      const renderSvc = new VideoProjectRenderService({
        edlRepo: mediaRuntime.edlRepo,
        outputRepo: mediaRuntime.outputRepo,
        assetRepo: mediaRuntime.assetRepo,
        store: mediaRuntime.store,
        binaryResolver: createStubResolver(true),
        spawnFn: (_cmd, args) => {
          const proc = new EventEmitter() as any;
          proc.stdout = new EventEmitter();
          proc.stderr = new EventEmitter();
          proc.kill = () => true;
          const outPath = args[args.length - 1]!;
          queueMicrotask(async () => {
            await fs.writeFile(outPath, buildValidMp4());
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

      const out = await renderSvc.renderJob(claimed);
      assert.equal(out.status, 'COMMITTED');
      renderOutputId = out.id;
      await jobRepo.completeJob(claimed.id, 'm76_render_worker', claimed.leaseEpoch);
      testsPassed++;
    }

    // 7. M7.5 HTTP Post-render evaluation + idempotent replay + controlled re-edit proposal without mutating approved EDL rev 1 or COMMITTED output
    {
      const postEval1 = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_post_1',
        },
        payload: {
          baseScenePlanId: scenePlanId,
          proposeControlledRevision: true,
          cycleKey: 'm76-post-cycle',
        },
      });
      assert.equal(postEval1.statusCode, 201);
      assert.equal(postEval1.json().data.evaluation.targetKind, 'RENDER_OUTPUT');
      assert.equal(postEval1.json().data.evaluation.reportJson.measuredFactsSummary.renderOutputVerified, true);
      seenResponses.push(JSON.stringify(postEval1.json()));

      // Replay
      const postEvalReplay = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_post_1',
        },
        payload: {
          baseScenePlanId: scenePlanId,
          proposeControlledRevision: true,
          cycleKey: 'm76-post-cycle',
        },
      });
      assert.equal(postEvalReplay.statusCode, 200);
      assert.equal(postEvalReplay.json().data.idempotentReplay, true);
      assert.equal(postEvalReplay.json().data.evaluation.id, postEval1.json().data.evaluation.id);

      const curEdl = await mediaRuntime.edlRepo.getCurrentRevision(projectId, 'default');
      assert.equal(curEdl!.revision, 1);
      const savedOut = await mediaRuntime.outputRepo.getByIdInWorkspace(renderOutputId, 'default');
      assert.equal(savedOut!.status, 'COMMITTED');
      testsPassed++;
    }

    // 8. Failure / recovery: insufficient disk space & missing physical source file -> fail closed 422 without leaking paths
    {
      const lowDiskSvc = new VideoProjectRenderService({
        edlRepo: mediaRuntime.edlRepo,
        outputRepo: mediaRuntime.outputRepo,
        assetRepo: mediaRuntime.assetRepo,
        store: mediaRuntime.store,
        binaryResolver: createStubResolver(true),
        statfsFn: async () => ({ bavail: 1, bsize: 512 }),
        minRequiredFreeBytes: 50_000_000,
      });
      const fakeJob = await jobRepo.enqueueJob({
        videoProjectId: projectId,
        workspaceId: 'default',
        idempotencyKey: 'idem_m76_lowdisk',
        requestHash: 'req_m76_lowdisk',
      });
      const claimed2 = await jobRepo.claimNextDueJob('m76_disk_worker', 30_000);
      assert.ok(claimed2 && claimed2.id === fakeJob.job.id);

      await assert.rejects(
        () => lowDiskSvc.renderJob(claimed2),
        (err: unknown) => err instanceof VideoRenderError && err.code === 'INSUFFICIENT_DISK_SPACE'
      );

      // Physical deletion causes 422 EDL_ASSET_NOT_FOUND with zero temp path exposure
      const curEdlForMissing = await mediaRuntime.edlRepo.getCurrentRevision(projectId, 'default');
      assert.ok(curEdlForMissing);
      const clipAsset = await mediaRuntime.assetRepo.getByIdInWorkspace(
        curEdlForMissing.edlJson.videoClips[0]!.assetId,
        'default'
      );
      assert.ok(clipAsset?.storageKey);
      await mediaRuntime.store.delete(clipAsset.storageKey);

      const renderMissing = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_render_missing',
        },
        payload: {},
      });
      assert.equal(renderMissing.statusCode, 422);
      assert.equal(renderMissing.json().error.code, 'EDL_ASSET_NOT_FOUND');
      const errText = JSON.stringify(renderMissing.json());
      seenResponses.push(errText);
      assert.ok(!errText.includes(tmpRoot));
      testsPassed++;
    }

    // 9. Concurrency, RBAC, Idempotency conflict & Cross-Workspace Isolation on M7.5 route
    {
      const viewerBlock = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_viewer_blk',
        },
        payload: {},
      });
      assert.equal(viewerBlock.statusCode, 403);

      const crossWs = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'ws_other',
          'idempotency-key': 'idem_m76_cross_ws',
        },
        payload: {},
      });
      assert.equal(crossWs.statusCode, 404);

      const missingKey = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
        },
        payload: {},
      });
      assert.equal(missingKey.statusCode, 400);

      const conflictRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m76_post_1',
        },
        payload: { proposeControlledRevision: false },
      });
      assert.equal(conflictRes.statusCode, 409);

      const [c1, c2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
          headers: {
            authorization: `Bearer ${operatorKey}`,
            'x-workspace-id': 'default',
            'idempotency-key': 'idem_m76_conc_1',
          },
          payload: { proposeControlledRevision: false },
        }),
        app.inject({
          method: 'POST',
          url: `/v1/video-projects/${projectId}/renders/${renderOutputId}/evaluate`,
          headers: {
            authorization: `Bearer ${operatorKey}`,
            'x-workspace-id': 'default',
            'idempotency-key': 'idem_m76_conc_2',
          },
          payload: { proposeControlledRevision: false },
        }),
      ]);
      assert.equal(c1.statusCode, 201);
      assert.equal(c2.statusCode, 201);
      assert.notEqual(c1.json().data.evaluation.reportRevision, c2.json().data.evaluation.reportRevision);
      testsPassed++;
    }

    // 10. Safety defaults, zero Instagram side-effects & zero secret/path leaks across all captured responses
    {
      assert.notEqual(process.env.INSTAGRAM_EXECUTION_ENABLED, 'true');
      assert.ok(
        process.env.INSTAGRAM_EXECUTION_MODE === undefined ||
          process.env.INSTAGRAM_EXECUTION_MODE === 'MOCK'
      );
      const outboxCount = (
        db.sqlite.prepare('SELECT COUNT(*) AS c FROM instaflow_outbox_events;').get() as { c: number }
      ).c;
      assert.equal(outboxCount, 0);

      const defPlanWorker = new AiScenePlanningWorker({ jobRepo: mediaRuntime.aiPlanningJobRepo });
      assert.equal(defPlanWorker.enabled, false);
      const defEditWorker = new VideoEditingWorker({
        jobRepo,
      });
      assert.equal(defEditWorker.enabled, false);

      const allPayload = seenResponses.join('\n');
      assert.ok(!allPayload.includes(tmpRoot));
      assert.ok(!allPayload.includes(adminKey));
      assert.ok(!allPayload.includes(operatorKey));
      assert.ok(!allPayload.includes(readOnlyKey));
      testsPassed++;
    }

    console.log(`\nAI Video Editing V1 M7.6 Integrated E2E Tests: ${testsPassed}/${totalTests} passed.\n`);
    return { success: testsPassed === totalTests, testsPassed, totalTests };
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m7-6.ts')
) {
  runVideoEditingV1M76Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
