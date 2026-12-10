import crypto from 'node:crypto';
import { eq, desc, asc, and, sql } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type {
  CycleEvent,
  CycleLock,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
} from '@infloura/schemas';
import type {
  AcquireLockOptions,
  AcquireLockOutcome,
  CreateCycleData,
  CreateEventData,
  CreateStageData,
  CycleFilterOptions,
  CycleStateMutationFencingContext,
  DetailedCycleLock,
  ICycleRepository,
  ReleaseLockOptions,
  RenewLockOptions,
  ScopeLockFencingContext,
  StageMutationFencingContext,
} from '../interfaces/cycle.interface.js';
import {
  CycleNotFoundError,
  CycleStateMutationFencedError,
  CycleStreamEpochMismatchError,
  InvalidCycleStateTransitionError,
  StageMutationFencedError,
  StageNotFoundError,
} from '../errors.js';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

const CYCLE_SET_FIELDS: Record<string, string> = {
  triggerType: 'trigger_type',
  correlationId: 'correlation_id',
  scope: 'scope',
  state: 'state',
  currentStage: 'current_stage',
  activePolicyVersionId: 'active_policy_version_id',
  idempotencyKey: 'idempotency_key',
  researchSignalIds: 'research_signal_ids',
  trendSignalIds: 'trend_signal_ids',
  opportunityIds: 'opportunity_ids',
  strategyPlanId: 'strategy_plan_id',
  generatedContentDraftIds: 'generated_content_draft_ids',
  approvalRequestIds: 'approval_request_ids',
  outboxMessageIds: 'outbox_message_ids',
  observationIds: 'observation_ids',
  evaluationIds: 'evaluation_ids',
  learningIds: 'learning_ids',
  proposalIds: 'proposal_ids',
  createdAt: 'created_at',
  startedAt: 'started_at',
  completedAt: 'completed_at',
  pausedAt: 'paused_at',
  failureReason: 'failure_reason',
  retryCount: 'retry_count',
  streamEpoch: 'stream_epoch',
  metadata: 'metadata',
};

const CYCLE_JSON_FIELDS = new Set([
  'scope',
  'researchSignalIds',
  'trendSignalIds',
  'opportunityIds',
  'generatedContentDraftIds',
  'approvalRequestIds',
  'outboxMessageIds',
  'observationIds',
  'evaluationIds',
  'learningIds',
  'proposalIds',
  'metadata',
]);

const STAGE_SET_FIELDS: Record<string, string> = {
  sequenceOrder: 'sequence_order',
  status: 'status',
  idempotencyKey: 'idempotency_key',
  inputReferences: 'input_references',
  outputReferences: 'output_references',
  attemptCount: 'attempt_count',
  maxAttempts: 'max_attempts',
  startedAt: 'started_at',
  completedAt: 'completed_at',
  lastHeartbeatAt: 'last_heartbeat_at',
  errorName: 'error_name',
  errorMessage: 'error_message',
  isRetryable: 'is_retryable',
};

const STAGE_JSON_FIELDS = new Set(['inputReferences', 'outputReferences']);

export class SqliteCycleRepository implements ICycleRepository {
  private readonly db: InflouraDatabase;
  private readonly sqlite: Database.Database;

  constructor(dbOrInstance: InflouraDatabase | DatabaseInstance) {
    if ('sqlite' in dbOrInstance && 'db' in dbOrInstance) {
      this.db = dbOrInstance.db;
      this.sqlite = dbOrInstance.sqlite;
    } else {
      this.db = dbOrInstance as InflouraDatabase;
      this.sqlite = (dbOrInstance as any).session?.client ?? (dbOrInstance as any).$client;
    }
  }

  public async createCycle(data: CreateCycleData): Promise<MarketingCycle> {
    const id = data.id || `cyc_${Date.now()}_${crypto.randomUUID().substring(0, 8)}`;
    const now = new Date().toISOString();

    const record: typeof schema.marketingCycles.$inferSelect = {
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

    await this.db.insert(schema.marketingCycles).values(record);
    return this.mapCycleToDomain(record);
  }

  public async getCycleById(id: string): Promise<MarketingCycle | null> {
    const [row] = await this.db
      .select()
      .from(schema.marketingCycles)
      .where(eq(schema.marketingCycles.id, id));

    return row ? this.mapCycleToDomain(row) : null;
  }

  public async getCycleByIdempotencyKey(key: string): Promise<MarketingCycle | null> {
    const [row] = await this.db
      .select()
      .from(schema.marketingCycles)
      .where(eq(schema.marketingCycles.idempotencyKey, key));

    return row ? this.mapCycleToDomain(row) : null;
  }

  public async listCycles(filter?: CycleFilterOptions): Promise<MarketingCycle[]> {
    const conditions = [];

    if (filter?.state) {
      conditions.push(eq(schema.marketingCycles.state, filter.state));
    }
    if (filter?.currentStage) {
      conditions.push(eq(schema.marketingCycles.currentStage, filter.currentStage));
    }
    if (filter?.correlationId) {
      conditions.push(eq(schema.marketingCycles.correlationId, filter.correlationId));
    }
    if (filter?.workspaceId !== undefined) {
      if (filter.workspaceId === null) {
        conditions.push(
          sql`(json_extract(${schema.marketingCycles.metadata}, '$.workspaceId') IS NULL OR json_extract(${schema.marketingCycles.metadata}, '$.workspaceId') = '')`
        );
      } else {
        conditions.push(
          sql`json_extract(${schema.marketingCycles.metadata}, '$.workspaceId') = ${filter.workspaceId}`
        );
      }
    }

    let query = this.db
      .select()
      .from(schema.marketingCycles)
      .orderBy(desc(schema.marketingCycles.createdAt));

    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as typeof query;
    }
    if (filter?.limit) {
      query = query.limit(filter.limit) as typeof query;
    }
    if (filter?.offset) {
      query = query.offset(filter.offset) as typeof query;
    }

    const rows = await query;
    return rows.map((r) => this.mapCycleToDomain(r));
  }

