import type {
  PerformanceEvaluation,
  CreatePerformanceEvaluationInput,
} from '@infloura/schemas';
import type { WorkerFencingContext, WriterTestHooks } from './cycle.interface.js';

export interface IPerformanceEvaluationRepository {
  saveEvaluation(
    input: CreatePerformanceEvaluationInput & { id?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<PerformanceEvaluation>;
  getById(id: string): Promise<PerformanceEvaluation | null>;
  listByActionId(actionId: string): Promise<PerformanceEvaluation[]>;
  listByStrategyId(strategyId: string): Promise<PerformanceEvaluation[]>;
  list(): Promise<PerformanceEvaluation[]>;
}
