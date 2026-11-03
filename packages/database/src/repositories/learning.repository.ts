import crypto from 'node:crypto';
import { eq, desc, and } from 'drizzle-orm';
import type {
  MarketingLearningRecord,
  CreateMarketingLearningInput,
  LearningCategory,
  LearningStatus,
} from '@infloura/schemas';
import type { ILearningRepository, LearningFilterOptions } from '../interfaces/learning.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteLearningRepository implements ILearningRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async saveLearning(input: CreateMarketingLearningInput & { id?: string }): Promise<MarketingLearningRecord> {
    const id = input.id || `lrn_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertMarketingLearningRow = {
      id,
      learningCategory: input.learningCategory,
      scope: input.scope,
      observationSummary: input.observationSummary,
      insightStatement: input.insightStatement,
      recommendationStatement: input.recommendationStatement,
      confidenceLevel: input.confidenceLevel,
      sampleSize: input.sampleSize,
      supportingEvaluationIds: input.supportingEvaluationIds,
      learningStatus: input.learningStatus || 'ACTIVE',
      evidenceGrade: input.evidenceGrade ?? null,
      supersededByLearningId: input.supersededByLearningId ?? null,
      contradictedByLearningId: input.contradictedByLearningId ?? null,
      validUntil: input.validUntil ?? null,
      createdAt: now,
    };

    await this.db.insert(schema.marketingLearnings).values(newRecord);

    return this.mapToDomain(newRecord);
  }

  async updateLearning(
    id: string,
    updates: Partial<MarketingLearningRecord>
  ): Promise<MarketingLearningRecord | null> {
    const existing = await this.getById(id);
    if (!existing) return null;

    const valuesToUpdate: Partial<schema.InsertMarketingLearningRow> = {};

    if (updates.learningCategory !== undefined) valuesToUpdate.learningCategory = updates.learningCategory;
    if (updates.scope !== undefined) valuesToUpdate.scope = updates.scope;
    if (updates.observationSummary !== undefined) valuesToUpdate.observationSummary = updates.observationSummary;
    if (updates.insightStatement !== undefined) valuesToUpdate.insightStatement = updates.insightStatement;
    if (updates.recommendationStatement !== undefined) valuesToUpdate.recommendationStatement = updates.recommendationStatement;
    if (updates.confidenceLevel !== undefined) valuesToUpdate.confidenceLevel = updates.confidenceLevel;
    if (updates.sampleSize !== undefined) valuesToUpdate.sampleSize = updates.sampleSize;
    if (updates.supportingEvaluationIds !== undefined) valuesToUpdate.supportingEvaluationIds = updates.supportingEvaluationIds;
    if (updates.learningStatus !== undefined) valuesToUpdate.learningStatus = updates.learningStatus;
    if (updates.evidenceGrade !== undefined) valuesToUpdate.evidenceGrade = updates.evidenceGrade;
    if (updates.supersededByLearningId !== undefined) valuesToUpdate.supersededByLearningId = updates.supersededByLearningId;
    if (updates.contradictedByLearningId !== undefined) valuesToUpdate.contradictedByLearningId = updates.contradictedByLearningId;
    if (updates.validUntil !== undefined) valuesToUpdate.validUntil = updates.validUntil;

    await this.db
      .update(schema.marketingLearnings)
      .set(valuesToUpdate)
      .where(eq(schema.marketingLearnings.id, id));

    return this.getById(id);
  }

  async getById(id: string): Promise<MarketingLearningRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.marketingLearnings)
      .where(eq(schema.marketingLearnings.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async listValidLearnings(category?: string): Promise<MarketingLearningRecord[]> {
    const all = await this.list();
    const nowMs = Date.now();

    return all.filter((l) => {
      if (category && l.learningCategory !== category) return false;
      if (l.validUntil && new Date(l.validUntil).getTime() < nowMs) return false;
      if (
        l.learningStatus === 'EXPIRED' ||
        l.learningStatus === 'SUPERSEDED' ||
        l.learningStatus === 'ARCHIVED'
      ) {
        return false;
      }
      return true;
    });
  }

  async list(filter?: LearningFilterOptions): Promise<MarketingLearningRecord[]> {
    const conditions = [];

    if (filter?.category) {
      conditions.push(eq(schema.marketingLearnings.learningCategory, filter.category));
    }
    if (filter?.status) {
      conditions.push(eq(schema.marketingLearnings.learningStatus, filter.status));
    }
    if (filter?.confidenceLevel) {
      conditions.push(eq(schema.marketingLearnings.confidenceLevel, filter.confidenceLevel));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.marketingLearnings)
      .where(whereClause)
      .orderBy(desc(schema.marketingLearnings.createdAt));

    if (filter?.limit) {
      query = query.limit(filter.limit) as any;
    }
    if (filter?.offset) {
      query = query.offset(filter.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db
      .delete(schema.marketingLearnings)
      .where(eq(schema.marketingLearnings.id, id));
    return (result.changes ?? 0) > 0;
  }

  private mapToDomain(
    row: schema.MarketingLearningRow | schema.InsertMarketingLearningRow
  ): MarketingLearningRecord {
    return {
      id: row.id,
      learningCategory: row.learningCategory as LearningCategory,
      scope: typeof row.scope === 'string' ? JSON.parse(row.scope) : row.scope,
      observationSummary: row.observationSummary,
      insightStatement: row.insightStatement,
      recommendationStatement: row.recommendationStatement,
      confidenceLevel: row.confidenceLevel as 'HIGH' | 'MEDIUM' | 'LOW',
      sampleSize: row.sampleSize,
      supportingEvaluationIds:
        typeof row.supportingEvaluationIds === 'string'
          ? JSON.parse(row.supportingEvaluationIds)
          : row.supportingEvaluationIds,
      learningStatus: (row.learningStatus as LearningStatus) || 'ACTIVE',
      evidenceGrade: (row.evidenceGrade as any) || undefined,
      supersededByLearningId: row.supersededByLearningId || undefined,
      contradictedByLearningId: row.contradictedByLearningId || undefined,
      validUntil: row.validUntil || undefined,
      createdAt: row.createdAt,
    };
  }
}