  /**
   * Validates active worker process lease and cycle scope lock inside a write transaction.
   */
  private assertActiveLeaseAndLock(
    cycleId: string,
    params: {
      daemonRole: string;
      instanceId: string;
      processEpoch: number;
      expectedLockEpoch: number;
      lockKey?: string | undefined;
    },
    nowIso: string,
    ErrorCtor: new (message: string) => Error
  ): void {
    const { daemonRole, instanceId, processEpoch, expectedLockEpoch, lockKey } = params;

    const leaseRow = this.sqlite
      .prepare(`
        SELECT 1 FROM worker_process_leases
        WHERE role = ?
          AND owner_instance_id = ?
          AND lease_epoch = ?
          AND lease_expires_at > ?
      `)
      .get(daemonRole, instanceId, processEpoch, nowIso);

    if (!leaseRow) {
      throw new ErrorCtor(
        `Process lease is invalid, expired, or superseded for worker instance "${instanceId}" (epoch ${processEpoch}, role ${daemonRole}).`
      );
    }

    const lockSql = lockKey
      ? `
        SELECT * FROM marketing_cycle_locks
        WHERE cycle_id = ?
          AND lock_key = ?
          AND owner_instance_id = ?
          AND owner_process_epoch = ?
          AND lock_epoch = ?
          AND is_held = 1
          AND expires_at > ?
      `
      : `
        SELECT * FROM marketing_cycle_locks
        WHERE cycle_id = ?
          AND owner_instance_id = ?
          AND owner_process_epoch = ?
          AND lock_epoch = ?
          AND is_held = 1
          AND expires_at > ?
      `;
    const lockRow = (lockKey
      ? this.sqlite.prepare(lockSql).get(cycleId, lockKey, instanceId, processEpoch, expectedLockEpoch, nowIso)
      : this.sqlite.prepare(lockSql).get(cycleId, instanceId, processEpoch, expectedLockEpoch, nowIso)) as any;

    if (lockRow) {
      return;
    }

    const anyLock = (lockKey
      ? this.sqlite.prepare('SELECT * FROM marketing_cycle_locks WHERE cycle_id = ? AND lock_key = ?').get(cycleId, lockKey)
      : this.sqlite.prepare('SELECT * FROM marketing_cycle_locks WHERE cycle_id = ?').get(cycleId)) as any;

    if (!anyLock) {
      if (lockKey) {
        const altLock = this.sqlite.prepare('SELECT lock_key FROM marketing_cycle_locks WHERE cycle_id = ?').get(cycleId) as
          | { lock_key: string }
          | undefined;
        if (altLock) {
          throw new ErrorCtor(
            `Scope lock key mismatch for cycle "${cycleId}": expected "${lockKey}", found "${altLock.lock_key}".`
          );
        }
      }
      throw new ErrorCtor(`Scope lock for cycle "${cycleId}" does not exist.`);
    }
    if (anyLock.is_held !== 1) {
      throw new ErrorCtor(`Scope lock for cycle "${cycleId}" is not currently held.`);
    }
    if (anyLock.expires_at <= nowIso) {
      throw new ErrorCtor(`Scope lock for cycle "${cycleId}" has expired.`);
    }
    if (anyLock.owner_instance_id !== instanceId) {
      throw new ErrorCtor(
        `Scope lock for cycle "${cycleId}" is owned by "${anyLock.owner_instance_id}", not "${instanceId}".`
      );
    }
    if (anyLock.owner_process_epoch !== processEpoch) {
      throw new ErrorCtor(
        `Scope lock for cycle "${cycleId}" process epoch mismatch: expected ${processEpoch}, found ${anyLock.owner_process_epoch}.`
      );
    }
    if (anyLock.lock_epoch !== expectedLockEpoch) {
      throw new ErrorCtor(
        `Scope lock for cycle "${cycleId}" lock epoch mismatch: expected ${expectedLockEpoch}, found ${anyLock.lock_epoch}.`
      );
    }
    throw new ErrorCtor(`Scope lock validation failed for cycle "${cycleId}".`);
  }

