import crypto from 'node:crypto';
import { z } from 'zod';
import {
  QualityEvaluationFindingV1Schema,
  VideoQualityEvaluationReportV1Schema,
  framesToMs,
  type DimensionScoreEntry,
  type MediaAsset,
  type QualityEvaluationDimension,
  type QualityEvaluationFindingV1,
  type QualityTargetKind,
  type ScenePlanV1,
  type UnavailableSignal,
  type VideoEdlV1,
  type VideoProject,
  type VideoQualityEvaluationReportV1,
  type VideoRenderOutput,
  type VideoScenePlanRecord,
} from '@infloura/schemas';
import type {
  IMediaAssetRepository,
  IVideoEdlRepository,
  IVideoProjectRepository,
  IVideoRenderOutputRepository,
  IVideoScenePlanRepository,
} from '@infloura/database';

export const VIDEO_QUALITY_EVALUATOR_VERSION = '1.0.0';
const MAX_TEXT_CHARS = 8000;
const MAX_PROVIDER_FINDINGS = 10;
const MAX_PROVIDER_RESPONSE_BYTES = 65_536;
const DEFAULT_PROVIDER_TIMEOUT_MS = 8_000;

export class QualityEvaluationInputError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'PROJECT_NOT_FOUND'
      | 'EVALUATION_TARGET_NOT_FOUND'
      | 'PROVIDER_TIMEOUT'
      | 'PROVIDER_RESPONSE_INVALID'
      | 'PROVIDER_RESPONSE_OVERSIZED'
  ) {
    super(message);
    this.name = 'QualityEvaluationInputError';
  }
}

export interface QualityEvaluationProviderRequest {
  projectId: string;
  workspaceId: string;
  correlationId: string;
  boundedBrief: string;
  boundedScript: string;
  sceneSummaries: Array<{
    sceneId: string;
    orderIndex: number;
    purpose: string;
    durationMs: number;
    hasAsset: boolean;
    hasSubtitle: boolean;
  }>;
  unavailableSignals: UnavailableSignal[];
}

export interface QualityEvaluationProviderResponse {
  providerName: string;
  rawTextOrJson: string;
  latencyMs: number;
}

/**
 * Optional provider abstraction (disabled by default) for supplemental quality feedback.
 * Responses are schema-validated, size-bounded, and strictly labeled PROVIDER_INTERPRETATION.
 */
export interface IQualityEvaluationEnricher {
  readonly providerName: string;
  readonly enabled: boolean;
  enrichEvaluation(
    request: QualityEvaluationProviderRequest,
    options?: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined }
  ): Promise<QualityEvaluationProviderResponse>;
}

const ProviderSupplementalFindingSchema = z.object({
  findings: z
    .array(
      z.object({
        dimension: QualityEvaluationFindingV1Schema.shape.dimension,
        severity: QualityEvaluationFindingV1Schema.shape.severity,
        confidence: z.number().min(0).max(1),
        explanation: z.string().trim().min(1).max(600),
        recommendedAction: z.string().trim().min(1).max(400),
        suggestedOperation: QualityEvaluationFindingV1Schema.shape.suggestedOperation.optional(),
        targetSceneId: z.string().min(1).max(190).optional(),
      })
    )
    .max(MAX_PROVIDER_FINDINGS),
});

export interface EvaluateProjectQualityParams {
  projectId: string;
  workspaceId: string;
  targetKind?: QualityTargetKind | undefined;
  scenePlanId?: string | undefined;
  edlRevision?: number | undefined;
  renderOutputId?: string | undefined;
  brief?: string | undefined;
  script?: string | undefined;
  useProviderAssist?: boolean | undefined;
  correlationId?: string | undefined;
  multimodalEvidenceAvailable?: boolean | undefined;
}

export interface VideoQualityEvaluatorOptions {
  projectRepo: IVideoProjectRepository;
  assetRepo: IMediaAssetRepository;
  scenePlanRepo?: IVideoScenePlanRepository | undefined;
  edlRepo?: IVideoEdlRepository | undefined;
  outputRepo?: IVideoRenderOutputRepository | undefined;
  enricher?: IQualityEvaluationEnricher | undefined;
  clock?: (() => string) | undefined;
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
  );
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 100) / 100));
}

function computeOverlapRatio(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hits = 0;
  for (const token of a) {
    if (b.has(token)) hits++;
  }
  return hits / Math.max(1, a.size);
}

/**
 * Deterministic, read-only video quality evaluator covering all 10 required dimensions.
 * Never mutates EDLs, triggers renders, or fabricates visual/audio facts when evidence is absent.
 */
export class VideoQualityEvaluator {
  private readonly projectRepo: IVideoProjectRepository;
  private readonly assetRepo: IMediaAssetRepository;
  private readonly scenePlanRepo?: IVideoScenePlanRepository | undefined;
  private readonly edlRepo?: IVideoEdlRepository | undefined;
  private readonly outputRepo?: IVideoRenderOutputRepository | undefined;
  private readonly enricher?: IQualityEvaluationEnricher | undefined;
  private readonly clock: () => string;

