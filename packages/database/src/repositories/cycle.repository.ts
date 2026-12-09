import crypto from 'node:crypto';
import { eq, desc, asc, and, sql } from 'drizzle-orm';
import type {
  CycleEvent,
  CycleLock,
  CycleStage,
  CycleStageType,
  CycleState,
  MarketingCycle,
  PolicyScope,
} from '@infloura/schemas';
import type {
  CreateCycleData,
  CreateEventData,
  CreateStageData,
  CycleFilterOptions,
  ICycleRepository,
} from '../interfaces/cycle.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteCycleRepository implements ICycleRepository {
  constructor(private readonly db: InflouraDatabase) {}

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

  public async updateCycleState(
    id: string,
    state: CycleState,
    updates?: Partial<Omit<MarketingCycle, 'id' | 'createdAt'>>
  ): Promise<MarketingCycle> {
    const existing = await this.getCycleById(id);
    if (!existing) {
      throw new Error(`Cycle with ID "${id}" not found.`);
    }

    const patch: Partial<typeof schema.marketingCycles.$inferInsert> = {
      state,
      ...updates,
    };

    await this.db
      .update(schema.marketingCycles)
      .set(patch)
      .where(eq(schema.marketingCycles.id, id));

    const updated = await this.getCycleById(id);
    return updated!;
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
    updates: Partial<Omit<CycleStage, 'id' | 'cycleId' | 'stageType'>>
  ): Promise<CycleStage> {
    const existing = await this.getStageById(id);
    if (!existing) {
      throw new Error(`Stage with ID "${id}" not found.`);
    }

    await this.db
      .update(schema.cycleStages)
      .set(updates)
      .where(eq(schema.cycleStages.id, id));

    const updated = await this.getStageById(id);
    return updated!;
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

  public async acquireLock(lockKey: string, cycleId: string, ttlMs: number): Promise<boolean> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + ttlMs).toISOString();

    // Atomic SQLite transaction
    return this.db.transaction((tx) => {
      const [existing] = tx
        .select()
        .from(schema.marketingCycleLocks)
        .where(eq(schema.marketingCycleLocks.lockKey, lockKey))
        .all();

      if (existing) {
        const expiresAtRaw = (existing as any).expiresAt ?? (existing as any).expires_at;
        const expiresAtMs = new Date(expiresAtRaw).getTime();
        // If unexpired, lock is already held and cannot be acquired
        if (expiresAtMs > nowMs) {
          return false;
        }

        // Overwrite expired lock
        tx.update(schema.marketingCycleLocks)
          .set({
            cycleId,
            acquiredAt: nowIso,
            expiresAt: expiresAtIso,
          })
          .where(eq(schema.marketingCycleLocks.lockKey, lockKey))
          .run();

        return true;
      }

      // Fresh lock insertion
      tx.insert(schema.marketingCycleLocks)
        .values({
          lockKey,
          cycleId,
          acquiredAt: nowIso,
          expiresAt: expiresAtIso,
        })
        .run();

      return true;
    });
  }

  public async renewLock(lockKey: string, cycleId: string, ttlMs: number): Promise<boolean> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + ttlMs).toISOString();

    return this.db.transaction((tx) => {
      const [existing] = tx
        .select()
        .from(schema.marketingCycleLocks)
        .where(eq(schema.marketingCycleLocks.lockKey, lockKey))
        .all();

      if (existing && existing.cycleId === cycleId) {
        tx.update(schema.marketingCycleLocks)
          .set({
            acquiredAt: nowIso,
            expiresAt: expiresAtIso,
          })
          .where(eq(schema.marketingCycleLocks.lockKey, lockKey))
          .run();
        return true;
      }
      return false;
    });
  }

  public async releaseLock(lockKey: string, cycleId: string): Promise<boolean> {
    const [existing] = await this.db
      .select()
      .from(schema.marketingCycleLocks)
      .where(
        and(
          eq(schema.marketingCycleLocks.lockKey, lockKey),
          eq(schema.marketingCycleLocks.cycleId, cycleId)
        )
      );

    if (existing) {
      await this.db
        .delete(schema.marketingCycleLocks)
        .where(
          and(
            eq(schema.marketingCycleLocks.lockKey, lockKey),
            eq(schema.marketingCycleLocks.cycleId, cycleId)
          )
        );
      return true;
    }

    return false;
  }

  public async getLock(lockKey: string): Promise<CycleLock | null> {
    const [row] = await this.db
      .select()
      .from(schema.marketingCycleLocks)
      .where(eq(schema.marketingCycleLocks.lockKey, lockKey));

    if (!row) return null;

    const expiresAtMs = new Date(row.expiresAt).getTime();
    if (expiresAtMs <= Date.now()) {
      await this.db
        .delete(schema.marketingCycleLocks)
        .where(eq(schema.marketingCycleLocks.lockKey, lockKey));
      return null;
    }

    return {
      lockKey: row.lockKey,
      cycleId: row.cycleId,
      acquiredAt: row.acquiredAt,
      expiresAt: row.expiresAt,
    };
  }

  private mapCycleToDomain(row: typeof schema.marketingCycles.$inferSelect): MarketingCycle {
    return {
      id: row.id,
      triggerType: row.triggerType,
      correlationId: row.correlationId,
      scope: row.scope as PolicyScope,
      state: row.state,
      currentStage: row.currentStage,
      activePolicyVersionId: row.activePolicyVersionId || null,
      idempotencyKey: row.idempotencyKey,
      researchSignalIds: row.researchSignalIds || [],
      trendSignalIds: row.trendSignalIds || [],
      opportunityIds: row.opportunityIds || [],
      strategyPlanId: row.strategyPlanId || null,
      generatedContentDraftIds: row.generatedContentDraftIds || [],
      approvalRequestIds: row.approvalRequestIds || [],
      outboxMessageIds: row.outboxMessageIds || [],
      observationIds: row.observationIds || [],
      evaluationIds: row.evaluationIds || [],
      learningIds: row.learningIds || [],
      proposalIds: row.proposalIds || [],
      createdAt: row.createdAt,
      startedAt: row.startedAt || null,
      completedAt: row.completedAt || null,
      pausedAt: row.pausedAt || null,
      failureReason: row.failureReason || null,
      retryCount: row.retryCount || 0,
      metadata: row.metadata || {},
    };
  }

  private mapStageToDomain(row: typeof schema.cycleStages.$inferSelect): CycleStage {
    return {
      id: row.id,
      cycleId: row.cycleId,
      stageType: row.stageType,
      sequenceOrder: row.sequenceOrder,
      status: row.status,
      idempotencyKey: row.idempotencyKey,
      inputReferences: row.inputReferences || {},
      outputReferences: row.outputReferences || {},
      attemptCount: row.attemptCount || 0,
      maxAttempts: row.maxAttempts || 3,
      startedAt: row.startedAt || null,
      completedAt: row.completedAt || null,
      lastHeartbeatAt: row.lastHeartbeatAt || null,
      errorName: row.errorName || null,
      errorMessage: row.errorMessage || null,
      isRetryable: row.isRetryable !== false,
    };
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
