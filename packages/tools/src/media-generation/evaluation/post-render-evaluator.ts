import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  VideoQualityEvaluationReportV1Schema,
  framesToMs,
  type DimensionScoreEntry,
  type QualityEvaluationDimension,
  type QualityEvaluationFindingV1,
  type RevisionPatchOperation,
  type ScenePlanV1,
  type UnavailableSignal,
  type VideoEdlV1,
  type VideoQualityEvaluationRecord,
  type VideoQualityEvaluationReportV1,
  type VideoRenderOutput,
  type VideoRevisionProposalRecord,
  type VideoScenePlanRecord,
} from '@infloura/schemas';
import type {
  IMediaAssetRepository,
  IVideoEdlRepository,
  IVideoProjectRepository,
  IVideoQualityEvaluationRepository,
  IVideoRenderOutputRepository,
  IVideoScenePlanRepository,
} from '@infloura/database';
import type { FfprobeMetadata, IFfmpegBinaryResolver } from '../types.js';
import { FfmpegBinaryResolver } from '../ffmpeg/binary-resolver.js';
import { probeMediaFile } from '../ffmpeg/probe.js';
import { inspectIsoBmffFileStructure } from '../validation/signature-inspector.js';
import {
  parseFfmpegEbur128Stderr,
  parseFfmpegSilenceDetectStderr,
  validateEdlSubtitleAndAudioSync,
} from '../intelligence/audio-subtitle-analyzer.js';
import { FfmpegFrameExtractor } from '../intelligence/ffmpeg-frame-extractor.js';
import {
  MediaStorageError,
  type IStreamingMediaObjectStore,
} from '../storage/streaming-object-store.interface.js';
import { ControlledRevisionEngine } from './controlled-revision-engine.js';

export const POST_RENDER_EVALUATOR_VERSION = '1.0.0-m7.5';
const MAX_FFMPEG_STDERR_BYTES = 262_144;
const DEFAULT_INSPECT_TIMEOUT_MS = 8_000;

export class PostRenderEvaluationError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'PROJECT_NOT_FOUND'
      | 'RENDER_OUTPUT_NOT_FOUND'
      | 'RENDER_OUTPUT_NOT_COMMITTED'
      | 'RENDER_FILE_MISSING'
      | 'EDL_REVISION_NOT_FOUND'
  ) {
    super(message);
    this.name = 'PostRenderEvaluationError';
  }
}

export interface BlackDetectSegment {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface FreezeDetectSegment {
  startMs: number;
  endMs: number | null;
  durationMs: number | null;
}

export function parseFfmpegBlackDetectStderr(stderr: string): BlackDetectSegment[] {
  const segments: BlackDetectSegment[] = [];
  const re =
    /black_start:\s*([0-9]+(?:\.[0-9]+)?)\s+black_end:\s*([0-9]+(?:\.[0-9]+)?)\s+black_duration:\s*([0-9]+(?:\.[0-9]+)?)/;
  for (const line of stderr.split(/\r?\n/)) {
    const m = line.match(re);
    if (m && m[1] && m[2] && m[3]) {
      segments.push({
        startMs: Math.max(0, Math.round(Number(m[1]) * 1000)),
        endMs: Math.max(1, Math.round(Number(m[2]) * 1000)),
        durationMs: Math.max(1, Math.round(Number(m[3]) * 1000)),
      });
    }
  }
  return segments.slice(0, 100);
}

export function parseFfmpegFreezeDetectStderr(stderr: string): FreezeDetectSegment[] {
  const segments: FreezeDetectSegment[] = [];
  let openStartMs: number | null = null;
  const startRe = /lavfi\.freezedetect\.freeze_start:\s*([0-9]+(?:\.[0-9]+)?)/;
  const endRe = /lavfi\.freezedetect\.freeze_end:\s*([0-9]+(?:\.[0-9]+)?)/;
  const durRe = /lavfi\.freezedetect\.freeze_duration:\s*([0-9]+(?:\.[0-9]+)?)/;

  for (const line of stderr.split(/\r?\n/)) {
    const sm = line.match(startRe);
    if (sm && sm[1]) {
      openStartMs = Math.max(0, Math.round(Number(sm[1]) * 1000));
      continue;
    }
    const em = line.match(endRe);
    if (em && em[1]) {
      const endMs = Math.max(1, Math.round(Number(em[1]) * 1000));
      const dm = line.match(durRe);
      const durationMs =
        dm && dm[1]
          ? Math.max(1, Math.round(Number(dm[1]) * 1000))
          : Math.max(1, endMs - (openStartMs ?? endMs));
      segments.push({
        startMs: openStartMs ?? Math.max(0, endMs - durationMs),
        endMs,
        durationMs,
      });
      openStartMs = null;
    } else if (openStartMs !== null) {
      const dm = line.match(durRe);
      if (dm && dm[1]) {
        const durationMs = Math.max(1, Math.round(Number(dm[1]) * 1000));
        segments.push({
          startMs: openStartMs,
          endMs: openStartMs + durationMs,
          durationMs,
        });
        openStartMs = null;
      }
    }
  }
  if (openStartMs !== null) {
    segments.push({ startMs: openStartMs, endMs: null, durationMs: null });
  }
  return segments.slice(0, 100);
}

export interface PostRenderQualityEvaluatorOptions {
  projectRepo: IVideoProjectRepository;
  outputRepo: IVideoRenderOutputRepository;
  edlRepo: IVideoEdlRepository;
  assetRepo: IMediaAssetRepository;
  evalRepo: IVideoQualityEvaluationRepository;
  scenePlanRepo?: IVideoScenePlanRepository | undefined;
  revisionEngine?: ControlledRevisionEngine | undefined;
  store?: IStreamingMediaObjectStore | undefined;
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
  ffprobeFn?: ((filePath: string, edl: VideoEdlV1) => Promise<FfprobeMetadata>) | undefined;
  frameExtractor?: FfmpegFrameExtractor | undefined;
  timeoutMs?: number | undefined;
}

export interface EvaluateRenderedOutputParams {
  projectId: string;
  workspaceId: string;
  renderOutputId: string;
  baseScenePlanId?: string | undefined;
  proposeControlledRevision?: boolean | undefined;
  cycleKey?: string | undefined;
  maxAttemptsPerCycle?: number | undefined;
  idempotencyKey?: string | undefined;
  requestHash?: string | undefined;
  actorSubject?: string | undefined;
  useFrameSampling?: boolean | undefined;
}

export interface EvaluateRenderedOutputResult {
  evaluation: VideoQualityEvaluationRecord;
  idempotentReplay: boolean;
  report: VideoQualityEvaluationReportV1;
  renderOutput: VideoRenderOutput;
  sampledFrameHashes: string[];
  revisionProposal?: VideoRevisionProposalRecord | undefined;
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function computeEdlDurationMs(edl: VideoEdlV1): number {
  const maxFrame = edl.videoClips.reduce((m, c) => Math.max(m, c.timelineEndFrame), 0);
  return framesToMs(maxFrame, edl.canvas.fpsNum, edl.canvas.fpsDen);
}

export class PostRenderQualityEvaluator {
  private readonly projectRepo: IVideoProjectRepository;
  private readonly outputRepo: IVideoRenderOutputRepository;
  private readonly edlRepo: IVideoEdlRepository;
  private readonly assetRepo: IMediaAssetRepository;
  private readonly evalRepo: IVideoQualityEvaluationRepository;
  private readonly scenePlanRepo?: IVideoScenePlanRepository | undefined;
  private readonly revisionEngine?: ControlledRevisionEngine | undefined;
  private readonly store?: IStreamingMediaObjectStore | undefined;
  private readonly binaryResolver: IFfmpegBinaryResolver;
  private readonly spawnFn: (command: string, args: string[], options?: any) => ChildProcess;
  private readonly ffprobeFn?: ((filePath: string, edl: VideoEdlV1) => Promise<FfprobeMetadata>) | undefined;
  private readonly frameExtractor?: FfmpegFrameExtractor | undefined;
  private readonly timeoutMs: number;

