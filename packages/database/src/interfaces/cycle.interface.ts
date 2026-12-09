import type {
  CycleEvent,
  CycleLock,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
  StageStatus,
} from '@infloura/schemas';

export interface CycleFilterOptions {
  state?: CycleState | undefined;
  currentStage?: CycleStageType | undefined;
  correlationId?: string | undefined;
  workspaceId?: string | null | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface CreateCycleData {
  id?: string | undefined;
  triggerType: MarketingCycle['triggerType'];
  correlationId: string;
  scope: MarketingCycle['scope'];
  state?: CycleState | undefined;
  currentStage?: CycleStageType | undefined;
  idempotencyKey: string;
  metadata?: Record<string, unknown> | undefined;
}

export interface CreateStageData {
  id?: string | undefined;
  cycleId: string;
  stageType: CycleStageType;
  sequenceOrder: number;
  status?: StageStatus | undefined;
  idempotencyKey: string;
  inputReferences?: Record<string, unknown> | undefined;
  outputReferences?: Record<string, unknown> | undefined;
  maxAttempts?: number | undefined;
}

export interface CreateEventData {
  id?: string | undefined;
  cycleId: string;
  stageType?: CycleStageType | null | undefined;
  eventType: CycleEvent['eventType'];
  correlationId: string;
  actorType: 'SYSTEM' | 'AGENT' | 'HUMAN_OPERATOR';
  actorId: string;
  payload?: Record<string, unknown> | undefined;
}

export interface ICycleRepository {
  createCycle(data: CreateCycleData): Promise<MarketingCycle>;
  getCycleById(id: string): Promise<MarketingCycle | null>;
  getCycleByIdempotencyKey(key: string): Promise<MarketingCycle | null>;
  listCycles(filter?: CycleFilterOptions): Promise<MarketingCycle[]>;
  updateCycleState(
    id: string,
    state: CycleState,
    updates?: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>>
  ): Promise<MarketingCycle>;
  compareAndSetCycleState?(
    id: string,
    expectedState: CycleState,
    newState: CycleState,
    updates?: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>>
  ): Promise<MarketingCycle | null>;

  createStage(data: CreateStageData): Promise<CycleStage>;
  getStageById(id: string): Promise<CycleStage | null>;
  getStagesByCycleId(cycleId: string): Promise<CycleStage[]>;
  getStageByType(cycleId: string, stageType: CycleStageType): Promise<CycleStage | null>;
  updateStage(
    id: string,
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>
  ): Promise<CycleStage>;

  recordEvent(data: CreateEventData): Promise<CycleEvent>;
  getEventsByCycleId(cycleId: string): Promise<CycleEvent[]>;

  acquireLock(lockKey: string, cycleId: string, ttlMs: number): Promise<boolean>;
  renewLock?(lockKey: string, cycleId: string, ttlMs: number): Promise<boolean>;
  releaseLock(lockKey: string, cycleId: string): Promise<boolean>;
  getLock(lockKey: string): Promise<CycleLock | null>;
}
