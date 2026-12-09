import crypto from 'node:crypto';
import type { VideoAiPlanningJob, VideoIntelligentWorkflow } from '@infloura/schemas';
import {
  VideoAiPlanningLeaseFencedError,
  VideoIntelligentWorkflowLeaseFencedError,
  type IVideoAiPlanningJobRepository,
  type IVideoIntelligentWorkflowRepository,
} from '@infloura/database';
import {
  AiScenePlanningEngine,
  AiScenePlanningValidationError,
} from '../planner/ai-scene-planning-engine.js';
import { ScenePlannerProviderError } from '../planner/scene-planner-provider.js';
import {
  IntelligentEditingOrchestrator,
  IntelligentOrchestratorError,
} from '../orchestrator/intelligent-editing-orchestrator.js';

export interface AiScenePlanningWorkerOptions {
  jobRepo: IVideoAiPlanningJobRepository;
  engine?: AiScenePlanningEngine | undefined;
  workflowRepo?: IVideoIntelligentWorkflowRepository | undefined;
  orchestrator?: IntelligentEditingOrchestrator | undefined;
  enabled?: boolean | undefined;
  workerId?: string | undefined;
  leaseDurationMs?: number | undefined;
  pollIntervalMs?: number | undefined;
  concurrencyLimit?: number | undefined;
  shutdownTimeoutMs?: number | undefined;
  retryBackoffBaseMs?: number | undefined;
}

/**
 * Disabled-by-default durable worker for M6 AI Scene Planning jobs.
 * Uses lease fencing, periodic renewal, bounded concurrency, and graceful drain on shutdown.
 */
export class AiScenePlanningWorker {
  public readonly workerId: string;
  public readonly enabled: boolean;
  public readonly concurrencyLimit: number;

  private readonly jobRepo: IVideoAiPlanningJobRepository;
  private readonly engine?: AiScenePlanningEngine | undefined;
  private readonly workflowRepo?: IVideoIntelligentWorkflowRepository | undefined;
  private readonly orchestrator?: IntelligentEditingOrchestrator | undefined;
  private readonly leaseDurationMs: number;
  private readonly pollIntervalMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly retryBackoffBaseMs: number;

  private pollTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isStopping = false;
  private readonly activeTasks = new Map<string, Promise<void>>();
  private readonly activeControllers = new Map<string, AbortController>();
  private activeStopPromise: Promise<{ drained: boolean; timedOutCount: number }> | null = null;

  constructor(options: AiScenePlanningWorkerOptions) {
    this.enabled = options.enabled ?? false;
    this.jobRepo = options.jobRepo;
    this.engine = options.engine;
    this.workflowRepo = options.workflowRepo;
    this.orchestrator = options.orchestrator;
    this.workerId = options.workerId || `ai_planner_${crypto.randomUUID()}`;
    this.leaseDurationMs = options.leaseDurationMs ?? 60_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 5_000;
    this.concurrencyLimit = Math.max(1, Math.floor(options.concurrencyLimit ?? 1));
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 5_000;
    this.retryBackoffBaseMs = options.retryBackoffBaseMs ?? 5_000;

    if (this.enabled && !this.engine && !this.orchestrator) {
      throw new Error('AiScenePlanningWorker cannot be enabled without an AiScenePlanningEngine or IntelligentEditingOrchestrator.');
    }
  }

  public getStatus(): {
    enabled: boolean;
    isRunning: boolean;
    isStopping: boolean;
    activeCount: number;
    concurrencyLimit: number;
  } {
    return {
      enabled: this.enabled,
      isRunning: this.isRunning,
      isStopping: this.isStopping,
      activeCount: this.activeTasks.size,
      concurrencyLimit: this.concurrencyLimit,
    };
  }

  public start(): void {
    if (!this.enabled || (!this.engine && !this.orchestrator) || this.isRunning || this.isStopping) {
      return;
    }
    this.isRunning = true;
    this.scheduleNextPoll();
  }

