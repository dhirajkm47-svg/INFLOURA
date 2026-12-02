import crypto from 'node:crypto';
import { eq, desc } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import type {
  PerformanceEvaluation,
  CreatePerformanceEvaluationInput,
  PerformanceGrade,
} from '@infloura/schemas';
import type { IPerformanceEvaluationRepository } from '../interfaces/evaluation.interface.js';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';
import type { WorkerFencingContext, WriterTestHooks } from '../interfaces/cycle.interface.js';
import { assertWorkerFencingValid } from './fencing-assertions.js';
import * as schema from '../schema/index.js';

export class SqlitePerformanceEvaluationRepository implements IPerformanceEvaluationRepository {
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

  async saveEvaluation(
    input: CreatePerformanceEvaluationInput & { id?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<PerformanceEvaluation> {
    if (testHooks?.beforeTransactionEntry) {
      await testHooks.beforeTransactionEntry();
    }

    const id = input.id || `eval_${crypto.randomUUID()}`;

    const saveTx = this.sqlite.transaction(() => {
      const evaluatedAt = new Date().toISOString();

      if (workerFencing) {
        assertWorkerFencingValid(this.sqlite, workerFencing, evaluatedAt);
      }

      const newRecord: schema.InsertPerformanceEvaluationRow = {
        id,
        actionId: input.actionId,
        contentId: input.contentId ?? null,
        contentVersion: input.contentVersion ?? null,
        strategyId: input.strategyId ?? null,
        opportunityId: input.opportunityId ?? null,
        funnelStage: input.funnelStage,
        primaryMetric: input.primaryMetric,
        primaryMetricValue: input.primaryMetricValue ?? null,
        baselineValue: input.baselineValue ?? null,
        relativeLift: input.relativeLift ?? null,
        performanceGrade: input.performanceGrade,
        evidenceStrength: input.evidenceStrength,
        supportingObservationIds: input.supportingObservationIds,
        evaluatedAt,
      };

      const stmt = this.sqlite.prepare(`
        INSERT INTO performance_evaluations (
          id, action_id, content_id, content_version, strategy_id,
          opportunity_id, funnel_stage, primary_metric, primary_metric_value,
          baseline_value, relative_lift, performance_grade, evidence_strength,
          supporting_observation_ids, evaluated_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?
        )
      `);

      stmt.run(
        newRecord.id,
        newRecord.actionId,
        newRecord.contentId,
        newRecord.contentVersion,
        newRecord.strategyId,
        newRecord.opportunityId,
        newRecord.funnelStage,
        newRecord.primaryMetric,
        newRecord.primaryMetricValue,
        newRecord.baselineValue,
        newRecord.relativeLift,
        newRecord.performanceGrade,
        newRecord.evidenceStrength,
        typeof newRecord.supportingObservationIds === 'string'
          ? newRecord.supportingObservationIds
          : JSON.stringify(newRecord.supportingObservationIds || []),
        evaluatedAt
      );

      return this.mapToDomain(newRecord);
    });

    return saveTx.immediate();
  }

  async getById(id: string): Promise<PerformanceEvaluation | null> {
    const [row] = await this.db
      .select()
      .from(schema.performanceEvaluations)
      .where(eq(schema.performanceEvaluations.id, id));

    return row ? this.mapToDomain(row) : null;
  }

  async listByActionId(actionId: string): Promise<PerformanceEvaluation[]> {
    const rows = await this.db
      .select()
      .from(schema.performanceEvaluations)
      .where(eq(schema.performanceEvaluations.actionId, actionId))
      .orderBy(desc(schema.performanceEvaluations.evaluatedAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  async listByStrategyId(strategyId: string): Promise<PerformanceEvaluation[]> {
    const rows = await this.db
      .select()
      .from(schema.performanceEvaluations)
      .where(eq(schema.performanceEvaluations.strategyId, strategyId))
      .orderBy(desc(schema.performanceEvaluations.evaluatedAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  async list(): Promise<PerformanceEvaluation[]> {
    const rows = await this.db
      .select()
      .from(schema.performanceEvaluations)
      .orderBy(desc(schema.performanceEvaluations.evaluatedAt));

    return rows.map((r) => this.mapToDomain(r));
  }

  private mapToDomain(
    row: schema.PerformanceEvaluationRow | schema.InsertPerformanceEvaluationRow
  ): PerformanceEvaluation {
    return {
      id: row.id,
      actionId: row.actionId,
      contentId: row.contentId || undefined,
      contentVersion: row.contentVersion ?? undefined,
      strategyId: row.strategyId || undefined,
      opportunityId: row.opportunityId || undefined,
      funnelStage: row.funnelStage,
      primaryMetric: row.primaryMetric,
      primaryMetricValue: row.primaryMetricValue ?? null,
      baselineValue: row.baselineValue ?? null,
      relativeLift: row.relativeLift ?? null,
      performanceGrade: row.performanceGrade as PerformanceGrade,
      evidenceStrength: row.evidenceStrength as 'STRONG' | 'MODERATE' | 'WEAK' | 'INSUFFICIENT',
      supportingObservationIds:
        typeof row.supportingObservationIds === 'string'
          ? JSON.parse(row.supportingObservationIds)
          : (row.supportingObservationIds as string[]),
      evaluatedAt: row.evaluatedAt,
    };
  }
}
