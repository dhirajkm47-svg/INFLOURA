import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { IContentDraftRepository } from '@infloura/database';
import {
  type RenderedMediaAsset,
  RenderedMediaAssetSchema,
} from '@infloura/schemas';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import { AssSubtitleGenerator, DEFAULT_SAFE_ZONE } from './subtitles/generator.js';
import { verifyPhysicalMediaAsset } from './verification.js';
import type {
  IReelMediaOrchestrator,
  ITextToSpeechProvider,
  IVideoRenderer,
  ReelOrchestrationInput,
  ReelOrchestrationResult,
  ReelScriptInput,
  ScriptBeatInput,
  TimingSource,
  WordTiming,
  TtsSynthesisInput,
  VideoRenderInput,
} from './types.js';
import {
  DraftConcurrencyConflictError,
  MediaAssetAlreadyExistsError,
  TtsSynthesisValidationError,
  VideoRenderError,
} from './errors.js';

export const DEFAULT_REELS_ASSET_DIR = path.resolve('./.infloura/assets/reels');

export interface ReelMediaOrchestratorDeps {
  ttsProvider: ITextToSpeechProvider;
  videoRenderer: IVideoRenderer;
  subtitleGenerator?: AssSubtitleGenerator;
  draftsRepo?: IContentDraftRepository;
  assetStoreDir?: string;
  managedMediaDir?: string;
  unlinkFn?: (filePath: string) => Promise<void>;
  statFn?: (filePath: string) => Promise<{ size: number; isFile: () => boolean }>;
  readFileFn?: (filePath: string) => Promise<Buffer>;
  probeFn?: (filePath: string, options?: any) => Promise<any>;
  ffprobePath?: string;
  skipContainerInspection?: boolean;
}

export class ReelMediaOrchestrator implements IReelMediaOrchestrator {
  private readonly ttsProvider: ITextToSpeechProvider;
  private readonly videoRenderer: IVideoRenderer;
  private readonly subtitleGenerator: AssSubtitleGenerator;
  private readonly draftsRepo?: IContentDraftRepository | undefined;
  private readonly assetStoreDir: string;
  private readonly unlinkFn: (filePath: string) => Promise<void>;
  private readonly statFn: (filePath: string) => Promise<{ size: number; isFile: () => boolean }>;
  private readonly readFileFn: (filePath: string) => Promise<Buffer>;
  private readonly probeFn?: ((filePath: string, options?: any) => Promise<any>) | undefined;
  private readonly ffprobePath?: string | undefined;
  private readonly skipContainerInspection?: boolean | undefined;

  constructor(deps: ReelMediaOrchestratorDeps) {
    this.ttsProvider = deps.ttsProvider;
    this.videoRenderer = deps.videoRenderer;
    this.subtitleGenerator = deps.subtitleGenerator ?? new AssSubtitleGenerator();
    this.draftsRepo = deps.draftsRepo;
    this.assetStoreDir = deps.managedMediaDir ?? deps.assetStoreDir ?? DEFAULT_REELS_ASSET_DIR;
    this.unlinkFn = deps.unlinkFn ?? (async (p: string) => fs.unlink(p));
    this.statFn = deps.statFn ?? (async (p: string) => fs.stat(p));
    this.readFileFn = deps.readFileFn ?? (async (p: string) => fs.readFile(p));
    this.probeFn = deps.probeFn;
    this.ffprobePath = deps.ffprobePath;
    this.skipContainerInspection = deps.skipContainerInspection;
  }

  /**
   * Normalizes script input into full spoken text and sequential script beats.
   */
  private normalizeScript(script: ReelScriptInput): { spokenText: string; scriptBeats: ScriptBeatInput[] } {
    if (typeof script === 'string') {
      const trimmed = script.trim();
      if (!trimmed) {
        throw new TtsSynthesisValidationError('Script text cannot be empty or only whitespace', 'INVALID_INPUT');
      }
      return {
        spokenText: trimmed,
        scriptBeats: [{ beatNumber: 1, spokenScript: trimmed }],
      };
    }

    if (typeof script === 'object' && script !== null) {
      const hookText = script.hook?.spokenHook?.trim() || '';
      const ctaText = script.callToAction?.spokenCta?.trim() || '';
      const rawBeats = Array.isArray(script.beats) ? script.beats : [];

      const parts = [hookText, ...rawBeats.map((b) => b.spokenScript?.trim() || ''), ctaText].filter(Boolean);
      const spokenText = parts.join(' ').trim();

      if (!spokenText) {
        throw new TtsSynthesisValidationError('Script text cannot be empty or only whitespace', 'INVALID_INPUT');
      }

      const scriptBeats: ScriptBeatInput[] = [];
      let beatSeq = 0;

      if (hookText) {
        scriptBeats.push({
          beatNumber: beatSeq++,
          spokenScript: hookText,
          ...(script.hook?.onScreenTitle ? { onScreenText: script.hook.onScreenTitle } : {}),
        });
      }

      for (const b of rawBeats) {
        const s = b.spokenScript?.trim() || '';
        if (s) {
          scriptBeats.push({
            beatNumber: beatSeq++,
            spokenScript: s,
            ...(b.onScreenText ? { onScreenText: b.onScreenText } : {}),
            ...(b.timestampSeconds ? { timestampSeconds: b.timestampSeconds } : {}),
            ...(b.visualDirection ? { visualDirection: b.visualDirection } : {}),
          });
        }
      }

      if (ctaText) {
        scriptBeats.push({
          beatNumber: beatSeq++,
          spokenScript: ctaText,
          ...(script.callToAction?.keywordTrigger ? { onScreenText: script.callToAction.keywordTrigger } : {}),
        });
      }

      return { spokenText, scriptBeats };
    }

    throw new TtsSynthesisValidationError('Invalid script input format', 'INVALID_INPUT');
  }

