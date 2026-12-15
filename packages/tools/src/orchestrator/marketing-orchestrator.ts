import {
  CampaignBriefSchema,
  CampaignExecutionModeSchema,
  type CampaignExecutionMode,
  type CycleState,
  type MarketingCycle,
  type PolicyScope,
  type StageStatus,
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
  CycleExecutionAbortedError,
} from './errors.js';
import { CycleStateMachine } from './state-machine.js';
import { StageRunner, type StageRunnerDependencies } from './stage-runner.js';
import {
  computeCanonicalScopeLockKey,
  type CycleStateMutationFencingContext,
  type DetailedCycleLock,
  type StageMutationFencingContext,
  type ScopeLockFencingContext,
  CycleStreamEpochMismatchError,
  CycleStateMutationFencedError,
  StageMutationFencedError,
} from '@infloura/database';
import type { DatabaseProcessLeaseManager } from '../execution/process-lease.js';

function isFencingOrAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as Error).name;
  return (
    err instanceof StageMutationFencedError ||
    err instanceof CycleStateMutationFencedError ||
    err instanceof CycleStreamEpochMismatchError ||
    err instanceof CycleExecutionAbortedError ||
    name === 'StageMutationFencedError' ||
    name === 'CycleStateMutationFencedError' ||
    name === 'CycleStreamEpochMismatchError' ||
    name === 'CycleExecutionAbortedError'
  );
}

export class MarketingOrchestrator implements IMarketingOrchestrator {
  private readonly stageRunner: StageRunner;
  private processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  private explicitFencingContext?: ScopeLockFencingContext | undefined;
  private readonly activeCycleLockEpochs = new Map<string, number>();
  private readonly defaultFencingContext: ScopeLockFencingContext = {
    instanceId: 'inst_orchestrator',
    processEpoch: 1,
    daemonRole: 'EXECUTION_WORKER',
  };

  constructor(
    private readonly cycleRepo: ICycleRepository,
    deps: Omit<StageRunnerDependencies, 'cycleRepo'>
  ) {
    this.stageRunner = new StageRunner({
      ...deps,
      cycleRepo,
    });
  }

  public setProcessLeaseManager(manager: DatabaseProcessLeaseManager): void {
    this.processLeaseManager = manager;
  }

  public getProcessLeaseManager(): DatabaseProcessLeaseManager | undefined {
    return this.processLeaseManager;
  }

  public setFencingContext(context: ScopeLockFencingContext): void {
    this.explicitFencingContext = context;
  }

  private shouldPropagateFencingToStages(inputFencing?: ScopeLockFencingContext): boolean {
    return Boolean(inputFencing || this.explicitFencingContext || this.processLeaseManager);
  }

  private computeLegacyScopeLockKey(scope: PolicyScope): string {
    const audience = scope.targetAudience || 'GLOBAL';
    const channel = scope.channel || 'ALL';
    return `lock_scope_${audience}_${channel}`;
  }

  private async listCycleLocks(cycle: MarketingCycle): Promise<DetailedCycleLock[]> {
    if (typeof this.cycleRepo.listLocksByCycleId === 'function') {
      return this.cycleRepo.listLocksByCycleId(cycle.id);
    }

    const candidateKeys = Array.from(
      new Set([this.computeScopeLockKey(cycle.scope), this.computeLegacyScopeLockKey(cycle.scope)])
    );
    const results: DetailedCycleLock[] = [];
    for (const key of candidateKeys) {
      const lock =
        typeof this.cycleRepo.getLockDetails === 'function'
          ? await this.cycleRepo.getLockDetails(key)
          : await this.cycleRepo.getLock(key);
      if (lock && lock.cycleId === cycle.id) {
        const detailed = lock as DetailedCycleLock;
        results.push({
          ...detailed,
          ownerInstanceId: detailed.ownerInstanceId ?? '',
          ownerProcessEpoch: detailed.ownerProcessEpoch ?? 1,
          lockEpoch: detailed.lockEpoch ?? 1,
          isHeld: detailed.isHeld ?? true,
        });
      }
    }
    return results;
  }

