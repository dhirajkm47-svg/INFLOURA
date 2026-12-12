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
import type Database from 'better-sqlite3';
import type { IMeasurementRepository, MeasurementFilterOptions } from '../interfaces/measurement.interface.js';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';
import type { WorkerFencingContext, WriterTestHooks } from '../interfaces/cycle.interface.js';
import { assertWorkerFencingValid } from './fencing-assertions.js';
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
  private readonly db: InflouraDatabase;
  private readonly sqlite: Database.Database;

  constructor(dbOrInstance: InflouraDatabase | DatabaseInstance) {
    if ('sqlite' in dbOrInstance && 'db' in dbOrInstance) {
      this.db = dbOrInstance.db;
      this.sqlite = dbOrInstance.sqlite;
    } else {
      this.db = dbOrInstance as InflouraDatabase;
      this.sqlite = (dbOrInstance as any).session?.client ?? (dbOrInstance as any).$client;
    }
  }

  async recordObservation(
    input: CreateMeasurementObservationInput & { id?: string; idempotencyKey?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<MeasurementObservation> {
    if (testHooks?.beforeTransactionEntry) {
      await testHooks.beforeTransactionEntry();
    }

    const idempotencyKey =
      input.idempotencyKey ||
      computeObservationIdempotencyKey({
        provider: input.provenance.provider,
        sourceReferenceId: input.provenance.sourceReferenceId,
        metricName: input.metricName,
        observationPeriodStart: input.provenance.observationPeriodStart,
        observationPeriodEnd: input.provenance.observationPeriodEnd,
      });

    const recordTx = this.sqlite.transaction(() => {
      const recordedAt = new Date().toISOString();

      if (workerFencing) {
        assertWorkerFencingValid(this.sqlite, workerFencing, recordedAt);
      }

      // Check if observation with idempotencyKey already exists inside transaction
      const existingRow = this.sqlite
        .prepare('SELECT * FROM measurement_observations WHERE idempotency_key = ?')
        .get(idempotencyKey) as schema.MeasurementObservationRow | undefined;

      if (existingRow) {
        return this.mapToDomain(existingRow);
      }

      const id = input.id || `obs_${crypto.randomUUID()}`;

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

      const stmt = this.sqlite.prepare(`
        INSERT INTO measurement_observations (
          id, idempotency_key, action_id, external_reference_id, channel,
          metric_name, metric_category, metric_value, unit, provenance,
          quality_status, quality_reason, raw_payload, recorded_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?
        )
      `);

      stmt.run(
        newRecord.id,
        newRecord.idempotencyKey,
        newRecord.actionId,
        newRecord.externalReferenceId,
        newRecord.channel,
        newRecord.metricName,
        newRecord.metricCategory,
        newRecord.metricValue,
        newRecord.unit,
        JSON.stringify(newRecord.provenance),
        newRecord.qualityStatus,
        newRecord.qualityReason,
        JSON.stringify(newRecord.rawPayload),
        recordedAt
      );

      return this.mapToDomain(newRecord);
    });

    return recordTx.immediate();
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
