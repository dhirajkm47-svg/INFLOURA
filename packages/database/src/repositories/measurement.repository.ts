import crypto from 'node:crypto';
import { eq, asc, and } from 'drizzle-orm';
import type {
  MeasurementObservation,
  CreateMeasurementObservationInput,
  MetricCategory,
  MetricUnit,
  MetricQualityStatus,
  MeasurementProvenance,
} from '@infloura/schemas';
import type { IMeasurementRepository, MeasurementFilterOptions } from '../interfaces/measurement.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export function computeObservationIdempotencyKey(fields: {
  provider: string;
  sourceReferenceId: string;
  metricName: string;
  observationPeriodStart: string;
  observationPeriodEnd: string;
}): string {
  const canonical = [
    fields.provider.trim().toUpperCase(),
    fields.sourceReferenceId.trim(),
    fields.metricName.trim().toLowerCase(),
    new Date(fields.observationPeriodStart).toISOString(),
    new Date(fields.observationPeriodEnd).toISOString(),
  ].join('::');

  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export class SqliteMeasurementRepository implements IMeasurementRepository {
  constructor(private readonly db: InflouraDatabase) {}

  async recordObservation(
    input: CreateMeasurementObservationInput & { id?: string; idempotencyKey?: string }
  ): Promise<MeasurementObservation> {
    const idempotencyKey =
      input.idempotencyKey ||
      computeObservationIdempotencyKey({
        provider: input.provenance.provider,
        sourceReferenceId: input.provenance.sourceReferenceId,
        metricName: input.metricName,
        observationPeriodStart: input.provenance.observationPeriodStart,
        observationPeriodEnd: input.provenance.observationPeriodEnd,
      });

    // Check if observation with idempotencyKey already exists
    const existing = await this.getByIdempotencyKey(idempotencyKey);
    if (existing) {
      return existing;
    }

    const id = input.id || `obs_${crypto.randomUUID()}`;
    const recordedAt = new Date().toISOString();

    const newRecord: schema.InsertMeasurementObservationRow = {
      id,
      idempotencyKey,
      actionId: input.actionId ?? null,
      externalReferenceId: input.externalReferenceId ?? null,
      channel: input.channel,
      metricName: input.metricName,
      metricCategory: input.metricCategory,
      metricValue: input.metricValue ?? null,
      unit: input.unit,
      provenance: input.provenance,
      qualityStatus: input.qualityStatus || 'VALID',
      qualityReason: input.qualityReason ?? null,
      rawPayload: input.rawPayload || {},
      recordedAt,
    };

    try {
      await this.db.insert(schema.measurementObservations).values(newRecord);
    } catch (err: any) {
      // Gracefully handle race condition if unique constraint on idempotencyKey tripped
      if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE' || String(err).includes('UNIQUE constraint failed')) {
        const racer = await this.getByIdempotencyKey(idempotencyKey);
        if (racer) return racer;
      }
      throw err;
    }

    return this.mapToDomain(newRecord);
  }

  async getById(id: string): Promise<MeasurementObservation | null> {
    const [row] = await this.db
      .select()
      .from(schema.measurementObservations)
      .where(eq(schema.measurementObservations.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async getByIdempotencyKey(key: string): Promise<MeasurementObservation | null> {
    const [row] = await this.db
      .select()
      .from(schema.measurementObservations)
      .where(eq(schema.measurementObservations.idempotencyKey, key));

    return row ? this.mapToDomain(row) : null;
  }

  async listByActionId(actionId: string): Promise<MeasurementObservation[]> {
    const rows = await this.db
      .select()
      .from(schema.measurementObservations)
      .where(eq(schema.measurementObservations.actionId, actionId))
      .orderBy(asc(schema.measurementObservations.recordedAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  async list(filter?: MeasurementFilterOptions): Promise<MeasurementObservation[]> {
    const conditions = [];

    if (filter?.actionId) {
      conditions.push(eq(schema.measurementObservations.actionId, filter.actionId));
    }
    if (filter?.channel) {
      conditions.push(eq(schema.measurementObservations.channel, filter.channel));
    }
    if (filter?.metricName) {
      conditions.push(eq(schema.measurementObservations.metricName, filter.metricName));
    }
    if (filter?.qualityStatus) {
      conditions.push(eq(schema.measurementObservations.qualityStatus, filter.qualityStatus as any));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.measurementObservations)
      .where(whereClause)
      .orderBy(asc(schema.measurementObservations.recordedAt));

    if (filter?.limit) {
      query = query.limit(filter.limit) as any;
    }
    if (filter?.offset) {
      query = query.offset(filter.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  private mapToDomain(
    row: schema.MeasurementObservationRow | schema.InsertMeasurementObservationRow
  ): MeasurementObservation {
    return {
      id: row.id,
      idempotencyKey: row.idempotencyKey,
      actionId: row.actionId || undefined,
      externalReferenceId: row.externalReferenceId || undefined,
      channel: row.channel,
      metricName: row.metricName,
      metricCategory: row.metricCategory as MetricCategory,
      metricValue: row.metricValue ?? null,
      unit: row.unit as MetricUnit,
      provenance: typeof row.provenance === 'string' ? JSON.parse(row.provenance) : (row.provenance as MeasurementProvenance),
      qualityStatus: (row.qualityStatus as MetricQualityStatus) || 'VALID',
      qualityReason: row.qualityReason || undefined,
      rawPayload: typeof row.rawPayload === 'string' ? JSON.parse(row.rawPayload) : ((row.rawPayload as Record<string, unknown>) || {}),
      recordedAt: row.recordedAt,
    };
  }
}