  private scheduleNextPoll(): void {
    if (!this.isRunning || this.isStopping) return;
    this.pollTimer = setTimeout(async () => {
      try {
        await this.pollOnce();
      } catch {
        // Resilient poll loop
      } finally {
        this.scheduleNextPoll();
      }
    }, this.pollIntervalMs);
  }

  public async pollOnce(): Promise<number> {
    if (!this.enabled || (!this.engine && !this.orchestrator) || this.isStopping) {
      return 0;
    }

    let claimedCount = 0;
    if (this.workflowRepo && this.orchestrator) {
      await this.workflowRepo.recoverStaleLeases();
      while (!this.isStopping && this.activeTasks.size < this.concurrencyLimit) {
        const wf = await this.workflowRepo.claimNextDueWorkflow(this.workerId, this.leaseDurationMs);
        if (!wf) break;
        claimedCount++;
        const promise = this.executeWorkflow(wf).finally(() => {
          this.activeTasks.delete(wf.id);
        });
        this.activeTasks.set(wf.id, promise);
      }
    }

    if (this.engine) {
      while (!this.isStopping && this.activeTasks.size < this.concurrencyLimit) {
        const job = await this.jobRepo.claimNextDueJob(this.workerId, this.leaseDurationMs);
        if (!job) break;
        claimedCount++;
        const promise = this.executeJob(job).finally(() => {
          this.activeTasks.delete(job.id);
        });
        this.activeTasks.set(job.id, promise);
      }
    }
    return claimedCount;
  }

  private async executeWorkflow(wf: VideoIntelligentWorkflow): Promise<void> {
    const controller = new AbortController();
    this.activeControllers.set(wf.id, controller);
    let currentEpoch = wf.leaseEpoch;
    let leaseFenced = false;

    const renewTimer = setInterval(async () => {
      if (leaseFenced || controller.signal.aborted || this.isStopping) return;
      try {
        const renewed = await this.workflowRepo!.renewLease(wf.id, this.workerId, currentEpoch, this.leaseDurationMs);
        currentEpoch = renewed.leaseEpoch;
      } catch (err) {
        if (err instanceof VideoIntelligentWorkflowLeaseFencedError) {
          leaseFenced = true;
          controller.abort(err);
        }
      }
    }, Math.max(25, Math.floor(this.leaseDurationMs / 3)));

    try {
      await this.orchestrator!.executeLeasedWorkflow(wf, {
        workerId: this.workerId,
        signal: controller.signal,
        isLeaseFenced: () => leaseFenced,
      });
    } catch (err: unknown) {
      if (err instanceof VideoIntelligentWorkflowLeaseFencedError || leaseFenced) {
        return;
      }
      const isCancelled = controller.signal.aborted;
      const errorCode = isCancelled
        ? 'WORKER_SHUTDOWN_CANCELLED'
        : err instanceof IntelligentOrchestratorError ||
            err instanceof ScenePlannerProviderError ||
            err instanceof AiScenePlanningValidationError
          ? err.code
          : 'INTELLIGENT_ORCHESTRATOR_ERROR';
      const retryable = isCancelled
        ? true
        : err instanceof IntelligentOrchestratorError ||
            err instanceof ScenePlannerProviderError ||
            err instanceof AiScenePlanningValidationError
          ? err.retryable
          : false;
      const delay = this.retryBackoffBaseMs * Math.max(1, wf.attemptCount);
      try {
        await this.workflowRepo!.failOrRetryWorkflow(
          wf.id,
          this.workerId,
          currentEpoch,
          errorCode,
          retryable,
          delay
        );
      } catch {
        // Ignore if lease was concurrently fenced
      }
    } finally {
      clearInterval(renewTimer);
      this.activeControllers.delete(wf.id);
    }
  }

