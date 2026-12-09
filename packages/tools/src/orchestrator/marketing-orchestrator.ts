import {
  CampaignBriefSchema,
  CampaignExecutionModeSchema,
  type CampaignExecutionMode,
  type MarketingCycle,
  type PolicyScope,
} from '@infloura/schemas';
import { ORDERED_CYCLE_STAGES } from '@infloura/schemas';
import type {
  CancelCycleInput,
  CycleFilterOptions,
  CycleStatusReport,
  IMarketingOrchestrator,
  PauseCycleInput,
  ResumeCycleInput,
  RetryStageInput,
  StartCycleInput,
} from './types.js';
import type { ICycleRepository } from './repository.interface.js';
import {
  CycleLockedError,
  CycleNotFoundError,
  InvalidCycleStateTransitionError,
  StageNotFoundError,
  UnsupportedExecutionModeError,
} from './errors.js';
import { CycleStateMachine } from './state-machine.js';
import { StageRunner, type StageRunnerDependencies } from './stage-runner.js';

export class MarketingOrchestrator implements IMarketingOrchestrator {
  private readonly stageRunner: StageRunner;

  constructor(
    private readonly cycleRepo: ICycleRepository,
    deps: Omit<StageRunnerDependencies, 'cycleRepo'>
  ) {
    this.stageRunner = new StageRunner({
      ...deps,
      cycleRepo,
    });
  }

