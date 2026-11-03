import crypto from 'node:crypto';
import { eq, and, desc, sql } from 'drizzle-orm';
import type { BaselineBenchmark, BaselineType } from '@infloura/schemas';
import type { IBaselineRepository } from '../interfaces/baseline.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteBaselineRepository implements IBaselineRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async saveBaseline(baseline: BaselineBenchmark): Promise<BaselineBenchmark> {
    const sp = `sp_base_${crypto.randomUUID().replace(/-/g, '')}`;
    this.db.run(sql.raw(`SAVEPOINT ${sp}`));

    try {
      // Check first by (channel, cohortKey) or id to ensure idempotent cohort storage
      let existing = await this.getByCohort(baseline.channel, baseline.cohortKey);
      if (!existing && baseline.id) {
        const [byId] = await this.db
          .select()
          .from(schema.baselineBenchmarks)
          .where(eq(schema.baselineBenchmarks.id, baseline.id));
        if (byId) {
          existing = this.mapToDomain(byId);
        }
      }

      const id = existing?.id || baseline.id || `base_${crypto.randomUUID()}`;
      const calculatedAt = baseline.calculatedAt || new Date().toISOString();

      const record: schema.InsertBaselineBenchmarkRow = {
        id,
        baselineType: baseline.baselineType,
        channel: baseline.channel,
        cohortKey: baseline.cohortKey,
        sampleCount: baseline.sampleCount,
        windowDays: baseline.windowDays ?? 30,
        metrics: baseline.metrics as Record<string, number | null>,
        calculatedAt,
      };

      if (existing) {
        await this.db
          .update(schema.baselineBenchmarks)
          .set(record)
          .where(eq(schema.baselineBenchmarks.id, existing.id));
      } else {
        await this.db.insert(schema.baselineBenchmarks).values(record);
      }

      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
      return this.mapToDomain(record);
    } catch (err: any) {
      this.db.run(sql.raw(`ROLLBACK TO SAVEPOINT ${sp}`));
      this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));

      const isUniqueConstraint =
        err?.message?.includes('UNIQUE constraint failed') ||
        err?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        err?.code === 'SQLITE_CONSTRAINT';

      if (isUniqueConstraint) {
        const existing = await this.getByCohort(baseline.channel, baseline.cohortKey);
        if (existing) {
          const record: schema.InsertBaselineBenchmarkRow = {
            id: existing.id,
            baselineType: baseline.baselineType,
            channel: baseline.channel,
            cohortKey: baseline.cohortKey,
            sampleCount: baseline.sampleCount,
            windowDays: baseline.windowDays ?? 30,
            metrics: baseline.metrics as Record<string, number | null>,
            calculatedAt: baseline.calculatedAt || new Date().toISOString(),
          };
          await this.db
            .update(schema.baselineBenchmarks)
            .set(record)
            .where(eq(schema.baselineBenchmarks.id, existing.id));
          return this.mapToDomain(record);
        }
      }

      throw err;
    }
  }

  async getByCohort(channel: string, cohortKey: string): Promise<BaselineBenchmark | null> {
    const [row] = await this.db
      .select()
      .from(schema.baselineBenchmarks)
      .where(
        and(
          eq(schema.baselineBenchmarks.channel, channel),
          eq(schema.baselineBenchmarks.cohortKey, cohortKey)
        )
      );

    return row ? this.mapToDomain(row) : null;
  }

  async list(): Promise<BaselineBenchmark[]> {
    const rows = await this.db
      .select()
      .from(schema.baselineBenchmarks)
      .orderBy(desc(schema.baselineBenchmarks.calculatedAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  private mapToDomain(
    row: schema.BaselineBenchmarkRow | schema.InsertBaselineBenchmarkRow
  ): BaselineBenchmark {
    return {
      id: row.id,
      baselineType: row.baselineType as BaselineType,
      channel: row.channel,
      cohortKey: row.cohortKey,
      sampleCount: row.sampleCount ?? 0,
      windowDays: row.windowDays ?? 30,
      metrics:
        typeof row.metrics === 'string'
          ? JSON.parse(row.metrics)
          : (row.metrics as Record<string, number | null>),
      calculatedAt: row.calculatedAt,
    };
  }
}
