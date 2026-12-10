import type {
  CycleEvent,
  CycleLock,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
} from '@infloura/schemas';
import {
  CycleStateMutationFencedError,
  StageMutationFencedError,
  CycleStreamEpochMismatchError,
  type AcquireLockOptions,
  type AcquireLockOutcome,
  type CycleStateMutationFencingContext,
  type DetailedCycleLock,
  type ReleaseLockOptions,
  type RenewLockOptions,
  type ScopeLockFencingContext,
  type StageMutationFencingContext,
} from '@infloura/database';
import type {
  CreateCycleData,
  CreateEventData,
  CreateStageData,
  ICycleRepository,
} from './repository.interface.js';
import type { CycleFilterOptions } from './types.js';

interface StoredDetailedLock extends DetailedCycleLock {
  daemonRole?: string | undefined;
}

interface InMemoryProcessLease {
  role: string;
  ownerInstanceId: string;
  leaseEpoch: number;
  leaseExpiresAt: string;
}

export class InMemoryCycleRepository implements ICycleRepository {
  private readonly cycles = new Map<string, MarketingCycle>();
  private readonly stages = new Map<string, CycleStage>();
  private readonly events: CycleEvent[] = [];
  private readonly locks = new Map<string, CycleLock>();
  private readonly detailedLocks = new Map<string, StoredDetailedLock>();
  private readonly processLeases = new Map<string, InMemoryProcessLease>();
  private cycleCounter = 1;
  private stageCounter = 1;
  private eventCounter = 1;

  /**
   * Test-only helper to seed or supersede an active worker process lease for SQLite parity testing.
   */
  public setProcessLease(
    role: string,
    ownerInstanceId: string,
    leaseEpoch: number,
    ttlMs: number
  ): void {
    this.processLeases.set(role, {
      role,
      ownerInstanceId,
      leaseEpoch,
      leaseExpiresAt: new Date(Date.now() + ttlMs).toISOString(),
    });
  }

  private hasActiveProcessLease(
    role: string,
    instanceId: string,
    processEpoch: number,
    nowMs: number
  ): boolean {
    const lease = this.processLeases.get(role);
    if (!lease) {
      return true;
    }
    return (
      lease.ownerInstanceId === instanceId &&
      lease.leaseEpoch === processEpoch &&
      new Date(lease.leaseExpiresAt).getTime() > nowMs
    );
  }

  private toPublicDetailedLock(lock: StoredDetailedLock): DetailedCycleLock {
    return {
      lockKey: lock.lockKey,
      cycleId: lock.cycleId,
      ownerInstanceId: lock.ownerInstanceId,
      ownerProcessEpoch: lock.ownerProcessEpoch,
      lockEpoch: lock.lockEpoch,
      isHeld: lock.isHeld,
      acquiredAt: lock.acquiredAt,
      expiresAt: lock.expiresAt,
    };
  }