  public async updateCycleState(
    id: string,
    state: CycleState,
    updates: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>> | undefined,
    fencingContext: CycleStateMutationFencingContext
  ): Promise<MarketingCycle> {
    if (!fencingContext) {
      throw new CycleStateMutationFencedError(
        'Fencing context is strictly required for protected cycle state mutation. Unfenced mutation is prohibited.'
      );
    }

    const { instanceId, processEpoch, daemonRole, lockKey, expectedLockEpoch, expectedPriorState, expectedStreamEpoch } = fencingContext;

    if (
      !instanceId ||
      typeof instanceId !== 'string' ||
      typeof processEpoch !== 'number' ||
      processEpoch < 1 ||
      !daemonRole ||
      typeof daemonRole !== 'string' ||
      (lockKey !== undefined && (typeof lockKey !== 'string' || lockKey.trim() === '')) ||
      typeof expectedLockEpoch !== 'number' ||
      expectedLockEpoch < 1
    ) {
      throw new CycleStateMutationFencedError(
        'Invalid or incomplete fencing parameters: instanceId, valid positive processEpoch, daemonRole, and valid positive expectedLockEpoch are required.'
      );
    }

    const updateTx = this.sqlite.transaction(() => {
      const nowIso = new Date().toISOString();

      // 1. Fetch existing cycle row
      const existingRow = this.sqlite
        .prepare('SELECT * FROM marketing_cycles WHERE id = ?')
        .get(id) as any;

      if (!existingRow) {
        throw new CycleNotFoundError(`Cycle with ID "${id}" not found.`);
      }

      // 2. Fencing validation (Process Lease + Scope Lock)
      this.assertActiveLeaseAndLock(
        id,
        { daemonRole, instanceId, processEpoch, expectedLockEpoch, lockKey },
        nowIso,
        CycleStateMutationFencedError
      );

      // C. Expected prior state check
      if (expectedPriorState && existingRow.state !== expectedPriorState) {
        throw new InvalidCycleStateTransitionError(
          `Cycle state mismatch: expected "${expectedPriorState}", found "${existingRow.state}".`
        );
      }

      // D. Expected stream epoch check
      if (expectedStreamEpoch !== undefined && existingRow.stream_epoch !== expectedStreamEpoch) {
        throw new CycleStreamEpochMismatchError(
          `Cycle stream epoch mismatch: expected ${expectedStreamEpoch}, found ${existingRow.stream_epoch}.`
        );
      }

      // 3. Prepare fields to update
      const setClauses: string[] = ['state = ?'];
      const values: any[] = [state];

      // Stream epoch invariant: ordinary state transitions do not increment stream_epoch unless explicitly provided in updates
      const targetStreamEpoch = updates?.streamEpoch !== undefined ? updates.streamEpoch : existingRow.stream_epoch;
      setClauses.push('stream_epoch = ?');
      values.push(targetStreamEpoch);

      if (updates) {
        for (const [key, val] of Object.entries(updates)) {
          if (key === 'id' || key === 'createdAt' || key === 'state' || key === 'streamEpoch') {
            continue;
          }
          const colName = CYCLE_SET_FIELDS[key];
          if (!colName) continue;

          setClauses.push(`${colName} = ?`);
          if (CYCLE_JSON_FIELDS.has(key)) {
            values.push(val !== null && val !== undefined ? JSON.stringify(val) : JSON.stringify([]));
          } else {
            values.push(val !== undefined ? val : null);
          }
        }
      }

      // 4. Execute atomic Compare-and-Set UPDATE
      let sql = `UPDATE marketing_cycles SET ${setClauses.join(', ')} WHERE id = ?`;
      values.push(id);

      if (expectedPriorState) {
        sql += ' AND state = ?';
        values.push(expectedPriorState);
      }
      if (expectedStreamEpoch !== undefined) {
        sql += ' AND stream_epoch = ?';
        values.push(expectedStreamEpoch);
      }

      const stmt = this.sqlite.prepare(sql);
      const res = stmt.run(...values);

      if (res.changes !== 1) {
        throw new CycleStateMutationFencedError(
          `CAS cycle state update affected ${res.changes} rows (expected 1). State may have changed concurrently.`
        );
      }

      const updatedRow = this.sqlite
        .prepare('SELECT * FROM marketing_cycles WHERE id = ?')
        .get(id);

      return this.mapCycleRowToDomain(updatedRow);
    });

    return updateTx.immediate();
  }

  public async maintenanceUpdateCycleStateUnfenced(
    id: string,
    state: CycleState,
    updates?: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>>
  ): Promise<MarketingCycle> {
    const updateTx = this.sqlite.transaction(() => {
      const existingRow = this.sqlite
        .prepare('SELECT * FROM marketing_cycles WHERE id = ?')
        .get(id) as any;

      if (!existingRow) {
        throw new CycleNotFoundError(`Cycle with ID "${id}" not found.`);
      }

      const setClauses: string[] = ['state = ?'];
      const values: any[] = [state];

      const targetStreamEpoch = updates?.streamEpoch !== undefined ? updates.streamEpoch : existingRow.stream_epoch;
      setClauses.push('stream_epoch = ?');
      values.push(targetStreamEpoch);

      if (updates) {
        for (const [key, val] of Object.entries(updates)) {
          if (key === 'id' || key === 'createdAt' || key === 'state' || key === 'streamEpoch') {
            continue;
          }
          const colName = CYCLE_SET_FIELDS[key];
          if (!colName) continue;

          setClauses.push(`${colName} = ?`);
          if (CYCLE_JSON_FIELDS.has(key)) {
            values.push(val !== null && val !== undefined ? JSON.stringify(val) : JSON.stringify([]));
          } else {
            values.push(val !== undefined ? val : null);
          }
        }
      }

      const sql = `UPDATE marketing_cycles SET ${setClauses.join(', ')} WHERE id = ?`;
      values.push(id);
      this.sqlite.prepare(sql).run(...values);

      const updatedRow = this.sqlite.prepare('SELECT * FROM marketing_cycles WHERE id = ?').get(id);
      return this.mapCycleRowToDomain(updatedRow);
    });

    return updateTx.immediate();
  }

  public async compareAndSetCycleState(
    id: string,
    expectedState: CycleState,
    newState: CycleState,
    updates?: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>>
  ): Promise<MarketingCycle | null> {
    const patch: Partial<typeof schema.marketingCycles.$inferInsert> = {
      state: newState,
      ...updates,
    };

    const result = await this.db
      .update(schema.marketingCycles)
      .set(patch)
      .where(
        and(
          eq(schema.marketingCycles.id, id),
          eq(schema.marketingCycles.state, expectedState)
        )
      );

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getCycleById(id);
  }

