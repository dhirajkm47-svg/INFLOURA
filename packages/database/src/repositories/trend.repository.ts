import crypto from 'node:crypto';
import { eq, desc, and, gte } from 'drizzle-orm';
import type { TrendRecord, CreateTrendRecordInput, TrendStatus } from '@infloura/schemas';
import type { ITrendRepository, TrendFilterOptions } from '../interfaces/trend.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteTrendRepository implements ITrendRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async create(input: CreateTrendRecordInput & { id?: string }): Promise<TrendRecord> {
    const id = input.id || `trd_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertTrendRow = {
      id,
      signalId: input.signalId,
      status: input.status,
      topic: input.topic,
      summary: input.summary,
      keywords: input.keywords,
      keywordVelocity: input.score.keywordVelocity,
      audienceRelevance: input.score.audienceRelevance,
      freshnessDecay: input.score.freshnessDecay,
      compositeScore: input.score.compositeScore,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.insert(schema.trends).values(newRecord);

    return this.mapToDomain(newRecord);
  }

  async getById(id: string): Promise<TrendRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.trends)
      .where(eq(schema.trends.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async getBySignalId(signalId: string): Promise<TrendRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.trends)
      .where(eq(schema.trends.signalId, signalId));

    return row ? this.mapToDomain(row) : null;
  }

  async list(options?: TrendFilterOptions): Promise<TrendRecord[]> {
    const conditions = [];

    if (options?.status) {
      conditions.push(eq(schema.trends.status, options.status));
    }
    if (options?.minCompositeScore !== undefined) {
      conditions.push(gte(schema.trends.compositeScore, options.minCompositeScore));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.trends)
      .where(whereClause)
      .orderBy(desc(schema.trends.compositeScore), desc(schema.trends.createdAt));

    if (options?.limit) {
      query = query.limit(options.limit) as any;
    }
    if (options?.offset) {
      query = query.offset(options.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  async updateStatus(id: string, status: TrendStatus): Promise<TrendRecord | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .update(schema.trends)
      .set({ status, updatedAt: now })
      .where(eq(schema.trends.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.delete(schema.trends).where(eq(schema.trends.id, id));
    return (result.changes ?? 0) > 0;
  }

  private mapToDomain(row: schema.TrendRow | schema.InsertTrendRow): TrendRecord {
    return {
      id: row.id,
      signalId: row.signalId,
      status: row.status as TrendStatus,
      topic: row.topic,
      summary: row.summary,
      keywords: row.keywords,
      score: {
        keywordVelocity: row.keywordVelocity,
        audienceRelevance: row.audienceRelevance,
        freshnessDecay: row.freshnessDecay,
        compositeScore: row.compositeScore,
      },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
