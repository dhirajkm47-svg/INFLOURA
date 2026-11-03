import crypto from 'node:crypto';
import { eq, desc, and, gte, sql } from 'drizzle-orm';
import type { RawSignal, CreateRawSignalInput, TrendSourceType } from '@infloura/schemas';
import type { IRawSignalRepository, RawSignalFilterOptions } from '../interfaces/raw-signal.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteRawSignalRepository implements IRawSignalRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async create(input: CreateRawSignalInput & { id?: string }): Promise<RawSignal> {
    const id = input.id || `sig_${crypto.randomUUID()}`;
    const capturedAt = input.capturedAt || new Date().toISOString();

    const newRecord: schema.InsertRawSignalRow = {
      id,
      sourceType: input.sourceType,
      sourceUrl: input.sourceUrl || null,
      title: input.title,
      content: input.content,
      capturedAt,
      metadata: input.metadata || null,
    };

    await this.db.insert(schema.rawSignals).values(newRecord);

    return this.mapToDomain(newRecord);
  }

  async getById(id: string): Promise<RawSignal | null> {
    const [row] = await this.db
      .select()
      .from(schema.rawSignals)
      .where(eq(schema.rawSignals.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async list(options?: RawSignalFilterOptions): Promise<RawSignal[]> {
    const conditions = [];

    if (options?.sourceType) {
      conditions.push(eq(schema.rawSignals.sourceType, options.sourceType));
    }
    if (options?.since) {
      conditions.push(gte(schema.rawSignals.capturedAt, options.since));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.rawSignals)
      .where(whereClause)
      .orderBy(desc(schema.rawSignals.capturedAt));

    if (options?.limit) {
      query = query.limit(options.limit) as any;
    }
    if (options?.offset) {
      query = query.offset(options.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  async count(options?: Omit<RawSignalFilterOptions, 'limit' | 'offset'>): Promise<number> {
    const conditions = [];

    if (options?.sourceType) {
      conditions.push(eq(schema.rawSignals.sourceType, options.sourceType));
    }
    if (options?.since) {
      conditions.push(gte(schema.rawSignals.capturedAt, options.since));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [result] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(schema.rawSignals)
      .where(whereClause);

    return Number(result?.count ?? 0);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.delete(schema.rawSignals).where(eq(schema.rawSignals.id, id));
    return (result.changes ?? 0) > 0;
  }

  private mapToDomain(row: schema.RawSignalRow | schema.InsertRawSignalRow): RawSignal {
    return {
      id: row.id,
      sourceType: row.sourceType as TrendSourceType,
      sourceUrl: row.sourceUrl || undefined,
      title: row.title,
      content: row.content,
      capturedAt: row.capturedAt,
      metadata: row.metadata || undefined,
    };
  }
}