  private async resolveAuthoritativeCycleLock(
    cycle: MarketingCycle,
    inputFencing?: { lockKey?: string | undefined }
  ): Promise<{ lockKey: string; activeLock: DetailedCycleLock | null }> {
    const nowMs = Date.now();
    const allCycleLocks = await this.listCycleLocks(cycle);
    const activeHeldLocks = allCycleLocks.filter(
      (l) => l.isHeld && l.cycleId === cycle.id && new Date(l.expiresAt).getTime() > nowMs
    );

    if (activeHeldLocks.length > 1) {
      throw new CycleStateMutationFencedError(
        `Ambiguous lock ownership for cycle "${cycle.id}": multiple active locks held (${activeHeldLocks.map((l) => l.lockKey).join(', ')}).`
      );
    }

    const singleActive = activeHeldLocks[0] ?? null;

    if (inputFencing?.lockKey && inputFencing.lockKey.trim().length > 0) {
      const explicitKey = inputFencing.lockKey.trim();
      if (singleActive && singleActive.lockKey !== explicitKey) {
        throw new CycleStateMutationFencedError(
          `Scope lock key conflict for cycle "${cycle.id}": caller specified "${explicitKey}", but active lock is "${singleActive.lockKey}".`
        );
      }
      return { lockKey: explicitKey, activeLock: singleActive };
    }

    if (singleActive) {
      return { lockKey: singleActive.lockKey, activeLock: singleActive };
    }

    const canonicalKey = this.computeScopeLockKey(cycle.scope);
    if (allCycleLocks.some((l) => l.lockKey === canonicalKey)) {
      return { lockKey: canonicalKey, activeLock: null };
    }
    if (allCycleLocks.length === 1) {
      return { lockKey: allCycleLocks[0]!.lockKey, activeLock: null };
    }
    if (allCycleLocks.length > 1) {
      throw new CycleStateMutationFencedError(
        `Ambiguous historical lock records for cycle "${cycle.id}": ${allCycleLocks.map((l) => l.lockKey).join(', ')}.`
      );
    }
    return { lockKey: canonicalKey, activeLock: null };
  }

  public resolveScopeLockKey(
    scope: PolicyScope,
    fencingContext?: { lockKey?: string | undefined }
  ): string {
    if (fencingContext?.lockKey && fencingContext.lockKey.trim().length > 0) {
      return fencingContext.lockKey.trim();
    }
    return this.computeScopeLockKey(scope);
  }

  private resolveFencingContext(inputFencing?: ScopeLockFencingContext): ScopeLockFencingContext {
    if (inputFencing && inputFencing.instanceId && inputFencing.processEpoch && inputFencing.daemonRole) {
      return inputFencing;
    }
    if (this.explicitFencingContext) {
      return this.explicitFencingContext;
    }
    if (this.processLeaseManager) {
      return {
        instanceId: this.processLeaseManager.instanceId,
        processEpoch: this.processLeaseManager.leaseEpoch,
        daemonRole: this.processLeaseManager.role || 'EXECUTION_WORKER',
      };
    }
    return this.defaultFencingContext;
  }

  private async getExpectedLockEpoch(
    cycleId: string,
    lockKey: string,
    explicitEpoch?: number
  ): Promise<number> {
    if (typeof explicitEpoch === 'number') {
      this.activeCycleLockEpochs.set(cycleId, explicitEpoch);
      return explicitEpoch;
    }
    const cached = this.activeCycleLockEpochs.get(cycleId);
    if (typeof cached === 'number') {
      return cached;
    }
    const lock =
      'getLockDetails' in this.cycleRepo &&
      typeof (this.cycleRepo as any).getLockDetails === 'function'
        ? await (this.cycleRepo as any).getLockDetails(lockKey)
        : await this.cycleRepo.getLock(lockKey);
    const epoch = lock?.lockEpoch ?? 1;
    this.activeCycleLockEpochs.set(cycleId, epoch);
    return epoch;
  }