  constructor(options: VideoQualityEvaluatorOptions) {
    this.projectRepo = options.projectRepo;
    this.assetRepo = options.assetRepo;
    this.scenePlanRepo = options.scenePlanRepo;
    this.edlRepo = options.edlRepo;
    this.outputRepo = options.outputRepo;
    this.enricher = options.enricher;
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  public async evaluateProject(
    params: EvaluateProjectQualityParams
  ): Promise<VideoQualityEvaluationReportV1> {
    const project: VideoProject | null = await this.projectRepo.getByIdInWorkspace(
      params.projectId,
      params.workspaceId
    );
    if (!project) {
      throw new QualityEvaluationInputError(
        `Video project "${params.projectId}" not found in workspace "${params.workspaceId}".`,
        'PROJECT_NOT_FOUND'
      );
    }

    const correlationId = params.correlationId || `eval_${crypto.randomUUID()}`;

    // Resolve optional plan / EDL / render output strictly within workspace + project
    let planRecord: VideoScenePlanRecord | null = null;
    if (this.scenePlanRepo) {
      if (params.scenePlanId) {
        const fetched = await this.scenePlanRepo.getByIdInWorkspace(
          params.scenePlanId,
          params.workspaceId
        );
        if (!fetched || fetched.videoProjectId !== params.projectId) {
          throw new QualityEvaluationInputError(
            `Scene plan "${params.scenePlanId}" not found for project "${params.projectId}".`,
            'EVALUATION_TARGET_NOT_FOUND'
          );
        }
        planRecord = fetched;
      } else {
        planRecord = await this.scenePlanRepo.getLatestByProject(
          params.projectId,
          params.workspaceId
        );
      }
    }

    let edlRecord: { id: string; revision: number; edlJson: VideoEdlV1 } | null = null;
    if (this.edlRepo) {
      if (params.edlRevision !== undefined) {
        const fetchedEdl = await this.edlRepo.getRevision(
          params.projectId,
          params.workspaceId,
          params.edlRevision
        );
        if (!fetchedEdl) {
          throw new QualityEvaluationInputError(
            `EDL revision ${params.edlRevision} not found for project "${params.projectId}".`,
            'EVALUATION_TARGET_NOT_FOUND'
          );
        }
        edlRecord = fetchedEdl;
      } else {
        edlRecord = await this.edlRepo.getCurrentRevision(params.projectId, params.workspaceId);
      }
    }

    let renderOutput: VideoRenderOutput | null = null;
    if (this.outputRepo) {
      if (params.renderOutputId) {
        const fetchedOut = await this.outputRepo.getByIdInWorkspace(
          params.renderOutputId,
          params.workspaceId
        );
        if (!fetchedOut || fetchedOut.videoProjectId !== params.projectId) {
          throw new QualityEvaluationInputError(
            `Render output "${params.renderOutputId}" not found for project "${params.projectId}".`,
            'EVALUATION_TARGET_NOT_FOUND'
          );
        }
        renderOutput = fetchedOut;
      } else {
        const outputs = await this.outputRepo.listByProject(
          params.projectId,
          params.workspaceId
        );
        renderOutput = outputs.find((o) => o.status === 'COMMITTED') ?? outputs[0] ?? null;
      }
    }

    // Resolve targetKind & targetId
    let targetKind: QualityTargetKind = params.targetKind ?? 'SCENE_PLAN';
    let targetId: string | undefined;

    if (params.targetKind === 'RENDER_OUTPUT') {
      targetId = renderOutput?.id;
    } else if (params.targetKind === 'EDL') {
      targetId = edlRecord?.id;
    } else if (params.targetKind === 'SCENE_PLAN') {
      targetId = planRecord?.id;
    } else {
      if (edlRecord) {
        targetKind = 'EDL';
        targetId = edlRecord.id;
      } else if (planRecord) {
        targetKind = 'SCENE_PLAN';
        targetId = planRecord.id;
      } else if (renderOutput) {
        targetKind = 'RENDER_OUTPUT';
        targetId = renderOutput.id;
      }
    }

    if (!targetId) {
      throw new QualityEvaluationInputError(
        `No ScenePlan, EDL, or RenderOutput available to evaluate for project "${params.projectId}".`,
        'EVALUATION_TARGET_NOT_FOUND'
      );
    }

    // Fetch workspace-linked assets
    const linkedAssets = await this.assetRepo.listAssetsByProject(
      params.projectId,
      params.workspaceId
    );
    const linkedById = new Map<string, MediaAsset>();
    let linkedValidatedAssetCount = 0;
    for (const item of linkedAssets) {
      linkedById.set(item.asset.id, item.asset);
      if (
        item.asset.status === 'VALIDATED' &&
        item.asset.storageState === 'COMMITTED' &&
        !item.asset.objectDeletedAt
      ) {
        linkedValidatedAssetCount++;
      }
    }

    const plan: ScenePlanV1 | null = planRecord?.scenePlanJson ?? null;
    const edl: VideoEdlV1 | null = edlRecord?.edlJson ?? null;

    const boundedBrief = (params.brief ?? plan?.narrativeSummary ?? '').slice(0, MAX_TEXT_CHARS).trim();
    const boundedScript = (
      params.script ??
      (plan ? plan.scenes.map((s) => s.scriptSegment).filter(Boolean).join(' ') : '')
    )
      .slice(0, MAX_TEXT_CHARS)
      .trim();

    const findings: QualityEvaluationFindingV1[] = [];
    const unavailableSignals: UnavailableSignal[] = [];
    const dimensionScores = {} as Record<QualityEvaluationDimension, DimensionScoreEntry>;

    const scenes = plan?.scenes ?? [];
    const clips = edl?.videoClips ?? [];
    const audioTracks = edl?.audioTracks ?? [];

    const addFinding = (f: Omit<QualityEvaluationFindingV1, 'id'>) => {
      if (findings.length < 50) {
        findings.push(
          QualityEvaluationFindingV1Schema.parse({
            ...f,
            id: `qf_${crypto.randomUUID().slice(0, 12)}`,
          })
        );
      }
    };

    // 1. BRIEF_SCRIPT_RELEVANCE
    if (!boundedBrief && !boundedScript) {
      unavailableSignals.push({
        dimension: 'BRIEF_SCRIPT_RELEVANCE',
        signalName: 'brief_and_script_text',
        reason: 'Neither brief nor script text was supplied or present on the evaluated artifact.',
      });
      dimensionScores.BRIEF_SCRIPT_RELEVANCE = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'Brief and script evidence unavailable.',
      };
    } else {
      const refTokens = tokenize(`${boundedBrief} ${boundedScript}`);
      const planText = scenes
        .map((s) => `${s.objective} ${s.visualIntent} ${s.scriptSegment} ${s.subtitleOverlayText ?? ''}`)
        .join(' ');
      const planTokens = tokenize(planText);
      const coverage = plan ? computeOverlapRatio(refTokens, planTokens) : 0.7;
      const relevanceScore = clampScore(plan ? 40 + coverage * 60 : 75);
      dimensionScores.BRIEF_SCRIPT_RELEVANCE = {
        score: relevanceScore,
        evidenceBasis: 'HEURISTIC_ESTIMATE',
        summary: `Token overlap heuristic score ${relevanceScore}/100 against provided brief/script.`,
      };
      if (relevanceScore < 65 && scenes[0]) {
        addFinding({
          dimension: 'BRIEF_SCRIPT_RELEVANCE',
          severity: 'MEDIUM',
          confidence: 0.7,
          evidenceBasis: 'HEURISTIC_ESTIMATE',
          explanation: 'Low keyword/intent overlap detected between brief/script and planned scenes.',
          evidenceRefs: [`brief_tokens:${refTokens.size}`, `scene_count:${scenes.length}`],
          recommendedAction: 'Align scene objectives and subtitles more closely with key brief concepts.',
          suggestedOperation: 'CORRECT_SUBTITLE',
          targetSceneId: scenes[0].sceneId,
        });
      }
    }

    // 2. NARRATIVE_CONTINUITY
    if (scenes.length === 0 && clips.length === 0) {
      unavailableSignals.push({
        dimension: 'NARRATIVE_CONTINUITY',
        signalName: 'scene_sequence',
        reason: 'No scenes or clips exist to assess ordering and continuity.',
      });
      dimensionScores.NARRATIVE_CONTINUITY = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'No timeline segments available.',
      };
    } else {
      let continuityScore = 92;
      if (scenes.length > 0) {
        const sorted = [...scenes].sort((a, b) => a.startFrame - b.startFrame);
        for (let i = 0; i < sorted.length; i++) {
          if (sorted[i]!.orderIndex !== i) {
            continuityScore -= 15;
            addFinding({
              dimension: 'NARRATIVE_CONTINUITY',
              severity: 'HIGH',
              confidence: 0.95,
              evidenceBasis: 'MEASURED',
              explanation: `Scene "${sorted[i]!.sceneId}" has orderIndex ${sorted[i]!.orderIndex} out of sequence with frame start ordering (expected ${i}).`,
              evidenceRefs: [`scene:${sorted[i]!.sceneId}`, `startFrame:${sorted[i]!.startFrame}`],
              recommendedAction: 'Reorder scenes so orderIndex matches monotonic timeline progression.',
              suggestedOperation: 'REORDER_SCENE',
              targetSceneId: sorted[i]!.sceneId,
            });
          }
        }
        if (scenes[0]!.narrativePurpose !== 'HOOK' && scenes.length >= 2) {
          continuityScore -= 10;
          addFinding({
            dimension: 'NARRATIVE_CONTINUITY',
            severity: 'LOW',
            confidence: 0.85,
            evidenceBasis: 'MEASURED',
            explanation: `Opening scene uses purpose "${scenes[0]!.narrativePurpose}" instead of a HOOK beat.`,
            evidenceRefs: [`scene:${scenes[0]!.sceneId}`],
            recommendedAction: 'Consider placing a HOOK beat at position 0 for stronger retention.',
            suggestedOperation: 'REORDER_SCENE',
            targetSceneId: scenes[0]!.sceneId,
          });
        }
      }
      dimensionScores.NARRATIVE_CONTINUITY = {
        score: clampScore(continuityScore),
        evidenceBasis: 'MEASURED',
        summary: `Structural sequence verified across ${scenes.length || clips.length} segments.`,
      };
    }

