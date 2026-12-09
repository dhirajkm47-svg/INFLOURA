import type { VideoEditingJob } from '@infloura/schemas';
import {
  VideoEditingLeaseFencedError,
  VideoEdlRevisionConflictError,
  VideoEdlAssetValidationError,
  VideoRenderOutputFencedError,
  WorkspaceStorageQuotaExceededError,
  MissingWorkspaceQuotaError,
} from '@infloura/database';
import type { IVideoEditingJobProcessor, VideoEditingProcessorResult } from './video-editing-worker.js';
import type { VideoProjectRenderService } from '../renderer/video-project-render-service.js';
import { EdlCompilationError } from '../compiler/edl-compiler.js';
import { VideoRenderError } from '../errors.js';

export interface VideoEditingRenderProcessorOptions {
  renderService: VideoProjectRenderService;
  leaseRenewIntervalMs?: number | undefined;
}

/**
 * Bridges VideoEditingWorker (M2) with VideoProjectRenderService (M5.2):
 * - Renews job lease periodically during long renders
 * - Immediately aborts FFmpeg if lease renewal is fenced or worker aborts
 * - Distinguishes deterministic EDL/input errors (non-retryable) from transient process/IO errors (retryable)
 */
export class VideoEditingRenderProcessor implements IVideoEditingJobProcessor {
  private readonly renderService: VideoProjectRenderService;
  private readonly leaseRenewIntervalMs: number;

  constructor(options: VideoEditingRenderProcessorOptions) {
    this.renderService = options.renderService;
    this.leaseRenewIntervalMs = options.leaseRenewIntervalMs ?? 20_000;
  }

  public async process(
    job: VideoEditingJob,
    context: {
      abortSignal: AbortSignal;
      renewLease: () => Promise<VideoEditingJob>;
    }
  ): Promise<VideoEditingProcessorResult> {
    const localAbort = new AbortController();
    let leaseFenced = false;

    const onParentAbort = () => {
      if (!localAbort.signal.aborted) {
        localAbort.abort(new Error('Worker aborted job.'));
      }
    };
    if (context.abortSignal.aborted) {
      onParentAbort();
    } else {
      context.abortSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    const renewTimer = setInterval(async () => {
      if (localAbort.signal.aborted) return;
      try {
        await context.renewLease();
      } catch (err) {
        if (err instanceof VideoEditingLeaseFencedError) {
          leaseFenced = true;
          if (!localAbort.signal.aborted) {
            localAbort.abort(err);
          }
        }
      }
    }, this.leaseRenewIntervalMs);

    try {
      await this.renderService.renderJob(job, {
        signal: localAbort.signal,
        isLeaseFenced: () => leaseFenced,
      });
      return { ok: true };
    } catch (err: unknown) {
      if (
        err instanceof EdlCompilationError ||
        err instanceof VideoEdlRevisionConflictError ||
        err instanceof VideoEdlAssetValidationError ||
        err instanceof MissingWorkspaceQuotaError ||
        err instanceof WorkspaceStorageQuotaExceededError
      ) {
        return {
          ok: false,
          errorCode: err instanceof EdlCompilationError ? err.code : err.name.toUpperCase(),
          retryable: false,
        };
      }

      if (err instanceof VideoEditingLeaseFencedError || err instanceof VideoRenderOutputFencedError || leaseFenced) {
        return {
          ok: false,
          errorCode: 'LEASE_FENCED',
          retryable: false,
        };
      }

      if (err instanceof VideoRenderError) {
        return {
          ok: false,
          errorCode: err.code || 'VIDEO_RENDER_ERROR',
          retryable: err.isRetryable,
        };
      }

      return {
        ok: false,
        errorCode: 'RENDER_EXECUTION_ERROR',
        retryable: true,
      };
    } finally {
      clearInterval(renewTimer);
      context.abortSignal.removeEventListener('abort', onParentAbort);
    }
  }
}
