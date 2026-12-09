import crypto from 'node:crypto';
import {
  EDL_PROFILE_DEFAULTS,
  ScenePlanV1Schema,
  VideoEdlV1Schema,
  framesToMs,
  msToFrames,
  normalizeRationalFps,
  type EdlAudioTrackV1,
  type EdlProfile,
  type EdlSubtitleCueV1,
  type EdlVideoClipV1,
  type MediaAsset,
  type ScenePlanV1,
  type VideoEdlV1,
} from '@infloura/schemas';
import type { IMediaAssetRepository } from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import { DEFAULT_SAFE_ZONE } from '../subtitles/generator.js';
import { VideoEdlCompiler, type CompiledEdlPlan } from '../compiler/edl-compiler.js';

export class ScenePlanToEdlConversionError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'SCENE_PLAN_INVALID'
      | 'SCENE_MISSING_ASSET'
      | 'ASSET_NOT_LINKED'
      | 'ASSET_NOT_VALIDATED'
      | 'UNSUPPORTED_ASSET_KIND'
      | 'SOURCE_DURATION_EXCEEDED'
      | 'CONVERSION_VALIDATION_FAILED'
  ) {
    super(message);
    this.name = 'ScenePlanToEdlConversionError';
  }
}

export interface ConvertScenePlanToEdlParams {
  scenePlan: ScenePlanV1;
  projectId: string;
  workspaceId: string;
  targetEdlRevision: number;
  profileOverride?: EdlProfile | undefined;
}

export interface ScenePlanToEdlConversionResult {
  candidateEdl: VideoEdlV1;
  compiledPlan: CompiledEdlPlan;
  canonicalEdlHash: string;
}

function sortJsonCanonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonCanonical);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = sortJsonCanonical((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

function resolveSourceTimebase(
  asset: MediaAsset,
  projectFpsNum: number,
  projectFpsDen: number
): { sourceFpsNum: number; sourceFpsDen: number } {
  if (asset.mediaKind === 'IMAGE') {
    return { sourceFpsNum: projectFpsNum, sourceFpsDen: projectFpsDen };
  }
  const fps = asset.metadataJson?.fps;
  if (fps && Number.isFinite(fps) && fps > 0) {
    // Handle common fractional rates accurately
    if (Math.abs(fps - 29.97) < 0.01) return { sourceFpsNum: 30000, sourceFpsDen: 1001 };
    if (Math.abs(fps - 23.976) < 0.01) return { sourceFpsNum: 24000, sourceFpsDen: 1001 };
    if (Math.abs(fps - 59.94) < 0.01) return { sourceFpsNum: 60000, sourceFpsDen: 1001 };
    if (Number.isInteger(fps)) {
      const norm = normalizeRationalFps(fps, 1);
      return { sourceFpsNum: norm.fpsNum, sourceFpsDen: norm.fpsDen };
    }
    const norm = normalizeRationalFps(Math.round(fps * 1000), 1000);
    return { sourceFpsNum: norm.fpsNum, sourceFpsDen: norm.fpsDen };
  }
  // Fallback millisecond rational timebase (safe for VFR or AUDIO assets)
  return { sourceFpsNum: 1000, sourceFpsDen: 1 };
}

/**
 * Deterministically converts an immutable ScenePlanV1 into a validated candidate VideoEdlV1
 * and dry-run validates it through M5's side-effect-free VideoEdlCompiler.
 * Never spawns FFmpeg, mutates storage, or writes to video_project_edls.
 */
export class ScenePlanToEdlConverter {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly compiler: VideoEdlCompiler;

  constructor(options: {
    assetRepo: IMediaAssetRepository;
    store: IStreamingMediaObjectStore;
  }) {
    this.assetRepo = options.assetRepo;
    this.compiler = new VideoEdlCompiler({
      assetRepo: options.assetRepo,
      store: options.store,
    });
  }

  public async convertToCandidateEdl(
    params: ConvertScenePlanToEdlParams
  ): Promise<ScenePlanToEdlConversionResult> {
    const parsedPlan = ScenePlanV1Schema.safeParse(params.scenePlan);
    if (!parsedPlan.success) {
      throw new ScenePlanToEdlConversionError(
        `Invalid ScenePlan: ${parsedPlan.error.issues.map((i) => i.message).join('; ')}`,
        'SCENE_PLAN_INVALID'
      );
    }
    const plan = parsedPlan.data;
    if (plan.projectId !== params.projectId || plan.workspaceId !== params.workspaceId) {
      throw new ScenePlanToEdlConversionError(
        'ScenePlan projectId/workspaceId does not match target project and workspace.',
        'SCENE_PLAN_INVALID'
      );
    }

    const targetProfile = params.profileOverride ?? plan.profile;
    const canvasSpec = EDL_PROFILE_DEFAULTS[targetProfile];

    // Load linked project assets in target workspace
    const linked = await this.assetRepo.listAssetsByProject(params.projectId, params.workspaceId);
    const linkedMap = new Map<string, MediaAsset>();
    for (const item of linked) {
      linkedMap.set(item.assetId, item.asset);
    }

    const resolveVerifiedLinkedAsset = (assetId: string): MediaAsset => {
      const asset = linkedMap.get(assetId);
      if (!asset) {
        throw new ScenePlanToEdlConversionError(
          `Asset "${assetId}" is not linked to project "${params.projectId}" in workspace "${params.workspaceId}".`,
          'ASSET_NOT_LINKED'
        );
      }
      if (asset.status !== 'VALIDATED' || asset.storageState !== 'COMMITTED') {
        throw new ScenePlanToEdlConversionError(
          `Asset "${assetId}" must be VALIDATED + COMMITTED (got ${asset.status}/${asset.storageState}).`,
          'ASSET_NOT_VALIDATED'
        );
      }
      return asset;
    };

    const sortedScenes = [...plan.scenes].sort((a, b) => a.orderIndex - b.orderIndex);
    const videoClips: EdlVideoClipV1[] = [];
    const subtitleCues: EdlSubtitleCueV1[] = [];

    let timelineCursorFrame = 0;

    for (let i = 0; i < sortedScenes.length; i++) {
      const scene = sortedScenes[i]!;
      if (!scene.suggestedAssetId) {
        throw new ScenePlanToEdlConversionError(
          `Scene "${scene.sceneId}" has no suggestedAssetId assigned. Operator must assign a verified asset before EDL conversion.`,
          'SCENE_MISSING_ASSET'
        );
      }

      const asset = resolveVerifiedLinkedAsset(scene.suggestedAssetId);
      if (asset.mediaKind !== 'VIDEO' && asset.mediaKind !== 'IMAGE') {
        throw new ScenePlanToEdlConversionError(
          `Scene "${scene.sceneId}" references unsupported visual mediaKind "${asset.mediaKind}".`,
          'UNSUPPORTED_ASSET_KIND'
        );
      }

      const sceneDurationMs = framesToMs(
        scene.endFrame - scene.startFrame,
        plan.fpsNum,
        plan.fpsDen
      );
      const clipFrames = Math.max(
        1,
        msToFrames(sceneDurationMs, canvasSpec.fpsNum, canvasSpec.fpsDen)
      );

      // Determine incoming transition from previous scene's transitionToNext
      let transitionIn: { type: 'NONE' | 'CROSSFADE'; durationFrames: number } = {
        type: 'NONE',
        durationFrames: 0,
      };
      if (i > 0) {
        const prevScene = sortedScenes[i - 1]!;
        if (prevScene.transitionToNext.type === 'CROSSFADE' && prevScene.transitionToNext.durationFrames > 0) {
          const tdMs = framesToMs(
            prevScene.transitionToNext.durationFrames,
            plan.fpsNum,
            plan.fpsDen
          );
          const tdFrames = Math.max(1, msToFrames(tdMs, canvasSpec.fpsNum, canvasSpec.fpsDen));
          const prevClip = videoClips[i - 1]!;
          const prevDur = prevClip.timelineEndFrame - prevClip.timelineStartFrame;
          if (tdFrames < prevDur && tdFrames < clipFrames) {
            transitionIn = { type: 'CROSSFADE', durationFrames: tdFrames };
          }
        }
      }

      const timelineStartFrame =
        transitionIn.type === 'CROSSFADE'
          ? Math.max(0, timelineCursorFrame - transitionIn.durationFrames)
          : timelineCursorFrame;
      const timelineEndFrame = timelineStartFrame + clipFrames;
      timelineCursorFrame = timelineEndFrame;

      const { sourceFpsNum, sourceFpsDen } = resolveSourceTimebase(
        asset,
        canvasSpec.fpsNum,
        canvasSpec.fpsDen
      );

      const timelineWindowMs = framesToMs(clipFrames, canvasSpec.fpsNum, canvasSpec.fpsDen);
      const sourceInMs = framesToMs(scene.suggestedSourceInFrame, plan.fpsNum, plan.fpsDen);
      const sourceInFrame =
        asset.mediaKind === 'IMAGE' ? 0 : msToFrames(sourceInMs, sourceFpsNum, sourceFpsDen);
      const sourceDurFrames = Math.max(1, msToFrames(timelineWindowMs, sourceFpsNum, sourceFpsDen));
      const sourceOutFrame = sourceInFrame + sourceDurFrames;

      if (asset.mediaKind === 'VIDEO' && asset.metadataJson?.durationMs !== undefined) {
        const outMs = framesToMs(sourceOutFrame, sourceFpsNum, sourceFpsDen);
        if (outMs > asset.metadataJson.durationMs + 50) {
          throw new ScenePlanToEdlConversionError(
            `Scene "${scene.sceneId}" requires ${outMs}ms from video asset "${asset.id}" (verified duration: ${asset.metadataJson.durationMs}ms).`,
            'SOURCE_DURATION_EXCEEDED'
          );
        }
      }

      videoClips.push({
        id: `clip_${scene.sceneId}`,
        assetId: asset.id,
        sourceInFrame,
        sourceOutFrame,
        sourceFpsNum,
        sourceFpsDen,
        timelineStartFrame,
        timelineEndFrame,
        scaleMode: 'COVER_CENTER',
        padColorHex: '#000000',
        transitionIn,
        clipVolume: asset.mediaKind === 'VIDEO' && asset.metadataJson?.audioCodec ? 1 : 0,
      });

      if (scene.subtitleOverlayText && scene.subtitleOverlayText.trim().length > 0) {
        // Avoid overlapping subtitle cues on crossfade seams
        const cueStart =
          subtitleCues.length > 0
            ? Math.max(timelineStartFrame, subtitleCues[subtitleCues.length - 1]!.endFrame)
            : timelineStartFrame;
        if (timelineEndFrame > cueStart) {
          subtitleCues.push({
            id: `cue_${scene.sceneId}`,
            startFrame: cueStart,
            endFrame: timelineEndFrame,
            text: scene.subtitleOverlayText.trim(),
          });
        }
      }
    }

    const totalTimelineFrames = videoClips[videoClips.length - 1]!.timelineEndFrame;
    const totalTimelineMs = framesToMs(totalTimelineFrames, canvasSpec.fpsNum, canvasSpec.fpsDen);

    const audioTracks: EdlAudioTrackV1[] = [];
    const addAudioTrack = (
      id: string,
      trackKind: EdlAudioTrackV1['trackKind'],
      assetId: string,
      gain: number,
      duckingEnabled: boolean
    ) => {
      const asset = resolveVerifiedLinkedAsset(assetId);
      if (asset.mediaKind !== 'AUDIO' && asset.mediaKind !== 'VIDEO') {
        throw new ScenePlanToEdlConversionError(
          `Audio track "${id}" references invalid mediaKind "${asset.mediaKind}".`,
          'UNSUPPORTED_ASSET_KIND'
        );
      }
      if (!asset.metadataJson?.audioCodec) {
        throw new ScenePlanToEdlConversionError(
          `Audio asset "${asset.id}" has no verified audio stream.`,
          'UNSUPPORTED_ASSET_KIND'
        );
      }
      const verifiedMs = asset.metadataJson.durationMs ?? totalTimelineMs;
      const playMs = Math.min(totalTimelineMs, verifiedMs);
      const windowFrames = Math.max(1, msToFrames(playMs, canvasSpec.fpsNum, canvasSpec.fpsDen));
      const { sourceFpsNum, sourceFpsDen } = resolveSourceTimebase(
        asset,
        canvasSpec.fpsNum,
        canvasSpec.fpsDen
      );
      const sourceOutFrame = Math.max(
        1,
        msToFrames(framesToMs(windowFrames, canvasSpec.fpsNum, canvasSpec.fpsDen), sourceFpsNum, sourceFpsDen)
      );
      const fadeFrames = Math.min(15, Math.floor(windowFrames / 4));

      audioTracks.push({
        id,
        trackKind,
        assetId: asset.id,
        sourceInFrame: 0,
        sourceOutFrame,
        sourceFpsNum,
        sourceFpsDen,
        timelineStartFrame: 0,
        timelineEndFrame: windowFrames,
        gain,
        fadeInFrames: fadeFrames,
        fadeOutFrames: fadeFrames,
        ...(trackKind === 'BACKGROUND_MUSIC'
          ? { ducking: { enabled: duckingEnabled, duckGain: 0.25 } }
          : {}),
      });
    };

    if (plan.audioPlan?.voiceoverAssetId) {
      addAudioTrack('trk_voiceover', 'VOICEOVER', plan.audioPlan.voiceoverAssetId, 1, false);
    }
    if (plan.audioPlan?.backgroundMusicAssetId) {
      addAudioTrack(
        'trk_bgm',
        'BACKGROUND_MUSIC',
        plan.audioPlan.backgroundMusicAssetId,
        0.35,
        plan.audioPlan.duckingEnabled
      );
    }

    const safeZone =
      targetProfile === 'YOUTUBE_16_9'
        ? { topMarginPx: 80, bottomMarginPx: 140, leftMarginPx: 120, rightMarginPx: 120 }
        : DEFAULT_SAFE_ZONE;

    const rawCandidate = {
      schemaVersion: '1.0' as const,
      projectId: params.projectId,
      workspaceId: params.workspaceId,
      edlRevision: params.targetEdlRevision,
      profile: targetProfile,
      canvas: {
        width: canvasSpec.width,
        height: canvasSpec.height,
        fpsNum: canvasSpec.fpsNum,
        fpsDen: canvasSpec.fpsDen,
        sar: '1:1' as const,
      },
      safeZone,
      videoClips,
      audioTracks,
      subtitles:
        subtitleCues.length > 0
          ? {
              enabled: true,
              source: { kind: 'INLINE_CUES' as const, cues: subtitleCues },
            }
          : { enabled: false },
    };

    const parsedEdl = VideoEdlV1Schema.safeParse(rawCandidate);
    if (!parsedEdl.success) {
      throw new ScenePlanToEdlConversionError(
        `Converted EDL failed schema validation: ${parsedEdl.error.issues.map((i) => i.message).join('; ')}`,
        'CONVERSION_VALIDATION_FAILED'
      );
    }

    // Dry-run compile through M5 compiler (pure/side-effect-free validation boundary)
    const compiledPlan = await this.compiler.compile({
      edl: parsedEdl.data,
      projectId: params.projectId,
      workspaceId: params.workspaceId,
    });

    const canonicalEdlHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(sortJsonCanonical(parsedEdl.data)), 'utf-8')
      .digest('hex');

    return {
      candidateEdl: parsedEdl.data,
      compiledPlan,
      canonicalEdlHash,
    };
  }
}
