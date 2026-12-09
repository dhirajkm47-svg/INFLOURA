import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import {
  AudioIntelligenceReportV1Schema,
  SubtitleAndAudioSyncReportV1Schema,
  framesToMs,
  type AudioIntelligenceReportV1,
  type AudioSilenceSegment,
  type AudioTranscriptSegment,
  type ScenePlanV1,
  type SubtitleAndAudioSyncReportV1,
  type SubtitleSyncIssue,
  type VideoEdlV1,
} from '@infloura/schemas';
import type { IMediaAssetRepository } from '@infloura/database';
import type { IFfmpegBinaryResolver } from '../types.js';
import { FfmpegBinaryResolver } from '../ffmpeg/binary-resolver.js';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';

export interface ISpeechTranscriptionProvider {
  readonly providerName: string;
  readonly enabled: boolean;
  transcribe(params: {
    assetId: string;
    workspaceId: string;
    durationMs: number;
    correlationId: string;
  }): Promise<AudioTranscriptSegment[]>;
}

export class DisabledSpeechTranscriptionProvider implements ISpeechTranscriptionProvider {
  public readonly providerName = 'disabled-stt';
  public readonly enabled = false;

  async transcribe(): Promise<AudioTranscriptSegment[]> {
    throw new Error('Speech transcription provider is disabled.');
  }
}

export class MockSpeechTranscriptionProvider implements ISpeechTranscriptionProvider {
  public readonly providerName = 'mock-stt';
  public readonly enabled = true;

  async transcribe(params: {
    durationMs: number;
  }): Promise<AudioTranscriptSegment[]> {
    const end = Math.max(500, Math.min(3000, params.durationMs));
    return [
      {
        startMs: 0,
        endMs: end,
        text: 'Mock transcribed spoken hook segment',
        confidence: 0.92,
        origin: 'PROVIDER_GENERATED',
      },
    ];
  }
}

export function parseFfmpegSilenceDetectStderr(stderr: string): AudioSilenceSegment[] {
  const segments: AudioSilenceSegment[] = [];
  let openStartMs: number | null = null;
  const startRe = /silence_start:\s*([0-9]+(?:\.[0-9]+)?)/;
  const endRe = /silence_end:\s*([0-9]+(?:\.[0-9]+)?)\s*\|\s*silence_duration:\s*([0-9]+(?:\.[0-9]+)?)/;

  for (const line of stderr.split(/\r?\n/)) {
    const sm = line.match(startRe);
    if (sm && sm[1]) {
      openStartMs = Math.max(0, Math.round(Number(sm[1]) * 1000));
      continue;
    }
    const em = line.match(endRe);
    if (em && em[1] && em[2]) {
      const endMs = Math.max(1, Math.round(Number(em[1]) * 1000));
      const durMs = Math.max(1, Math.round(Number(em[2]) * 1000));
      const startMs = openStartMs ?? Math.max(0, endMs - durMs);
      if (endMs > startMs) {
        segments.push({ startMs, endMs, durationMs: endMs - startMs, origin: 'MEASURED' });
      }
      openStartMs = null;
    }
  }
  return segments.slice(0, 200);
}

export function parseFfmpegEbur128Stderr(stderr: string): {
  integratedLufs: number | null;
  loudnessRangeLu: number | null;
  truePeakDbtp: number | null;
} {
  const iMatch = stderr.match(/I:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*LUFS/);
  const lraMatch = stderr.match(/LRA:\s*([0-9]+(?:\.[0-9]+)?)\s*LU/);
  const peakMatch = stderr.match(/Peak:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dBFS/);
  return {
    integratedLufs: iMatch && iMatch[1] ? Number(iMatch[1]) : null,
    loudnessRangeLu: lraMatch && lraMatch[1] ? Number(lraMatch[1]) : null,
    truePeakDbtp: peakMatch && peakMatch[1] ? Number(peakMatch[1]) : null,
  };
}

export class AudioIntelligenceError extends Error {
  constructor(
    message: string,
    public readonly code: 'ASSET_NOT_FOUND' | 'ASSET_NOT_VALIDATED'
  ) {
    super(message);
    this.name = 'AudioIntelligenceError';
  }
}

export interface AudioSubtitleAnalyzerOptions {
  assetRepo: IMediaAssetRepository;
  store: IStreamingMediaObjectStore;
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  transcriptionProvider?: ISpeechTranscriptionProvider | undefined;
  spawnFn?: ((command: string, args: string[], options?: any) => ChildProcess) | undefined;
  timeoutMs?: number | undefined;
  clock?: (() => string) | undefined;
}