  private async buildCycleFencingContext(
    cycle: MarketingCycle,
    expectedPriorState?: CycleState,
    inputFencing?: ScopeLockFencingContext,
    expectedLockEpoch?: number,
    resolvedLockKey?: string
  ): Promise<CycleStateMutationFencingContext> {
    const base = this.resolveFencingContext(inputFencing);
    const lockKey =
      resolvedLockKey ?? (await this.resolveAuthoritativeCycleLock(cycle, inputFencing)).lockKey;
    const lockEpoch = await this.getExpectedLockEpoch(cycle.id, lockKey, expectedLockEpoch);

    const ctx: CycleStateMutationFencingContext = {
      instanceId: base.instanceId,
      processEpoch: base.processEpoch,
      daemonRole: base.daemonRole,
      lockKey,
      expectedLockEpoch: lockEpoch,
    };
    if (expectedPriorState) {
      ctx.expectedPriorState = expectedPriorState;
    }
    return ctx;
  }

  private async buildStageFencingContext(
    cycle: MarketingCycle,
    expectedStageStatus?: StageStatus,
    inputFencing?: ScopeLockFencingContext,
    expectedLockEpoch?: number,
    streamEpoch?: number,
    resolvedLockKey?: string
  ): Promise<StageMutationFencingContext> {
    const base = this.resolveFencingContext(inputFencing);
    const lockKey =
      resolvedLockKey ?? (await this.resolveAuthoritativeCycleLock(cycle, inputFencing)).lockKey;
    const lockEpoch = await this.getExpectedLockEpoch(cycle.id, lockKey, expectedLockEpoch);

    const ctx: StageMutationFencingContext = {
      cycleId: cycle.id,
      instanceId: base.instanceId,
      processEpoch: base.processEpoch,
      daemonRole: base.daemonRole,
      lockKey,
      expectedLockEpoch: lockEpoch,
    };
    if (typeof streamEpoch === 'number') {
      ctx.expectedStreamEpoch = streamEpoch;
      ctx.requireStreamEpoch = true;
    }
    if (expectedStageStatus) {
      ctx.expectedStageStatus = expectedStageStatus;
    }
    return ctx;
  }

  private async safeReleaseLock(
    lockKey: string,
    cycle: MarketingCycle,
    fencingCtx: ScopeLockFencingContext,
    lockEpoch: number
  ): Promise<void> {
    const releaseOptions = {
      instanceId: fencingCtx.instanceId,
      processEpoch: fencingCtx.processEpoch,
      lockEpoch,
      daemonRole: fencingCtx.daemonRole,
    };
    let released = await this.cycleRepo.releaseLock(lockKey, cycle.id, releaseOptions);
    if (!released && cycle.idempotencyKey) {
      released = await this.cycleRepo.releaseLock(lockKey, cycle.idempotencyKey, releaseOptions);
    }
    this.activeCycleLockEpochs.delete(cycle.id);
  }