  private assertActiveLeaseAndLock(
    cycleId: string,
    params: {
      daemonRole: string;
      instanceId: string;
      processEpoch: number;
      expectedLockEpoch: number;
      lockKey?: string | undefined;
    },
    nowMs: number,
    ErrorCtor: new (message: string) => Error
  ): void {
    const { daemonRole, instanceId, processEpoch, expectedLockEpoch, lockKey } = params;

    if (!this.hasActiveProcessLease(daemonRole, instanceId, processEpoch, nowMs)) {
      throw new ErrorCtor(
        `Process lease is invalid, expired, or superseded for worker instance "${instanceId}" (epoch ${processEpoch}, role ${daemonRole}).`
      );
    }

    let targetLock: StoredDetailedLock | undefined;
    if (lockKey) {
      const candidate = this.detailedLocks.get(lockKey);
      if (candidate && candidate.cycleId === cycleId) {
        targetLock = candidate;
      } else if (candidate) {
        throw new ErrorCtor(
          `Scope lock "${lockKey}" is owned by cycle "${candidate.cycleId}", not "${cycleId}".`
        );
      } else {
        for (const existingLock of this.detailedLocks.values()) {
          if (existingLock.cycleId === cycleId) {
            throw new ErrorCtor(
              `Scope lock key mismatch for cycle "${cycleId}": expected "${lockKey}", found "${existingLock.lockKey}".`
            );
          }
        }
        throw new ErrorCtor(`Scope lock for cycle "${cycleId}" does not exist.`);
      }
    } else {
      for (const existingLock of this.detailedLocks.values()) {
        if (existingLock.cycleId === cycleId && existingLock.isHeld) {
          targetLock = existingLock;
          break;
        }
      }
      if (!targetLock) {
        for (const existingLock of this.detailedLocks.values()) {
          if (existingLock.cycleId === cycleId) {
            targetLock = existingLock;
            break;
          }
        }
      }
      if (!targetLock) {
        throw new ErrorCtor(`Scope lock for cycle "${cycleId}" does not exist.`);
      }
    }

    if (!targetLock.isHeld) {
      throw new ErrorCtor(`Scope lock for cycle "${cycleId}" is not currently held.`);
    }
    if (new Date(targetLock.expiresAt).getTime() <= nowMs) {
      throw new ErrorCtor(`Scope lock for cycle "${cycleId}" has expired.`);
    }
    if (targetLock.ownerInstanceId !== instanceId) {
      throw new ErrorCtor(
        `Scope lock for cycle "${cycleId}" is owned by "${targetLock.ownerInstanceId}", not "${instanceId}".`
      );
    }
    if (targetLock.ownerProcessEpoch !== processEpoch) {
      throw new ErrorCtor(
        `Scope lock for cycle "${cycleId}" process epoch mismatch: expected ${processEpoch}, found ${targetLock.ownerProcessEpoch}.`
      );
    }
    if (targetLock.daemonRole && targetLock.daemonRole !== daemonRole) {
      throw new ErrorCtor(
        `Scope lock for cycle "${cycleId}" daemon role mismatch: expected "${targetLock.daemonRole}", got "${daemonRole}".`
      );
    }
    if (targetLock.lockEpoch !== expectedLockEpoch) {
      throw new ErrorCtor(
        `Scope lock for cycle "${cycleId}" lock epoch mismatch: expected ${expectedLockEpoch}, found ${targetLock.lockEpoch}.`
      );
    }
  }

  public async createCycle(data: CreateCycleData): Promise<MarketingCycle> {
    const id = data.id ?? `cyc_${Date.now()}_${this.cycleCounter++}`;
    const now = new Date().toISOString();

    const cycle: MarketingCycle = {
      id,
      triggerType: data.triggerType,
      correlationId: data.correlationId,
      scope: data.scope,
      state: data.state ?? 'CREATED',
      currentStage: data.currentStage ?? 'RESEARCH',
      activePolicyVersionId: null,
      idempotencyKey: data.idempotencyKey,
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: null,
      generatedContentDraftIds: [],
      approvalRequestIds: [],
      outboxMessageIds: [],
      observationIds: [],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      createdAt: now,
      startedAt: null,
      completedAt: null,
      pausedAt: null,
      failureReason: null,
      retryCount: 0,
      streamEpoch: 1,
      metadata: data.metadata ?? {},
    };

    this.cycles.set(id, cycle);
    return JSON.parse(JSON.stringify(cycle));
  }

  public async getCycleById(id: string): Promise<MarketingCycle | null> {
    const cycle = this.cycles.get(id);
    return cycle ? JSON.parse(JSON.stringify(cycle)) : null;
  }

  public async getCycleByIdempotencyKey(key: string): Promise<MarketingCycle | null> {
    for (const cycle of this.cycles.values()) {
      if (cycle.idempotencyKey === key) {
        return JSON.parse(JSON.stringify(cycle));
      }
    }
    return null;
  }

  public async listCycles(filter?: CycleFilterOptions): Promise<MarketingCycle[]> {
    let result = Array.from(this.cycles.values());

    if (filter?.state) {
      result = result.filter((c) => c.state === filter.state);
    }
    if (filter?.currentStage) {
      result = result.filter((c) => c.currentStage === filter.currentStage);
    }
    if (filter?.correlationId) {
      result = result.filter((c) => c.correlationId === filter.correlationId);
    }
    if (filter?.workspaceId !== undefined) {
      result = result.filter((c) => {
        const rawWs = c.metadata?.['workspaceId'];
        const cWs = typeof rawWs === 'string' && rawWs.trim().length > 0 ? rawWs.trim() : null;
        return cWs === filter.workspaceId;
      });
    }

    result.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    if (filter?.offset) {
      result = result.slice(filter.offset);
    }
    if (filter?.limit) {
      result = result.slice(0, filter.limit);
    }

    return JSON.parse(JSON.stringify(result));
  }

