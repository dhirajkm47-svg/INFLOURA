import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteVideoEditingJobRepository,
  SqliteWorkspaceMembershipRepository,
} from '@infloura/database';
import {
  AiScenePlanningWorker,
  AiVideoProviderRegistry,
  OpenAICompatibleSpeechTranscriptionProvider,
  VideoEditingWorker,
  VideoProjectRenderService,
  parseHttpByteRangeHeader,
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

export async function runVideoEditingV1M8Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 7;

  console.log('\nRunning AI Video Editing V1 Milestone 8 Release Readiness & Studio Integration Tests...\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-m8-'));
  const db = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(db);
  const adminKey = 'm8_admin_key_secret_987654';
  const operatorKey = 'm8_operator_key_secret_987654';
  const readOnlyKey = 'm8_readonly_key_secret_987654';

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

  const mockFetchCalls: Array<{ url: string; method: string; authHeader: string | null }> = [];
  let fetchMode: 'OK_MODELS' | 'FAIL_WITH_SECRET' | 'OK_STT' = 'OK_MODELS';
  const secretTestKey = 'sk-m8-super-secret-token-xyz';

  const customRegistry = new AiVideoProviderRegistry({
    fetchFn: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const hdrs = new Headers(init?.headers);
      mockFetchCalls.push({ url, method, authHeader: hdrs.get('authorization') });

      if (fetchMode === 'FAIL_WITH_SECRET') {
        throw new Error(`Upstream failed while using token ${secretTestKey}`);
      }
      if (fetchMode === 'OK_STT') {
        return new Response(
          JSON.stringify({
            segments: [
              { id: 0, start: 0.25, end: 2.5, text: 'Hello studio timeline.' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ data: [{ id: 'gpt-4o-mini', object: 'model' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    },
  });

  const app = await buildServer({
    config,
    dbInstance: db,
    autoInitSchema: false,
    mediaRuntime,
    videoProjectOptions: {
      aiProviderRegistry: customRegistry,
      binaryResolver: createStubBinaryResolver(),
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
    // 1. M8.3 HTTP Byte Range Parser (RFC 9110)
    {
      assert.equal(parseHttpByteRangeHeader(undefined), undefined);
      assert.equal(parseHttpByteRangeHeader(''), undefined);
      assert.deepEqual(parseHttpByteRangeHeader('bytes=0-9'), { start: 0, end: 9 });
      assert.deepEqual(parseHttpByteRangeHeader('bytes=90-'), { start: 90 });
      assert.equal(parseHttpByteRangeHeader('bytes=-12'), 'INVALID');
      assert.equal(parseHttpByteRangeHeader('bytes=10-5'), 'INVALID');
      assert.equal(parseHttpByteRangeHeader('bytes=0-1, 4-5'), 'INVALID');
      assert.equal(parseHttpByteRangeHeader('items=0-5'), 'INVALID');
      testsPassed++;
    }

    // Seed project + validated video asset + link asset to project
    const projRes = await app.inject({
      method: 'POST',
      url: '/v1/video-projects',
      headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
      payload: { title: 'M8 Range & Studio Verification Project' },
    });
    assert.equal(projRes.statusCode, 201);
    const projectId = projRes.json().data.id as string;

    const sampleBytes = buildSampleMp4Bytes();
    const shaHex = crypto.createHash('sha256').update(sampleBytes).digest('hex');
    const init = await mediaRuntime.assetRepo.initiateUpload({
      workspaceId: 'default',
      mediaKind: 'VIDEO',
      originalFilename: 'm8_clip.mp4',
      declaredMimeType: 'video/mp4',
      expectedSizeBytes: sampleBytes.length,
      idempotencyKey: 'idem_m8_clip_1',
      requestHash: 'hash_m8_clip_1',
      createdBy: 'human_operator',
    });
    const claim = await mediaRuntime.assetRepo.claimUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      writerInstanceId: mediaRuntime.writerRegistry.bootId,
      uploadAttemptToken: 'tok_m8_clip_1',
      actorSubject: 'human_operator',
    });
    await mediaRuntime.store.putStreamToStaging({
      stagingKey: claim.stagingKey,
      stream: Readable.from(sampleBytes),
      maxBytes: 100_000,
      expectedBytes: sampleBytes.length,
    });
    await mediaRuntime.store.commitStagedObject({
      stagingKey: claim.stagingKey,
      storageKey: claim.storageKey,
      contentType: 'video/mp4',
      expectedSizeBytes: sampleBytes.length,
    });
    await mediaRuntime.assetRepo.completeUploadPut({
      assetId: init.asset.id,
      workspaceId: 'default',
      uploadAttemptToken: 'tok_m8_clip_1',
      expectedUploadVersion: claim.uploadVersion,
      actualSizeBytes: sampleBytes.length,
      sha256Hex: shaHex,
      detectedMimeType: 'video/mp4',
      actorSubject: 'human_operator',
    });
    await mediaRuntime.assetRepo.transitionCompletedToValidationPending(init.asset.id, 'default', 'human_operator');
    const val = await mediaRuntime.assetRepo.claimForValidation(init.asset.id, 'default', 'validator');
    assert.ok(val);
    await mediaRuntime.assetRepo.finishValidationSuccess({
      assetId: init.asset.id,
      workspaceId: 'default',
      validationEpoch: val.validationEpoch,
      detectedMimeType: 'video/mp4',
      metadata: {
        containerFormat: 'mp4',
        mediaKind: 'VIDEO',
        durationMs: 6000,
        width: 1080,
        height: 1920,
        fps: 30,
        videoCodec: 'h264',
        audioCodec: 'aac',
        audioChannels: 2,
        sampleRate: 48000,
        sizeBytes: sampleBytes.length,
        sha256Hex: shaHex,
      },
      actorSubject: 'validator',
    });
    await mediaRuntime.assetRepo.linkAssetToProject({
      videoProjectId: projectId,
      assetId: init.asset.id,
      workspaceId: 'default',
      role: 'SOURCE',
      sortOrder: 0,
    });

    // 2. M8.3 GET /v1/media-assets + GET /v1/media-assets/:assetId/content (Range 206, 416, download, isolation)
    {
      const listRes = await app.inject({
        method: 'GET',
        url: '/v1/media-assets?status=VALIDATED',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(listRes.statusCode, 200);
      const listData = listRes.json().data;
      assert.equal(listData.assets.length, 1);
      assert.equal(listData.assets[0].id, init.asset.id);
      assert.ok(listData.quota && typeof listData.quota.usedBytes === 'number');

      const isoListRes = await app.inject({
        method: 'GET',
        url: '/v1/media-assets',
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(isoListRes.statusCode, 200);
      assert.equal(isoListRes.json().data.assets.length, 0);

      const fullRes = await app.inject({
        method: 'GET',
        url: `/v1/media-assets/${init.asset.id}/content`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(fullRes.statusCode, 200);
      assert.equal(fullRes.headers['accept-ranges'], 'bytes');
      assert.equal(fullRes.headers['x-content-type-options'], 'nosniff');
      assert.ok(String(fullRes.headers['content-disposition']).startsWith('inline'));
      assert.deepEqual(fullRes.rawPayload, sampleBytes);

      const rangeRes = await app.inject({
        method: 'GET',
        url: `/v1/media-assets/${init.asset.id}/content`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          range: 'bytes=0-9',
        },
      });
      assert.equal(rangeRes.statusCode, 206);
      assert.equal(rangeRes.headers['content-range'], `bytes 0-9/${sampleBytes.length}`);
      assert.equal(rangeRes.headers['content-length'], '10');
      assert.deepEqual(rangeRes.rawPayload, sampleBytes.subarray(0, 10));

      const badRangeRes = await app.inject({
        method: 'GET',
        url: `/v1/media-assets/${init.asset.id}/content`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          range: 'bytes=999999-',
        },
      });
      assert.equal(badRangeRes.statusCode, 416);

      const dlRes = await app.inject({
        method: 'GET',
        url: `/v1/media-assets/${init.asset.id}/content?download=true`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(dlRes.statusCode, 200);
      assert.ok(String(dlRes.headers['content-disposition']).startsWith('attachment'));

      const crossRes = await app.inject({
        method: 'GET',
        url: `/v1/media-assets/${init.asset.id}/content`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(crossRes.statusCode, 404);
      testsPassed++;
    }

    // 3. M8.3 Render output content Range streaming (200 / 206 / 416 / ?download=true / workspace isolation)
    {
      const edlRes = await app.inject({
        method: 'PUT',
        url: `/v1/video-projects/${projectId}/edl`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: {
          expectedRevision: 0,
          edl: {
            schemaVersion: '1.0',
            projectId,
            workspaceId: 'default',
            edlRevision: 1,
            profile: 'REEL_9_16',
            canvas: { width: 1080, height: 1920, fpsNum: 30, fpsDen: 1, sar: '1:1' },
            safeZone: { topMarginPx: 140, bottomMarginPx: 260, leftMarginPx: 40, rightMarginPx: 120 },
            videoClips: [
              {
                id: 'clip_m8_1',
                assetId: init.asset.id,
                sourceInFrame: 0,
                sourceOutFrame: 90,
                sourceFpsNum: 30,
                sourceFpsDen: 1,
                timelineStartFrame: 0,
                timelineEndFrame: 90,
                scaleMode: 'COVER_CENTER',
                transitionIn: { type: 'NONE', durationFrames: 0 },
                clipVolume: 1,
              },
            ],
            audioTracks: [],
            subtitles: { enabled: false },
          },
        },
      });
      assert.equal(edlRes.statusCode, 200);

      const projCur = await mediaRuntime.projectRepo.getByIdInWorkspace(projectId, 'default');
      assert.ok(projCur);
      const readyRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/ready`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { expectedVersion: projCur.version },
      });
      assert.equal(readyRes.statusCode, 200);

      const enqueueRes = await app.inject({
        method: 'POST',
        url: `/v1/video-projects/${projectId}/render`,
        headers: {
          authorization: `Bearer ${operatorKey}`,
          'x-workspace-id': 'default',
          'idempotency-key': 'idem_m8_render_1',
        },
        payload: {},
      });
      assert.equal(enqueueRes.statusCode, 202);
      const renderJobId = enqueueRes.json().data.id as string;

      const claimed = await jobRepo.claimNextDueJob('m8_render_worker', 30_000);
      assert.ok(claimed && claimed.id === renderJobId);

      const renderSvc = new VideoProjectRenderService({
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
            await fs.writeFile(outPath, sampleBytes);
            proc.emit('exit', 0, null);
            proc.emit('close', 0, null);
          });
          return proc as ChildProcess;
        },
        probeFn: async (filePath) => {
          const st = await fs.stat(filePath);
          return {
            formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
            durationMs: 3000,
            sizeBytes: st.size,
            streams: [
              { codecType: 'video', codecName: 'h264', width: 1080, height: 1920, fps: 30 },
              { codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2 },
            ],
          };
        },
        statfsFn: async () => ({ bavail: 10_000_000, bsize: 4096 }),
      });

      const renderOut = await renderSvc.renderJob(claimed);
      assert.equal(renderOut.status, 'COMMITTED');
      await jobRepo.completeJob(claimed.id, 'm8_render_worker', claimed.leaseEpoch);

      const renderRangeRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOut.id}/content`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          range: 'bytes=0-7',
        },
      });
      assert.equal(renderRangeRes.statusCode, 206);
      assert.equal(renderRangeRes.headers['content-range'], `bytes 0-7/${sampleBytes.length}`);
      assert.deepEqual(renderRangeRes.rawPayload, sampleBytes.subarray(0, 8));

      const renderBadRange = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOut.id}/content`,
        headers: {
          authorization: `Bearer ${readOnlyKey}`,
          'x-workspace-id': 'default',
          range: 'bytes=999999-',
        },
      });
      assert.equal(renderBadRange.statusCode, 416);

      const renderDlRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOut.id}/content?download=true`,
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(renderDlRes.statusCode, 200);
      assert.ok(String(renderDlRes.headers['content-disposition']).startsWith('attachment'));

      const renderIsoRes = await app.inject({
        method: 'GET',
        url: `/v1/video-projects/${projectId}/renders/${renderOut.id}/content`,
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'ws_other' },
      });
      assert.equal(renderIsoRes.statusCode, 404);
      testsPassed++;
    }

    // 4. M8.3 MediaAssetReconciler cleans stale .tmp/{workspaceId}/renders/* files safely
    {
      const staleRenderTmp = path.join(tmpRoot, '.tmp', 'default', 'renders', 'old_job', 'partial.mp4');
      const liveRenderTmp = path.join(tmpRoot, '.tmp', 'default', 'renders', 'live_job', 'partial.mp4');
      await fs.mkdir(path.dirname(staleRenderTmp), { recursive: true });
      await fs.mkdir(path.dirname(liveRenderTmp), { recursive: true });
      await fs.writeFile(staleRenderTmp, Buffer.from('stale-partial'));
      await fs.writeFile(liveRenderTmp, Buffer.from('live-partial'));

      const tenMinutesAgo = new Date(Date.now() - 10 * 60_000);
      await fs.utimes(staleRenderTmp, tenMinutesAgo, tenMinutesAgo);

      const orphanSummary = await mediaRuntime.reconciler.reconcileAbandonedOrphanFiles({
        orphanAgeThresholdMs: 300_000,
      });
      assert.ok(orphanSummary.deleted >= 1);

      await assert.rejects(() => fs.stat(staleRenderTmp));
      const liveStat = await fs.stat(liveRenderTmp);
      assert.ok(liveStat.isFile());
      testsPassed++;
    }

    // 5. M8.4 AI Provider Registry API: RBAC, SSRF/HTTPS validation, & CONFIGURED_UNVERIFIED non-fabrication
    {
      const statusRes = await app.inject({
        method: 'GET',
        url: '/v1/video-projects/ai-providers/status',
        headers: { authorization: `Bearer ${readOnlyKey}`, 'x-workspace-id': 'default' },
      });
      assert.equal(statusRes.statusCode, 200);
      const statuses = statusRes.json().data as Array<{
        providerKind: string;
        enabled: boolean;
        configured: boolean;
        connectionStatus: string;
      }>;
      assert.equal(statuses.length, 3);
      for (const s of statuses) {
        assert.equal(s.enabled, false);
        assert.equal(s.configured, false);
        assert.equal(s.connectionStatus, 'DISABLED');
      }

      // OPERATOR cannot configure providers (ADMIN required)
      const opForbidden = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/configure',
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { providerKind: 'VISION', enabled: false },
      });
      assert.equal(opForbidden.statusCode, 403);

      // SSRF blocked
      const ssrfRes = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/configure',
        headers: { authorization: `Bearer ${adminKey}`, 'x-workspace-id': 'default' },
        payload: {
          providerKind: 'VISION',
          enabled: true,
          baseUrl: 'http://169.254.169.254/latest',
          apiKey: secretTestKey,
          model: 'gpt-4o-mini',
          enforceHttps: false,
        },
      });
      assert.equal(ssrfRes.statusCode, 422);

      // Non-HTTPS external blocked when enforceHttps: true
      const nonHttpsRes = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/configure',
        headers: { authorization: `Bearer ${adminKey}`, 'x-workspace-id': 'default' },
        payload: {
          providerKind: 'VISION',
          enabled: true,
          baseUrl: 'http://api.example.com/v1',
          apiKey: secretTestKey,
          model: 'gpt-4o-mini',
          enforceHttps: true,
        },
      });
      assert.equal(nonHttpsRes.statusCode, 422);

      // Valid ADMIN configuration sets CONFIGURED_UNVERIFIED (never CONNECTED) & omits apiKey
      const okCfgRes = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/configure',
        headers: { authorization: `Bearer ${adminKey}`, 'x-workspace-id': 'default' },
        payload: {
          providerKind: 'VISION',
          enabled: true,
          baseUrl: 'https://api.example.com/v1',
          apiKey: secretTestKey,
          model: 'gpt-4o-mini',
          enforceHttps: true,
        },
      });
      assert.equal(okCfgRes.statusCode, 200);
      const okCfgBody = okCfgRes.json().data;
      assert.equal(okCfgBody.connectionStatus, 'CONFIGURED_UNVERIFIED');
      assert.equal(okCfgBody.configured, true);
      assert.equal(okCfgBody.endpointHost, 'https://api.example.com/v1');
      assert.ok(!JSON.stringify(okCfgRes.json()).includes(secretTestKey));
      testsPassed++;
    }

    // 6. M8.4 Connectivity Probe (/ai-providers/test) & STT Provider Mock Execution + Secret Redaction
    {
      // Disabled STT probe reports DISABLED without calling fetch
      const callsBefore = mockFetchCalls.length;
      const disabledTest = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/test',
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { providerKind: 'STT' },
      });
      assert.equal(disabledTest.statusCode, 200);
      assert.equal(disabledTest.json().data.connectionStatus, 'DISABLED');
      assert.equal(mockFetchCalls.length, callsBefore);

      // Configured VISION probe -> CONNECTED
      fetchMode = 'OK_MODELS';
      const okProbe = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/test',
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { providerKind: 'VISION' },
      });
      assert.equal(okProbe.statusCode, 200);
      assert.equal(okProbe.json().data.connectionStatus, 'CONNECTED');
      assert.ok(mockFetchCalls.some((c) => c.url === 'https://api.example.com/v1/models'));

      // Failing probe redacts any secret leaked in upstream error message
      fetchMode = 'FAIL_WITH_SECRET';
      const failProbe = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/test',
        headers: { authorization: `Bearer ${operatorKey}`, 'x-workspace-id': 'default' },
        payload: { providerKind: 'VISION' },
      });
      assert.equal(failProbe.statusCode, 200);
      const failData = failProbe.json().data;
      assert.equal(failData.connectionStatus, 'CONNECTION_FAILED');
      assert.ok(!JSON.stringify(failData).includes(secretTestKey));
      assert.ok(String(failData.lastDiagnostic).includes('['));

      // OpenAICompatibleSpeechTranscriptionProvider disabled vs enabled mock execution
      const disabledStt = new OpenAICompatibleSpeechTranscriptionProvider({ enabled: false });
      await assert.rejects(
        () =>
          disabledStt.transcribe({
            assetId: 'asset_1',
            workspaceId: 'default',
            durationMs: 3000,
            correlationId: 'corr_1',
            audioBuffer: Buffer.from('fake-audio'),
          }),
        (err: any) => err?.code === 'DISABLED'
      );

      fetchMode = 'OK_STT';
      const adminCfgStt = await app.inject({
        method: 'POST',
        url: '/v1/video-projects/ai-providers/configure',
        headers: { authorization: `Bearer ${adminKey}`, 'x-workspace-id': 'default' },
        payload: {
          providerKind: 'STT',
          enabled: true,
          baseUrl: 'https://api.example.com/v1',
          apiKey: secretTestKey,
          model: 'whisper-1',
          enforceHttps: true,
        },
      });
      assert.equal(adminCfgStt.statusCode, 200);
      const sttProvider = customRegistry.getSpeechProvider('default');
      const segs = await sttProvider.transcribe({
        assetId: 'asset_1',
        workspaceId: 'default',
        durationMs: 3000,
        correlationId: 'corr_2',
        audioBuffer: Buffer.from('fake-audio'),
      });
      assert.equal(segs.length, 1);
      assert.equal(segs[0]?.text, 'Hello studio timeline.');
      testsPassed++;
    }

    // 7. M8.6 Safety Invariants: Background Workers Disabled by Default & CORS Range Headers Present
    {
      const editWorker = new VideoEditingWorker({} as any);
      assert.equal(editWorker.enabled, false);
      const planWorker = new AiScenePlanningWorker({} as any);
      assert.equal(planWorker.enabled, false);

      const preflight = await app.inject({
        method: 'OPTIONS',
        url: `/v1/media-assets/${init.asset.id}/content`,
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization,x-workspace-id,range',
        },
      });
      assert.equal(preflight.statusCode, 204);
      const allowHeaders = String(preflight.headers['access-control-allow-headers'] ?? '').toLowerCase();
      assert.ok(allowHeaders.includes('range'));
      testsPassed++;
    }

    console.log(`\nM8 Integration & Studio Readiness Tests PASSED: ${testsPassed}/${totalTests}\n`);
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
  runVideoEditingV1M8Tests()
    .then((res) => {
      console.log('M8 Result:', JSON.stringify(res, null, 2));
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error('M8 Failed:', err);
      process.exit(1);
    });
}
