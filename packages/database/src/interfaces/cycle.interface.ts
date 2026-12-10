import type {
  CycleEvent,
  CycleLock,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
  PolicyScope,
  StageStatus,
} from '@infloura/schemas';

/**
 * Computes the single authoritative scope-lock key across orchestrator, workers, and stage runner.
 */
export function computeCanonicalScopeLockKey(scope: PolicyScope): string {
  const ch = scope.channel ?? 'ALL';
  const aud = scope.targetAudience ?? (scope as unknown as { audience?: string }).audience ?? 'ALL';
  const fun = scope.funnelStage ?? 'ALL';
  return `scope_lock_${ch}_${aud}_${fun}`;
}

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

export interface ScopeLockFencingContext {
  instanceId: string;
  processEpoch: number;
  daemonRole: string;
  lockKey?: string | undefined;
  lockEpoch?: number | undefined;
  expectedLockEpoch?: number | undefined;
}

export interface AcquireLockOptions extends ScopeLockFencingContext {}

export interface RenewLockOptions extends ScopeLockFencingContext {
  lockEpoch: number;
}

export interface ReleaseLockOptions extends ScopeLockFencingContext {
  lockEpoch: number;
}

export interface DetailedCycleLock extends CycleLock {
  ownerInstanceId: string;
  ownerProcessEpoch: number;
  lockEpoch: number;
  isHeld: boolean;
}

export interface WorkerFencingContext {
  cycleId: string;
  lockKey: string;
  ownerInstanceId: string;
  processEpoch: number;
  expectedLockEpoch: number;
  expectedStreamEpoch: number;
  daemonRole?: string;
}

export interface WriterTestHooks {
  beforeTransactionEntry?: () => Promise<void>;
}

export interface AcquireLockSuccess {
  acquired: true;
  lockEpoch: number;
  lockKey: string;
  cycleId: string;
}

export interface AcquireLockFailure {
  acquired: false;
  lockEpoch?: undefined;
  lockKey: string;
  cycleId: string;
}

export type AcquireLockOutcome = AcquireLockSuccess | AcquireLockFailure;

export interface CycleStateMutationFencingContext extends ScopeLockFencingContext {
  expectedPriorState?: CycleState;
  expectedLockEpoch: number;
  expectedStreamEpoch?: number;
}

export interface StageMutationFencingContext extends ScopeLockFencingContext {
  cycleId?: string;
  expectedStageStatus?: StageStatus;
  expectedLockEpoch: number;
  expectedStreamEpoch?: number;
  requireStreamEpoch?: boolean;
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

  acquireLockDetailed(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options?: AcquireLockOptions
  ): Promise<AcquireLockOutcome>;

  acquireLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options?: AcquireLockOptions
  ): Promise<boolean>;
  renewLock?(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options?: RenewLockOptions
  ): Promise<boolean>;
  releaseLock(
    lockKey: string,
    cycleId: string,
    options?: ReleaseLockOptions
  ): Promise<boolean>;
  recoverExpiredLock?(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options: ScopeLockFencingContext & { expectedLockEpoch?: number }
  ): Promise<boolean>;
  resumeCycleLock?(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options: ScopeLockFencingContext & { expectedLockEpoch?: number }
  ): Promise<boolean>;
  getLock(lockKey: string): Promise<CycleLock | null>;
  getLockDetails?(lockKey: string): Promise<DetailedCycleLock | null>;
  listLocksByCycleId?(cycleId: string): Promise<DetailedCycleLock[]>;
}