  public async updateCycleState(
    id: string,
    state: CycleState,
    updates: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>> | undefined,
    fencingContext: CycleStateMutationFencingContext
  ): Promise<MarketingCycle> {
    if (
      !fencingContext ||
      !fencingContext.instanceId ||
      typeof fencingContext.instanceId !== 'string' ||
      typeof fencingContext.processEpoch !== 'number' ||
      fencingContext.processEpoch < 1 ||
      !fencingContext.daemonRole ||
      typeof fencingContext.daemonRole !== 'string' ||
      (fencingContext.lockKey !== undefined &&
        (typeof fencingContext.lockKey !== 'string' || fencingContext.lockKey.trim() === '')) ||
      typeof fencingContext.expectedLockEpoch !== 'number' ||
      fencingContext.expectedLockEpoch < 1
    ) {
      throw new CycleStateMutationFencedError(
        'CAS cycle mutation rejected: Missing, incomplete, or invalid fencing context'
      );
    }

    const existing = this.cycles.get(id);
    if (!existing) {
      throw new Error(`Cycle with ID "${id}" not found.`);
    }

    this.assertActiveLeaseAndLock(
      id,
      {
        daemonRole: fencingContext.daemonRole,
        instanceId: fencingContext.instanceId,
        processEpoch: fencingContext.processEpoch,
        expectedLockEpoch: fencingContext.expectedLockEpoch,
        lockKey: fencingContext.lockKey,
      },
      Date.now(),
      CycleStateMutationFencedError
    );

    if (fencingContext.expectedPriorState && existing.state !== fencingContext.expectedPriorState) {
      throw new CycleStateMutationFencedError(
        `CAS cycle state mutation rejected: Expected state '${fencingContext.expectedPriorState}', actual '${existing.state}'`
      );
    }

    if (fencingContext.expectedStreamEpoch !== undefined) {
      const streamEpoch = existing.streamEpoch ?? 1;
      if (fencingContext.expectedStreamEpoch !== streamEpoch) {
        throw new CycleStreamEpochMismatchError(
          `CAS cycle state mutation rejected: Stream epoch mismatch (expected ${fencingContext.expectedStreamEpoch}, found ${streamEpoch})`
        );
      }
    }

    const updated: MarketingCycle = {
      ...existing,
      ...updates,
      state,
    };

    this.cycles.set(id, updated);
    return JSON.parse(JSON.stringify(updated));
  }

  public async maintenanceUpdateCycleStateUnfenced(
    id: string,
    state: CycleState,
    updates?: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>>
  ): Promise<MarketingCycle> {
    const existing = this.cycles.get(id);
    if (!existing) {
      throw new Error(`Cycle with ID "${id}" not found.`);
    }

    const updated: MarketingCycle = {
      ...existing,
      ...updates,
      state,
    };

    this.cycles.set(id, updated);
    return JSON.parse(JSON.stringify(updated));
  }

  public async createStage(data: CreateStageData): Promise<CycleStage> {
    const id = data.id ?? `stg_${Date.now()}_${this.stageCounter++}`;

    const stage: CycleStage = {
      id,
      cycleId: data.cycleId,
      stageType: data.stageType,
      sequenceOrder: data.sequenceOrder,
      status: data.status ?? 'PENDING',
      idempotencyKey: data.idempotencyKey,
      inputReferences: data.inputReferences ?? {},
      outputReferences: data.outputReferences ?? {},
      attemptCount: 0,
      maxAttempts: data.maxAttempts ?? 3,
      startedAt: null,
      completedAt: null,
      lastHeartbeatAt: null,
      errorName: null,
      errorMessage: null,
      isRetryable: true,
    };

    this.stages.set(id, stage);
    return JSON.parse(JSON.stringify(stage));
  }

  public async getStageById(id: string): Promise<CycleStage | null> {
    const stage = this.stages.get(id);
    return stage ? JSON.parse(JSON.stringify(stage)) : null;
  }

