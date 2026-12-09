import crypto from 'node:crypto';
import {
  VideoEdlV1Schema,
  framesToMs,
  framesToSecondsFixed,
  type MediaAsset,
  type VideoEdlV1,
} from '@infloura/schemas';
import type { IMediaAssetRepository } from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import { assertObjectKeyWorkspaceScope } from '../storage/scratch-workspace.js';
import { escapeFilterPath } from '../ffmpeg/filtergraph.js';
import { formatAssTimestamp } from '../subtitles/generator.js';

export const EDL_COMPILER_VERSION = '1.0.0';

export class EdlCompilationError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'EDL_SCHEMA_INVALID'
      | 'EDL_ASSET_NOT_FOUND'
      | 'EDL_ASSET_NOT_LINKED'
      | 'EDL_ASSET_NOT_VALIDATED'
      | 'EDL_ASSET_TRIM_OUT_OF_BOUNDS'
      | 'EDL_UNSUPPORTED_MEDIA_COMBINATION',
    public readonly retryable = false
  ) {
    super(message);
    this.name = 'EdlCompilationError';
  }
}

export interface ResolvedEdlAsset {
  asset: MediaAsset;
  storageKey: string;
  sha256Hex: string;
}

export interface CompiledExecutionInput {
  inputIndex: number;
  assetId: string;
  mediaKind: MediaAsset['mediaKind'];
  storageKey: string;
  maxBytes: number;
  preInputArgs: string[];
}