/**
 * M7.3 Real Audio Intelligence & Subtitle Synchronization Analyzer.
 * Uses FFmpeg silencedetect + ebur128 safely (shell:false, bounded stderr & timeout) when binaries exist,
 * marks absent acoustic signals strictly UNAVAILABLE without guessing scores, and validates EDL subtitle sync deterministically.
 */
export class AudioSubtitleAnalyzer {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly store: IStreamingMediaObjectStore;
  private readonly binaryResolver: IFfmpegBinaryResolver;
  private readonly transcriptionProvider: ISpeechTranscriptionProvider;
  private readonly spawnFn: (command: string, args: string[], options?: any) => ChildProcess;
  private readonly timeoutMs: number;
  private readonly clock: () => string;

  constructor(options: AudioSubtitleAnalyzerOptions) {
    this.assetRepo = options.assetRepo;
    this.store = options.store;
    this.binaryResolver = options.binaryResolver ?? new FfmpegBinaryResolver();
    this.transcriptionProvider = options.transcriptionProvider ?? new DisabledSpeechTranscriptionProvider();
    this.spawnFn = options.spawnFn ?? spawn;
    this.timeoutMs = Math.min(20_000, Math.max(500, options.timeoutMs ?? 8_000));
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  private runBoundedFfmpegAnalysis(ffmpegPath: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      let stderr = '';
      let settled = false;
      const child = this.spawnFn(ffmpegPath, args, {
        shell: false,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        reject(new Error(`FFmpeg audio analysis timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 131_072) stderr += chunk.toString('utf-8');
      });
      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.once('exit', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve(stderr);
        else reject(new Error(`FFmpeg exited with code ${code}`));
      });
    });
  }

  public async analyzeAssetAudio(params: {
    assetId: string;
    workspaceId: string;
    correlationId?: string | undefined;
  }): Promise<AudioIntelligenceReportV1> {
    const correlationId = params.correlationId || `aud_${crypto.randomUUID()}`;
    const asset = await this.assetRepo.getByIdInWorkspace(params.assetId, params.workspaceId);
    if (!asset) {
      throw new AudioIntelligenceError(
        `Asset "${params.assetId}" not found in workspace "${params.workspaceId}".`,
        'ASSET_NOT_FOUND'
      );
    }
    if (asset.status !== 'VALIDATED' || asset.storageState !== 'COMMITTED' || asset.objectDeletedAt || !asset.storageKey) {
      throw new AudioIntelligenceError(
        `Asset "${params.assetId}" must be VALIDATED+COMMITTED and not deleted.`,
        'ASSET_NOT_VALIDATED'
      );
    }

    const meta = asset.metadataJson;
    const hasAudioStream = Boolean(meta?.audioCodec || asset.mediaKind === 'AUDIO');
    const durationMs = meta?.durationMs ?? null;
    const sampleRateHz = meta?.sampleRate ?? null;
    const channels = meta?.audioChannels ?? null;
    const codecName = meta?.audioCodec ?? null;
    const metadataOrigin = meta ? 'MEASURED' : 'UNAVAILABLE';
    const unavailableReasons: string[] = [];

    let silenceSegments: AudioSilenceSegment[] = [];
    let silenceDetectionOrigin: AudioIntelligenceReportV1['silenceDetectionOrigin'] = 'UNAVAILABLE';
    let integratedLufs: number | null = null;
    let loudnessRangeLu: number | null = null;
    let truePeakDbtp: number | null = null;
    let clippingDetected: boolean | null = null;
    let loudnessOrigin: AudioIntelligenceReportV1['loudnessOrigin'] = 'UNAVAILABLE';

    if (!hasAudioStream) {
      unavailableReasons.push('Asset does not contain a verified audio stream.');
    } else {
      const avail = await this.binaryResolver.checkAvailability();
      if (!avail.isAvailable || !avail.binaries?.ffmpegPath) {
        unavailableReasons.push('FFmpeg unavailable on host; acoustic silence and ebur128 loudness measurements are UNAVAILABLE.');
      } else {
        try {
          const maxBytes = Math.max(asset.actualSizeBytes ?? asset.expectedSizeBytes, 512 * 1024 * 1024);
          const stderr = await this.store.withLocalScratchCopy(
            asset.storageKey,
            {
              workspaceId: params.workspaceId,
              maxBytes,
              timeoutMs: this.timeoutMs,
            },
            async (ctx) =>
              this.runBoundedFfmpegAnalysis(avail.binaries!.ffmpegPath, [
                '-nostdin',
                '-i',
                ctx.filePath,
                '-af',
                'silencedetect=noise=-35dB:d=0.4,ebur128=peak=true',
                '-f',
                'null',
                '-',
              ])
          );
          silenceSegments = parseFfmpegSilenceDetectStderr(stderr);
          silenceDetectionOrigin = 'MEASURED';

          const ebur = parseFfmpegEbur128Stderr(stderr);
          if (ebur.integratedLufs !== null) {
            integratedLufs = ebur.integratedLufs;
            loudnessRangeLu = ebur.loudnessRangeLu;
            truePeakDbtp = ebur.truePeakDbtp;
            clippingDetected = ebur.truePeakDbtp !== null ? ebur.truePeakDbtp > -0.1 : null;
            loudnessOrigin = 'MEASURED';
          } else {
            unavailableReasons.push('ebur128 summary metrics not emitted by FFmpeg stream.');
          }
        } catch (err: unknown) {
          unavailableReasons.push(
            `FFmpeg acoustic measurement failed (${err instanceof Error ? err.message.slice(0, 180) : 'error'}).`
          );
        }
      }
    }

    let transcriptSegments: AudioTranscriptSegment[] = [];
    let transcriptionExecuted = false;
    let speechActivityBasis: AudioIntelligenceReportV1['speechActivityBasis'] = 'UNAVAILABLE';

    if (hasAudioStream && this.transcriptionProvider.enabled && durationMs !== null) {
      try {
        transcriptSegments = await this.transcriptionProvider.transcribe({
          assetId: asset.id,
          workspaceId: params.workspaceId,
          durationMs,
          correlationId,
        });
        transcriptionExecuted = true;
        speechActivityBasis = 'PROVIDER_GENERATED';
      } catch (err: unknown) {
        unavailableReasons.push(
          `Speech transcription failed (${err instanceof Error ? err.message.slice(0, 150) : 'error'}).`
        );
      }
    } else if (hasAudioStream) {
      unavailableReasons.push('Speech transcription provider is disabled by default.');
    }

    return AudioIntelligenceReportV1Schema.parse({
      schemaVersion: '1.0',
      assetId: asset.id,
      workspaceId: params.workspaceId,
      hasAudioStream,
      durationMs,
      sampleRateHz,
      channels,
      codecName,
      metadataOrigin,
      silenceSegments,
      silenceDetectionOrigin,
      integratedLufs,
      loudnessRangeLu,
      truePeakDbtp,
      clippingDetected,
      loudnessOrigin,
      speechActivityBasis,
      transcriptSegments,
      transcriptionExecuted,
      unavailableReasons,
      correlationId,
      analyzedAt: this.clock(),
    });
  }

  public validateEdlSubtitleAndAudioSync(params: {
    edl: VideoEdlV1;
    scenePlan?: ScenePlanV1 | undefined;
  }): SubtitleAndAudioSyncReportV1 {
    return validateEdlSubtitleAndAudioSync({
      edl: params.edl,
      scenePlan: params.scenePlan,
      evaluatedAt: this.clock(),
    });
  }
}

export function validateEdlSubtitleAndAudioSync(params: {
  edl: VideoEdlV1;
  scenePlan?: ScenePlanV1 | undefined;
  evaluatedAt?: string | undefined;
}): SubtitleAndAudioSyncReportV1 {
  const { edl, scenePlan } = params;
    const { fpsNum, fpsDen } = edl.canvas;
    const totalTimelineFrames = edl.videoClips.reduce(
      (max, c) => Math.max(max, c.timelineEndFrame),
      0
    );
    const totalTimelineDurationMs = framesToMs(totalTimelineFrames, fpsNum, fpsDen);
    const issues: SubtitleSyncIssue[] = [];

    const cues =
      edl.subtitles.enabled && edl.subtitles.source?.kind === 'INLINE_CUES'
        ? [...edl.subtitles.source.cues].sort((a, b) => a.startFrame - b.startFrame)
        : [];

    let overlapCount = 0;
    let gapCount = 0;
    let maxObservedCps = 0;

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i]!;
      const durMs = Math.max(1, framesToMs(cue.endFrame - cue.startFrame, fpsNum, fpsDen));
      const cps = cue.text.length / (durMs / 1000);
      if (cps > maxObservedCps) maxObservedCps = Math.round(cps * 100) / 100;

      if (cue.endFrame > totalTimelineFrames) {
        issues.push({
          issueCode: 'SUBTITLE_OUT_OF_TIMELINE_BOUNDS',
          severity: 'HIGH',
          cueId: cue.id,
          origin: 'MEASURED',
          explanation: `Cue "${cue.id}" endFrame ${cue.endFrame} exceeds total timeline ${totalTimelineFrames}.`,
        });
      }
      if (cps > 25) {
        issues.push({
          issueCode: 'SUBTITLE_READING_SPEED_HIGH',
          severity: 'MEDIUM',
          cueId: cue.id,
          origin: 'HEURISTIC',
          explanation: `Cue "${cue.id}" reading speed ${cps.toFixed(1)} cps exceeds 25 cps threshold.`,
        });
      }
      if (i > 0) {
        const prev = cues[i - 1]!;
        if (cue.startFrame < prev.endFrame) {
          overlapCount++;
          issues.push({
            issueCode: 'SUBTITLE_OVERLAP',
            severity: 'HIGH',
            cueId: cue.id,
            origin: 'MEASURED',
            explanation: `Cue "${cue.id}" starts at frame ${cue.startFrame}, overlapping "${prev.id}" ending at ${prev.endFrame}.`,
          });
        } else {
          const gapMs = framesToMs(cue.startFrame - prev.endFrame, fpsNum, fpsDen);
          if (gapMs > 1500) {
            gapCount++;
            issues.push({
              issueCode: 'SUBTITLE_EXCESSIVE_GAP',
              severity: 'LOW',
              cueId: cue.id,
              origin: 'HEURISTIC',
              explanation: `Gap of ${gapMs}ms between "${prev.id}" and "${cue.id}".`,
            });
          }
        }
      }

      if (scenePlan) {
        for (const sc of scenePlan.scenes) {
          if (cue.startFrame < sc.endFrame && cue.endFrame > sc.endFrame + 15) {
            issues.push({
              issueCode: 'SUBTITLE_SCENE_CUT_MISALIGNMENT',
              severity: 'LOW',
              cueId: cue.id,
              sceneId: sc.sceneId,
              origin: 'MEASURED',
              explanation: `Cue "${cue.id}" spans past scene "${sc.sceneId}" cut boundary at frame ${sc.endFrame}.`,
            });
          }
        }
      }
    }

    // Audio continuity, fade, ducking & AV duration check
    const maxAudioEnd = edl.audioTracks.reduce(
      (max, t) => Math.max(max, t.timelineEndFrame),
      0
    );
    if (edl.audioTracks.length > 0 && totalTimelineFrames - maxAudioEnd > 30) {
      issues.push({
        issueCode: 'AUDIO_AV_DURATION_MISMATCH',
        severity: 'MEDIUM',
        origin: 'MEASURED',
        explanation: `Audio coverage ends at frame ${maxAudioEnd} (${totalTimelineFrames - maxAudioEnd} frames short of visual timeline).`,
      });
    }

    const hasVo = edl.audioTracks.some((t) => t.trackKind === 'VOICEOVER');
    for (const t of edl.audioTracks) {
      if (hasVo && t.trackKind === 'BACKGROUND_MUSIC' && t.gain > 0.4 && !t.ducking?.enabled) {
        issues.push({
          issueCode: 'AUDIO_BGM_UNDUCKED_OVER_VOICEOVER',
          severity: 'HIGH',
          trackId: t.id,
          origin: 'MEASURED',
          explanation: `BGM "${t.id}" gain=${t.gain} runs without ducking over voiceover.`,
        });
      }
      if (t.fadeInFrames === 0 && t.fadeOutFrames === 0) {
        issues.push({
          issueCode: 'AUDIO_MISSING_FADE_CONTINUITY',
          severity: 'LOW',
          trackId: t.id,
          origin: 'MEASURED',
          explanation: `Audio track "${t.id}" has zero fadeIn/fadeOut frames; abrupt click risk.`,
        });
      }
    }

    return SubtitleAndAudioSyncReportV1Schema.parse({
      schemaVersion: '1.0',
      projectId: edl.projectId,
      workspaceId: edl.workspaceId,
      fpsNum,
      fpsDen,
      totalTimelineFrames,
      totalTimelineDurationMs,
      cueCount: cues.length,
      overlapCount,
      gapCount,
      maxObservedCps,
      issues: issues.slice(0, 100),
      evaluatedAt: params.evaluatedAt ?? new Date().toISOString(),
    });
}
