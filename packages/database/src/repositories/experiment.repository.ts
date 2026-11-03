import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type {
  MarketingExperiment,
  CreateMarketingExperimentInput,
  ExperimentStatus,
  ExperimentVariant,
} from '@infloura/schemas';
import type { IExperimentRepository } from '../interfaces/experiment.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteExperimentRepository implements IExperimentRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async createExperiment(
    input: CreateMarketingExperimentInput & { id?: string }
  ): Promise<MarketingExperiment> {
    const id = input.id || `exp_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertMarketingExperimentRow = {
      id,
      name: input.name,
      hypothesis: input.hypothesis,
      primaryMetric: input.primaryMetric,
      secondaryMetrics: input.secondaryMetrics ?? [],
      funnelStage: input.funnelStage,
      channel: input.channel,
      minimumSampleSize: input.minimumSampleSize ?? 30,
      variants: input.variants,
      status: 'DRAFT',
      winnerVariantId: null,
      outcomeConfidence: 'INSUFFICIENT_DATA',
      summary: {},
      startDate: null,
      endDate: null,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.insert(schema.marketingExperiments).values(newRecord);

    return this.mapToDomain(newRecord);
  }

  async getById(id: string): Promise<MarketingExperiment | null> {
    const [row] = await this.db
      .select()
      .from(schema.marketingExperiments)
      .where(eq(schema.marketingExperiments.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async updateStatus(
    id: string,
    status: ExperimentStatus,
    outcome?: { winnerVariantId?: string | null; outcomeConfidence?: string; summary?: Record<string, unknown> }
  ): Promise<MarketingExperiment | null> {
    const existing = await this.getById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const valuesToUpdate: Partial<schema.InsertMarketingExperimentRow> = {
      status,
      updatedAt: now,
    };

    if (outcome?.winnerVariantId !== undefined) {
      valuesToUpdate.winnerVariantId = outcome.winnerVariantId ?? null;
    }
    if (outcome?.outcomeConfidence !== undefined) {
      valuesToUpdate.outcomeConfidence = outcome.outcomeConfidence as any;
    }
    if (outcome?.summary !== undefined) {
      valuesToUpdate.summary = outcome.summary;
    }

    await this.db
      .update(schema.marketingExperiments)
      .set(valuesToUpdate)
      .where(eq(schema.marketingExperiments.id, id));

    return this.getById(id);
  }

  async list(): Promise<MarketingExperiment[]> {
    const rows = await this.db
      .select()
      .from(schema.marketingExperiments)
      .orderBy(desc(schema.marketingExperiments.createdAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  private mapToDomain(
    row: schema.MarketingExperimentRow | schema.InsertMarketingExperimentRow
  ): MarketingExperiment {
    return {
      id: row.id,
      name: row.name,
      hypothesis: row.hypothesis,
      primaryMetric: row.primaryMetric,
      secondaryMetrics:
        typeof row.secondaryMetrics === 'string'
          ? JSON.parse(row.secondaryMetrics)
          : (row.secondaryMetrics as string[]),
      funnelStage: row.funnelStage,
      channel: row.channel,
      minimumSampleSize: row.minimumSampleSize ?? 30,
      variants:
        typeof row.variants === 'string'
          ? JSON.parse(row.variants)
          : (row.variants as ExperimentVariant[]),
      status: row.status as ExperimentStatus,
      winnerVariantId: row.winnerVariantId ?? null,
      outcomeConfidence: row.outcomeConfidence as 'HIGH_CONFIDENCE' | 'MODERATE_CONFIDENCE' | 'DIRECTIONAL_ONLY' | 'INSUFFICIENT_DATA',
      summary:
        typeof row.summary === 'string'
          ? JSON.parse(row.summary)
          : ((row.summary as Record<string, unknown>) || {}),
      startDate: row.startDate || undefined,
      endDate: row.endDate || undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