  /**
   * Starts a new marketing cycle and executes it through the stage pipeline.
   */
  public async startCycle(input: StartCycleInput): Promise<MarketingCycle> {
    const correlationId = input.correlationId ?? `corr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const idempotencyKey = input.idempotencyKey ?? `cyc_idem_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // 1. Validate optional CampaignBrief and enforce execution-mode prototype boundary BEFORE lock acquisition
    const rawBrief = input.brief ?? input.metadata?.['campaignBrief'];
    const validatedBrief =
      rawBrief !== undefined ? CampaignBriefSchema.parse(rawBrief) : undefined;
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

    const cycleId = input.id ?? `cyc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // 3. Scoped Concurrency Lock (Step 70 fencing + optional workspace isolation when no explicit lockKey override)
    const fencingBase = this.resolveFencingContext(input.fencingContext);
    const workspaceIdMeta =
      typeof input.metadata?.['workspaceId'] === 'string' && input.metadata['workspaceId'].trim()
        ? input.metadata['workspaceId'].trim()
        : undefined;
    const lockKey =
      input.fencingContext?.lockKey && input.fencingContext.lockKey.trim().length > 0
        ? input.fencingContext.lockKey.trim()
        : this.computeScopeLockKey(input.scope, workspaceIdMeta);
    const lockAcquired = await this.cycleRepo.acquireLock(lockKey, cycleId, 300000, {
      instanceId: fencingBase.instanceId,
      processEpoch: fencingBase.processEpoch,
      daemonRole: fencingBase.daemonRole,
    });
    if (!lockAcquired) {
      throw new CycleLockedError(
        `Scope lock "${lockKey}" is currently held by another active cycle. Concurrency restricted.`
      );
    }
    if (input.expectedLockEpoch === undefined) {
      this.activeCycleLockEpochs.delete(cycleId);
    }
    const lockEpoch = await this.getExpectedLockEpoch(cycleId, lockKey, input.expectedLockEpoch);

    const mergedMetadata: Record<string, unknown> = {
      ...(input.metadata ?? {}),
      ...(validatedBrief ? { campaignBrief: validatedBrief } : {}),
      ...(resolvedCampaignExecMode ? { executionMode: resolvedCampaignExecMode } : {}),
    };

    // 3. Create Cycle in CREATED state
    const cycle = await this.cycleRepo.createCycle({
      id: cycleId,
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
    const runningCycle = await this.cycleRepo.updateCycleState(
      cycle.id,
      'RUNNING',
      {
        startedAt: new Date().toISOString(),
      },
      {
        instanceId: fencingBase.instanceId,
        processEpoch: fencingBase.processEpoch,
        daemonRole: fencingBase.daemonRole,
        lockKey,
        expectedPriorState: 'CREATED',
        expectedLockEpoch: lockEpoch,
      }
    );

    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      eventType: 'CYCLE_STARTED',
      correlationId,
      actorType: 'SYSTEM',
      actorId: 'marketing_orchestrator',
    });

    // Run the pipeline
    const pipelineInput: StartCycleInput = this.shouldPropagateFencingToStages(input.fencingContext)
      ? {
          ...input,
          fencingContext: {
            ...fencingBase,
            lockKey,
          },
          expectedLockEpoch: input.expectedLockEpoch ?? lockEpoch,
        }
      : input;
    return this.runPipeline(runningCycle, pipelineInput);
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

    const fencingBase = this.resolveFencingContext(input.fencingContext);
    const { lockKey, activeLock } = await this.resolveAuthoritativeCycleLock(cycle, input.fencingContext);

    if (activeLock) {
      const ownerMatches =
        (!activeLock.ownerInstanceId || activeLock.ownerInstanceId === fencingBase.instanceId) &&
        (activeLock.ownerProcessEpoch === undefined || activeLock.ownerProcessEpoch === fencingBase.processEpoch) &&
        (input.expectedLockEpoch === undefined || activeLock.lockEpoch === input.expectedLockEpoch);
      if (!ownerMatches) {
        throw new CycleStateMutationFencedError(
          `Cycle "${cycle.id}" lock "${lockKey}" is actively held by instance "${activeLock.ownerInstanceId}" (processEpoch ${activeLock.ownerProcessEpoch}, lockEpoch ${activeLock.lockEpoch}); caller "${fencingBase.instanceId}" (processEpoch ${fencingBase.processEpoch}) cannot resume.`
        );
      }
      if (input.expectedLockEpoch === undefined) {
        this.activeCycleLockEpochs.set(cycle.id, activeLock.lockEpoch);
      }
    } else {
      let resumed = false;
      if ('resumeCycleLock' in this.cycleRepo && typeof (this.cycleRepo as any).resumeCycleLock === 'function') {
        resumed = await (this.cycleRepo as any).resumeCycleLock(lockKey, cycle.id, 300000, {
          instanceId: fencingBase.instanceId,
          processEpoch: fencingBase.processEpoch,
          daemonRole: fencingBase.daemonRole,
          expectedLockEpoch: input.expectedLockEpoch,
        });
      }
      if (!resumed) {
        const acquired = await this.cycleRepo.acquireLock(lockKey, cycle.id, 300000, {
          instanceId: fencingBase.instanceId,
          processEpoch: fencingBase.processEpoch,
          daemonRole: fencingBase.daemonRole,
        });
        if (!acquired) {
          throw new CycleLockedError(
            `Scope lock "${lockKey}" is currently held or unavailable for cycle "${cycle.id}".`
          );
        }
      }
      if (input.expectedLockEpoch === undefined) {
        this.activeCycleLockEpochs.delete(cycle.id);
      }
    }

    const effectiveInputFencing: ScopeLockFencingContext | undefined =
      this.shouldPropagateFencingToStages(input.fencingContext)
        ? {
            ...fencingBase,
            lockKey,
          }
        : undefined;

    const cycleFencingCtx = await this.buildCycleFencingContext(
      cycle,
      cycle.state,
      effectiveInputFencing ?? input.fencingContext,
      input.expectedLockEpoch,
      lockKey
    );
    CycleStateMachine.assertCycleTransition(cycle.state, 'RUNNING');
    const resumedCycle = await this.cycleRepo.updateCycleState(
      cycle.id,
      'RUNNING',
      undefined,
      cycleFencingCtx
    );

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
      fencingContext: effectiveInputFencing,
      expectedLockEpoch: input.expectedLockEpoch ?? cycleFencingCtx.expectedLockEpoch,
      abortSignal: input.abortSignal,
      workerFencing: input.workerFencing,
      testHooks: input.testHooks,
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

    const cycleFencingCtx = await this.buildCycleFencingContext(
      cycle,
      cycle.state,
      input.fencingContext,
      input.expectedLockEpoch
    );

    CycleStateMachine.assertCycleTransition(cycle.state, 'PAUSED');
    const pausedCycle = await this.cycleRepo.updateCycleState(
      cycle.id,
      'PAUSED',
      {
        pausedAt: new Date().toISOString(),
      },
      cycleFencingCtx
    );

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

    const { lockKey } = await this.resolveAuthoritativeCycleLock(cycle, input.fencingContext);
    const cycleFencingCtx = await this.buildCycleFencingContext(
      cycle,
      cycle.state,
      input.fencingContext,
      input.expectedLockEpoch,
      lockKey
    );

    CycleStateMachine.assertCycleTransition(cycle.state, 'CANCELLED');
    const cancelledCycle = await this.cycleRepo.updateCycleState(
      cycle.id,
      'CANCELLED',
      {
        completedAt: new Date().toISOString(),
        failureReason: input.reason,
      },
      cycleFencingCtx
    );

    const releaseFencing = this.resolveFencingContext(input.fencingContext);
    const lockEpoch = await this.getExpectedLockEpoch(cycle.id, lockKey, input.expectedLockEpoch);
    await this.safeReleaseLock(lockKey, cycle, releaseFencing, lockEpoch);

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

    const { lockKey: retryLockKey } = await this.resolveAuthoritativeCycleLock(cycle, input.fencingContext);
    const stageFencingCtx = await this.buildStageFencingContext(
      cycle,
      stage.status,
      input.fencingContext,
      input.expectedLockEpoch,
      cycle.streamEpoch,
      retryLockKey
    );

    // Reset stage status to PENDING
    await this.cycleRepo.updateStage(
      stage.id,
      {
        status: 'PENDING',
        errorName: null,
        errorMessage: null,
      },
      stageFencingCtx
    );

    await this.cycleRepo.recordEvent({
      cycleId: cycle.id,
      stageType: input.stageType,
      eventType: 'STAGE_RETRY_SCHEDULED',
      correlationId: cycle.correlationId,
      actorType: input.actorType ?? 'HUMAN_OPERATOR',
      actorId: input.actorId ?? 'operator',
      payload: { reason: input.reason },
    });

    const cycleFencingCtx = await this.buildCycleFencingContext(
      cycle,
      cycle.state,
      input.fencingContext,
      input.expectedLockEpoch,
      retryLockKey
    );

    // Transition cycle back to RUNNING at the retried stage
    const updatedCycle = await this.cycleRepo.updateCycleState(
      cycle.id,
      'RUNNING',
      {
        currentStage: input.stageType,
        failureReason: null,
      },
      cycleFencingCtx
    );

    const retryFencingBase = this.resolveFencingContext(input.fencingContext);
    return this.runPipeline(updatedCycle, {
      fencingContext: this.shouldPropagateFencingToStages(input.fencingContext)
        ? { ...retryFencingBase, lockKey: retryLockKey }
        : undefined,
      expectedLockEpoch: input.expectedLockEpoch ?? cycleFencingCtx.expectedLockEpoch,
    } as StartCycleInput);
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
    const allCycleLocks = await this.listCycleLocks(cycle);
    const nowMs = Date.now();
    const activeLock = allCycleLocks.find(
      (l) => l.isHeld && l.cycleId === cycle.id && new Date(l.expiresAt).getTime() > nowMs
    );

    const isLocked = Boolean(activeLock);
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

  private async releaseCycleScopeLock(
    cycle: MarketingCycle,
    options?: StartCycleInput
  ): Promise<void> {
    const { lockKey } = await this.resolveAuthoritativeCycleLock(cycle, options?.fencingContext);
    const releaseFencing = this.resolveFencingContext(options?.fencingContext);
    const lockEpoch = await this.getExpectedLockEpoch(cycle.id, lockKey, options?.expectedLockEpoch);
    await this.safeReleaseLock(lockKey, cycle, releaseFencing, lockEpoch);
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
      if (options?.abortSignal?.aborted) {
        throw new CycleExecutionAbortedError('Pipeline execution aborted before stage.');
      }

      const stage = await this.cycleRepo.getStageByType(currentCycle.id, currentCycle.currentStage);
      if (!stage) {
        throw new StageNotFoundError(
          `Stage "${currentCycle.currentStage}" does not exist in cycle "${currentCycle.id}".`
        );
      }

      // Mark stage as RUNNING
      const now = new Date().toISOString();
      const stageStartFencing = await this.buildStageFencingContext(
        currentCycle,
        stage.status,
        options?.fencingContext,
        options?.expectedLockEpoch,
        currentCycle.streamEpoch
      );
      await this.cycleRepo.updateStage(
        stage.id,
        {
          status: 'RUNNING',
          startedAt: stage.startedAt ?? now,
          lastHeartbeatAt: now,
          attemptCount: stage.attemptCount + 1,
        },
        stageStartFencing
      );

      await this.cycleRepo.recordEvent({
        cycleId: currentCycle.id,
        stageType: stage.stageType,
        eventType: 'STAGE_STARTED',
        correlationId: currentCycle.correlationId,
        actorType: 'SYSTEM',
        actorId: 'marketing_orchestrator',
      });

      if (options?.abortSignal?.aborted) {
        throw new CycleExecutionAbortedError('Pipeline execution aborted before executing stage.');
      }

      try {
        const result = await this.stageRunner.executeStage(currentCycle, stage, options);

        if (options?.abortSignal?.aborted) {
          throw new CycleExecutionAbortedError('Pipeline execution aborted after executing stage.');
        }

        // Update stage record
        const stageCompletedFencing = await this.buildStageFencingContext(
          currentCycle,
          'RUNNING',
          options?.fencingContext,
          options?.expectedLockEpoch,
          currentCycle.streamEpoch
        );
        await this.cycleRepo.updateStage(
          stage.id,
          {
            status: result.status,
            completedAt: result.status === 'COMPLETED' ? new Date().toISOString() : null,
            outputReferences: result.outputReferences,
          },
          stageCompletedFencing
        );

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
          const cycleChangeFencing = await this.buildCycleFencingContext(
            currentCycle,
            currentCycle.state,
            options?.fencingContext,
            options?.expectedLockEpoch
          );
          currentCycle = await this.cycleRepo.updateCycleState(
            currentCycle.id,
            result.cycleStateChange,
            {
              ...updates,
              completedAt: result.cycleStateChange === 'COMPLETED' ? new Date().toISOString() : null,
            },
            cycleChangeFencing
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
            await this.releaseCycleScopeLock(currentCycle, options);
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
              await this.releaseCycleScopeLock(currentCycle, options);
            }
          }
          break; // Stop running loop on state change
        } else if (result.nextStage) {
          const cycleNextFencing = await this.buildCycleFencingContext(
            currentCycle,
            'RUNNING',
            options?.fencingContext,
            options?.expectedLockEpoch
          );
          currentCycle = await this.cycleRepo.updateCycleState(
            currentCycle.id,
            'RUNNING',
            {
              ...updates,
              currentStage: result.nextStage,
            },
            cycleNextFencing
          );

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
          const cycleCompleteFencing = await this.buildCycleFencingContext(
            currentCycle,
            'RUNNING',
            options?.fencingContext,
            options?.expectedLockEpoch
          );
          currentCycle = await this.cycleRepo.updateCycleState(
            currentCycle.id,
            'COMPLETED',
            {
              ...updates,
              completedAt: new Date().toISOString(),
            },
            cycleCompleteFencing
          );
          await this.releaseCycleScopeLock(currentCycle, options);
          break;
        }
      } catch (err: any) {
        if (isFencingOrAbortError(err)) {
          this.activeCycleLockEpochs.delete(currentCycle.id);
          throw err;
        }

        // Stage execution failed
        const isRetryable = err?.isRetryable !== false;
        const stageErrFencing = await this.buildStageFencingContext(
          currentCycle,
          undefined,
          options?.fencingContext,
          options?.expectedLockEpoch
        );
        await this.cycleRepo.updateStage(
          stage.id,
          {
            status: 'FAILED',
            errorName: err?.name || 'Error',
            errorMessage: err?.message || String(err),
            isRetryable,
          },
          stageErrFencing
        );

        await this.cycleRepo.recordEvent({
          cycleId: currentCycle.id,
          stageType: stage.stageType,
          eventType: 'STAGE_FAILED',
          correlationId: currentCycle.correlationId,
          actorType: 'SYSTEM',
          actorId: 'marketing_orchestrator',
          payload: { errorName: err?.name, errorMessage: err?.message },
        });

        const cycleErrFencing = await this.buildCycleFencingContext(
          currentCycle,
          undefined,
          options?.fencingContext,
          options?.expectedLockEpoch
        );
        currentCycle = await this.cycleRepo.updateCycleState(
          currentCycle.id,
          'FAILED',
          {
            failureReason: `Stage "${stage.stageType}" failed: ${err?.message}`,
          },
          cycleErrFencing
        );

        await this.releaseCycleScopeLock(currentCycle, options);
        break;
      }
    }

    return currentCycle;
  }

  public computeScopeLockKey(scope: PolicyScope, workspaceId?: string): string {
    if (workspaceId && workspaceId.trim().length > 0) {
      const audience = scope.targetAudience || 'GLOBAL';
      const channel = scope.channel || 'ALL';
      return `lock_scope_${workspaceId.trim()}_${audience}_${channel}`;
    }
    return computeCanonicalScopeLockKey(scope);
  }
}