  private async executeJob(job: VideoAiPlanningJob): Promise<void> {
    const controller = new AbortController();
    this.activeControllers.set(job.id, controller);
    let currentEpoch = job.leaseEpoch;
    let leaseFenced = false;

    const renewTimer = setInterval(async () => {
      if (leaseFenced || controller.signal.aborted || this.isStopping) return;
      try {
        const renewed = await this.jobRepo.renewLease(job.id, this.workerId, currentEpoch, this.leaseDurationMs);
        currentEpoch = renewed.leaseEpoch;
      } catch (err) {
        if (err instanceof VideoAiPlanningLeaseFencedError) {
          leaseFenced = true;
          controller.abort(err);
        }
      }
    }, Math.max(25, Math.floor(this.leaseDurationMs / 3)));

    try {
      const result = await this.engine!.executePlanningJob(job, {
        signal: controller.signal,
        isLeaseFenced: () => leaseFenced,
      });

      if (leaseFenced) {
        return;
      }

      if (controller.signal.aborted) {
        const delay = this.retryBackoffBaseMs * Math.max(1, job.attemptCount);
        await this.jobRepo.failOrRetryJob(
          job.id,
          this.workerId,
          currentEpoch,
          'WORKER_SHUTDOWN_CANCELLED',
          true,
          delay
        );
        return;
      }

      await this.jobRepo.completeJob(job.id, this.workerId, currentEpoch, {
        modelId: result.telemetry.modelId,
        providerName: result.telemetry.providerName,
        tokenUsage: result.telemetry.tokenUsage,
      });
    } catch (err: unknown) {
      if (err instanceof VideoAiPlanningLeaseFencedError || leaseFenced) {
        return;
      }

      const isCancelled = controller.signal.aborted;
      const errorCode = isCancelled
        ? 'WORKER_SHUTDOWN_CANCELLED'
        : err instanceof ScenePlannerProviderError || err instanceof AiScenePlanningValidationError
          ? err.code
          : 'AI_PLANNING_ERROR';
      const retryable = isCancelled
        ? true
        : err instanceof ScenePlannerProviderError || err instanceof AiScenePlanningValidationError
          ? err.retryable
          : false;

      const delay = this.retryBackoffBaseMs * Math.max(1, job.attemptCount);
      try {
        await this.jobRepo.failOrRetryJob(
          job.id,
          this.workerId,
          currentEpoch,
          errorCode,
          retryable,
          delay
        );
      } catch {
        // Ignore if lease was concurrently fenced
      }
    } finally {
      clearInterval(renewTimer);
      this.activeControllers.delete(job.id);
    }
  }

  public markStopped(): void {
    this.isStopping = true;
    this.isRunning = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public async stop(timeoutMs?: number): Promise<{ drained: boolean; timedOutCount: number }> {
    if (this.activeStopPromise) {
      return this.activeStopPromise;
    }

    this.markStopped();
    const effectiveTimeoutMs = timeoutMs ?? this.shutdownTimeoutMs;

    this.activeStopPromise = (async (): Promise<{ drained: boolean; timedOutCount: number }> => {
      if (this.activeTasks.size === 0) {
        return { drained: true, timedOutCount: 0 };
      }

      let timer: NodeJS.Timeout | undefined;
      const drainAll = Promise.allSettled(Array.from(this.activeTasks.values())).then(() => true);
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), effectiveTimeoutMs);
      });

      const drained = await Promise.race([drainAll, timeout]);
      if (timer) clearTimeout(timer);

      if (!drained) {
        for (const ctrl of this.activeControllers.values()) {
          if (!ctrl.signal.aborted) {
            ctrl.abort(new Error('AiScenePlanningWorker shutdown drain timed out.'));
          }
        }
      }

      return {
        drained,
        timedOutCount: drained ? 0 : this.activeTasks.size,
      };
    })().finally(() => {
      this.activeStopPromise = null;
    });

    return this.activeStopPromise;
  }
}