  public async createStage(data: CreateStageData): Promise<CycleStage> {
    const id = data.id || `stg_${Date.now()}_${crypto.randomUUID().substring(0, 8)}`;

    const record: typeof schema.cycleStages.$inferSelect = {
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

    await this.db.insert(schema.cycleStages).values(record);
    return this.mapStageToDomain(record);
  }

  public async getStageById(id: string): Promise<CycleStage | null> {
    const [row] = await this.db
      .select()
      .from(schema.cycleStages)
      .where(eq(schema.cycleStages.id, id));

    return row ? this.mapStageToDomain(row) : null;
  }

  public async getStagesByCycleId(cycleId: string): Promise<CycleStage[]> {
    const rows = await this.db
      .select()
      .from(schema.cycleStages)
      .where(eq(schema.cycleStages.cycleId, cycleId))
      .orderBy(asc(schema.cycleStages.sequenceOrder));

    return rows.map((r) => this.mapStageToDomain(r));
  }

  public async getStageByType(cycleId: string, stageType: CycleStageType): Promise<CycleStage | null> {
    const [row] = await this.db
      .select()
      .from(schema.cycleStages)
      .where(
        and(
          eq(schema.cycleStages.cycleId, cycleId),
          eq(schema.cycleStages.stageType, stageType)
        )
      );

    return row ? this.mapStageToDomain(row) : null;
  }

  public async updateStage(
    id: string,
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>,
    fencingContext: StageMutationFencingContext
  ): Promise<CycleStage> {
    if (!fencingContext) {
      throw new StageMutationFencedError(
        'Fencing context is strictly required for protected stage mutation. Unfenced mutation is prohibited.'
      );
    }

    const { instanceId, processEpoch, daemonRole, lockKey, expectedLockEpoch, expectedStageStatus, cycleId } = fencingContext;

    if (
      !instanceId ||
      typeof instanceId !== 'string' ||
      typeof processEpoch !== 'number' ||
      processEpoch < 1 ||
      !daemonRole ||
      typeof daemonRole !== 'string' ||
      (lockKey !== undefined && (typeof lockKey !== 'string' || lockKey.trim() === '')) ||
      typeof expectedLockEpoch !== 'number' ||
      expectedLockEpoch < 1
    ) {
      throw new StageMutationFencedError(
        'Invalid or incomplete fencing parameters: instanceId, valid positive processEpoch, daemonRole, and valid positive expectedLockEpoch are required.'
      );
    }

    if (fencingContext.requireStreamEpoch) {
      if (
        typeof fencingContext.expectedStreamEpoch !== 'number' ||
        !Number.isSafeInteger(fencingContext.expectedStreamEpoch) ||
        fencingContext.expectedStreamEpoch < 1
      ) {
        throw new StageMutationFencedError(
          'Valid positive integer expectedStreamEpoch is required when requireStreamEpoch is true.'
        );
      }
    }

    const updateTx = this.sqlite.transaction(() => {
      const nowIso = new Date().toISOString();

      // 1. Fetch existing stage row
      const existingStage = this.sqlite
        .prepare('SELECT * FROM cycle_stages WHERE id = ?')
        .get(id) as any;

      if (!existingStage) {
        throw new StageNotFoundError(`Stage with ID "${id}" not found.`);
      }

      const targetCycleId = cycleId ?? existingStage.cycle_id;

      // Cycle association check
      if (cycleId && existingStage.cycle_id !== cycleId) {
        throw new StageMutationFencedError(
          `Stage "${id}" belongs to cycle "${existingStage.cycle_id}", not "${cycleId}".`
        );
      }

      // Stream epoch check (if requireStreamEpoch is true or expectedStreamEpoch is provided)
      if (fencingContext.requireStreamEpoch || fencingContext.expectedStreamEpoch !== undefined) {
        if (
          typeof fencingContext.expectedStreamEpoch !== 'number' ||
          !Number.isSafeInteger(fencingContext.expectedStreamEpoch) ||
          fencingContext.expectedStreamEpoch < 1
        ) {
          throw new StageMutationFencedError(
            `Invalid or missing expectedStreamEpoch in stage mutation fencing context for cycle "${targetCycleId}".`
          );
        }

        const cycleRow = this.sqlite
          .prepare('SELECT stream_epoch FROM marketing_cycles WHERE id = ?')
          .get(targetCycleId) as { stream_epoch: number } | undefined;

        if (!cycleRow) {
          throw new CycleNotFoundError(`Cycle with ID "${targetCycleId}" not found.`);
        }

        if (cycleRow.stream_epoch !== fencingContext.expectedStreamEpoch) {
          throw new CycleStreamEpochMismatchError(
            `Cycle stream epoch mismatch for cycle "${targetCycleId}": expected ${fencingContext.expectedStreamEpoch}, found ${cycleRow.stream_epoch}.`
          );
        }
      }

      // A & B. Validate process lease and scope lock ownership
      this.assertActiveLeaseAndLock(
        targetCycleId,
        { daemonRole, instanceId, processEpoch, expectedLockEpoch, lockKey },
        nowIso,
        StageMutationFencedError
      );

      // C. Expected stage status check
      if (expectedStageStatus && existingStage.status !== expectedStageStatus) {
        throw new StageMutationFencedError(
          `Stage status mismatch: expected "${expectedStageStatus}", found "${existingStage.status}".`
        );
      }

      // 3. Prepare fields to update
      const setClauses: string[] = [];
      const values: any[] = [];

      for (const [key, val] of Object.entries(updates)) {
        if (key === 'id' || key === 'cycleId' || key === 'stageType') continue;
        const colName = STAGE_SET_FIELDS[key];
        if (!colName) continue;

        setClauses.push(`${colName} = ?`);
        if (STAGE_JSON_FIELDS.has(key)) {
          values.push(val !== null && val !== undefined ? JSON.stringify(val) : JSON.stringify({}));
        } else if (key === 'isRetryable') {
          values.push(val ? 1 : 0);
        } else {
          values.push(val !== undefined ? val : null);
        }
      }

      if (setClauses.length === 0) {
        return this.mapStageRowToDomain(existingStage);
      }

      let sql = `UPDATE cycle_stages SET ${setClauses.join(', ')} WHERE id = ?`;
      values.push(id);

      if (expectedStageStatus) {
        sql += ' AND status = ?';
        values.push(expectedStageStatus);
      }

      const stmt = this.sqlite.prepare(sql);
      const res = stmt.run(...values);

      if (res.changes !== 1) {
        throw new StageMutationFencedError(
          `CAS stage update affected ${res.changes} rows (expected 1). Stage state may have changed concurrently.`
        );
      }

      const updatedRow = this.sqlite
        .prepare('SELECT * FROM cycle_stages WHERE id = ?')
        .get(id);

      return this.mapStageRowToDomain(updatedRow);
    });

    return updateTx.immediate();
  }

  public async maintenanceUpdateStageUnfenced(
    id: string,
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>
  ): Promise<CycleStage> {
    const existing = this.sqlite.prepare('SELECT * FROM cycle_stages WHERE id = ?').get(id) as any;
    if (!existing) {
      throw new StageNotFoundError(`Stage with ID "${id}" not found.`);
    }

    const updateTx = this.sqlite.transaction(() => {
      const setClauses: string[] = [];
      const values: any[] = [];

      for (const [key, val] of Object.entries(updates)) {
        if (key === 'id' || key === 'cycleId' || key === 'stageType') continue;
        const colName = STAGE_SET_FIELDS[key];
        if (!colName) continue;

        setClauses.push(`${colName} = ?`);
        if (STAGE_JSON_FIELDS.has(key)) {
          values.push(val !== null && val !== undefined ? JSON.stringify(val) : JSON.stringify({}));
        } else if (key === 'isRetryable') {
          values.push(val ? 1 : 0);
        } else {
          values.push(val !== undefined ? val : null);
        }
      }

      if (setClauses.length > 0) {
        const sql = `UPDATE cycle_stages SET ${setClauses.join(', ')} WHERE id = ?`;
        values.push(id);
        this.sqlite.prepare(sql).run(...values);
      }

      const updatedRow = this.sqlite.prepare('SELECT * FROM cycle_stages WHERE id = ?').get(id);
      return this.mapStageRowToDomain(updatedRow);
    });

    return updateTx.immediate();
  }

  public async recordEvent(data: CreateEventData): Promise<CycleEvent> {
    const id = data.id || `evt_${Date.now()}_${crypto.randomUUID().substring(0, 8)}`;
    const now = new Date().toISOString();

    const record: typeof schema.cycleEvents.$inferSelect = {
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

    await this.db.insert(schema.cycleEvents).values(record);
    return this.mapEventToDomain(record);
  }


  public async getEventsByCycleId(cycleId: string): Promise<CycleEvent[]> {
    const rows = await this.db
      .select()
      .from(schema.cycleEvents)
      .where(eq(schema.cycleEvents.cycleId, cycleId))
      .orderBy(asc(schema.cycleEvents.timestamp));

    return rows.map((r) => this.mapEventToDomain(r));
  }

  public async acquireLockDetailed(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options?: AcquireLockOptions
  ): Promise<AcquireLockOutcome> {
    const acquireTx = this.sqlite.transaction(() => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + ttlMs).toISOString();

      // If options are provided, validate fencing parameters
      if (options) {
        if (!options.instanceId || typeof options.processEpoch !== 'number' || !options.daemonRole) {
          return { acquired: false, lockKey, cycleId };
        }

        const leaseRow = this.sqlite
          .prepare(`
            SELECT 1 FROM worker_process_leases
            WHERE role = ?
              AND owner_instance_id = ?
              AND lease_epoch = ?
              AND lease_expires_at > ?
          `)
          .get(options.daemonRole, options.instanceId, options.processEpoch, nowIso);

        if (!leaseRow) {
          return { acquired: false, lockKey, cycleId }; // Process lease is invalid, expired, or superseded
        }
      }

      const existing = this.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
        .get(lockKey) as {
          lock_key: string;
          cycle_id: string;
          owner_instance_id: string;
          owner_process_epoch: number;
          lock_epoch: number;
          is_held: number;
          acquired_at: string;
          expires_at: string;
        } | undefined;

      // 1. Fresh lock insertion
      if (!existing) {
        const insertStmt = this.sqlite.prepare(`
          INSERT INTO marketing_cycle_locks (
            lock_key, cycle_id, owner_instance_id, owner_process_epoch,
            lock_epoch, is_held, acquired_at, expires_at
          ) VALUES (?, ?, ?, ?, 1, 1, ?, ?)
        `);
        insertStmt.run(
          lockKey,
          cycleId,
          options?.instanceId ?? '',
          options?.processEpoch ?? 1,
          nowIso,
          expiresAtIso
        );
        return { acquired: true as const, lockEpoch: 1, lockKey, cycleId };
      }

      // 2. Existing lock - check if currently active and unexpired
      const isHeld = existing.is_held === 1;
      const expiresAtMs = new Date(existing.expires_at).getTime();
      const isUnexpired = isHeld && expiresAtMs > nowMs;

      if (isUnexpired) {
        // Lock is actively held and unexpired - cannot be acquired by any caller
        return { acquired: false as const, lockKey, cycleId };
      }

      // 3. Lock is unheld (is_held = 0) OR expired (expires_at <= nowMs)
      // Check displacement prevention:
      // An active CREATED or RUNNING cycle cannot be displaced by a new cycle merely because its lock expired
      if (existing.cycle_id !== cycleId && existing.cycle_id !== '') {
        const prevCycle = this.sqlite
          .prepare('SELECT state FROM marketing_cycles WHERE id = ?')
          .get(existing.cycle_id) as { state: string } | undefined;

        if (prevCycle && (prevCycle.state === 'CREATED' || prevCycle.state === 'RUNNING')) {
          return { acquired: false as const, lockKey, cycleId };
        }
      }

      // 4. Atomic reassignment / takeover: advance lock_epoch by exactly +1
      const targetLockEpoch = (existing.lock_epoch ?? 0) + 1;
      const updateStmt = this.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET cycle_id = ?,
            owner_instance_id = ?,
            owner_process_epoch = ?,
            lock_epoch = ?,
            is_held = 1,
            acquired_at = ?,
            expires_at = ?
        WHERE lock_key = ?
          AND lock_epoch = ?
          AND (is_held = 0 OR expires_at <= ?)
      `);

      const res = updateStmt.run(
        cycleId,
        options?.instanceId ?? '',
        options?.processEpoch ?? 1,
        targetLockEpoch,
        nowIso,
        expiresAtIso,
        lockKey,
        existing.lock_epoch,
        nowIso
      );

      if (res.changes === 0) {
        return { acquired: false as const, lockKey, cycleId };
      }

      return { acquired: true as const, lockEpoch: targetLockEpoch, lockKey, cycleId };
    });

    return acquireTx.immediate() as AcquireLockOutcome;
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
    const renewTx = this.sqlite.transaction(() => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + ttlMs).toISOString();

      if (options) {
        if (
          !options.instanceId ||
          typeof options.processEpoch !== 'number' ||
          typeof options.lockEpoch !== 'number' ||
          !options.daemonRole
        ) {
          return false;
        }

        // Verify active process lease
        const leaseRow = this.sqlite
          .prepare(`
            SELECT 1 FROM worker_process_leases
            WHERE role = ?
              AND owner_instance_id = ?
              AND lease_epoch = ?
              AND lease_expires_at > ?
          `)
          .get(options.daemonRole, options.instanceId, options.processEpoch, nowIso);

        if (!leaseRow) {
          return false; // Process lease expired or overtaken -> fail closed
        }

        const stmt = this.sqlite.prepare(`
          UPDATE marketing_cycle_locks
          SET expires_at = ?,
              acquired_at = ?
          WHERE lock_key = ?
            AND cycle_id = ?
            AND owner_instance_id = ?
            AND owner_process_epoch = ?
            AND lock_epoch = ?
            AND is_held = 1
            AND expires_at > ?
        `);

        const res = stmt.run(
          expiresAtIso,
          nowIso,
          lockKey,
          cycleId,
          options.instanceId,
          options.processEpoch,
          options.lockEpoch,
          nowIso
        );

        return res.changes === 1;
      }

      // Legacy fallback (without fencing options)
      const stmt = this.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET expires_at = ?,
            acquired_at = ?
        WHERE lock_key = ?
          AND cycle_id = ?
          AND is_held = 1
          AND expires_at > ?
      `);
      const res = stmt.run(expiresAtIso, nowIso, lockKey, cycleId, nowIso);
      return res.changes === 1;
    });