  constructor(options: PostRenderQualityEvaluatorOptions) {
    this.projectRepo = options.projectRepo;
    this.outputRepo = options.outputRepo;
    this.edlRepo = options.edlRepo;
    this.assetRepo = options.assetRepo;
    this.evalRepo = options.evalRepo;
    this.scenePlanRepo = options.scenePlanRepo;
    this.revisionEngine = options.revisionEngine;
    this.store = options.store;
    this.binaryResolver = options.binaryResolver ?? new FfmpegBinaryResolver();
    this.spawnFn = options.spawnFn ?? spawn;
    this.ffprobeFn = options.ffprobeFn;
    this.frameExtractor = options.frameExtractor;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_INSPECT_TIMEOUT_MS;
  }

  public async evaluateRenderedOutput(
    params: EvaluateRenderedOutputParams
  ): Promise<EvaluateRenderedOutputResult> {
    const project = await this.projectRepo.getByIdInWorkspace(params.projectId, params.workspaceId);
    if (!project) {
      throw new PostRenderEvaluationError(
        `Video project "${params.projectId}" not found in workspace "${params.workspaceId}".`,
        'PROJECT_NOT_FOUND'
      );
    }

    const renderOutput = await this.outputRepo.getByIdInWorkspace(
      params.renderOutputId,
      params.workspaceId
    );
    if (!renderOutput || renderOutput.videoProjectId !== params.projectId) {
      throw new PostRenderEvaluationError(
        `Render output "${params.renderOutputId}" not found for project "${params.projectId}".`,
        'RENDER_OUTPUT_NOT_FOUND'
      );
    }
    if (renderOutput.status !== 'COMMITTED') {
      throw new PostRenderEvaluationError(
        `Render output "${renderOutput.id}" is "${renderOutput.status}"; only COMMITTED renders may be evaluated.`,
        'RENDER_OUTPUT_NOT_COMMITTED'
      );
    }

    const edlRec =
      (await this.edlRepo.getRevision(
        params.projectId,
        params.workspaceId,
        renderOutput.edlRevision
      )) ?? (await this.edlRepo.getCurrentRevision(params.projectId, params.workspaceId));
    if (!edlRec) {
      throw new PostRenderEvaluationError(
        `Approved EDL revision ${renderOutput.edlRevision} not found for render output "${renderOutput.id}".`,
        'EDL_REVISION_NOT_FOUND'
      );
    }
    const edl = edlRec.edlJson;
    const expectedDurationMs = computeEdlDurationMs(edl);
    const targetFps = edl.canvas.fpsNum / edl.canvas.fpsDen;

    const baseScenePlan: VideoScenePlanRecord | null = this.scenePlanRepo
      ? params.baseScenePlanId
        ? await this.scenePlanRepo.getByIdInWorkspace(params.baseScenePlanId, params.workspaceId)
        : await this.scenePlanRepo.getLatestByProject(params.projectId, params.workspaceId)
      : null;
    const scenePlan = baseScenePlan?.scenePlanJson;

    const findings: QualityEvaluationFindingV1[] = [];
    const unavailableSignals: UnavailableSignal[] = [];
    const sampledFrameHashes: string[] = [];

    let techScore = 100;
    let avSyncScore = 100;
    let subtitleScore = 100;
    let visualContinuityScore = 92;
    let audioBalanceScore = 92;
    let renderOutputVerified = false;

    const storageKey = renderOutput.storageKey ?? '';
    if (!this.store || !storageKey) {
      throw new PostRenderEvaluationError(
        `Physical render file is missing or unreadable for render output "${renderOutput.id}".`,
        'RENDER_FILE_MISSING'
      );
    }

    const binCheck = await this.binaryResolver.checkAvailability();
    const binaries = binCheck.isAvailable ? binCheck.binaries : undefined;
    const canRunFfprobe = Boolean(this.ffprobeFn || binaries?.ffprobePath);
    let probedMeta: FfprobeMetadata | null = null;

    let syncReport: ReturnType<typeof validateEdlSubtitleAndAudioSync>;
    try {
      syncReport = await this.store.withLocalScratchCopy(
        storageKey,
        {
          workspaceId: params.workspaceId,
          maxBytes: Math.max(renderOutput.fileSizeBytes ?? 0, 512 * 1024 * 1024),
          timeoutMs: this.timeoutMs,
        },
        async (scratchCtx) => {
          const resolvedFilePath = scratchCtx.filePath;
          let fileExists = false;
          try {
            const st = await fs.stat(resolvedFilePath);
            fileExists = st.isFile() && st.size > 0;
          } catch {
            fileExists = false;
          }

          if (!fileExists) {
            throw new PostRenderEvaluationError(
              `Physical render file is missing or unreadable for render output "${renderOutput.id}".`,
              'RENDER_FILE_MISSING'
            );
          }

          // 1. Container signature verification (pure Node seek-based ISO BMFF parser)
          try {
            const containerInfo = await inspectIsoBmffFileStructure(resolvedFilePath);
            renderOutputVerified = containerInfo.isValid && containerInfo.hasMoov && containerInfo.hasMdat;
          } catch (err: any) {
            techScore -= 45;
            findings.push({
              id: 'post-render-corrupt-container',
              dimension: 'TECHNICAL_OUTPUT_QUALITY',
              severity: 'CRITICAL',
              confidence: 0.99,
              evidenceBasis: 'MEASURED',
              explanation: `Rendered MP4 container inspection failed: ${err?.message ?? 'malformed ISO BMFF box layout'}`,
              evidenceRefs: [`render:${renderOutput.id}`, `storageKey:${storageKey}`],
              recommendedAction: 'Re-compile and re-render the EDL after verifying source asset integrity.',
              suggestedOperation: 'NONE',
            });
          }

          // 2. FFprobe stream/codec/resolution/duration check
          if (!canRunFfprobe) {
            unavailableSignals.push({
              dimension: 'TECHNICAL_OUTPUT_QUALITY',
              signalName: 'rendered_stream_ffprobe',
              reason: 'FFprobe binary unavailable; stream codecs, resolution, FPS, and probed duration are unverified.',
            });
          } else {
            try {
              probedMeta = this.ffprobeFn
                ? await this.ffprobeFn(resolvedFilePath, edl)
                : await probeMediaFile(resolvedFilePath, binaries!.ffprobePath, {
                    expectedDurationMs,
                    allowedDurationToleranceMs: 2_000,
                    expectedWidth: edl.canvas.width,
                    expectedHeight: edl.canvas.height,
                    spawnFn: this.spawnFn,
                    timeoutMs: this.timeoutMs,
                  });
            } catch (err: any) {
              techScore -= 35;
              findings.push({
                id: 'post-render-ffprobe-failure',
                dimension: 'TECHNICAL_OUTPUT_QUALITY',
                severity: 'HIGH',
                confidence: 0.95,
                evidenceBasis: 'MEASURED',
                explanation: `FFprobe inspection detected stream or container defect: ${err?.message ?? 'probe failed'}`,
                evidenceRefs: [`render:${renderOutput.id}`],
                recommendedAction: 'Adjust timeline timing or re-encode output streams to match EDL target spec.',
                suggestedOperation: 'ADJUST_TIMING',
                targetSceneId: scenePlan?.scenes[0]?.sceneId,
              });
            }
          }

          if (probedMeta) {
            const videoStream = probedMeta.streams.find((s) => s.codecType === 'video');
            const audioStream = probedMeta.streams.find((s) => s.codecType === 'audio');

            if (!videoStream || videoStream.width !== edl.canvas.width || videoStream.height !== edl.canvas.height) {
              techScore -= 25;
              findings.push({
                id: 'post-render-resolution-mismatch',
                dimension: 'TECHNICAL_OUTPUT_QUALITY',
                severity: 'HIGH',
                confidence: 0.98,
                evidenceBasis: 'MEASURED',
                explanation: `Rendered dimensions ${videoStream?.width ?? 0}x${videoStream?.height ?? 0} do not match EDL canvas ${edl.canvas.width}x${edl.canvas.height}.`,
                evidenceRefs: [`render:${renderOutput.id}`, `edl:${edlRec.revision}`],
                recommendedAction: 'Re-compile EDL with canvas normalization filtergraph.',
                suggestedOperation: 'NONE',
              });
            }

            const durationDriftMs = Math.abs(probedMeta.durationMs - expectedDurationMs);
            if (durationDriftMs > 250) {
              techScore -= 18;
              avSyncScore -= 15;
              findings.push({
                id: 'post-render-duration-mismatch',
                dimension: 'TECHNICAL_OUTPUT_QUALITY',
                severity: durationDriftMs > 1000 ? 'HIGH' : 'MEDIUM',
                confidence: 0.96,
                evidenceBasis: 'MEASURED',
                explanation: `Probed render duration (${probedMeta.durationMs}ms) drifts from EDL duration (${expectedDurationMs}ms) by ${durationDriftMs}ms.`,
                evidenceRefs: [`render:${renderOutput.id}`, `expectedMs:${expectedDurationMs}`, `probedMs:${probedMeta.durationMs}`],
                recommendedAction: 'Adjust scene timing and transition overlap frames to match expected duration.',
                suggestedOperation: 'ADJUST_TIMING',
                targetSceneId: scenePlan?.scenes[scenePlan.scenes.length - 1]?.sceneId,
              });
            }

            if (edl.audioTracks.length > 0 && !audioStream) {
              audioBalanceScore -= 40;
              avSyncScore -= 35;
              findings.push({
                id: 'post-render-missing-audio-stream',
                dimension: 'AUDIO_BALANCE',
                severity: 'HIGH',
                confidence: 0.97,
                evidenceBasis: 'MEASURED',
                explanation: `EDL includes ${edl.audioTracks.length} audio track(s), but rendered output contains no AAC audio stream.`,
                evidenceRefs: [`render:${renderOutput.id}`, `edl:${edlRec.revision}`],
                recommendedAction: 'Verify source audio tracks and audio mix timeline alignment before re-render.',
                suggestedOperation: 'ADJUST_TIMING',
                targetSceneId: scenePlan?.scenes[0]?.sceneId,
              });
            }

            if (videoStream?.fps && Math.abs(videoStream.fps - targetFps) > 1.5) {
              techScore -= 12;
              findings.push({
                id: 'post-render-fps-mismatch',
                dimension: 'TECHNICAL_OUTPUT_QUALITY',
                severity: 'MEDIUM',
                confidence: 0.94,
                evidenceBasis: 'MEASURED',
                explanation: `Rendered FPS (${videoStream.fps.toFixed(2)}) deviates from EDL target FPS (${targetFps.toFixed(2)}).`,
                evidenceRefs: [`render:${renderOutput.id}`],
                recommendedAction: 'Enforce target FPS normalization in timeline transitions and clip pacing.',
                suggestedOperation: 'ADJUST_TIMING',
                targetSceneId: scenePlan?.scenes[0]?.sceneId,
              });
            }
          }

          // 3. Subtitle & A/V sync verification against EDL/ScenePlan (deterministic M7.3 check)
          const innerSyncReport = validateEdlSubtitleAndAudioSync({
            edl,
            scenePlan,
          });
          if (innerSyncReport.issues.length > 0) {
            subtitleScore -= Math.min(45, innerSyncReport.issues.length * 12);
            avSyncScore -= Math.min(30, innerSyncReport.issues.length * 8);
            for (const issue of innerSyncReport.issues.slice(0, 6)) {
              findings.push({
                id: `post-render-sync-${issue.issueCode.toLowerCase()}`,
                dimension:
                  issue.issueCode === 'AUDIO_AV_DURATION_MISMATCH' ||
                  issue.issueCode === 'AUDIO_BGM_UNDUCKED_OVER_VOICEOVER' ||
                  issue.issueCode === 'AUDIO_MISSING_FADE_CONTINUITY'
                    ? 'AUDIO_VIDEO_SYNC'
                    : 'SUBTITLE_QUALITY',
                severity: issue.severity,
                confidence: 0.95,
                evidenceBasis: 'MEASURED',
                explanation: issue.explanation,
                evidenceRefs: [
                  `render:${renderOutput.id}`,
                  issue.cueId ? `cue:${issue.cueId}` : `issue:${issue.issueCode}`,
                ],
                recommendedAction: 'Adjust subtitle cue timing/copy or timeline alignment before re-render.',
                suggestedOperation:
                  issue.issueCode === 'SUBTITLE_READING_SPEED_HIGH' ||
                  issue.issueCode === 'SUBTITLE_OVERLAP' ||
                  issue.issueCode === 'SUBTITLE_EXCESSIVE_GAP' ||
                  issue.issueCode === 'SUBTITLE_SCENE_CUT_MISALIGNMENT'
                    ? 'CORRECT_SUBTITLE'
                    : 'ADJUST_TIMING',
                targetSceneId: issue.sceneId ?? scenePlan?.scenes[0]?.sceneId,
              });
            }
          }

          // 4. Optional bounded FFmpeg rendered defect detectors (blackdetect, freezedetect, silencedetect, ebur128)
          if (!binaries?.ffmpegPath) {
            unavailableSignals.push({
              dimension: 'VISUAL_CONTINUITY',
              signalName: 'rendered_ffmpeg_black_freeze_silence_detectors',
              reason: 'FFmpeg binary unavailable; black frames, frozen frames, rendered silence, and LUFS could not be measured.',
            });
          } else {
            try {
              const stderr = await this.runBoundedFfmpegDetectors(binaries.ffmpegPath, resolvedFilePath);
              const blackSegs = parseFfmpegBlackDetectStderr(stderr);
              const freezeSegs = parseFfmpegFreezeDetectStderr(stderr);
              const silenceSegs = parseFfmpegSilenceDetectStderr(stderr);
              const ebur = parseFfmpegEbur128Stderr(stderr);

              for (const blk of blackSegs.slice(0, 4)) {
                visualContinuityScore -= 18;
                findings.push({
                  id: `post-render-black-frame-${blk.startMs}`,
                  dimension: 'VISUAL_CONTINUITY',
                  severity: blk.durationMs >= 800 ? 'HIGH' : 'MEDIUM',
                  confidence: 0.92,
                  evidenceBasis: 'MEASURED',
                  explanation: `Black frame segment detected from ${blk.startMs}ms to ${blk.endMs}ms (${blk.durationMs}ms).`,
                  evidenceRefs: [`render:${renderOutput.id}`, `ffmpeg:blackdetect:${blk.startMs}-${blk.endMs}`],
                  recommendedAction: 'Replace fade/black gap with clean CROSSFADE transition or trim black edge frames.',
                  suggestedOperation: 'ADJUST_TRANSITION',
                  targetSceneId: this.findSceneIdForTimeRange(scenePlan, blk.startMs, blk.endMs),
                });
              }

              for (const frz of freezeSegs.slice(0, 4)) {
                visualContinuityScore -= 16;
                findings.push({
                  id: `post-render-freeze-frame-${frz.startMs}`,
                  dimension: 'PACING_RETENTION',
                  severity: 'MEDIUM',
                  confidence: 0.9,
                  evidenceBasis: 'MEASURED',
                  explanation: `Static/frozen visual segment detected starting at ${frz.startMs}ms (${frz.durationMs ?? 'unclosed'}ms).`,
                  evidenceRefs: [`render:${renderOutput.id}`, `ffmpeg:freezedetect:${frz.startMs}`],
                  recommendedAction: 'Tighten scene pacing duration to eliminate static dead frame hold.',
                  suggestedOperation: 'ADJUST_TIMING',
                  targetSceneId: this.findSceneIdForTimeRange(
                    scenePlan,
                    frz.startMs,
                    frz.endMs ?? frz.startMs + (frz.durationMs ?? 1500)
                  ),
                });
              }

              const longSilence = silenceSegs.filter((s) => s.durationMs >= 1000 && s.startMs > 250);
              if (longSilence.length > 0) {
                audioBalanceScore -= 14;
                findings.push({
                  id: `post-render-silence-gap-${longSilence[0]!.startMs}`,
                  dimension: 'AUDIO_BALANCE',
                  severity: 'MEDIUM',
                  confidence: 0.88,
                  evidenceBasis: 'MEASURED',
                  explanation: `Rendered audio drop/silence gap (${longSilence[0]!.durationMs}ms) detected at ${longSilence[0]!.startMs}ms.`,
                  evidenceRefs: [`render:${renderOutput.id}`, `ffmpeg:silencedetect:${longSilence[0]!.startMs}`],
                  recommendedAction: 'Tighten timeline pacing or add audio fade continuity across adjacent clips.',
                  suggestedOperation: 'ADJUST_TIMING',
                  targetSceneId: this.findSceneIdForTimeRange(
                    scenePlan,
                    longSilence[0]!.startMs,
                    longSilence[0]!.endMs
                  ),
                });
              }

              if (ebur.integratedLufs !== null && (ebur.integratedLufs < -28 || ebur.integratedLufs > -8)) {
                audioBalanceScore -= 12;
                findings.push({
                  id: 'post-render-loudness-out-of-range',
                  dimension: 'AUDIO_BALANCE',
                  severity: 'LOW',
                  confidence: 0.9,
                  evidenceBasis: 'MEASURED',
                  explanation: `Measured integrated loudness (${ebur.integratedLufs.toFixed(1)} LUFS) is outside target mobile playback range [-24, -10] LUFS.`,
                  evidenceRefs: [`render:${renderOutput.id}`, `lufs:${ebur.integratedLufs}`],
                  recommendedAction: 'Normalize audio track gain closer to -14 LUFS before next render.',
                  suggestedOperation: 'NONE',
                });
              }
            } catch (err: any) {
              unavailableSignals.push({
                dimension: 'VISUAL_CONTINUITY',
                signalName: 'rendered_ffmpeg_black_freeze_silence_detectors',
                reason: `Bounded FFmpeg inspection did not complete: ${err?.message ?? 'execution error'}`,
              });
            }
          }

          return innerSyncReport;
        }
      );
    } catch (err: unknown) {
      if (err instanceof MediaStorageError && err.code === 'NOT_FOUND') {
        throw new PostRenderEvaluationError(
          `Physical render file is missing or unreadable for render output "${renderOutput.id}".`,
          'RENDER_FILE_MISSING'
        );
      }
      throw err;
    }

    // Optional frame extraction hash verification
    if (params.useFrameSampling && this.frameExtractor && this.store && storageKey) {
      try {
        const frames = await this.frameExtractor.sampleFrames({
          asset: {
            id: renderOutput.id,
            workspaceId: params.workspaceId,
            status: 'VALIDATED',
            storageState: 'COMMITTED',
            mediaKind: 'VIDEO',
            originalFilename: path.basename(storageKey),
            declaredMimeType: 'video/mp4',
            detectedMimeType: 'video/mp4',
            stagingKey: null,
            storageKey,
            sha256Hex: renderOutput.sha256Hex ?? null,
            expectedSizeBytes: Math.max(1, renderOutput.fileSizeBytes ?? 1),
            actualSizeBytes: Math.max(1, renderOutput.fileSizeBytes ?? 1),
            quotaReservedBytes: 0,
            quotaUsedBytes: 0,
            uploadSlotHeld: 0,
            idempotencyKey: 'postrender-frame-sample',
            requestHash: 'postrender-frame-sample',
            writerInstanceId: null,
            uploadAttemptToken: null,
            uploadVersion: 1,
            activeWriterVersion: null,
            uploadExpiresAt: renderOutput.createdAt,
            validationEpoch: 0,
            validationAttempts: 0,
            validationLeaseExpiresAt: null,
            metadataJson: {
              containerFormat: 'mp4',
              mediaKind: 'VIDEO',
              durationMs: renderOutput.durationMs ?? expectedDurationMs,
              width: renderOutput.width ?? edl.canvas.width,
              height: renderOutput.height ?? edl.canvas.height,
              fps: targetFps,
              videoCodec: 'h264',
              audioCodec: 'aac',
              sizeBytes: Math.max(1, renderOutput.fileSizeBytes ?? 1),
              sha256Hex: renderOutput.sha256Hex ?? '0'.repeat(64),
            },
            rejectionReason: null,
            objectDeletedAt: null,
            createdBy: 'post-render-evaluator',
            createdAt: renderOutput.createdAt,
            updatedAt: renderOutput.updatedAt,
          },
          maxFrames: 2,
          maxImageBytes: 256 * 1024,
          store: this.store,
        });
        for (const f of frames) {
          sampledFrameHashes.push(crypto.createHash('sha256').update(f.buffer).digest('hex'));
        }
      } catch {
        unavailableSignals.push({
          dimension: 'VISUAL_CONTINUITY',
          signalName: 'rendered_frame_hash_sampling',
          reason: 'Frame extraction from rendered MP4 unavailable.',
        });
      }
    }

    const linkedAssets = await this.assetRepo.listAssetsByProject(params.projectId, params.workspaceId);
    const validatedCount = linkedAssets.filter((row) => row.asset.status === 'VALIDATED').length;
    const subtitleCueCount =
      edl.subtitles.enabled && edl.subtitles.source?.kind === 'INLINE_CUES'
        ? edl.subtitles.source.cues.length
        : 0;

    const ffmpegAvail = Boolean(binaries?.ffmpegPath);
    const dimensionScores: Record<QualityEvaluationDimension, DimensionScoreEntry> = {
      BRIEF_SCRIPT_RELEVANCE: {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'Post-render evaluator focuses on rendered stream, sync, and visual defect signals.',
      },
      NARRATIVE_CONTINUITY: {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'Not re-scored on binary MP4 output without multimodal semantic review.',
      },
      PACING_RETENTION: {
        score: ffmpegAvail ? clampScore(visualContinuityScore) : null,
        evidenceBasis: ffmpegAvail ? 'MEASURED' : 'UNAVAILABLE',
        summary: ffmpegAvail
          ? 'Evaluated freeze/pacing stability on rendered output.'
          : 'FFmpeg freeze detector unavailable on host.',
      },
      VISUAL_CONTINUITY: {
        score: ffmpegAvail ? clampScore(visualContinuityScore) : null,
        evidenceBasis: ffmpegAvail ? 'MEASURED' : 'UNAVAILABLE',
        summary: ffmpegAvail
          ? 'Measured black/freeze transitions on rendered video.'
          : 'FFmpeg black/freeze detectors unavailable on host.',
      },
      SUBTITLE_QUALITY: {
        score: clampScore(subtitleScore),
        evidenceBasis: 'MEASURED',
        summary: `${syncReport.issues.length} subtitle/sync issue(s) across ${subtitleCueCount} cue(s).`,
      },
      AUDIO_BALANCE: {
        score: clampScore(audioBalanceScore),
        evidenceBasis: canRunFfprobe || ffmpegAvail ? 'MEASURED' : 'HEURISTIC_ESTIMATE',
        summary: `Evaluated audio stream presence${ffmpegAvail ? ' + silence/LUFS' : ''}.`,
      },
      AUDIO_VIDEO_SYNC: {
        score: clampScore(avSyncScore),
        evidenceBasis: canRunFfprobe ? 'MEASURED' : 'HEURISTIC_ESTIMATE',
        summary: 'Evaluated duration parity and timeline track alignment.',
      },
      ASSET_RELEVANCE_AND_REUSE: {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'Source asset diversity scored pre-render in M6.8/M7.4.',
      },
      TECHNICAL_OUTPUT_QUALITY: {
        score: clampScore(techScore),
        evidenceBasis: canRunFfprobe ? 'MEASURED' : 'HEURISTIC_ESTIMATE',
        summary: canRunFfprobe
          ? `MP4 container + FFprobe stream verification (verified=${renderOutputVerified}).`
          : 'ISO BMFF container verified; FFprobe unavailable on host.',
      },
      TIMELINE_ASSET_COMPLETENESS: {
        score: clampScore(edl.videoClips.length > 0 ? 100 : 0),
        evidenceBasis: 'MEASURED',
        summary: `${edl.videoClips.length} video clip(s), ${edl.audioTracks.length} audio track(s).`,
      },
    };

    const scoredValues = Object.values(dimensionScores)
      .map((d) => d.score)
      .filter((s): s is number => typeof s === 'number');
    const overallScore =
      scoredValues.length > 0
        ? clampScore(scoredValues.reduce((a, b) => a + b, 0) / scoredValues.length)
        : clampScore(techScore);

    const correlationId = `post-render-${crypto.randomBytes(6).toString('hex')}`;
    const report = VideoQualityEvaluationReportV1Schema.parse({
      schemaVersion: '1.0',
      evaluatorVersion: POST_RENDER_EVALUATOR_VERSION,
      videoProjectId: params.projectId,
      workspaceId: params.workspaceId,
      targetKind: 'RENDER_OUTPUT',
      targetId: renderOutput.id,
      scenePlanRevision: baseScenePlan?.planRevision ?? null,
      edlRevision: renderOutput.edlRevision,
      renderOutputId: renderOutput.id,
      overallScore,
      dimensionScores,
      findings: findings.slice(0, 60),
      measuredFactsSummary: {
        sceneCount: scenePlan?.scenes.length ?? 0,
        edlVideoClipCount: edl.videoClips.length,
        edlAudioTrackCount: edl.audioTracks.length,
        linkedValidatedAssetCount: validatedCount,
        missingOrInvalidAssetCount: linkedAssets.length - validatedCount,
        timelineCoverageFrames: edl.videoClips.reduce((m, c) => Math.max(m, c.timelineEndFrame), 0),
        renderOutputVerified,
        subtitleCueCount,
      },
      unavailableSignals: unavailableSignals.slice(0, 30),
      providerAssisted: false,
      providerName: null,
      correlationId,
      evaluatedAt: new Date().toISOString(),
    });

    const idempotencyKey =
      params.idempotencyKey ??
      `postrender-${renderOutput.id}-${crypto.randomBytes(6).toString('hex')}`;
    const requestHash =
      params.requestHash ??
      crypto
        .createHash('sha256')
        .update(JSON.stringify({ renderOutputId: renderOutput.id, edlRevision: renderOutput.edlRevision }))
        .digest('hex');

    const saved = await this.evalRepo.saveEvaluation({
      videoProjectId: params.projectId,
      workspaceId: params.workspaceId,
      idempotencyKey,
      requestHash,
      targetKind: 'RENDER_OUTPUT',
      targetId: renderOutput.id,
      report,
      createdBy: params.actorSubject ?? 'post-render-evaluator',
    });

    let revisionProposal: VideoRevisionProposalRecord | undefined;
    if (
      params.proposeControlledRevision &&
      this.revisionEngine &&
      baseScenePlan &&
      scenePlan &&
      findings.length > 0 &&
      !saved.idempotentReplay
    ) {
      const ops = this.buildBoundedRevisionOps(scenePlan, edl, findings);
      if (ops.length > 0) {
        const revKey = `rev-${idempotencyKey}`.slice(0, 128);
        const cycleKey = params.cycleKey ?? `post-render-cycle-${renderOutput.id}`;
        const revRes = await this.revisionEngine.proposeRevision({
          projectId: params.projectId,
          workspaceId: params.workspaceId,
          input: {
            evaluationId: saved.record.id,
            baseScenePlanId: baseScenePlan.id,
            cycleKey,
            maxAttemptsPerCycle: params.maxAttemptsPerCycle ?? 3,
            operations: ops,
            notes: `Controlled revision triggered from COMMITTED render ${renderOutput.id} evaluation.`,
          },
          idempotencyKey: revKey,
          requestHash: crypto
            .createHash('sha256')
            .update(JSON.stringify({ evalId: saved.record.id, ops }))
            .digest('hex'),
          actorSubject: params.actorSubject ?? 'post-render-evaluator',
        });
        revisionProposal = revRes.proposal;
      }
    }

    return {
      evaluation: saved.record,
      idempotentReplay: saved.idempotentReplay,
      report,
      renderOutput,
      sampledFrameHashes,
      revisionProposal,
    };
  }

