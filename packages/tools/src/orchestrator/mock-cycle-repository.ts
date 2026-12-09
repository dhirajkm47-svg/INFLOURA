import type {
  CycleEvent,
  CycleLock,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
} from '@infloura/schemas';
import type {
  CreateCycleData,
  CreateEventData,
  CreateStageData,
  ICycleRepository,
} from './repository.interface.js';
import type { CycleFilterOptions } from './types.js';

export class InMemoryCycleRepository implements ICycleRepository {
  private readonly cycles = new Map<string, MarketingCycle>();
  private readonly stages = new Map<string, CycleStage>();
  private readonly events: CycleEvent[] = [];
  private readonly locks = new Map<string, CycleLock>();
  private cycleCounter = 1;
  private stageCounter = 1;
  private eventCounter = 1;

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

  public async acquireLock(lockKey: string, cycleId: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.locks.get(lockKey);

    if (existing) {
      const expiresAtMs = new Date(existing.expiresAt).getTime();
      if (expiresAtMs > now) {
        return false; // Active lock held
      }
    }

    const lock: CycleLock = {
      lockKey,
      cycleId,
      acquiredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };

    this.locks.set(lockKey, lock);
    return true;
  }

  public async renewLock(lockKey: string, cycleId: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.locks.get(lockKey);

    if (existing && existing.cycleId === cycleId) {
      existing.acquiredAt = new Date(now).toISOString();
      existing.expiresAt = new Date(now + ttlMs).toISOString();
      return true;
    }
    return false;
  }

  public async releaseLock(lockKey: string, cycleId: string): Promise<boolean> {
    const existing = this.locks.get(lockKey);
    if (existing && existing.cycleId === cycleId) {
      this.locks.delete(lockKey);
      return true;
    }
    return false;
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
}