  public async getStagesByCycleId(cycleId: string): Promise<CycleStage[]> {
    const list = Array.from(this.stages.values())
      .filter((s) => s.cycleId === cycleId)
      .sort((a, b) => a.sequenceOrder - b.sequenceOrder);
    return JSON.parse(JSON.stringify(list));
  }

  public async getStageByType(cycleId: string, stageType: CycleStageType): Promise<CycleStage | null> {
    for (const stage of this.stages.values()) {
      if (stage.cycleId === cycleId && stage.stageType === stageType) {
        return JSON.parse(JSON.stringify(stage));
      }
    }
    return null;
  }

  public async updateStage(
    id: string,
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>,
    fencingContext: StageMutationFencingContext
  ): Promise<CycleStage> {
    if (
      !fencingContext ||
      !fencingContext.instanceId ||
      typeof fencingContext.instanceId !== 'string' ||
      typeof fencingContext.processEpoch !== 'number' ||
      fencingContext.processEpoch < 1 ||
      !fencingContext.daemonRole ||
      typeof fencingContext.daemonRole !== 'string' ||
      (fencingContext.lockKey !== undefined &&
        (typeof fencingContext.lockKey !== 'string' || fencingContext.lockKey.trim() === '')) ||
      typeof fencingContext.expectedLockEpoch !== 'number' ||
      fencingContext.expectedLockEpoch < 1
    ) {
      throw new StageMutationFencedError(
        'CAS stage mutation rejected: Missing, incomplete, or invalid fencing context'
      );
    }

    const existing = this.stages.get(id);
    if (!existing) {
      throw new Error(`Stage with ID "${id}" not found.`);
    }

    const targetCycleId = fencingContext.cycleId ?? existing.cycleId;
    if (fencingContext.cycleId && existing.cycleId !== fencingContext.cycleId) {
      throw new StageMutationFencedError(
        `CAS stage mutation rejected: Stage cycleId '${existing.cycleId}' does not match fencing cycleId '${fencingContext.cycleId}'`
      );
    }

    if (fencingContext.requireStreamEpoch || fencingContext.expectedStreamEpoch !== undefined) {
      if (
        typeof fencingContext.expectedStreamEpoch !== 'number' ||
        !Number.isSafeInteger(fencingContext.expectedStreamEpoch) ||
        fencingContext.expectedStreamEpoch < 1
      ) {
        throw new StageMutationFencedError(
          'Valid positive integer expectedStreamEpoch is required when requireStreamEpoch is true.'
        );
      }
      const cycle = this.cycles.get(targetCycleId);
      const streamEpoch = cycle?.streamEpoch ?? 1;
      if (fencingContext.expectedStreamEpoch !== streamEpoch) {
        throw new CycleStreamEpochMismatchError(
          `CAS stage mutation rejected: Stream epoch mismatch (expected ${fencingContext.expectedStreamEpoch}, found ${streamEpoch})`
        );
      }
    }

    this.assertActiveLeaseAndLock(
      targetCycleId,
      {
        daemonRole: fencingContext.daemonRole,
        instanceId: fencingContext.instanceId,
        processEpoch: fencingContext.processEpoch,
        expectedLockEpoch: fencingContext.expectedLockEpoch,
        lockKey: fencingContext.lockKey,
      },
      Date.now(),
      StageMutationFencedError
    );

    if (fencingContext.expectedStageStatus && existing.status !== fencingContext.expectedStageStatus) {
      throw new StageMutationFencedError(
        `CAS stage mutation rejected: Expected stage status '${fencingContext.expectedStageStatus}', actual '${existing.status}'`
      );
    }

    const updated: CycleStage = {
      ...existing,
      ...updates,
    };

    this.stages.set(id, updated);
    return JSON.parse(JSON.stringify(updated));
  }

  public async maintenanceUpdateStageUnfenced(
    id: string,
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>
  ): Promise<CycleStage> {
    const existing = this.stages.get(id);
    if (!existing) {
      throw new Error(`Stage with ID "${id}" not found.`);
    }

    const updated: CycleStage = {
      ...existing,
      ...updates,
    };

    this.stages.set(id, updated);
    return JSON.parse(JSON.stringify(updated));
  }