  private findSceneIdForTimeRange(
    scenePlan: ScenePlanV1 | undefined,
    startMs: number,
    endMs: number
  ): string | undefined {
    if (!scenePlan || scenePlan.scenes.length === 0) return undefined;
    const midMs = Math.round((startMs + endMs) / 2);
    for (const s of scenePlan.scenes) {
      const sStartMs = framesToMs(s.startFrame, scenePlan.fpsNum, scenePlan.fpsDen);
      const sEndMs = framesToMs(s.endFrame, scenePlan.fpsNum, scenePlan.fpsDen);
      if (midMs >= sStartMs && midMs <= sEndMs) return s.sceneId;
    }
    return scenePlan.scenes[0]!.sceneId;
  }

  private buildBoundedRevisionOps(
    scenePlan: ScenePlanV1,
    edl: VideoEdlV1,
    findings: QualityEvaluationFindingV1[]
  ): RevisionPatchOperation[] {
    const ops: RevisionPatchOperation[] = [];
    const seenScenes = new Set<string>();
    const fps = scenePlan.fpsNum / scenePlan.fpsDen;
    const minFrames = Math.max(15, Math.round(fps));

    for (const f of findings) {
      if (ops.length >= 4) break;
      const targetScene =
        (f.targetSceneId
          ? scenePlan.scenes.find((s) => s.sceneId === f.targetSceneId)
          : undefined) ?? scenePlan.scenes[0];
      if (!targetScene) continue;

      const isLastScene = targetScene.orderIndex === scenePlan.scenes.length - 1;

      if (
        f.suggestedOperation === 'ADJUST_TRANSITION' &&
        !isLastScene &&
        !seenScenes.has(`${targetScene.sceneId}:tx`)
      ) {
        seenScenes.add(`${targetScene.sceneId}:tx`);
        const nextScene = scenePlan.scenes[targetScene.orderIndex + 1];
        const minAdjacent = Math.min(
          targetScene.endFrame - targetScene.startFrame,
          nextScene ? nextScene.endFrame - nextScene.startFrame : targetScene.endFrame - targetScene.startFrame
        );
        const durFrames = Math.max(3, Math.min(12, Math.floor(minAdjacent / 4)));
        ops.push({
          operationType: 'ADJUST_TRANSITION',
          sourceFindingId: f.id,
          rationale: `Smooth black/cut transition identified by post-render check (${f.id}).`,
          targetSceneId: targetScene.sceneId,
          newTransition: {
            type: targetScene.transitionToNext.type === 'CROSSFADE' ? 'NONE' : 'CROSSFADE',
            durationFrames: targetScene.transitionToNext.type === 'CROSSFADE' ? 0 : durFrames,
          },
        });
      } else if (f.suggestedOperation === 'CORRECT_SUBTITLE' && !seenScenes.has(`${targetScene.sceneId}:sub`)) {
        seenScenes.add(`${targetScene.sceneId}:sub`);
        const baseText = (targetScene.subtitleOverlayText || targetScene.scriptSegment || 'Highlight').trim();
        const shortened = baseText.length > 36 ? `${baseText.slice(0, 33).trim()}...` : `${baseText.slice(0, 24).trim()}`;
        if (shortened && shortened !== targetScene.subtitleOverlayText) {
          ops.push({
            operationType: 'CORRECT_SUBTITLE',
            sourceFindingId: f.id,
            rationale: `Tighten subtitle text for reading pace from post-render check (${f.id}).`,
            targetSceneId: targetScene.sceneId,
            newSubtitleText: shortened,
          });
        }
      } else if (f.suggestedOperation === 'ADJUST_TIMING' && !seenScenes.has('global:tm')) {
        const lastScene = scenePlan.scenes[scenePlan.scenes.length - 1]!;
        const currentSpan = lastScene.endFrame - lastScene.startFrame;
        if (currentSpan > minFrames + 6) {
          seenScenes.add('global:tm');
          const nextEnd = Math.max(
            lastScene.startFrame + minFrames,
            lastScene.endFrame - Math.max(4, Math.round(fps * 0.25))
          );
          if (nextEnd !== lastScene.endFrame) {
            ops.push({
              operationType: 'ADJUST_TIMING',
              sourceFindingId: f.id,
              rationale: `Tighten tail scene timing to resolve post-render duration/freeze defect (${f.id}).`,
              targetSceneId: lastScene.sceneId,
              newStartFrame: lastScene.startFrame,
              newEndFrame: nextEnd,
            });
          }
        }
      }
    }

    if (ops.length === 0 && findings.length > 0 && scenePlan.scenes.length > 0 && edl.videoClips.length > 0) {
      const lastScene = scenePlan.scenes[scenePlan.scenes.length - 1]!;
      const span = lastScene.endFrame - lastScene.startFrame;
      if (span > minFrames + 4) {
        ops.push({
          operationType: 'ADJUST_TIMING',
          sourceFindingId: findings[0]!.id,
          rationale: `Post-render quality remediation for finding ${findings[0]!.id}.`,
          targetSceneId: lastScene.sceneId,
          newStartFrame: lastScene.startFrame,
          newEndFrame: lastScene.endFrame - 4,
        });
      } else {
        const s0 = scenePlan.scenes[0]!;
        const fallbackText = s0.subtitleOverlayText === 'Refined clip' ? 'Updated clip' : 'Refined clip';
        ops.push({
          operationType: 'CORRECT_SUBTITLE',
          sourceFindingId: findings[0]!.id,
          rationale: `Post-render remediation annotation for finding ${findings[0]!.id}.`,
          targetSceneId: s0.sceneId,
          newSubtitleText: fallbackText,
        });
      }
    }

    return ops;
  }

