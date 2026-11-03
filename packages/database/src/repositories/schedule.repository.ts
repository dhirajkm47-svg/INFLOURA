import crypto from 'node:crypto';
import { eq, desc, and, lte } from 'drizzle-orm';
import type {
  MarketingSchedule,
  CreateScheduleInput,
  UpdateScheduleInput,
  PolicyScope,
} from '@infloura/schemas';
import type {
  IScheduleRepository,
  ScheduleFilterOptions,
} from '../interfaces/schedule.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteScheduleRepository implements IScheduleRepository {
  constructor(private readonly db: InflouraDatabase) {}

  public async createSchedule(input: CreateScheduleInput): Promise<MarketingSchedule> {
    const id = input.id || `sched_${Date.now()}_${crypto.randomUUID().substring(0, 8)}`;
    const now = new Date().toISOString();

    let nextRunAt: string | null = null;
    if (input.intervalMs && input.enabled !== false) {
      nextRunAt = new Date(Date.now() + input.intervalMs).toISOString();
    }

    const record: typeof schema.marketingSchedules.$inferSelect = {
      id,
      name: input.name,
      enabled: input.enabled !== false,
      intervalMs: input.intervalMs || null,
      cronExpression: input.cronExpression || null,
      scope: input.scope,
      triggerType: input.triggerType || 'SCHEDULED_CRON',
      maxStageAttempts: input.maxStageAttempts || 3,
      metadata: input.metadata || {},
      lastRunAt: null,
      nextRunAt,
      lastCycleId: null,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.insert(schema.marketingSchedules).values(record);
    return this.mapToDomain(record);
  }

  public async getScheduleById(id: string): Promise<MarketingSchedule | null> {
    const [row] = await this.db
      .select()
      .from(schema.marketingSchedules)
      .where(eq(schema.marketingSchedules.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  public async updateSchedule(id: string, input: UpdateScheduleInput): Promise<MarketingSchedule> {
    const existing = await this.getScheduleById(id);
    if (!existing) {
      throw new Error(`Schedule with ID "${id}" not found.`);
    }

    const now = new Date().toISOString();
    const updates: Partial<typeof schema.marketingSchedules.$inferInsert> = {
      updatedAt: now,
    };

    if (input.name !== undefined) updates.name = input.name;
    if (input.enabled !== undefined) updates.enabled = input.enabled;
    if (input.intervalMs !== undefined) updates.intervalMs = input.intervalMs;
    if (input.cronExpression !== undefined) updates.cronExpression = input.cronExpression;
    if (input.scope !== undefined) updates.scope = input.scope;
    if (input.maxStageAttempts !== undefined) updates.maxStageAttempts = input.maxStageAttempts;
    if (input.metadata !== undefined) updates.metadata = input.metadata;
    if (input.nextRunAt !== undefined) updates.nextRunAt = input.nextRunAt;

    await this.db
      .update(schema.marketingSchedules)
      .set(updates)
      .where(eq(schema.marketingSchedules.id, id));

    const updated = await this.getScheduleById(id);
    return updated!;
  }

  public async deleteSchedule(id: string): Promise<boolean> {
    const res = await this.db
      .delete(schema.marketingSchedules)
      .where(eq(schema.marketingSchedules.id, id));

    return (res as any)?.changes > 0;
  }

  public async listSchedules(filter?: ScheduleFilterOptions): Promise<MarketingSchedule[]> {
    const conditions = [];

    if (filter?.enabled !== undefined) {
      conditions.push(eq(schema.marketingSchedules.enabled, filter.enabled));
    }
    if (filter?.dueBefore) {
      conditions.push(lte(schema.marketingSchedules.nextRunAt, filter.dueBefore));
    }

    let query = this.db
      .select()
      .from(schema.marketingSchedules)
      .orderBy(desc(schema.marketingSchedules.createdAt));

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
    return rows.map((r) => this.mapToDomain(r));
  }

  public async recordScheduleExecution(
    id: string,
    cycleId: string,
    executedAt: string,
    nextRunAt: string | null
  ): Promise<MarketingSchedule> {
    const now = new Date().toISOString();
    await this.db
      .update(schema.marketingSchedules)
      .set({
        lastRunAt: executedAt,
        nextRunAt,
        lastCycleId: cycleId,
        updatedAt: now,
      })
      .where(eq(schema.marketingSchedules.id, id));

    const updated = await this.getScheduleById(id);
    return updated!;
  }

  private mapToDomain(row: typeof schema.marketingSchedules.$inferSelect): MarketingSchedule {
    return {
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      intervalMs: row.intervalMs ?? null,
      cronExpression: row.cronExpression ?? null,
      scope: row.scope as PolicyScope,
      triggerType: row.triggerType,
      maxStageAttempts: row.maxStageAttempts,
      metadata: (row.metadata as Record<string, unknown>) || {},
      lastRunAt: row.lastRunAt ?? null,
      nextRunAt: row.nextRunAt ?? null,
      lastCycleId: row.lastCycleId ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
