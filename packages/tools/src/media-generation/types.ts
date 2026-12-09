import type { ReelSafeZoneConfig, RenderedMediaAsset } from '@infloura/schemas';

/**
 * Supported Audio Output Formats
 */
export type TtsAudioFormat = 'wav' | 'mp3';

/**
 * Provenance of Word-Level Timing Information
 * - MEASURED: Millisecond timing emitted directly by TTS engine (e.g. WebSocket word boundary events)
 * - ESTIMATED: Calculated via heuristic distribution (e.g. character-weight interpolation, SAPI fallback)
 * - MOCK: Synthetic deterministic timing generated for automated CI test suites
 */
export type TimingSource = 'MEASURED' | 'ESTIMATED' | 'MOCK';

/**
 * Word-Level Timing Metadata
 */
export interface WordTiming {
  word: string;
  startMs: number;
  endMs: number;
  isEstimated?: boolean;
}

/**
 * TTS Synthesis Input Payload
 */
export interface TtsSynthesisInput {
  text: string;
  voice?: string;
  language?: string;
  audioFormat?: TtsAudioFormat;
  speedMultiplier?: number;
}

/**
 * TTS Synthesis Output Payload
 */
export interface TtsSynthesisResult {
  audioBuffer: Buffer;
  audioFormat: TtsAudioFormat;
  durationMs: number;
  wordTimings: WordTiming[];
  timingSource: TimingSource;
  providerName: string;
  voiceUsed: string;
}

/**
 * Pluggable TTS Provider Contract
 */
export interface ITextToSpeechProvider {
  readonly providerName: string;
  readonly isOffline: boolean;
  synthesize(input: TtsSynthesisInput, options?: { signal?: AbortSignal }): Promise<TtsSynthesisResult>;
}

/**
 * Subtitle Cue with word breakdowns and timing provenance
 */
export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  words: WordTiming[];
  isFallbackTiming: boolean;
}

/**
 * Script Beat Input for Subtitle Formulation
 */
export interface ScriptBeatInput {
  beatNumber: number;
  spokenScript: string;
  onScreenText?: string;
  timestampSeconds?: string;
}

/**
 * Subtitle Generator Input
 */
export interface SubtitleGenerationInput {
  scriptBeats: ScriptBeatInput[];
  wordTimings: WordTiming[];
  timingSource: TimingSource;
  safeZone?: ReelSafeZoneConfig;
  canvas?: Partial<VideoCanvasOptions>;
  maxWordsPerCue?: number;
  totalAudioDurationMs?: number;
}

/**
 * Subtitle Generator Output
 */
export interface SubtitleGenerationResult {
  cues: SubtitleCue[];
  assContent: string;
  srtContent: string;
  totalDurationMs: number;
  timingSource: TimingSource;
  warnings: string[];
}

/**
 * Canvas dimensions and frame rate options for Reel video rendering
 */
export interface VideoCanvasOptions {
  width: number;
  height: number;
  fps: number;
  backgroundColorHex?: string;
}

/**
 * Input payload for Reel video composition
 */
export interface VideoRenderInput {
  audioBuffer: Buffer;
  audioFormat: TtsAudioFormat;
  assSubtitles: string;
  durationMs?: number;
  canvas?: Partial<VideoCanvasOptions>;
  outputFilePath?: string;
}

/**
 * Output metadata for a rendered Reel video
 */
export interface VideoRenderResult {
  outputFilePath: string;
  format: 'mp4';
  durationMs: number;
  fileSizeBytes: number;
  dimensions: { width: number; height: number };
  fps: number;
  codecs: { video: string; audio: string };
  renderedAt: string;
  rendererName: string;
  isMock: boolean;
  sha256Hash?: string;
}

/**
 * Individual stream probe metadata from FFprobe
 */
export interface FfprobeStreamMetadata {
  codecType: 'video' | 'audio' | 'subtitle' | 'other';
  codecName: string;
  width?: number;
  height?: number;
  fps?: number;
  sampleRate?: number;
  channels?: number;
  durationMs?: number;
}

/**
 * Authoritative container and stream metadata extracted by FFprobe
 */
export interface FfprobeMetadata {
  formatName: string;
  durationMs: number;
  sizeBytes: number;
  streams: FfprobeStreamMetadata[];
  videoStream?: FfprobeStreamMetadata;
  audioStream?: FfprobeStreamMetadata;
}

/**
 * Pluggable Video Renderer Contract
 */
export interface IVideoRenderer {
  readonly rendererName: string;
  readonly isAvailable: boolean;
  readonly isMock: boolean;
  render(input: VideoRenderInput, options?: { signal?: AbortSignal }): Promise<VideoRenderResult>;
}

