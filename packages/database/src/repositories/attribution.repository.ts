import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type {
  AttributionRecord,
  AttributionType,
  AttributionEvidenceStrength,
} from '@infloura/schemas';
import type { IAttributionRepository } from '../interfaces/attribution.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteAttributionRepository implements IAttributionRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async recordAttribution(record: AttributionRecord): Promise<AttributionRecord> {
    const id = record.id || `attr_${crypto.randomUUID()}`;
    const conversionTimestamp = record.conversionTimestamp || new Date().toISOString();

    const row: schema.InsertAttributionRecordRow = {
      id,
      actionId: record.actionId ?? null,
      contentId: record.contentId ?? null,
      conversionEvent: record.conversionEvent,
      attributionType: record.attributionType,
      evidenceStrength: record.evidenceStrength,
      attributionModel: record.attributionModel,
      supportingObservationIds: record.supportingObservationIds ?? [],
      conversionTimestamp,
      metadata: record.metadata ?? {},
    };

    const existing = await this.getById(id);
    if (existing) {
      await this.db
        .update(schema.attributionRecords)
        .set(row)
        .where(eq(schema.attributionRecords.id, id));
    } else {
      await this.db.insert(schema.attributionRecords).values(row);
    }

    return this.mapToDomain(row);
  }

  async getById(id: string): Promise<AttributionRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.attributionRecords)
      .where(eq(schema.attributionRecords.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async listByActionId(actionId: string): Promise<AttributionRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.attributionRecords)
      .where(eq(schema.attributionRecords.actionId, actionId))
      .orderBy(desc(schema.attributionRecords.conversionTimestamp));

    return rows.map((r) => this.mapToDomain(r));
  }

  async list(): Promise<AttributionRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.attributionRecords)
      .orderBy(desc(schema.attributionRecords.conversionTimestamp));

    return rows.map((r) => this.mapToDomain(r));
  }

  private mapToDomain(
    row: schema.AttributionRecordRow | schema.InsertAttributionRecordRow
  ): AttributionRecord {
    return {
      id: row.id,
      actionId: row.actionId ?? undefined,
      contentId: row.contentId ?? undefined,
      conversionEvent: row.conversionEvent,
      attributionType: row.attributionType as AttributionType,
      evidenceStrength: row.evidenceStrength as AttributionEvidenceStrength,
      attributionModel: row.attributionModel as
        | 'DIRECT_UTM_MATCH'
        | 'KEYWORD_CTA_TRIGGER'
        | 'LAST_TOUCH_24H'
        | 'TEMPORAL_CORRELATION'
        | 'UNATTRIBUTED',
      supportingObservationIds:
        typeof row.supportingObservationIds === 'string'
          ? JSON.parse(row.supportingObservationIds)
          : (row.supportingObservationIds as string[]),
      conversionTimestamp: row.conversionTimestamp,
      metadata:
        typeof row.metadata === 'string'
          ? JSON.parse(row.metadata)
          : (row.metadata as Record<string, unknown>),
    };
  }
}