    return renewTx.immediate();
  }

  public async releaseLock(
    lockKey: string,
    cycleId: string,
    options?: ReleaseLockOptions
  ): Promise<boolean> {
    const releaseTx = this.sqlite.transaction(() => {
      const nowIso = new Date().toISOString();

      if (options) {
        if (
          !options.instanceId ||
          typeof options.processEpoch !== 'number' ||
          typeof options.lockEpoch !== 'number' ||
          !options.daemonRole
        ) {
          return false;
        }

        const stmt = this.sqlite.prepare(`
          UPDATE marketing_cycle_locks
          SET is_held = 0,
              lock_epoch = lock_epoch + 1,
              expires_at = ?
          WHERE lock_key = ?
            AND cycle_id = ?
            AND owner_instance_id = ?
            AND owner_process_epoch = ?
            AND lock_epoch = ?
            AND is_held = 1
        `);

        const res = stmt.run(
          nowIso,
          lockKey,
          cycleId,
          options.instanceId,
          options.processEpoch,
          options.lockEpoch
        );

        return res.changes === 1;
      }

      // Legacy fallback (without fencing options)
      const stmt = this.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET is_held = 0,
            lock_epoch = lock_epoch + 1,
            expires_at = ?
        WHERE lock_key = ?
          AND cycle_id = ?
          AND is_held = 1
      `);
      const res = stmt.run(nowIso, lockKey, cycleId);
      return res.changes === 1;
    });

    return releaseTx.immediate();
  }

  public async recoverExpiredLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options: ScopeLockFencingContext & { expectedLockEpoch?: number }
  ): Promise<boolean> {
    const recoveryTx = this.sqlite.transaction(() => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + ttlMs).toISOString();

      if (!options.instanceId || typeof options.processEpoch !== 'number' || !options.daemonRole) {
        return false;
      }

      // Verify recovering process lease
      const leaseRow = this.sqlite
        .prepare(`
          SELECT 1 FROM worker_process_leases
          WHERE role = ?
            AND owner_instance_id = ?
            AND lease_epoch = ?
            AND lease_expires_at > ?
        `)
        .get(options.daemonRole, options.instanceId, options.processEpoch, nowIso);

      if (!leaseRow) {
        return false;
      }

      // Fetch lock row
      const lockRow = this.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ? AND cycle_id = ?')
        .get(lockKey, cycleId) as {
          lock_key: string;
          cycle_id: string;
          owner_instance_id: string;
          owner_process_epoch: number;
          lock_epoch: number;
          is_held: number;
          expires_at: string;
        } | undefined;

      if (!lockRow) {
        return false;
      }

      // Must be genuinely expired or unheld
      const expiresAtMs = new Date(lockRow.expires_at).getTime();
      if (lockRow.is_held === 1 && expiresAtMs > nowMs) {
        return false; // Active lock cannot be recovered
      }

      // If expectedLockEpoch specified, must match
      if (options.expectedLockEpoch !== undefined && lockRow.lock_epoch !== options.expectedLockEpoch) {
        return false;
      }

      // Target cycle must be in CREATED or RUNNING state
      const cycleRow = this.sqlite
        .prepare('SELECT state FROM marketing_cycles WHERE id = ?')
        .get(cycleId) as { state: string } | undefined;

      if (!cycleRow || (cycleRow.state !== 'CREATED' && cycleRow.state !== 'RUNNING')) {
        return false;
      }

      const targetLockEpoch = (lockRow.lock_epoch ?? 0) + 1;
      const stmt = this.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET owner_instance_id = ?,
            owner_process_epoch = ?,
            lock_epoch = ?,
            is_held = 1,
            acquired_at = ?,
            expires_at = ?
        WHERE lock_key = ?
          AND cycle_id = ?
          AND lock_epoch = ?
          AND (is_held = 0 OR expires_at <= ?)
      `);

      const res = stmt.run(
        options.instanceId,
        options.processEpoch,
        targetLockEpoch,
        nowIso,
        expiresAtIso,
        lockKey,
        cycleId,
        lockRow.lock_epoch,
        nowIso
      );

      return res.changes === 1;
    });

    return recoveryTx.immediate();
  }

  public async resumeCycleLock(
    lockKey: string,
    cycleId: string,
    ttlMs: number,
    options: ScopeLockFencingContext & { expectedLockEpoch?: number }
  ): Promise<boolean> {
    const resumeTx = this.sqlite.transaction(() => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + ttlMs).toISOString();

      if (!options.instanceId || typeof options.processEpoch !== 'number' || !options.daemonRole) {
        return false;
      }

      // Verify resuming process lease
      const leaseRow = this.sqlite
        .prepare(`
          SELECT 1 FROM worker_process_leases
          WHERE role = ?
            AND owner_instance_id = ?
            AND lease_epoch = ?
            AND lease_expires_at > ?
        `)
        .get(options.daemonRole, options.instanceId, options.processEpoch, nowIso);

      if (!leaseRow) {
        return false;
      }

      const lockRow = this.sqlite
        .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ? AND cycle_id = ?')
        .get(lockKey, cycleId) as {
          lock_key: string;
          cycle_id: string;
          owner_instance_id: string;
          owner_process_epoch: number;
          lock_epoch: number;
          is_held: number;
          expires_at: string;
        } | undefined;

      if (!lockRow) {
        return false;
      }

      const expiresAtMs = new Date(lockRow.expires_at).getTime();
      if (lockRow.is_held === 1 && expiresAtMs > nowMs) {
        return false; // Active lock cannot be resumed
      }

      if (options.expectedLockEpoch !== undefined && lockRow.lock_epoch !== options.expectedLockEpoch) {
        return false;
      }

      // Cycle must be eligible for resumption
      const cycleRow = this.sqlite
        .prepare('SELECT state FROM marketing_cycles WHERE id = ?')
        .get(cycleId) as { state: string } | undefined;

      if (
        !cycleRow ||
        (cycleRow.state !== 'PAUSED' &&
          cycleRow.state !== 'WAITING_FOR_APPROVAL' &&
          cycleRow.state !== 'WAITING_FOR_DEPENDENCY' &&
          cycleRow.state !== 'RUNNING')
      ) {
        return false;
      }

      const targetLockEpoch = (lockRow.lock_epoch ?? 0) + 1;
      const stmt = this.sqlite.prepare(`
        UPDATE marketing_cycle_locks
        SET owner_instance_id = ?,
            owner_process_epoch = ?,
            lock_epoch = ?,
            is_held = 1,
            acquired_at = ?,
            expires_at = ?
        WHERE lock_key = ?
          AND cycle_id = ?
          AND lock_epoch = ?
          AND (is_held = 0 OR expires_at <= ?)
      `);

      const res = stmt.run(
        options.instanceId,
        options.processEpoch,
        targetLockEpoch,
        nowIso,
        expiresAtIso,
        lockKey,
        cycleId,
        lockRow.lock_epoch,
        nowIso
      );

      return res.changes === 1;
    });

    return resumeTx.immediate();
  }

  public async getLock(lockKey: string): Promise<CycleLock | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
      .get(lockKey) as {
        lock_key: string;
        cycle_id: string;
        owner_instance_id: string;
        owner_process_epoch: number;
        lock_epoch: number;
        is_held: number;
        acquired_at: string;
        expires_at: string;
      } | undefined;

    if (!row) return null;

    const expiresAtMs = new Date(row.expires_at).getTime();
    if (row.is_held === 0 || expiresAtMs <= Date.now()) {
      return null;
    }

    return {
      lockKey: row.lock_key,
      cycleId: row.cycle_id,
      ownerInstanceId: row.owner_instance_id,
      ownerProcessEpoch: row.owner_process_epoch,
      lockEpoch: row.lock_epoch,
      isHeld: true,
      acquiredAt: row.acquired_at,
      expiresAt: row.expires_at,
    };
  }

  public async getLockDetails(lockKey: string): Promise<DetailedCycleLock | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM marketing_cycle_locks WHERE lock_key = ?')
      .get(lockKey) as {
        lock_key: string;
        cycle_id: string;
        owner_instance_id: string;
        owner_process_epoch: number;
        lock_epoch: number;
        is_held: number;
        acquired_at: string;
        expires_at: string;
      } | undefined;

    if (!row) return null;

    return {
      lockKey: row.lock_key,
      cycleId: row.cycle_id,
      ownerInstanceId: row.owner_instance_id,
      ownerProcessEpoch: row.owner_process_epoch,
      lockEpoch: row.lock_epoch,
      isHeld: row.is_held === 1,
      acquiredAt: row.acquired_at,
      expiresAt: row.expires_at,
    };
  }

  public async listLocksByCycleId(cycleId: string): Promise<DetailedCycleLock[]> {
    const rows = this.sqlite
      .prepare('SELECT * FROM marketing_cycle_locks WHERE cycle_id = ?')
      .all(cycleId) as Array<{
        lock_key: string;
        cycle_id: string;
        owner_instance_id: string;
        owner_process_epoch: number;
        lock_epoch: number;
        is_held: number;
        acquired_at: string;
        expires_at: string;
      }>;

    return rows.map((row) => ({
      lockKey: row.lock_key,
      cycleId: row.cycle_id,
      ownerInstanceId: row.owner_instance_id,
      ownerProcessEpoch: row.owner_process_epoch,
      lockEpoch: row.lock_epoch,
      isHeld: row.is_held === 1,
      acquiredAt: row.acquired_at,
      expiresAt: row.expires_at,
    }));
  }

  private mapCycleRowToDomain(row: any): MarketingCycle {
    const parseJson = (val: any, fallback: any) => {
      if (val === null || val === undefined) return fallback;
      if (typeof val === 'string') {
        try {
          return JSON.parse(val);
        } catch {
          return fallback;
        }
      }
      return val;
    };

    return {
      id: row.id,
      triggerType: row.triggerType ?? row.trigger_type,
      correlationId: row.correlationId ?? row.correlation_id,
      scope: parseJson(row.scope, {}),
      state: row.state,
      currentStage: row.currentStage ?? row.current_stage,
      activePolicyVersionId: row.activePolicyVersionId ?? row.active_policy_version_id ?? null,
      idempotencyKey: row.idempotencyKey ?? row.idempotency_key,
      researchSignalIds: parseJson(row.researchSignalIds ?? row.research_signal_ids, []),
      trendSignalIds: parseJson(row.trendSignalIds ?? row.trend_signal_ids, []),
      opportunityIds: parseJson(row.opportunityIds ?? row.opportunity_ids, []),
      strategyPlanId: row.strategyPlanId ?? row.strategy_plan_id ?? null,
      generatedContentDraftIds: parseJson(row.generatedContentDraftIds ?? row.generated_content_draft_ids, []),
      approvalRequestIds: parseJson(row.approvalRequestIds ?? row.approval_request_ids, []),
      outboxMessageIds: parseJson(row.outboxMessageIds ?? row.outbox_message_ids, []),
      observationIds: parseJson(row.observationIds ?? row.observation_ids, []),
      evaluationIds: parseJson(row.evaluationIds ?? row.evaluation_ids, []),
      learningIds: parseJson(row.learningIds ?? row.learning_ids, []),
      proposalIds: parseJson(row.proposalIds ?? row.proposal_ids, []),
      createdAt: row.createdAt ?? row.created_at,
      startedAt: row.startedAt ?? row.started_at ?? null,
      completedAt: row.completedAt ?? row.completed_at ?? null,
      pausedAt: row.pausedAt ?? row.paused_at ?? null,
      failureReason: row.failureReason ?? row.failure_reason ?? null,
      retryCount: row.retryCount ?? row.retry_count ?? 0,
      streamEpoch: row.streamEpoch ?? row.stream_epoch ?? 1,
      metadata: parseJson(row.metadata, {}),
    };
  }

  private mapCycleToDomain(row: typeof schema.marketingCycles.$inferSelect): MarketingCycle {
    return this.mapCycleRowToDomain(row);
  }

  private mapStageRowToDomain(row: any): CycleStage {
    const parseJson = (val: any, fallback: any) => {
      if (val === null || val === undefined) return fallback;
      if (typeof val === 'string') {
        try {
          return JSON.parse(val);
        } catch {
          return fallback;
        }
      }
      return val;
    };

    return {
      id: row.id,
      cycleId: row.cycleId ?? row.cycle_id,
      stageType: row.stageType ?? row.stage_type,
      sequenceOrder: row.sequenceOrder ?? row.sequence_order,
      status: row.status,
      idempotencyKey: row.idempotencyKey ?? row.idempotency_key,
      inputReferences: parseJson(row.inputReferences ?? row.input_references, {}),
      outputReferences: parseJson(row.outputReferences ?? row.output_references, {}),
      attemptCount: row.attemptCount ?? row.attempt_count ?? 0,
      maxAttempts: row.maxAttempts ?? row.max_attempts ?? 3,
      startedAt: row.startedAt ?? row.started_at ?? null,
      completedAt: row.completedAt ?? row.completed_at ?? null,
      lastHeartbeatAt: row.lastHeartbeatAt ?? row.last_heartbeat_at ?? null,
      errorName: row.errorName ?? row.error_name ?? null,
      errorMessage: row.errorMessage ?? row.error_message ?? null,
      isRetryable: (row.isRetryable ?? row.is_retryable) !== 0 && (row.isRetryable ?? row.is_retryable) !== false,
    };
  }

  private mapStageToDomain(row: typeof schema.cycleStages.$inferSelect): CycleStage {
    return this.mapStageRowToDomain(row);
  }

  private mapEventToDomain(row: typeof schema.cycleEvents.$inferSelect): CycleEvent {
    return {
      id: row.id,
      cycleId: row.cycleId,
      stageType: row.stageType || null,
      eventType: row.eventType,
      correlationId: row.correlationId,
      actorType: row.actorType as any,
      actorId: row.actorId,
      payload: row.payload || {},
      timestamp: row.timestamp,
    };
  }
}