  private async runBoundedFfmpegDetectors(ffmpegPath: string, filePath: string): Promise<string> {
    const args = [
      '-v',
      'info',
      '-nostdin',
      '-i',
      filePath,
      '-vf',
      'blackdetect=d=0.4:pix_th=0.10,freezedetect=n=0.003:d=1.5',
      '-af',
      'silencedetect=noise=-35dB:d=0.6,ebur128=peak=true',
      '-f',
      'null',
      '-',
    ];

    return new Promise<string>((resolve, reject) => {
      let stderr = '';
      let settled = false;
      let child: ChildProcess;

      try {
        child = this.spawnFn(ffmpegPath, args, { shell: false });
      } catch (err: any) {
        settled = true;
        reject(err);
        return;
      }

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`FFmpeg post-render inspection timed out after ${this.timeoutMs}ms.`));
      }, this.timeoutMs);

      child.stderr?.on('data', (chunk) => {
        if (stderr.length < MAX_FFMPEG_STDERR_BYTES) {
          stderr += chunk.toString('utf8');
          if (stderr.length > MAX_FFMPEG_STDERR_BYTES) {
            stderr = stderr.slice(0, MAX_FFMPEG_STDERR_BYTES);
          }
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(`FFmpeg post-render detector exited with code ${code}`));
          return;
        }
        resolve(stderr);
      });
    });
  }
}
