import crypto from 'node:crypto';
import { eq, desc, and, gte } from 'drizzle-orm';
import type {
  MarketingOpportunity,
  CreateMarketingOpportunityInput,
  OpportunityStatus,
  ContentPillar,
} from '@infloura/schemas';
import type {
  IOpportunityRepository,
  OpportunityFilterOptions,
} from '../interfaces/opportunity.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteOpportunityRepository implements IOpportunityRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async create(input: CreateMarketingOpportunityInput & { id?: string }): Promise<MarketingOpportunity> {
    const id = input.id || `opp_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertMarketingOpportunityRow = {
      id,
      trendId: input.trendId || null,
      status: input.status,
      title: input.title,
      angle: input.angle,
      targetAudience: input.targetAudience,
      contentPillar: input.contentPillar,
      relevance: input.scoring.relevance,
      instaFlowAlignment: input.scoring.instaFlowAlignment,
      viralityPotential: input.scoring.viralityPotential,
      executionFeasibility: input.scoring.executionFeasibility,
      compositeScore: input.scoring.compositeScore,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.insert(schema.marketingOpportunities).values(newRecord);

    return this.mapToDomain(newRecord);
  }

  async getById(id: string): Promise<MarketingOpportunity | null> {
    const [row] = await this.db
      .select()
      .from(schema.marketingOpportunities)
      .where(eq(schema.marketingOpportunities.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async list(options?: OpportunityFilterOptions): Promise<MarketingOpportunity[]> {
    const conditions = [];

    if (options?.status) {
      conditions.push(eq(schema.marketingOpportunities.status, options.status));
    }
    if (options?.contentPillar) {
      conditions.push(eq(schema.marketingOpportunities.contentPillar, options.contentPillar));
    }
    if (options?.minCompositeScore !== undefined) {
      conditions.push(gte(schema.marketingOpportunities.compositeScore, options.minCompositeScore));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.marketingOpportunities)
      .where(whereClause)
      .orderBy(
        desc(schema.marketingOpportunities.compositeScore),
        desc(schema.marketingOpportunities.createdAt)
      );

    if (options?.limit) {
      query = query.limit(options.limit) as any;
    }
    if (options?.offset) {
      query = query.offset(options.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  async updateStatus(id: string, status: OpportunityStatus): Promise<MarketingOpportunity | null> {
    const now = new Date().toISOString();

    const result = await this.db
      .update(schema.marketingOpportunities)
      .set({ status, updatedAt: now })
      .where(eq(schema.marketingOpportunities.id, id));

    if ((result.changes ?? 0) === 0) {
      return null;
    }

    return this.getById(id);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db
      .delete(schema.marketingOpportunities)
      .where(eq(schema.marketingOpportunities.id, id));
    return (result.changes ?? 0) > 0;
  }

  private mapToDomain(
    row: schema.MarketingOpportunityRow | schema.InsertMarketingOpportunityRow
  ): MarketingOpportunity {
    return {
      id: row.id,
      trendId: row.trendId || null,
      status: row.status as OpportunityStatus,
      title: row.title,
      angle: row.angle,
      targetAudience: row.targetAudience,
      contentPillar: row.contentPillar as ContentPillar,
      scoring: {
        relevance: row.relevance,
        instaFlowAlignment: row.instaFlowAlignment,
        viralityPotential: row.viralityPotential,
        executionFeasibility: row.executionFeasibility,
        compositeScore: row.compositeScore,
      },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