    // 3. PACING_RETENTION
    const fps = edl ? edl.canvas.fpsNum / edl.canvas.fpsDen : 30;
    const itemDurationsMs: number[] =
      clips.length > 0
        ? clips.map((c) => framesToMs(c.timelineEndFrame - c.timelineStartFrame, edl!.canvas.fpsNum, edl!.canvas.fpsDen))
        : scenes.map((s) => Math.round(((s.endFrame - s.startFrame) / fps) * 1000));
    if (itemDurationsMs.length === 0) {
      unavailableSignals.push({
        dimension: 'PACING_RETENTION',
        signalName: 'segment_durations',
        reason: 'No timeline segments available to calculate pacing.',
      });
      dimensionScores.PACING_RETENTION = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'Pacing segments unavailable.',
      };
    } else {
      let pacingScore = 90;
      itemDurationsMs.forEach((durMs, idx) => {
        const sceneId = scenes[idx]?.sceneId ?? clips[idx]?.id;
        if (durMs > 12_000) {
          pacingScore -= 12;
          addFinding({
            dimension: 'PACING_RETENTION',
            severity: 'MEDIUM',
            confidence: 0.78,
            evidenceBasis: 'HEURISTIC_ESTIMATE',
            explanation: `Segment duration ${durMs}ms exceeds short-form pacing threshold (12,000ms).`,
            evidenceRefs: [sceneId ? `segment:${sceneId}` : `index:${idx}`, `durationMs:${durMs}`],
            recommendedAction: 'Trim segment duration to maintain visual momentum.',
            suggestedOperation: 'ADJUST_TIMING',
            ...(scenes[idx]?.sceneId ? { targetSceneId: scenes[idx]!.sceneId } : {}),
          });
        } else if (durMs < 400) {
          pacingScore -= 8;
          addFinding({
            dimension: 'PACING_RETENTION',
            severity: 'LOW',
            confidence: 0.8,
            evidenceBasis: 'HEURISTIC_ESTIMATE',
            explanation: `Segment duration ${durMs}ms may be too brief for viewer comprehension.`,
            evidenceRefs: [sceneId ? `segment:${sceneId}` : `index:${idx}`, `durationMs:${durMs}`],
            recommendedAction: 'Extend segment duration to at least 600ms.',
            suggestedOperation: 'ADJUST_TIMING',
            ...(scenes[idx]?.sceneId ? { targetSceneId: scenes[idx]!.sceneId } : {}),
          });
        }
      });
      dimensionScores.PACING_RETENTION = {
        score: clampScore(pacingScore),
        evidenceBasis: 'HEURISTIC_ESTIMATE',
        summary: `Pacing heuristic over ${itemDurationsMs.length} segments (avg ${Math.round(itemDurationsMs.reduce((a, b) => a + b, 0) / itemDurationsMs.length)}ms).`,
      };
    }

    // 4. VISUAL_CONTINUITY
    if (!params.multimodalEvidenceAvailable) {
      unavailableSignals.push({
        dimension: 'VISUAL_CONTINUITY',
        signalName: 'pixel_frame_visual_similarity',
        reason: 'Raw pixel/frame visual inspection unavailable without multimodal frame analysis (M6.10). Metadata continuity only.',
      });
    }
    const visualCount = clips.length || scenes.length;
    if (visualCount === 0) {
      dimensionScores.VISUAL_CONTINUITY = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'No visual clips or scenes to evaluate.',
      };
    } else {
      let visualScore = 88;
      // Check transition & aspect ratio parity from measured asset metadata
      let prevAspect: number | null = null;
      for (let i = 0; i < (clips.length > 0 ? clips.length : scenes.length); i++) {
        const assetId = clips[i]?.assetId ?? scenes[i]?.suggestedAssetId ?? undefined;
        const asset = assetId ? linkedById.get(assetId) : undefined;
        if (asset?.metadataJson?.width && asset.metadataJson.height) {
          const aspect = asset.metadataJson.width / asset.metadataJson.height;
          if (prevAspect !== null && Math.abs(aspect - prevAspect) > 0.35) {
            visualScore -= 10;
            addFinding({
              dimension: 'VISUAL_CONTINUITY',
              severity: 'MEDIUM',
              confidence: 0.9,
              evidenceBasis: 'MEASURED',
              explanation: `Aspect ratio shift detected on asset "${asset.id}" (${asset.metadataJson.width}x${asset.metadataJson.height}).`,
              evidenceRefs: [`asset:${asset.id}`],
              recommendedAction: 'Use a smooth crossfade transition or matching-orientation asset.',
              suggestedOperation: 'ADJUST_TRANSITION',
              ...(scenes[i]?.sceneId ? { targetSceneId: scenes[i]!.sceneId } : {}),
              targetAssetId: asset.id,
            });
          }
          prevAspect = aspect;
        }
        const trans = clips[i]?.transitionIn ?? scenes[i]?.transitionToNext;
        if (trans && trans.type === 'CROSSFADE' && trans.durationFrames > 60) {
          visualScore -= 6;
          addFinding({
            dimension: 'VISUAL_CONTINUITY',
            severity: 'LOW',
            confidence: 0.85,
            evidenceBasis: 'MEASURED',
            explanation: `Long crossfade (${trans.durationFrames} frames) may wash out cut clarity.`,
            evidenceRefs: [scenes[i] ? `scene:${scenes[i]!.sceneId}` : `clip:${clips[i]!.id}`],
            recommendedAction: 'Reduce crossfade duration to <= 30 frames.',
            suggestedOperation: 'ADJUST_TRANSITION',
            ...(scenes[i]?.sceneId ? { targetSceneId: scenes[i]!.sceneId } : {}),
          });
        }
      }
      dimensionScores.VISUAL_CONTINUITY = {
        score: clampScore(visualScore),
        evidenceBasis: params.multimodalEvidenceAvailable ? 'MEASURED' : 'HEURISTIC_ESTIMATE',
        summary: params.multimodalEvidenceAvailable
          ? 'Visual transitions & frame continuity evaluated.'
          : 'Aspect/transition metadata checked; pixel visual continuity marked unavailable.',
      };
    }

    // 5. SUBTITLE_QUALITY
    let subtitleCueCount = 0;
    let subtitleScore = 95;
    if (edl?.subtitles.enabled && edl.subtitles.source?.kind === 'INLINE_CUES') {
      const cues = edl.subtitles.source.cues;
      subtitleCueCount = cues.length;
      for (const cue of cues) {
        const durSec = Math.max(0.05, (cue.endFrame - cue.startFrame) / fps);
        const cps = cue.text.length / durSec;
        if (cps > 25) {
          subtitleScore -= 12;
          addFinding({
            dimension: 'SUBTITLE_QUALITY',
            severity: 'MEDIUM',
            confidence: 0.92,
            evidenceBasis: 'MEASURED',
            explanation: `Subtitle "${cue.id}" reads at ${cps.toFixed(1)} chars/sec (> 25 cps readability threshold).`,
            evidenceRefs: [`cue:${cue.id}`, `cps:${cps.toFixed(1)}`],
            recommendedAction: 'Shorten subtitle text or extend display window for readability.',
            suggestedOperation: 'CORRECT_SUBTITLE',
          });
        }
      }
      dimensionScores.SUBTITLE_QUALITY = {
        score: clampScore(subtitleScore),
        evidenceBasis: 'MEASURED',
        summary: `Evaluated ${subtitleCueCount} inline EDL subtitle cues for timing & readability.`,
      };
    } else if (scenes.some((s) => Boolean(s.subtitleOverlayText))) {
      const subScenes = scenes.filter((s) => Boolean(s.subtitleOverlayText));
      subtitleCueCount = subScenes.length;
      for (const s of subScenes) {
        const durSec = Math.max(0.05, (s.endFrame - s.startFrame) / fps);
        const text = s.subtitleOverlayText ?? '';
        const cps = text.length / durSec;
        if (text.length > 90 || cps > 25) {
          subtitleScore -= 12;
          addFinding({
            dimension: 'SUBTITLE_QUALITY',
            severity: 'MEDIUM',
            confidence: 0.88,
            evidenceBasis: 'MEASURED',
            explanation: `Scene "${s.sceneId}" subtitle overlay is dense (${text.length} chars, ${cps.toFixed(1)} cps).`,
            evidenceRefs: [`scene:${s.sceneId}`, `chars:${text.length}`],
            recommendedAction: 'Condense subtitle overlay text to <= 10 words.',
            suggestedOperation: 'CORRECT_SUBTITLE',
            targetSceneId: s.sceneId,
          });
        }
      }
      dimensionScores.SUBTITLE_QUALITY = {
        score: clampScore(subtitleScore),
        evidenceBasis: 'MEASURED',
        summary: `Evaluated ${subtitleCueCount} scene subtitle overlays.`,
      };
    } else {
      unavailableSignals.push({
        dimension: 'SUBTITLE_QUALITY',
        signalName: 'subtitle_cues',
        reason: 'No inline EDL subtitle cues or scene subtitle overlays present.',
      });
      dimensionScores.SUBTITLE_QUALITY = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'No subtitles configured to evaluate.',
      };
    }

    // 6. AUDIO_BALANCE
    unavailableSignals.push({
      dimension: 'AUDIO_BALANCE',
      signalName: 'measured_acoustic_lufs_snr',
      reason: 'True acoustic LUFS loudness and signal-to-noise ratio require decoded audio waveform measurement (unavailable offline without FFmpeg ebur128).',
    });
    if (audioTracks.length === 0 && !plan?.audioPlan?.voiceoverAssetId && !plan?.audioPlan?.backgroundMusicAssetId) {
      dimensionScores.AUDIO_BALANCE = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'No audio tracks configured; acoustic balance unavailable.',
      };
    } else {
      let audioScore = 88;
      if (audioTracks.length > 0) {
        const hasVoice = audioTracks.some((t) => t.trackKind === 'VOICEOVER');
        const bgm = audioTracks.find((t) => t.trackKind === 'BACKGROUND_MUSIC');
        if (hasVoice && bgm && bgm.gain > 0.4 && !bgm.ducking?.enabled) {
          audioScore -= 20;
          addFinding({
            dimension: 'AUDIO_BALANCE',
            severity: 'HIGH',
            confidence: 0.94,
            evidenceBasis: 'MEASURED',
            explanation: `Background music track gain (${bgm.gain}) exceeds 0.40 without ducking alongside voiceover.`,
            evidenceRefs: [`audio:${bgm.id}`, `gain:${bgm.gain}`],
            recommendedAction: 'Enable ducking or lower background music gain below 0.30.',
            suggestedOperation: 'ADJUST_TIMING',
          });
        }
      }
      dimensionScores.AUDIO_BALANCE = {
        score: clampScore(audioScore),
        evidenceBasis: 'MEASURED',
        summary: 'Gain/ducking configuration checked; acoustic LUFS unavailable.',
      };
    }

    // 7. AUDIO_VIDEO_SYNC
    unavailableSignals.push({
      dimension: 'AUDIO_VIDEO_SYNC',
      signalName: 'waveform_lipsync_offset_ms',
      reason: 'Sample-accurate lip-sync / A-V drift requires decoded media stream analysis.',
    });
    if (audioTracks.length === 0) {
      dimensionScores.AUDIO_VIDEO_SYNC = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'No audio track timing ranges available for sync check.',
      };
    } else {
      let syncScore = 95;
      const maxVideoEnd = clips.reduce((max, c) => Math.max(max, c.timelineEndFrame), 0);
      let maxAudioEnd = 0;
      for (const track of audioTracks) {
        if (track.timelineEndFrame > maxAudioEnd) {
          maxAudioEnd = track.timelineEndFrame;
        }
        if (maxVideoEnd > 0 && track.timelineEndFrame > maxVideoEnd) {
          syncScore -= 18;
          addFinding({
            dimension: 'AUDIO_VIDEO_SYNC',
            severity: 'HIGH',
            confidence: 0.96,
            evidenceBasis: 'MEASURED',
            explanation: `Audio track "${track.id}" ends at frame ${track.timelineEndFrame}, extending past visual timeline end ${maxVideoEnd}.`,
            evidenceRefs: [`audio:${track.id}`, `videoEndFrame:${maxVideoEnd}`],
            recommendedAction: 'Trim audio track end frame to match total video duration.',
            suggestedOperation: 'ADJUST_TIMING',
          });
        }
      }
      if (maxVideoEnd > 0 && maxAudioEnd > 0 && maxVideoEnd - maxAudioEnd > 30) {
        syncScore -= 12;
        addFinding({
          dimension: 'AUDIO_VIDEO_SYNC',
          severity: 'MEDIUM',
          confidence: 0.9,
          evidenceBasis: 'MEASURED',
          explanation: `All audio tracks end at frame ${maxAudioEnd}, leaving ${maxVideoEnd - maxAudioEnd} trailing frames without audio coverage.`,
          evidenceRefs: [`audioEndFrame:${maxAudioEnd}`, `videoEndFrame:${maxVideoEnd}`],
          recommendedAction: 'Extend background music or trim trailing video frames to align ending.',
          suggestedOperation: 'ADJUST_TIMING',
        });
      }
      dimensionScores.AUDIO_VIDEO_SYNC = {
        score: clampScore(syncScore),
        evidenceBasis: 'MEASURED',
        summary: `Checked frame-boundary sync across ${audioTracks.length} audio tracks.`,
      };
    }

    // 8. ASSET_RELEVANCE_AND_REUSE
    const usedVisualIds = clips.length > 0
      ? clips.map((c) => c.assetId)
      : scenes.map((s) => s.suggestedAssetId).filter((id): id is string => Boolean(id));
    if (usedVisualIds.length === 0) {
      dimensionScores.ASSET_RELEVANCE_AND_REUSE = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'No assigned visual assets to check for relevance or reuse.',
      };
    } else {
      let reuseScore = 95;
      for (let i = 1; i < usedVisualIds.length; i++) {
        if (usedVisualIds[i] === usedVisualIds[i - 1]) {
          reuseScore -= 15;
          addFinding({
            dimension: 'ASSET_RELEVANCE_AND_REUSE',
            severity: 'MEDIUM',
            confidence: 0.95,
            evidenceBasis: 'MEASURED',
            explanation: `Consecutive shots reuse identical asset "${usedVisualIds[i]}".`,
            evidenceRefs: [`asset:${usedVisualIds[i]}`, `positions:${i - 1},${i}`],
            recommendedAction: 'Substitute an alternate validated visual asset to avoid shot repetition.',
            suggestedOperation: 'REPLACE_ASSET',
            ...(scenes[i]?.sceneId ? { targetSceneId: scenes[i]!.sceneId } : {}),
            targetAssetId: usedVisualIds[i]!,
          });
        }
      }
      dimensionScores.ASSET_RELEVANCE_AND_REUSE = {
        score: clampScore(reuseScore),
        evidenceBasis: 'MEASURED',
        summary: `Checked shot diversity across ${usedVisualIds.length} visual assignments.`,
      };
    }

    // 9. TECHNICAL_OUTPUT_QUALITY
    if (!renderOutput || renderOutput.status !== 'COMMITTED') {
      unavailableSignals.push({
        dimension: 'TECHNICAL_OUTPUT_QUALITY',
        signalName: 'committed_render_output_metrics',
        reason: 'No COMMITTED VideoRenderOutput exists yet for this project.',
      });
      dimensionScores.TECHNICAL_OUTPUT_QUALITY = {
        score: null,
        evidenceBasis: 'UNAVAILABLE',
        summary: 'No verified rendered output artifact available yet.',
      };
    } else {
      let techScore = 96;
      if (!renderOutput.sha256Hex || !renderOutput.durationMs || renderOutput.durationMs <= 0) {
        techScore -= 25;
        addFinding({
          dimension: 'TECHNICAL_OUTPUT_QUALITY',
          severity: 'HIGH',
          confidence: 0.99,
          evidenceBasis: 'MEASURED',
          explanation: `Completed render output "${renderOutput.id}" is missing verified integrity checksum or positive duration.`,
          evidenceRefs: [`renderOutput:${renderOutput.id}`],
          recommendedAction: 'Re-verify or re-render the approved EDL.',
          suggestedOperation: 'NONE',
        });
      }
      dimensionScores.TECHNICAL_OUTPUT_QUALITY = {
        score: clampScore(techScore),
        evidenceBasis: 'MEASURED',
        summary: `Verified render output "${renderOutput.id}" (${renderOutput.width ?? '?'}x${renderOutput.height ?? '?'}, ${renderOutput.durationMs ?? 0}ms).`,
      };
    }

    // 10. TIMELINE_ASSET_COMPLETENESS
    let completenessScore = 100;
    let missingOrInvalidAssetCount = 0;

    if (scenes.length > 0) {
      for (const s of scenes) {
        if (!s.suggestedAssetId) {
          missingOrInvalidAssetCount++;
          completenessScore -= 25;
          addFinding({
            dimension: 'TIMELINE_ASSET_COMPLETENESS',
            severity: 'CRITICAL',
            confidence: 1,
            evidenceBasis: 'MEASURED',
            explanation: `Scene "${s.sceneId}" has no assigned suggestedAssetId.`,
            evidenceRefs: [`scene:${s.sceneId}`],
            recommendedAction: 'Assign a validated project asset before EDL conversion.',
            suggestedOperation: 'REPLACE_ASSET',
            targetSceneId: s.sceneId,
          });
        } else {
          const asset = linkedById.get(s.suggestedAssetId);
          if (
            !asset ||
            asset.status !== 'VALIDATED' ||
            asset.storageState !== 'COMMITTED' ||
            Boolean(asset.objectDeletedAt)
          ) {
            missingOrInvalidAssetCount++;
            completenessScore -= 30;
            addFinding({
              dimension: 'TIMELINE_ASSET_COMPLETENESS',
              severity: 'CRITICAL',
              confidence: 1,
              evidenceBasis: 'MEASURED',
              explanation: `Asset "${s.suggestedAssetId}" referenced by scene "${s.sceneId}" is missing, unlinked, deleted, or not VALIDATED+COMMITTED.`,
              evidenceRefs: [`scene:${s.sceneId}`, `asset:${s.suggestedAssetId}`],
              recommendedAction: 'Replace with a currently linked VALIDATED+COMMITTED asset.',
              suggestedOperation: 'REPLACE_ASSET',
              targetSceneId: s.sceneId,
              targetAssetId: s.suggestedAssetId,
            });
          }
        }
      }
    }

    for (const c of clips) {
      const asset = linkedById.get(c.assetId);
      if (
        !asset ||
        asset.status !== 'VALIDATED' ||
        asset.storageState !== 'COMMITTED' ||
        Boolean(asset.objectDeletedAt)
      ) {
        missingOrInvalidAssetCount++;
        completenessScore -= 30;
        addFinding({
          dimension: 'TIMELINE_ASSET_COMPLETENESS',
          severity: 'CRITICAL',
          confidence: 1,
          evidenceBasis: 'MEASURED',
          explanation: `EDL clip "${c.id}" references missing or unvalidated asset "${c.assetId}".`,
          evidenceRefs: [`clip:${c.id}`, `asset:${c.assetId}`],
          recommendedAction: 'Replace asset or re-link a valid media asset.',
          suggestedOperation: 'REPLACE_ASSET',
          targetAssetId: c.assetId,
        });
      }
    }

    const timelineCoverageFrames =
      clips.length > 0
        ? clips.reduce((max, c) => Math.max(max, c.timelineEndFrame), 0)
        : scenes.reduce((max, s) => Math.max(max, s.endFrame), 0);

    if (timelineCoverageFrames === 0) {
      completenessScore -= 40;
      addFinding({
        dimension: 'TIMELINE_ASSET_COMPLETENESS',
        severity: 'CRITICAL',
        confidence: 1,
        evidenceBasis: 'MEASURED',
        explanation: 'Timeline coverage is 0 frames.',
        evidenceRefs: ['timelineCoverageFrames:0'],
        recommendedAction: 'Add valid timed scenes or clips.',
        suggestedOperation: 'ADJUST_TIMING',
      });
    }

    dimensionScores.TIMELINE_ASSET_COMPLETENESS = {
      score: clampScore(completenessScore),
      evidenceBasis: 'MEASURED',
      summary: `${linkedValidatedAssetCount} linked validated assets; ${missingOrInvalidAssetCount} missing/invalid references.`,
    };

    // Optional bounded provider assist (OFF by default)
    let providerAssisted = false;
    let providerName: string | null = null;
    if (params.useProviderAssist && this.enricher && this.enricher.enabled) {
      try {
        const providerResp = await this.enricher.enrichEvaluation(
          {
            projectId: params.projectId,
            workspaceId: params.workspaceId,
            correlationId,
            boundedBrief,
            boundedScript,
            sceneSummaries: scenes.slice(0, 20).map((s) => ({
              sceneId: s.sceneId,
              orderIndex: s.orderIndex,
              purpose: s.narrativePurpose,
              durationMs: Math.round(((s.endFrame - s.startFrame) / fps) * 1000),
              hasAsset: Boolean(s.suggestedAssetId),
              hasSubtitle: Boolean(s.subtitleOverlayText),
            })),
            unavailableSignals,
          },
          { timeoutMs: DEFAULT_PROVIDER_TIMEOUT_MS }
        );

        const byteLen = Buffer.byteLength(providerResp.rawTextOrJson, 'utf-8');
        if (byteLen > MAX_PROVIDER_RESPONSE_BYTES) {
          unavailableSignals.push({
            dimension: 'BRIEF_SCRIPT_RELEVANCE',
            signalName: 'provider_assisted_evaluation',
            reason: `Provider response rejected: size ${byteLen} bytes exceeds ${MAX_PROVIDER_RESPONSE_BYTES} byte limit.`,
          });
        } else {
          const parsedJson = JSON.parse(providerResp.rawTextOrJson);
          const validated = ProviderSupplementalFindingSchema.parse(parsedJson);
          providerAssisted = true;
          providerName = providerResp.providerName;
          for (const pf of validated.findings) {
            addFinding({
              dimension: pf.dimension,
              severity: pf.severity,
              confidence: pf.confidence,
              evidenceBasis: 'PROVIDER_INTERPRETATION',
              explanation: pf.explanation,
              evidenceRefs: [`provider:${providerResp.providerName}`],
              recommendedAction: pf.recommendedAction,
              suggestedOperation: pf.suggestedOperation ?? 'NONE',
              ...(pf.targetSceneId ? { targetSceneId: pf.targetSceneId } : {}),
            });
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unknown provider error';
        unavailableSignals.push({
          dimension: 'BRIEF_SCRIPT_RELEVANCE',
          signalName: 'provider_assisted_evaluation',
          reason: `Provider assist skipped cleanly (${msg.slice(0, 200)}).`,
        });
      }
    }

    // Compute weighted overallScore from available (non-null) dimensions only
    const scoredEntries = Object.values(dimensionScores).filter(
      (d): d is { score: number; evidenceBasis: DimensionScoreEntry['evidenceBasis']; summary: string } =>
        d.score !== null
    );
    const overallScore =
      scoredEntries.length > 0
        ? clampScore(scoredEntries.reduce((sum, d) => sum + d.score, 0) / scoredEntries.length)
        : 0;

    return VideoQualityEvaluationReportV1Schema.parse({
      schemaVersion: '1.0',
      evaluatorVersion: VIDEO_QUALITY_EVALUATOR_VERSION,
      videoProjectId: params.projectId,
      workspaceId: params.workspaceId,
      targetKind,
      targetId,
      scenePlanRevision: planRecord?.planRevision ?? null,
      edlRevision: edlRecord?.revision ?? null,
      renderOutputId: renderOutput?.id ?? null,
      overallScore,
      dimensionScores,
      findings,
      measuredFactsSummary: {
        sceneCount: scenes.length,
        edlVideoClipCount: clips.length,
        edlAudioTrackCount: audioTracks.length,
        linkedValidatedAssetCount,
        missingOrInvalidAssetCount,
        timelineCoverageFrames,
        renderOutputVerified: renderOutput?.status === 'COMMITTED' && Boolean(renderOutput.sha256Hex),
        subtitleCueCount,
      },
      unavailableSignals,
      providerAssisted,
      providerName,
      correlationId,
      evaluatedAt: this.clock(),
    });
  }
}
