import type {
  CycleEvent,
  CycleLock,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
  StageStatus,
} from '@infloura/schemas';
import type {
  CycleStateMutationFencingContext,
  DetailedCycleLock,
  StageMutationFencingContext,
  AcquireLockOutcome,
} from '@infloura/database';
import type { CycleFilterOptions } from './types.js';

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
    updates: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>> | undefined,
    fencingContext: CycleStateMutationFencingContext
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
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>,
    fencingContext: StageMutationFencingContext
  ): Promise<CycleStage>;

  maintenanceUpdateCycleStateUnfenced?(
    id: string,
    state: CycleState,
    updates?: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>>
  ): Promise<MarketingCycle>;

  maintenanceUpdateStageUnfenced?(
    id: string,
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>
  ): Promise<CycleStage>;

  recordEvent(data: CreateEventData): Promise<CycleEvent>;
  getEventsByCycleId(cycleId: string): Promise<CycleEvent[]>;

  acquireLockDetailed(lockKey: string, cycleId: string, ttlMs: number, options?: any): Promise<AcquireLockOutcome>;
  acquireLock(lockKey: string, cycleId: string, ttlMs: number, options?: any): Promise<boolean>;
  renewLock?(lockKey: string, cycleId: string, ttlMs: number, options?: any): Promise<boolean>;
  releaseLock(lockKey: string, cycleId: string, options?: any): Promise<boolean>;
  getLock(lockKey: string): Promise<CycleLock | null>;
  getLockDetails?(lockKey: string): Promise<DetailedCycleLock | null>;
  listLocksByCycleId?(cycleId: string): Promise<DetailedCycleLock[]>;
}