/**
 * Resolved paths and provenance for FFmpeg and FFprobe binaries
 */
export interface ResolvedFfmpegBinaries {
  ffmpegPath: string;
  ffprobePath: string;
  source: 'EXPLICIT' | 'ENV' | 'SYSTEM_PATH' | 'PROJECT_LOCAL';
}

/**
 * Options and injection seams for FFmpeg binary resolver
 */
export interface FfmpegBinaryResolverOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  projectRoot?: string;
  env?: Record<string, string | undefined>;
  pathLookupFn?: (binaryName: string) => Promise<string | null>;
  fileExistsFn?: (filePath: string) => Promise<boolean>;
}

export interface FfmpegCapabilitiesReport {
  isAvailable: boolean;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  source?: ResolvedFfmpegBinaries['source'] | undefined;
  ffmpegVersion?: string | undefined;
  ffprobeVersion?: string | undefined;
  codecs: {
    libx264: boolean;
    aac: boolean;
  };
  filters: {
    ass: boolean;
    subtitles: boolean;
    xfade: boolean;
    acrossfade: boolean;
    ebur128: boolean;
    silencedetect: boolean;
    blackdetect: boolean;
    freezedetect: boolean;
  };
  diagnosticHint?: string | undefined;
  error?: string | undefined;
}

/**
 * FFmpeg Binary Resolver Contract
 */
export interface IFfmpegBinaryResolver {
  resolveBinaries(): Promise<ResolvedFfmpegBinaries>;
  checkAvailability(): Promise<{ isAvailable: boolean; binaries?: ResolvedFfmpegBinaries; error?: string }>;
  probeCapabilities?(options?: { timeoutMs?: number | undefined }): Promise<FfmpegCapabilitiesReport>;
}

/**
 * Structured Script Input for Reel Orchestration
 */
export interface StructuredReelScriptInput {
  hook: {
    spokenHook: string;
    visualHook?: string;
    onScreenTitle?: string;
  };
  beats: Array<{
    beatNumber: number;
    spokenScript: string;
    visualDirection?: string;
    onScreenText?: string;
    timestampSeconds?: string;
  }>;
  callToAction: {
    spokenCta: string;
    keywordTrigger?: string;
    visualEnding?: string;
  };
}

export type ReelScriptInput = StructuredReelScriptInput | string;

export interface ReelOrchestrationInput {
  draftId: string;
  script: ReelScriptInput;
  voice?: string;
  language?: string;
  speedMultiplier?: number;
  canvas?: Partial<VideoCanvasOptions>;
  safeZone?: ReelSafeZoneConfig;
  outputDirectory?: string;
  outputFilePath?: string;
  outputPath?: string;
  overwriteExisting?: boolean;
}

export interface ReelOrchestrationResult {
  success: boolean;
  draftId: string;
  mediaAsset: RenderedMediaAsset;
  ttsResult: {
    durationMs: number;
    wordCount: number;
    timingSource: TimingSource;
    voiceUsed: string;
  };
  subtitleResult: {
    cueCount: number;
    assLength: number;
    timingSource: TimingSource;
  };
  renderResult: {
    rendererName: string;
    durationMs: number;
    fileSizeBytes: number;
    dimensions: { width: number; height: number };
    sha256Hash: string;
    isMock: boolean;
  };
  attachedToDraft: boolean;
  newPayloadHash?: string;
}

export interface IReelMediaOrchestrator {
  orchestrateReel(
    input: ReelOrchestrationInput,
    options?: { signal?: AbortSignal }
  ): Promise<ReelOrchestrationResult>;
}

export interface ReconcileManagedAssetsOptions {
  assetStoreDir?: string | undefined;
  safetyAgeMs?: number | undefined;
  activeDraftIds?: Set<string> | (() => Set<string>) | undefined;
  draftMediaMutex?: any | undefined;
  signal?: AbortSignal | undefined;
  statFn?: ((filePath: string) => Promise<{ mtimeMs: number }>) | undefined;
  readdirFn?: ((dirPath: string) => Promise<string[]>) | undefined;
  unlinkFn?: ((filePath: string) => Promise<void>) | undefined;
}

export interface ReconcileManagedAssetsResult {
  scannedFiles: number;
  activeReferencedFiles: number;
  orphansRemoved: number;
  orphansPreservedDueToAge: number;
  orphansPreservedDueToActiveDraft: number;
  orphansPreservedDueToUnidentifiableDraft?: number | undefined;
  removedPaths: string[];
}