export interface CompiledEdlPlan {
  compilerVersion: string;
  compilerPlanHash: string;
  normalizedEdl: VideoEdlV1;
  totalTimelineFrames: number;
  expectedDurationMs: number;
  expectedDurationSec: string;
  resolvedAssetHashes: Record<string, string>;
  inputs: CompiledExecutionInput[];
  subtitleAssetStorageKey?: string | undefined;
  subtitleAssetMaxBytes?: number | undefined;
  logicalFilterComplex: string;
  logicalOutputArgs: string[];
  assSubtitlesContent: string | null;
  buildExecutionArgs: (params: {
    outputFilePath: string;
    subtitleFilePath?: string | undefined;
    threads?: number | undefined;
    resolvedInputPathsByKey: Map<string, string>;
  }) => string[];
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

function buildInlineAssSubtitles(edl: VideoEdlV1): string | null {
  if (!edl.subtitles.enabled || !edl.subtitles.source) {
    return null;
  }
  if (edl.subtitles.source.kind !== 'INLINE_CUES') {
    return null;
  }

  const style = edl.subtitles.style;
  if (!/^[a-zA-Z0-9 _-]+$/.test(style.fontFamily)) {
    throw new EdlCompilationError(
      'Subtitle fontFamily contains disallowed characters.',
      'EDL_SCHEMA_INVALID',
      false
    );
  }
  const toAssColor = (hex: string) => {
    const clean = hex.replace('#', '');
    const r = clean.slice(0, 2);
    const g = clean.slice(2, 4);
    const b = clean.slice(4, 6);
    return `&H00${b}${g}${r}`.toUpperCase();
  };

  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${edl.canvas.width}`,
    `PlayResY: ${edl.canvas.height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${style.fontFamily},${style.fontSizePx},${toAssColor(style.primaryColorHex)},&H000000FF,${toAssColor(style.outlineColorHex)},&H80000000,-1,0,0,0,100,100,0,0,1,3,1,${style.alignment},${edl.safeZone.leftMarginPx},${edl.safeZone.rightMarginPx},${edl.safeZone.bottomMarginPx},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  for (const cue of edl.subtitles.source.cues) {
    const startMs = framesToMs(cue.startFrame, edl.canvas.fpsNum, edl.canvas.fpsDen);
    const endMs = framesToMs(cue.endFrame, edl.canvas.fpsNum, edl.canvas.fpsDen);
    const safeText = cue.text.replace(/\r?\n/g, '\\N').replace(/[{}]/g, '');
    lines.push(
      `Dialogue: 0,${formatAssTimestamp(startMs)},${formatAssTimestamp(endMs)},Default,,0,0,0,,${safeText}`
    );
  }

  return lines.join('\n') + '\n';
}

export interface VideoEdlCompilerOptions {
  assetRepo: IMediaAssetRepository;
  store: IStreamingMediaObjectStore;
}

export class VideoEdlCompiler {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly store: IStreamingMediaObjectStore;

  constructor(options: VideoEdlCompilerOptions) {
    this.assetRepo = options.assetRepo;
    this.store = options.store;
  }

  public async compile(params: {
    edl: VideoEdlV1;
    projectId: string;
    workspaceId: string;
  }): Promise<CompiledEdlPlan> {
    // 1. Schema validation
    const parsed = VideoEdlV1Schema.safeParse(params.edl);
    if (!parsed.success) {
      throw new EdlCompilationError(
        `EDL validation failed: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
        'EDL_SCHEMA_INVALID',
        false
      );
    }
    const edl = parsed.data;
    if (edl.projectId !== params.projectId || edl.workspaceId !== params.workspaceId) {
      throw new EdlCompilationError(
        'EDL projectId/workspaceId does not match target execution context.',
        'EDL_SCHEMA_INVALID',
        false
      );
    }

    // 2. Resolve & verify linked assets in workspace
    const linkedAssets = await this.assetRepo.listAssetsByProject(params.projectId, params.workspaceId);
    const linkedMap = new Map<string, MediaAsset>();
    for (const item of linkedAssets) {
      linkedMap.set(item.assetId, item.asset);
    }

    const referencedIds = new Set<string>();
    for (const c of edl.videoClips) referencedIds.add(c.assetId);
    for (const t of edl.audioTracks) referencedIds.add(t.assetId);
    if (edl.subtitles.enabled && edl.subtitles.source?.kind === 'ASSET') {
      referencedIds.add(edl.subtitles.source.assetId);
    }

    const resolvedAssets = new Map<string, ResolvedEdlAsset>();
    const resolvedAssetHashes: Record<string, string> = {};

    for (const assetId of Array.from(referencedIds).sort()) {
      const asset = linkedMap.get(assetId);
      if (!asset) {
        const existsInWs = await this.assetRepo.getByIdInWorkspace(assetId, params.workspaceId);
        if (!existsInWs) {
          throw new EdlCompilationError(
            `Asset "${assetId}" not found in workspace "${params.workspaceId}".`,
            'EDL_ASSET_NOT_FOUND',
            false
          );
        }
        throw new EdlCompilationError(
          `Asset "${assetId}" is not linked to project "${params.projectId}".`,
          'EDL_ASSET_NOT_LINKED',
          false
        );
      }

      if (asset.status !== 'VALIDATED' || asset.storageState !== 'COMMITTED' || !asset.storageKey || !asset.sha256Hex) {
        throw new EdlCompilationError(
          `Asset "${assetId}" must be VALIDATED and COMMITTED before compilation.`,
          'EDL_ASSET_NOT_VALIDATED',
          false
        );
      }

      try {
        assertObjectKeyWorkspaceScope(asset.storageKey, params.workspaceId);
        const objHead = await this.store.head(asset.storageKey);
        if (!objHead) {
          throw new EdlCompilationError(
            `Asset "${assetId}" storage object is missing or inaccessible.`,
            'EDL_ASSET_NOT_FOUND',
            false
          );
        }
      } catch (err: unknown) {
        if (err instanceof EdlCompilationError) throw err;
        throw new EdlCompilationError(
          `Asset "${assetId}" storage object is missing or inaccessible.`,
          'EDL_ASSET_NOT_FOUND',
          false
        );
      }
      resolvedAssets.set(assetId, {
        asset,
        storageKey: asset.storageKey,
        sha256Hex: asset.sha256Hex,
      });
      resolvedAssetHashes[assetId] = asset.sha256Hex;
    }

    // 3. Verify asset kinds & source trim bounds against verified media metadata
    for (const clip of edl.videoClips) {
      const resolved = resolvedAssets.get(clip.assetId)!;
      if (resolved.asset.mediaKind !== 'VIDEO' && resolved.asset.mediaKind !== 'IMAGE') {
        throw new EdlCompilationError(
          `Video clip "${clip.id}" references "${resolved.asset.mediaKind}" asset "${clip.assetId}".`,
          'EDL_UNSUPPORTED_MEDIA_COMBINATION',
          false
        );
      }
      if (resolved.asset.mediaKind === 'VIDEO') {
        const verifiedDurMs = resolved.asset.metadataJson?.durationMs;
        const trimEndMs = framesToMs(clip.sourceOutFrame, clip.sourceFpsNum, clip.sourceFpsDen);
        if (verifiedDurMs !== undefined && trimEndMs > verifiedDurMs + 50) {
          throw new EdlCompilationError(
            `Clip "${clip.id}" sourceOutFrame (${trimEndMs}ms) exceeds verified asset duration (${verifiedDurMs}ms).`,
            'EDL_ASSET_TRIM_OUT_OF_BOUNDS',
            false
          );
        }
      }
    }

    for (const track of edl.audioTracks) {
      const resolved = resolvedAssets.get(track.assetId)!;
      if (resolved.asset.mediaKind !== 'AUDIO' && resolved.asset.mediaKind !== 'VIDEO') {
        throw new EdlCompilationError(
          `Audio track "${track.id}" references "${resolved.asset.mediaKind}" asset "${track.assetId}".`,
          'EDL_UNSUPPORTED_MEDIA_COMBINATION',
          false
        );
      }
      if (!resolved.asset.metadataJson?.audioCodec) {
        throw new EdlCompilationError(
          `Audio track "${track.id}" references asset "${track.assetId}" with no verified audio stream.`,
          'EDL_UNSUPPORTED_MEDIA_COMBINATION',
          false
        );
      }
      const verifiedDurMs = resolved.asset.metadataJson?.durationMs;
      const trimEndMs = framesToMs(track.sourceOutFrame, track.sourceFpsNum, track.sourceFpsDen);
      if (verifiedDurMs !== undefined && trimEndMs > verifiedDurMs + 50) {
        throw new EdlCompilationError(
          `Audio track "${track.id}" sourceOutFrame (${trimEndMs}ms) exceeds verified duration (${verifiedDurMs}ms).`,
          'EDL_ASSET_TRIM_OUT_OF_BOUNDS',
          false
        );
      }
    }

    // 4. Build inputs list (1 input entry per clip + 1 per audioTrack)
    const inputs: CompiledExecutionInput[] = [];
    const clipInputMap = new Map<string, number>();
    const audioInputMap = new Map<string, number>();

    for (const clip of edl.videoClips) {
      const resolved = resolvedAssets.get(clip.assetId)!;
      const inputIndex = inputs.length;
      clipInputMap.set(clip.id, inputIndex);
      const clipDurSec = framesToSecondsFixed(
        clip.timelineEndFrame - clip.timelineStartFrame,
        edl.canvas.fpsNum,
        edl.canvas.fpsDen
      );
      inputs.push({
        inputIndex,
        assetId: clip.assetId,
        mediaKind: resolved.asset.mediaKind,
        storageKey: resolved.storageKey,
        maxBytes: Math.max(resolved.asset.actualSizeBytes ?? resolved.asset.expectedSizeBytes, 1) + 65_536,
        preInputArgs:
          resolved.asset.mediaKind === 'IMAGE'
            ? ['-loop', '1', '-t', clipDurSec]
            : [],
      });
    }

    for (const track of edl.audioTracks) {
      const resolved = resolvedAssets.get(track.assetId)!;
      const inputIndex = inputs.length;
      audioInputMap.set(track.id, inputIndex);
      inputs.push({
        inputIndex,
        assetId: track.assetId,
        mediaKind: resolved.asset.mediaKind,
        storageKey: resolved.storageKey,
        maxBytes: Math.max(resolved.asset.actualSizeBytes ?? resolved.asset.expectedSizeBytes, 1) + 65_536,
        preInputArgs: [],
      });
    }

    // 5. Timeline & Filtergraph generation
    const totalTimelineFrames = edl.videoClips[edl.videoClips.length - 1]!.timelineEndFrame;
    const expectedDurationMs = framesToMs(totalTimelineFrames, edl.canvas.fpsNum, edl.canvas.fpsDen);
    const expectedDurationSec = framesToSecondsFixed(totalTimelineFrames, edl.canvas.fpsNum, edl.canvas.fpsDen);

    const filterParts: string[] = [];
    const { width, height, fpsNum, fpsDen } = edl.canvas;

    // 5a. Per-clip video normalization
    for (let i = 0; i < edl.videoClips.length; i++) {
      const clip = edl.videoClips[i]!;
      const resolved = resolvedAssets.get(clip.assetId)!;
      const inIdx = clipInputMap.get(clip.id)!;

      const scaleFilter =
        clip.scaleMode === 'COVER_CENTER'
          ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
          : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x${clip.padColorHex.replace('#', '')}`;

      if (resolved.asset.mediaKind === 'IMAGE') {
        const durSec = framesToSecondsFixed(clip.timelineEndFrame - clip.timelineStartFrame, fpsNum, fpsDen);
        filterParts.push(
          `[${inIdx}:v]trim=start=0:end=${durSec},setpts=PTS-STARTPTS,fps=fps=${fpsNum}/${fpsDen},setsar=1,${scaleFilter},format=yuv420p[v_norm_${i}]`
        );
      } else {
        const inSec = framesToSecondsFixed(clip.sourceInFrame, clip.sourceFpsNum, clip.sourceFpsDen);
        const outSec = framesToSecondsFixed(clip.sourceOutFrame, clip.sourceFpsNum, clip.sourceFpsDen);
        filterParts.push(
          `[${inIdx}:v]trim=start=${inSec}:end=${outSec},setpts=PTS-STARTPTS,fps=fps=${fpsNum}/${fpsDen},setsar=1,${scaleFilter},format=yuv420p[v_norm_${i}]`
        );
      }
    }

    // 5b. Concatenation & chained crossfades using accumulated output timeline frames
    let currentVideoLabel = '[v_norm_0]';
    if (edl.videoClips.length > 1) {
      let accumFrames = edl.videoClips[0]!.timelineEndFrame - edl.videoClips[0]!.timelineStartFrame;
      for (let i = 1; i < edl.videoClips.length; i++) {
        const clip = edl.videoClips[i]!;
        const clipDurFrames = clip.timelineEndFrame - clip.timelineStartFrame;
        const outLabel = i === edl.videoClips.length - 1 ? '[v_base]' : `[v_chain_${i}]`;

        if (clip.transitionIn.type === 'CROSSFADE') {
          const td = clip.transitionIn.durationFrames;
          const offsetFrames = accumFrames - td;
          const offsetSec = framesToSecondsFixed(offsetFrames, fpsNum, fpsDen);
          const durSec = framesToSecondsFixed(td, fpsNum, fpsDen);
          filterParts.push(
            `${currentVideoLabel}[v_norm_${i}]xfade=transition=fade:duration=${durSec}:offset=${offsetSec}${outLabel}`
          );
          accumFrames = accumFrames + clipDurFrames - td;
        } else {
          filterParts.push(`${currentVideoLabel}[v_norm_${i}]concat=n=2:v=1:a=0${outLabel}`);
          accumFrames += clipDurFrames;
        }
        currentVideoLabel = outLabel;
      }
    } else {
      filterParts.push(`${currentVideoLabel}null[v_base]`);
      currentVideoLabel = '[v_base]';
    }

    // 5c. Subtitles
    const assSubtitlesContent = buildInlineAssSubtitles(edl);
    let finalVideoLabel = '[v_out]';
    if (edl.subtitles.enabled && (assSubtitlesContent || edl.subtitles.source?.kind === 'ASSET')) {
      filterParts.push(`${currentVideoLabel}ass=__SUBTITLE_PATH__${finalVideoLabel}`);
    } else {
      filterParts.push(`${currentVideoLabel}null${finalVideoLabel}`);
    }

    // 5d. Audio mixing (silence bed + unmuted video clips + audioTracks)
    const audioLabels: string[] = [];
    filterParts.push(
      `anullsrc=r=${edl.output.audioSampleRateHz}:cl=stereo:d=${expectedDurationSec}[a_silence]`
    );
    audioLabels.push('[a_silence]');

    for (let i = 0; i < edl.videoClips.length; i++) {
      const clip = edl.videoClips[i]!;
      const resolved = resolvedAssets.get(clip.assetId)!;
      if (
        resolved.asset.mediaKind === 'VIDEO' &&
        resolved.asset.metadataJson?.audioCodec &&
        clip.clipVolume > 0
      ) {
        const inIdx = clipInputMap.get(clip.id)!;
        const inSec = framesToSecondsFixed(clip.sourceInFrame, clip.sourceFpsNum, clip.sourceFpsDen);
        const outSec = framesToSecondsFixed(clip.sourceOutFrame, clip.sourceFpsNum, clip.sourceFpsDen);
        const delayMs = framesToMs(clip.timelineStartFrame, fpsNum, fpsDen);
        const label = `[a_clip_${i}]`;
        filterParts.push(
          `[${inIdx}:a]atrim=start=${inSec}:end=${outSec},asetpts=PTS-STARTPTS,volume=${clip.clipVolume.toFixed(3)},adelay=${delayMs}|${delayMs}${label}`
        );
        audioLabels.push(label);
      }
    }

    const hasVoiceover = edl.audioTracks.some((t) => t.trackKind === 'VOICEOVER');
    for (let i = 0; i < edl.audioTracks.length; i++) {
      const track = edl.audioTracks[i]!;
      const inIdx = audioInputMap.get(track.id)!;
      const inSec = framesToSecondsFixed(track.sourceInFrame, track.sourceFpsNum, track.sourceFpsDen);
      const outSec = framesToSecondsFixed(track.sourceOutFrame, track.sourceFpsNum, track.sourceFpsDen);
      const delayMs = framesToMs(track.timelineStartFrame, fpsNum, fpsDen);
      const trackDurFrames = track.timelineEndFrame - track.timelineStartFrame;

      const effectiveGain =
        track.trackKind === 'BACKGROUND_MUSIC' && hasVoiceover && track.ducking?.enabled
          ? track.gain * track.ducking.duckGain
          : track.gain;

      const trackWindowSec = framesToSecondsFixed(trackDurFrames, fpsNum, fpsDen);
      const chain: string[] = [
        `[${inIdx}:a]atrim=start=${inSec}:end=${outSec}`,
        'asetpts=PTS-STARTPTS',
        `atrim=duration=${trackWindowSec}`,
      ];
      if (track.fadeInFrames > 0) {
        const fiSec = framesToSecondsFixed(track.fadeInFrames, fpsNum, fpsDen);
        chain.push(`afade=t=in:st=0:d=${fiSec}`);
      }
      if (track.fadeOutFrames > 0) {
        const foSec = framesToSecondsFixed(track.fadeOutFrames, fpsNum, fpsDen);
        const stSec = framesToSecondsFixed(trackDurFrames - track.fadeOutFrames, fpsNum, fpsDen);
        chain.push(`afade=t=out:st=${stSec}:d=${foSec}`);
      }
      chain.push(`volume=${effectiveGain.toFixed(3)}`);
      chain.push(`adelay=${delayMs}|${delayMs}`);
      const label = `[a_trk_${i}]`;
      filterParts.push(`${chain.join(',')}${label}`);
      audioLabels.push(label);
    }

    filterParts.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=first:dropout_transition=0,atrim=duration=${expectedDurationSec},aresample=${edl.output.audioSampleRateHz},aformat=sample_fmts=fltp:channel_layouts=stereo[a_out]`
    );

    const logicalFilterComplex = filterParts.join(';');
    const logicalOutputArgs = [
      '-map',
      finalVideoLabel,
      '-map',
      '[a_out]',
      '-c:v',
      edl.output.videoCodec,
      '-pix_fmt',
      edl.output.pixelFormat,
      '-preset',
      edl.output.preset,
      '-crf',
      String(edl.output.crf),
      '-c:a',
      edl.output.audioCodec,
      '-b:a',
      `${edl.output.audioBitrateKbps}k`,
      '-ar',
      String(edl.output.audioSampleRateHz),
      '-ac',
      String(edl.output.audioChannels),
      '-movflags',
      '+faststart',
      '-t',
      expectedDurationSec,
    ];

    const planHashPayload = sortJsonCanonical({
      compilerVersion: EDL_COMPILER_VERSION,
      normalizedEdl: edl,
      resolvedAssetHashes,
      logicalFilterComplex,
      logicalOutputArgs,
    });
    const compilerPlanHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(planHashPayload), 'utf-8')
      .digest('hex');

    const subtitleResolvedAsset =
      edl.subtitles.enabled && edl.subtitles.source?.kind === 'ASSET'
        ? resolvedAssets.get(edl.subtitles.source.assetId)
        : undefined;
    const subtitleAssetStorageKey = subtitleResolvedAsset?.storageKey;
    const subtitleAssetMaxBytes = subtitleResolvedAsset
      ? Math.max(
          subtitleResolvedAsset.asset.actualSizeBytes ?? subtitleResolvedAsset.asset.expectedSizeBytes,
          1
        ) + 65_536
      : undefined;

    const buildExecutionArgs = (execParams: {
      outputFilePath: string;
      subtitleFilePath?: string | undefined;
      threads?: number | undefined;
      resolvedInputPathsByKey: Map<string, string>;
    }): string[] => {
      const subtitleResolvedPath = subtitleAssetStorageKey
        ? execParams.resolvedInputPathsByKey.get(subtitleAssetStorageKey)
        : undefined;
      const effectiveSubPath = execParams.subtitleFilePath ?? subtitleResolvedPath ?? '';
      const concreteFilter = effectiveSubPath
        ? logicalFilterComplex.replace('__SUBTITLE_PATH__', escapeFilterPath(effectiveSubPath))
        : logicalFilterComplex;

      const args: string[] = ['-y', '-nostdin'];
      if (execParams.threads && execParams.threads > 0) {
        args.push('-threads', String(Math.floor(execParams.threads)));
      }
      for (const inp of inputs) {
        const localInputPath = execParams.resolvedInputPathsByKey.get(inp.storageKey);
        if (!localInputPath) {
          throw new EdlCompilationError(
            `Missing local scratch path for input key "${inp.storageKey}".`,
            'EDL_ASSET_NOT_FOUND',
            false
          );
        }
        args.push(...inp.preInputArgs, '-i', localInputPath);
      }
      args.push('-filter_complex', concreteFilter);
      args.push(...logicalOutputArgs);
      args.push(execParams.outputFilePath);
      return args;
    };

    return {
      compilerVersion: EDL_COMPILER_VERSION,
      compilerPlanHash,
      normalizedEdl: edl,
      totalTimelineFrames,
      expectedDurationMs,
      expectedDurationSec,
      resolvedAssetHashes,
      inputs,
      subtitleAssetStorageKey,
      subtitleAssetMaxBytes,
      logicalFilterComplex,
      logicalOutputArgs,
      assSubtitlesContent,
      buildExecutionArgs,
    };
  }
}