  /**
   * Starts a new marketing cycle and executes it through the stage pipeline.
   */
  public async startCycle(input: StartCycleInput): Promise<MarketingCycle> {
    const correlationId = input.correlationId ?? `corr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const idempotencyKey = input.idempotencyKey ?? `cyc_idem_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // 1. Validate optional CampaignBrief and enforce execution-mode prototype boundary BEFORE lock acquisition
    const validatedBrief =
      input.brief !== undefined ? CampaignBriefSchema.parse(input.brief) : undefined;
    const rawExecMode = input.campaignExecutionMode ?? input.metadata?.['executionMode'];
    let resolvedCampaignExecMode: CampaignExecutionMode | undefined =
      rawExecMode !== undefined ? CampaignExecutionModeSchema.parse(rawExecMode) : undefined;

    if (resolvedCampaignExecMode === 'LIVE_OUTBOX') {
      throw new UnsupportedExecutionModeError(
        'Execution mode "LIVE_OUTBOX" is disabled in this prototype; only "DRY_RUN_EXPORT" is permitted.'
      );
    }
    if (validatedBrief) {
      if (resolvedCampaignExecMode !== undefined && resolvedCampaignExecMode !== 'DRY_RUN_EXPORT') {
        throw new UnsupportedExecutionModeError(
          `Unsupported CampaignBrief execution mode "${resolvedCampaignExecMode}"; only "DRY_RUN_EXPORT" is permitted.`
        );
      }
      // Enforce non-publishing DRY_RUN_EXPORT server-side for CampaignBrief prototype cycles
      resolvedCampaignExecMode = 'DRY_RUN_EXPORT';
    }

    // 2. Idempotency Check
    const existing = await this.cycleRepo.getCycleByIdempotencyKey(idempotencyKey);
    if (existing) {
      return existing;
    }

    // 3. Scoped Concurrency Lock (isolated per workspace when workspaceId is provided)
    const workspaceIdMeta =
      typeof input.metadata?.['workspaceId'] === 'string' && input.metadata['workspaceId'].trim()
        ? input.metadata['workspaceId'].trim()
        : undefined;
    const lockKey = this.computeScopeLockKey(input.scope, workspaceIdMeta);
    const lockAcquired = await this.cycleRepo.acquireLock(lockKey, idempotencyKey, 300000); // 5 min TTL
    if (!lockAcquired) {
      throw new CycleLockedError(
        `Scope lock "${lockKey}" is currently held by another active cycle. Concurrency restricted.`
      );
    }

    const mergedMetadata: Record<string, unknown> = {
      ...(input.metadata ?? {}),
      ...(validatedBrief ? { campaignBrief: validatedBrief } : {}),
      ...(resolvedCampaignExecMode ? { executionMode: resolvedCampaignExecMode } : {}),
    };

    // 3. Create Cycle in CREATED state
    const cycle = await this.cycleRepo.createCycle({
      triggerType: input.triggerType,
      correlationId,
      scope: input.scope,
      state: 'CREATED',
      currentStage: 'RESEARCH',
      idempotencyKey,
      metadata: mergedMetadata,
    });

    // 4. Initialize all 11 stages in PENDING state
    for (let i = 0; i < ORDERED_CYCLE_STAGES.length; i++) {
      const stageType = ORDERED_CYCLE_STAGES[i]!;
      await this.cycleRepo.createStage({
        cycleId: cycle.id,
        stageType,
        sequenceOrder: i,
        status: 'PENDING',
        idempotencyKey: `stg_idem_${cycle.id}_${stageType}`,
        maxAttempts: input.maxStageAttempts ?? 3,
      });
    }

    // 5. Audit Event: CYCLE_CREATED
    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      eventType: 'CYCLE_CREATED',
      correlationId,
      actorType: 'SYSTEM',
      actorId: 'marketing_orchestrator',
      payload: { triggerType: input.triggerType, scope: input.scope },
    });

    // 6. Transition to RUNNING and start execution pipeline
    CycleStateMachine.assertCycleTransition('CREATED', 'RUNNING');
    const runningCycle = await this.cycleRepo.updateCycleState(cycle.id, 'RUNNING', {
      startedAt: new Date().toISOString(),
    });

    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      eventType: 'CYCLE_STARTED',
      correlationId,
      actorType: 'SYSTEM',
      actorId: 'marketing_orchestrator',
    });

    // Run the pipeline
    return this.runPipeline(runningCycle, input);
  }

  /**
   * Resumes an existing cycle from its current waiting/paused stage.
   */
  public async resumeCycle(input: ResumeCycleInput): Promise<MarketingCycle> {
    const cycle = await this.cycleRepo.getCycleById(input.cycleId);
    if (!cycle) {
      throw new CycleNotFoundError(`Cycle with ID "${input.cycleId}" not found.`);
    }

    if (cycle.state === 'COMPLETED' || cycle.state === 'CANCELLED' || cycle.state === 'FAILED') {
      throw new InvalidCycleStateTransitionError(
        `Cannot resume cycle in terminal state "${cycle.state}".`
      );
    }

    if (cycle.metadata?.['executionMode'] === 'LIVE_OUTBOX') {
      throw new UnsupportedExecutionModeError(
        'Cannot resume cycle in "LIVE_OUTBOX" mode: live external execution is disabled.'
      );
    }
    if (
      cycle.metadata?.['campaignBrief'] !== undefined &&
      cycle.metadata?.['executionMode'] !== 'DRY_RUN_EXPORT'
    ) {
      throw new UnsupportedExecutionModeError(
        'Cannot resume CampaignBrief prototype cycle outside "DRY_RUN_EXPORT" mode.'
      );
    }

    CycleStateMachine.assertCycleTransition(cycle.state, 'RUNNING');
    const resumedCycle = await this.cycleRepo.updateCycleState(cycle.id, 'RUNNING');

    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      eventType: 'CYCLE_RESUMED',
      correlationId: cycle.correlationId,
      actorType: input.actorType ?? 'SYSTEM',
      actorId: input.actorId ?? 'marketing_orchestrator',
      payload: { reason: input.reason ?? 'Resuming cycle execution' },
    });

    return this.runPipeline(resumedCycle, {
      executionMode: input.executionMode,
      mockSimulations: input.mockSimulations,
    } as StartCycleInput);
  }

  /**
   * Pauses an in-flight cycle.
   */
  public async pauseCycle(input: PauseCycleInput): Promise<MarketingCycle> {
    const cycle = await this.cycleRepo.getCycleById(input.cycleId);
    if (!cycle) {
      throw new CycleNotFoundError(`Cycle with ID "${input.cycleId}" not found.`);
    }

    CycleStateMachine.assertCycleTransition(cycle.state, 'PAUSED');
    const pausedCycle = await this.cycleRepo.updateCycleState(cycle.id, 'PAUSED', {
      pausedAt: new Date().toISOString(),
    });

    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      eventType: 'CYCLE_PAUSED',
      correlationId: cycle.correlationId,
      actorType: input.actorType ?? 'HUMAN_OPERATOR',
      actorId: input.actorId ?? 'operator',
      payload: { reason: input.reason },
    });

    return pausedCycle;
  }

  /**
   * Cancels a cycle and releases concurrency locks.
   */
  public async cancelCycle(input: CancelCycleInput): Promise<MarketingCycle> {
    const cycle = await this.cycleRepo.getCycleById(input.cycleId);
    if (!cycle) {
      throw new CycleNotFoundError(`Cycle with ID "${input.cycleId}" not found.`);
    }

    CycleStateMachine.assertCycleTransition(cycle.state, 'CANCELLED');
    const cancelledCycle = await this.cycleRepo.updateCycleState(cycle.id, 'CANCELLED', {
      completedAt: new Date().toISOString(),
      failureReason: input.reason,
    });

    const lockKey = this.computeScopeLockKey(
      cycle.scope,
      typeof cycle.metadata?.['workspaceId'] === 'string' ? (cycle.metadata['workspaceId'] as string) : undefined
    );
    await this.cycleRepo.releaseLock(lockKey, cycle.idempotencyKey);

    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      eventType: 'CYCLE_CANCELLED',
      correlationId: cycle.correlationId,
      actorType: input.actorType ?? 'HUMAN_OPERATOR',
      actorId: input.actorId ?? 'operator',
      payload: { reason: input.reason },
    });

    return cancelledCycle;
  }

  /**
   * Retries a specific failed stage.
   */
  public async retryStage(input: RetryStageInput): Promise<MarketingCycle> {
    const cycle = await this.cycleRepo.getCycleById(input.cycleId);
    if (!cycle) {
      throw new CycleNotFoundError(`Cycle with ID "${input.cycleId}" not found.`);
    }

    const stage = await this.cycleRepo.getStageByType(cycle.id, input.stageType);
    if (!stage) {
      throw new StageNotFoundError(`Stage "${input.stageType}" not found in cycle "${cycle.id}".`);
    }

    // Reset stage status to PENDING
    await this.cycleRepo.updateStage(stage.id, {
      status: 'PENDING',
      errorName: null,
      errorMessage: null,
    });

    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      stageType: input.stageType,
      eventType: 'STAGE_RETRY_SCHEDULED',
      correlationId: cycle.correlationId,
      actorType: input.actorType ?? 'HUMAN_OPERATOR',
      actorId: input.actorId ?? 'operator',
      payload: { reason: input.reason },
    });

    // Transition cycle back to RUNNING at the retried stage
    const updatedCycle = await this.cycleRepo.updateCycleState(cycle.id, 'RUNNING', {
      currentStage: input.stageType,
      failureReason: null,
    });

    return this.runPipeline(updatedCycle);
  }

  /**
   * Retrieves comprehensive status report for a cycle.
   */
  public async getCycleStatus(cycleId: string): Promise<CycleStatusReport> {
    const cycle = await this.cycleRepo.getCycleById(cycleId);
    if (!cycle) {
      throw new CycleNotFoundError(`Cycle with ID "${cycleId}" not found.`);
    }

    const stages = await this.cycleRepo.getStagesByCycleId(cycle.id);
    const events = await this.cycleRepo.getEventsByCycleId(cycle.id);
    const lockKey = this.computeScopeLockKey(
      cycle.scope,
      typeof cycle.metadata?.['workspaceId'] === 'string' ? (cycle.metadata['workspaceId'] as string) : undefined
    );
    const lock = await this.cycleRepo.getLock(lockKey);

    const isLocked = !!lock;
    const canResume =
      cycle.state === 'PAUSED' ||
      cycle.state === 'WAITING_FOR_APPROVAL' ||
      cycle.state === 'WAITING_FOR_DEPENDENCY';
    const canPause = cycle.state === 'RUNNING';
    const canCancel = cycle.state !== 'COMPLETED' && cycle.state !== 'CANCELLED';

    let waitingReason: string | undefined = undefined;
    if (cycle.state === 'WAITING_FOR_APPROVAL') {
      waitingReason = 'Awaiting human operator review of generated marketing content or policy change.';
    } else if (cycle.state === 'WAITING_FOR_DEPENDENCY') {
      waitingReason = 'Awaiting downstream dependency availability.';
    }

    return {
      cycle,
      stages,
      events,
      isLocked,
      canResume,
      canPause,
      canCancel,
      waitingReason,
    };
  }

  public async listCycles(filter?: CycleFilterOptions): Promise<MarketingCycle[]> {
    return this.cycleRepo.listCycles(filter);
  }

  public async processPendingCycles(): Promise<MarketingCycle[]> {
    const running = await this.cycleRepo.listCycles({ state: 'RUNNING' });
    const processed: MarketingCycle[] = [];

    for (const c of running) {
      const res = await this.runPipeline(c);
      processed.push(res);
    }

    return processed;
  }

  // ----------------------------------------------------
  // Internal Pipeline Loop
  // ----------------------------------------------------
  private async runPipeline(
    initialCycle: MarketingCycle,
    options?: StartCycleInput
  ): Promise<MarketingCycle> {
    let currentCycle = initialCycle;

    while (currentCycle.state === 'RUNNING') {
      const stage = await this.cycleRepo.getStageByType(currentCycle.id, currentCycle.currentStage);
      if (!stage) {
        throw new StageNotFoundError(
          `Stage "${currentCycle.currentStage}" does not exist in cycle "${currentCycle.id}".`
        );
      }

      // Mark stage as RUNNING
      const now = new Date().toISOString();
      await this.cycleRepo.updateStage(stage.id, {
        status: 'RUNNING',
        startedAt: stage.startedAt ?? now,
        lastHeartbeatAt: now,
        attemptCount: stage.attemptCount + 1,
      });

      await this.cycleRepo.recordEvent({
        cycleId: currentCycle.id,
        stageType: stage.stageType,
        eventType: 'STAGE_STARTED',
        correlationId: currentCycle.correlationId,
        actorType: 'SYSTEM',
        actorId: 'marketing_orchestrator',
      });

      try {
        const result = await this.stageRunner.executeStage(currentCycle, stage, options);

        // Update stage record
        await this.cycleRepo.updateStage(stage.id, {
          status: result.status,
          completedAt: result.status === 'COMPLETED' ? new Date().toISOString() : null,
          outputReferences: result.outputReferences,
        });

        // Merge artifact references into cycle
        const updates: Partial<MarketingCycle> = {};
        if (result.outputReferences.researchSignalIds) {
          updates.researchSignalIds = result.outputReferences.researchSignalIds as string[];
        }
        if (result.outputReferences.trendSignalIds) {
          updates.trendSignalIds = result.outputReferences.trendSignalIds as string[];
        }
        if (result.outputReferences.opportunityIds) {
          updates.opportunityIds = result.outputReferences.opportunityIds as string[];
        }
        if (result.outputReferences.activePolicyVersionId) {
          updates.activePolicyVersionId = result.outputReferences.activePolicyVersionId as string;
        }
        if (result.outputReferences.strategyPlanId !== undefined) {
          updates.strategyPlanId = (result.outputReferences.strategyPlanId as string | null) ?? null;
        }
        if (result.outputReferences.generatedContentDraftIds) {
          updates.generatedContentDraftIds = result.outputReferences.generatedContentDraftIds as string[];
        }
        if (result.outputReferences.approvalRequestIds) {
          updates.approvalRequestIds = result.outputReferences.approvalRequestIds as string[];
        }
        if (result.outputReferences.outboxMessageIds) {
          updates.outboxMessageIds = result.outputReferences.outboxMessageIds as string[];
        }
        if (result.outputReferences.observationIds) {
          updates.observationIds = result.outputReferences.observationIds as string[];
        }
        if (result.outputReferences.evaluationIds) {
          updates.evaluationIds = result.outputReferences.evaluationIds as string[];
        }
        if (result.outputReferences.learningIds) {
          updates.learningIds = result.outputReferences.learningIds as string[];
        }
        if (result.outputReferences.proposalIds) {
          updates.proposalIds = result.outputReferences.proposalIds as string[];
        }

        // Handle Stage State / Cycle State updates
        if (result.cycleStateChange) {
          currentCycle = await this.cycleRepo.updateCycleState(
            currentCycle.id,
            result.cycleStateChange,
            {
              ...updates,
              completedAt: result.cycleStateChange === 'COMPLETED' ? new Date().toISOString() : null,
            }
          );

          if (
            result.cycleStateChange === 'COMPLETED' ||
            result.cycleStateChange === 'CANCELLED' ||
            result.cycleStateChange === 'PARTIALLY_COMPLETED'
          ) {
            await this.cycleRepo.recordEvent({
              cycleId: currentCycle.id,
              eventType:
                result.cycleStateChange === 'COMPLETED'
                  ? 'CYCLE_COMPLETED'
                  : result.cycleStateChange === 'CANCELLED'
                    ? 'CYCLE_CANCELLED'
                    : 'CYCLE_PARTIALLY_COMPLETED',
              correlationId: currentCycle.correlationId,
              actorType: 'SYSTEM',
              actorId: 'marketing_orchestrator',
            });
            const lockKey = this.computeScopeLockKey(
              currentCycle.scope,
              typeof currentCycle.metadata?.['workspaceId'] === 'string'
                ? (currentCycle.metadata['workspaceId'] as string)
                : undefined
            );
            await this.cycleRepo.releaseLock(lockKey, currentCycle.idempotencyKey);
          } else if (
            result.cycleStateChange === 'WAITING_FOR_APPROVAL' ||
            result.cycleStateChange === 'WAITING_FOR_DEPENDENCY'
          ) {
            await this.cycleRepo.recordEvent({
              cycleId: currentCycle.id,
              stageType: stage.stageType,
              eventType: result.cycleStateChange as any,
              correlationId: currentCycle.correlationId,
              actorType: 'SYSTEM',
              actorId: 'marketing_orchestrator',
            });
            if (result.cycleStateChange === 'WAITING_FOR_DEPENDENCY') {
              const lockKey = this.computeScopeLockKey(
                currentCycle.scope,
                typeof currentCycle.metadata?.['workspaceId'] === 'string'
                  ? (currentCycle.metadata['workspaceId'] as string)
                  : undefined
              );
              await this.cycleRepo.releaseLock(lockKey, currentCycle.idempotencyKey);
            }
          }
          break; // Stop running loop on state change
        } else if (result.nextStage) {
          currentCycle = await this.cycleRepo.updateCycleState(currentCycle.id, 'RUNNING', {
            ...updates,
            currentStage: result.nextStage,
          });

          await this.cycleRepo.recordEvent({
            cycleId: currentCycle.id,
            stageType: stage.stageType,
            eventType: 'STAGE_COMPLETED',
            correlationId: currentCycle.correlationId,
            actorType: 'SYSTEM',
            actorId: 'marketing_orchestrator',
          });

          if (options?.executionMode === 'STEP_BY_STEP') {
            break;
          }
        } else {
          // Terminal completion
          currentCycle = await this.cycleRepo.updateCycleState(currentCycle.id, 'COMPLETED', {
            ...updates,
            completedAt: new Date().toISOString(),
          });
          const lockKey = this.computeScopeLockKey(
            currentCycle.scope,
            typeof currentCycle.metadata?.['workspaceId'] === 'string'
              ? (currentCycle.metadata['workspaceId'] as string)
              : undefined
          );
          await this.cycleRepo.releaseLock(lockKey, currentCycle.idempotencyKey);
          break;
        }
      } catch (err: any) {
        // Stage execution failed
        const isRetryable = err?.isRetryable !== false;
        await this.cycleRepo.updateStage(stage.id, {
          status: 'FAILED',
          errorName: err?.name || 'Error',
          errorMessage: err?.message || String(err),
          isRetryable,
        });

        await this.cycleRepo.recordEvent({
          cycleId: currentCycle.id,
          stageType: stage.stageType,
          eventType: 'STAGE_FAILED',
          correlationId: currentCycle.correlationId,
          actorType: 'SYSTEM',
          actorId: 'marketing_orchestrator',
          payload: { errorName: err?.name, errorMessage: err?.message },
        });

        currentCycle = await this.cycleRepo.updateCycleState(currentCycle.id, 'FAILED', {
          failureReason: `Stage "${stage.stageType}" failed: ${err?.message}`,
        });

        const lockKey = this.computeScopeLockKey(
          currentCycle.scope,
          typeof currentCycle.metadata?.['workspaceId'] === 'string'
            ? (currentCycle.metadata['workspaceId'] as string)
            : undefined
        );
        await this.cycleRepo.releaseLock(lockKey, currentCycle.idempotencyKey);
        break;
      }
    }

    return currentCycle;
  }

  private computeScopeLockKey(scope: PolicyScope, workspaceId?: string): string {
    const audience = scope.targetAudience || 'GLOBAL';
    const channel = scope.channel || 'ALL';
    return workspaceId
      ? `lock_scope_${workspaceId}_${audience}_${channel}`
      : `lock_scope_${audience}_${channel}`;
  }
}