  public async recordEvent(data: CreateEventData): Promise<CycleEvent> {
    const id = data.id ?? `evt_${Date.now()}_${this.eventCounter++}`;
    const now = new Date().toISOString();

    const event: CycleEvent = {
      id,
      cycleId: data.cycleId,
      stageType: data.stageType ?? null,
      eventType: data.eventType,
      correlationId: data.correlationId,
      actorType: data.actorType,
      actorId: data.actorId,
      payload: data.payload ?? {},
      timestamp: now,
    };

    this.events.push(event);
    return JSON.parse(JSON.stringify(event));
  }

  public async getEventsByCycleId(cycleId: string): Promise<CycleEvent[]> {
    const list = this.events
      .filter((e) => e.cycleId === cycleId)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    return JSON.parse(JSON.stringify(list));
  }

  public async acquireLockDetailed(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options?: AcquireLockOptions
  ): Promise<AcquireLockOutcome> {
    const now = Date.now();

    if (options) {
      if (
        !options.instanceId ||
        typeof options.processEpoch !== 'number' ||
        options.processEpoch < 1 ||
        !options.daemonRole
      ) {
        return { acquired: false, lockKey, cycleId };
      }
      if (!this.hasActiveProcessLease(options.daemonRole, options.instanceId, options.processEpoch, now)) {
        return { acquired: false, lockKey, cycleId };
      }
    }

    const existing = this.detailedLocks.get(lockKey);

    if (existing && existing.isHeld) {
      const expiresAtMs = new Date(existing.expiresAt).getTime();
      if (expiresAtMs > now) {
        return { acquired: false, lockKey, cycleId };
      }
    }

    if (existing && existing.cycleId !== cycleId && existing.cycleId !== '') {
      const prevCycle = this.cycles.get(existing.cycleId);
      if (prevCycle && (prevCycle.state === 'CREATED' || prevCycle.state === 'RUNNING')) {
        return { acquired: false, lockKey, cycleId };
      }
    }

    const nextLockEpoch = existing ? (existing.lockEpoch ?? 0) + 1 : 1;
    const lock: StoredDetailedLock = {
      lockKey,
      cycleId,
      ownerInstanceId: options?.instanceId ?? 'mock_instance',
      ownerProcessEpoch: options?.processEpoch ?? 1,
      lockEpoch: nextLockEpoch,
      isHeld: true,
      acquiredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      daemonRole: options?.daemonRole,
    };

    this.detailedLocks.set(lockKey, lock);
    this.locks.set(lockKey, {
      lockKey,
      cycleId,
      acquiredAt: lock.acquiredAt,
      expiresAt: lock.expiresAt,
    });

    return { acquired: true, lockEpoch: nextLockEpoch, lockKey, cycleId };
  }