  /**
   * Validates TTS synthesis result. Distinguishes fatal errors (audio/duration)
   * from recoverable timestamp defects (NaN, negative, disordered timings).
   */
  private validateAndNormalizeTts(
    ttsResult: any,
    spokenText: string
  ): {
    audioBuffer: Buffer;
    durationMs: number;
    wordTimings: WordTiming[];
    timingSource: TimingSource;
  } {
    // 1. Audio buffer check (fatal)
    if (!Buffer.isBuffer(ttsResult.audioBuffer) || ttsResult.audioBuffer.length === 0) {
      throw new TtsSynthesisValidationError('TTS provider returned empty audio buffer', 'INVALID_AUDIO');
    }

    // 2. Duration check (fatal)
    const durationMs = ttsResult.durationMs;
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs)) {
      throw new TtsSynthesisValidationError('TTS duration must be a finite number', 'INVALID_AUDIO');
    }
    if (durationMs < 1000) {
      throw new TtsSynthesisValidationError(
        `TTS audio duration must be at least 1.0s (1000ms), got ${durationMs}ms`,
        'INVALID_AUDIO'
      );
    }
    if (durationMs > 60000) {
      throw new TtsSynthesisValidationError(
        `TTS audio duration exceeds 60s Reel limit (got ${durationMs}ms)`,
        'DURATION_EXCEEDED'
      );
    }

    // 3. Timestamp inspection (recoverable defects trigger ESTIMATED linear distribution)
    let wordTimings: WordTiming[] = [];
    let timingSource: TimingSource = ttsResult.timingSource || 'MEASURED';
    let hasTimestampDefect = false;

    if (!Array.isArray(ttsResult.wordTimings) || ttsResult.wordTimings.length === 0) {
      hasTimestampDefect = true;
    } else {
      let prevStart = -1;
      for (const wt of ttsResult.wordTimings) {
        if (
          typeof wt.startMs !== 'number' ||
          !Number.isFinite(wt.startMs) ||
          typeof wt.endMs !== 'number' ||
          !Number.isFinite(wt.endMs) ||
          wt.startMs < 0 ||
          wt.endMs <= wt.startMs ||
          wt.startMs < prevStart ||
          wt.endMs > durationMs + 1000
        ) {
          hasTimestampDefect = true;
          break;
        }
        prevStart = wt.startMs;
      }
    }

    if (hasTimestampDefect) {
      // Recoverable defect: fall back to linear ESTIMATED distribution
      timingSource = 'ESTIMATED';
      const words = spokenText.split(/\s+/).filter(Boolean);
      const wordDur = Math.max(100, Math.floor(durationMs / Math.max(1, words.length)));
      let cur = 0;
      wordTimings = words.map((w) => {
        const start = cur;
        const end = Math.min(durationMs, cur + wordDur);
        cur = end;
        return {
          word: w,
          startMs: start,
          endMs: end,
          isEstimated: true,
        };
      });
    } else {
      wordTimings = ttsResult.wordTimings;
    }

    return {
      audioBuffer: ttsResult.audioBuffer,
      durationMs,
      wordTimings,
      timingSource,
    };
  }

  /**
   * Orchestrates the complete pipeline from script to verified media asset and draft attachment.
   */
  public async orchestrateReel(
    input: ReelOrchestrationInput,
    options?: { signal?: AbortSignal }
  ): Promise<ReelOrchestrationResult> {
    // 1. Pre-flight cancellation check
    if (options?.signal?.aborted) {
      throw new VideoRenderError('Orchestration cancelled by caller signal', 'CANCELLED', 'ReelMediaOrchestrator', true);
    }

    // 2. Normalize and pre-validate script input
    const { spokenText, scriptBeats } = this.normalizeScript(input.script);

    // 3. Draft existence, optimistic concurrency capture, and overwrite protection
    let existingDraft: any = null;
    let expectedOriginalHash: string | undefined;

    if (this.draftsRepo) {
      existingDraft = await this.draftsRepo.getById(input.draftId);
      if (!existingDraft) {
        throw new VideoRenderError(`Content draft not found: "${input.draftId}"`, 'INVALID_INPUT', 'ReelMediaOrchestrator');
      }
      expectedOriginalHash = existingDraft.payloadHash;

      // Overwrite protection: if a valid physical asset already exists and overwriteExisting !== true
      if (existingDraft.mediaAsset && input.overwriteExisting !== true) {
        const verifyDeps = {
          ...(this.statFn ? { statFn: this.statFn } : {}),
          ...(this.readFileFn ? { readFileFn: this.readFileFn } : {}),
          ...(this.probeFn ? { probeFn: this.probeFn } : {}),
          ...(this.ffprobePath ? { ffprobePath: this.ffprobePath } : {}),
          ...(this.skipContainerInspection !== undefined ? { skipContainerInspection: this.skipContainerInspection } : {}),
        };
        const verifyExisting = await verifyPhysicalMediaAsset(existingDraft.mediaAsset, verifyDeps);
        if (verifyExisting.isValid) {
          throw new MediaAssetAlreadyExistsError(input.draftId);
        }
      }
    }

    // 4. Determine destination path
    let destinationPath: string;
    let isManagedAsset = false;

    const specifiedOutput = input.outputFilePath || input.outputPath;
    if (specifiedOutput) {
      destinationPath = path.resolve(specifiedOutput);
      // Check caller path traversal or pre-existence
      try {
        const stat = await (this.statFn ? this.statFn(destinationPath) : fs.stat(destinationPath));
        if (stat.isFile() && input.overwriteExisting !== true) {
          throw new MediaAssetAlreadyExistsError(
            input.draftId,
            `Destination file already exists at caller path: ${destinationPath}`
          );
        }
      } catch (err: any) {
        if (err instanceof VideoRenderError) throw err;
        // File does not exist: proceed
      }
    } else {
      isManagedAsset = true;
      const assetId = `ast_reel_${input.draftId}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
      destinationPath = path.resolve(path.join(this.assetStoreDir, `${assetId}.mp4`));
      await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    }

    let createdDestination = false;
    let newPayloadHash: string | undefined;
    let candidateAsset: RenderedMediaAsset;

    try {
      // 5. Synthesize voiceover via TTS provider
      const ttsInput: TtsSynthesisInput = {
        text: spokenText,
        audioFormat: 'wav',
        ...(input.voice ? { voice: input.voice } : {}),
        ...(input.language ? { language: input.language } : {}),
        ...(input.speedMultiplier ? { speedMultiplier: input.speedMultiplier } : {}),
      };
      const rawTts = await this.ttsProvider.synthesize(ttsInput, options);

      const validatedTts = this.validateAndNormalizeTts(rawTts, spokenText);

      // Check cancellation post-synthesis
      if (options?.signal?.aborted) {
        throw new VideoRenderError('Orchestration cancelled after TTS synthesis', 'CANCELLED', 'ReelMediaOrchestrator', true);
      }

      // 6. Generate kinetic ASS subtitles with safe margins
      const safeZone = input.safeZone || DEFAULT_SAFE_ZONE;
      const subtitleResult = this.subtitleGenerator.generate({
        scriptBeats,
        wordTimings: validatedTts.wordTimings,
        timingSource: validatedTts.timingSource,
        safeZone,
        totalAudioDurationMs: validatedTts.durationMs,
        ...(input.canvas ? { canvas: input.canvas } : {}),
      });

      // 7. Video composition via video renderer
      createdDestination = true;
      const renderInput: VideoRenderInput = {
        audioBuffer: validatedTts.audioBuffer,
        audioFormat: 'wav',
        assSubtitles: subtitleResult.assContent,
        durationMs: validatedTts.durationMs,
        outputFilePath: destinationPath,
        ...(input.canvas ? { canvas: input.canvas } : {}),
      };
      const renderResult = await this.videoRenderer.render(renderInput, options);

      // 8. Assemble candidate RenderedMediaAsset (enforcing publicMediaUrl = null)
      const assetId = isManagedAsset
        ? path.basename(destinationPath, '.mp4')
        : `ast_reel_${input.draftId}_${Date.now()}`;

      let fileSizeBytes = renderResult.fileSizeBytes;
      if (typeof fileSizeBytes !== 'number' || fileSizeBytes <= 0) {
        try {
          const stat = await this.statFn(destinationPath);
          fileSizeBytes = stat.size;
        } catch {
          fileSizeBytes = 0;
        }
      }

      let sha256Hash = renderResult.sha256Hash;
      if (!sha256Hash || !/^[a-f0-9]{64}$/.test(sha256Hash)) {
        try {
          const fileBuf = await this.readFileFn(destinationPath);
          sha256Hash = crypto.createHash('sha256').update(fileBuf).digest('hex');
        } catch {
          sha256Hash = '0'.repeat(64);
        }
      }

      candidateAsset = {
        assetId,
        draftId: input.draftId,
        mediaType: 'VIDEO_REEL',
        storageMode: 'LOCAL_FILE',
        filePath: destinationPath,
        localPreviewUrl: `/v1/media/reels/${path.basename(destinationPath)}`,
        publicMediaUrl: null,
        durationSeconds: Math.round((renderResult.durationMs / 1000) * 100) / 100,
        dimensions: renderResult.dimensions,
        fps: renderResult.fps,
        codec: renderResult.codecs,
        sha256Hash,
        fileSizeBytes,
        renderedAt: renderResult.renderedAt,
        rendererEngine: renderResult.rendererName,
        isMock: renderResult.isMock,
        safeZone,
      };

      // Invariant check on schema shape
      RenderedMediaAssetSchema.parse(candidateAsset);

      // 9. Physical verification gate
      const verifyDeps = {
        ...(this.statFn ? { statFn: this.statFn } : {}),
        ...(this.readFileFn ? { readFileFn: this.readFileFn } : {}),
        ...(this.probeFn ? { probeFn: this.probeFn } : {}),
        ...(this.ffprobePath ? { ffprobePath: this.ffprobePath } : {}),
        ...(this.skipContainerInspection !== undefined ? { skipContainerInspection: this.skipContainerInspection } : {}),
      };
      const verif = await verifyPhysicalMediaAsset(candidateAsset, verifyDeps);
      if (!verif.isValid) {
        throw new VideoRenderError(
          `Physical media verification failed: ${verif.error}`,
          'VERIFICATION_FAILED',
          'ReelMediaOrchestrator'
        );
      }

      // 10. Atomic Database Attachment & Approval Invalidation
      if (this.draftsRepo && existingDraft) {
        newPayloadHash = computeCanonicalApprovalHash({
          contentId: existingDraft.id,
          version: existingDraft.version || 1,
          title: existingDraft.title || '',
          hookText: existingDraft.hook.hookText,
          primaryBody: existingDraft.body,
          caption: existingDraft.caption || '',
          callToActionText: existingDraft.callToAction || '',
          keywordTrigger: existingDraft.keywordTrigger || '',
          structuredContent: {
            ...(existingDraft.structuredContent as Record<string, unknown> || {}),
            mediaAsset: candidateAsset,
          },
        });

        try {
          await this.draftsRepo.attachMediaAssetAndInvalidateApprovals(
            input.draftId,
            candidateAsset,
            newPayloadHash,
            {
              expectedOriginalHash,
              reason: 'Superseded by ReelMediaOrchestrator render',
            }
          );
        } catch (dbErr: any) {
          if (dbErr.message?.includes('concurrently')) {
            throw new DraftConcurrencyConflictError(dbErr.message);
          }
          throw dbErr;
        }

        // Post-commit cleanup of old managed file (non-fatal)
        if (
          input.overwriteExisting &&
          existingDraft.mediaAsset?.filePath &&
          path.resolve(existingDraft.mediaAsset.filePath) !== destinationPath
        ) {
          try {
            await this.unlinkFn(path.resolve(existingDraft.mediaAsset.filePath));
          } catch {
            // Non-fatal: cleanup failure must NEVER invalidate the newly committed asset
          }
        }
      }

      return {
        success: true,
        draftId: input.draftId,
        mediaAsset: candidateAsset,
        ttsResult: {
          durationMs: validatedTts.durationMs,
          wordCount: spokenText.split(/\s+/).filter(Boolean).length,
          timingSource: validatedTts.timingSource,
          voiceUsed: rawTts.voiceUsed || 'default',
        },
        subtitleResult: {
          cueCount: subtitleResult.cues.length,
          assLength: subtitleResult.assContent.length,
          timingSource: subtitleResult.timingSource,
        },
        renderResult: {
          rendererName: renderResult.rendererName,
          durationMs: renderResult.durationMs,
          fileSizeBytes: renderResult.fileSizeBytes,
          dimensions: renderResult.dimensions,
          sha256Hash: candidateAsset.sha256Hash,
          isMock: renderResult.isMock,
        },
        attachedToDraft: !!this.draftsRepo,
        ...(newPayloadHash ? { newPayloadHash } : {}),
      };
    } catch (err) {
      // Invariant: Cleanup newly created destination file on failure, conflict, or abort
      if (createdDestination) {
        try {
          await this.unlinkFn(destinationPath);
        } catch {
          // Ignore unlink errors during cleanup
        }
      }
      throw err;
    }
  }
}