  public async acquireLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options?: AcquireLockOptions
  ): Promise<boolean> {
    const outcome = await this.acquireLockDetailed(lockKey, cycleId, ttlMs, options);
    return outcome.acquired;
  }

  public async renewLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options?: RenewLockOptions
  ): Promise<boolean> {
    const now = Date.now();
    const existing = this.detailedLocks.get(lockKey);

    if (!existing || !existing.isHeld || existing.cycleId !== cycleId) {
      return false;
    }

    if (options) {
      if (
        !options.instanceId ||
        typeof options.processEpoch !== 'number' ||
        typeof options.lockEpoch !== 'number' ||
        !options.daemonRole
      ) {
        return false;
      }
      if (!this.hasActiveProcessLease(options.daemonRole, options.instanceId, options.processEpoch, now)) {
        return false;
      }
      if (existing.ownerInstanceId !== options.instanceId) {
        return false;
      }
      if (existing.ownerProcessEpoch !== options.processEpoch) {
        return false;
      }
      if (existing.daemonRole && existing.daemonRole !== options.daemonRole) {
        return false;
      }
      if (existing.lockEpoch !== options.lockEpoch) {
        return false;
      }
    }

    const expiresAtMs = new Date(existing.expiresAt).getTime();
    if (expiresAtMs <= now) {
      return false;
    }
    existing.acquiredAt = new Date(now).toISOString();
    existing.expiresAt = new Date(now + ttlMs).toISOString();

    const basic = this.locks.get(lockKey);
    if (basic) {
      basic.acquiredAt = existing.acquiredAt;
      basic.expiresAt = existing.expiresAt;
    }
    return true;
  }

  public async releaseLock(
    lockKey: string,
    cycleId: string,
    options?: ReleaseLockOptions
  ): Promise<boolean> {
    const existing = this.detailedLocks.get(lockKey);
    if (existing && existing.isHeld && existing.cycleId === cycleId) {
      if (options) {
        if (
          !options.instanceId ||
          typeof options.processEpoch !== 'number' ||
          typeof options.lockEpoch !== 'number' ||
          !options.daemonRole
        ) {
          return false;
        }
        if (existing.ownerInstanceId !== options.instanceId) {
          return false;
        }
        if (existing.ownerProcessEpoch !== options.processEpoch) {
          return false;
        }
        if (existing.daemonRole && existing.daemonRole !== options.daemonRole) {
          return false;
        }
        if (existing.lockEpoch !== options.lockEpoch) {
          return false;
        }
      }
      existing.isHeld = false;
      existing.lockEpoch = existing.lockEpoch + 1;
      existing.expiresAt = new Date().toISOString();
      this.locks.delete(lockKey);
      return true;
    }
    if (!options) {
      const fallback = this.locks.get(lockKey);
      if (fallback && fallback.cycleId === cycleId) {
        this.locks.delete(lockKey);
        return true;
      }
    }
    return false;
  }

  private claimInactiveLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options: ScopeLockFencingContext & { expectedLockEpoch?: number },
    allowedStates: readonly CycleState[]
  ): boolean {
    const now = Date.now();
    if (!options.instanceId || typeof options.processEpoch !== 'number' || !options.daemonRole) {
      return false;
    }
    if (!this.hasActiveProcessLease(options.daemonRole, options.instanceId, options.processEpoch, now)) {
      return false;
    }
    const existing = this.detailedLocks.get(lockKey);
    if (!existing || existing.cycleId !== cycleId) {
      return false;
    }
    if (existing.isHeld && new Date(existing.expiresAt).getTime() > now) {
      return false;
    }
    if (options.expectedLockEpoch !== undefined && existing.lockEpoch !== options.expectedLockEpoch) {
      return false;
    }
    const cycle = this.cycles.get(cycleId);
    if (!cycle || !allowedStates.includes(cycle.state)) {
      return false;
    }

    existing.ownerInstanceId = options.instanceId;
    existing.ownerProcessEpoch = options.processEpoch;
    existing.daemonRole = options.daemonRole;
    existing.lockEpoch = existing.lockEpoch + 1;
    existing.isHeld = true;
    existing.acquiredAt = new Date(now).toISOString();
    existing.expiresAt = new Date(now + ttlMs).toISOString();
    this.locks.set(lockKey, {
      lockKey,
      cycleId,
      acquiredAt: existing.acquiredAt,
      expiresAt: existing.expiresAt,
    });
    return true;
  }

  public async recoverExpiredLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options: ScopeLockFencingContext & { expectedLockEpoch?: number }
  ): Promise<boolean> {
    return this.claimInactiveLock(lockKey, cycleId, ttlMs, options, ['CREATED', 'RUNNING']);
  }

  public async resumeCycleLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options: ScopeLockFencingContext & { expectedLockEpoch?: number }
  ): Promise<boolean> {
    return this.claimInactiveLock(lockKey, cycleId, ttlMs, options, [
      'PAUSED',
      'WAITING_FOR_APPROVAL',
      'WAITING_FOR_DEPENDENCY',
      'RUNNING',
    ]);
  }

  public async getLock(lockKey: string): Promise<CycleLock | null> {
    const lock = this.locks.get(lockKey);
    if (!lock) return null;

    const expiresAtMs = new Date(lock.expiresAt).getTime();
    if (expiresAtMs <= Date.now()) {
      this.locks.delete(lockKey);
      return null;
    }

    return JSON.parse(JSON.stringify(lock));
  }

  public async getLockDetails(lockKey: string): Promise<DetailedCycleLock | null> {
    const lock = this.detailedLocks.get(lockKey);
    return lock ? this.toPublicDetailedLock(lock) : null;
  }

  public async listLocksByCycleId(cycleId: string): Promise<DetailedCycleLock[]> {
    const res: DetailedCycleLock[] = [];
    for (const lock of this.detailedLocks.values()) {
      if (lock.cycleId === cycleId) {
        res.push(this.toPublicDetailedLock(lock));
      }
    }
    return res;
  }
}
