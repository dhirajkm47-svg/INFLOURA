import type {
  PerformanceEvaluation,
  CreatePerformanceEvaluationInput,
} from '@infloura/schemas';

export interface IPerformanceEvaluationRepository {
  saveEvaluation(input: CreatePerformanceEvaluationInput & { id?: string }): Promise<PerformanceEvaluation>;
  getById(id: string): Promise<PerformanceEvaluation | null>;
  listByActionId(actionId: string): Promise<PerformanceEvaluation[]>;
  listByStrategyId(strategyId: string): Promise<PerformanceEvaluation[]>;
  list(): Promise<PerformanceEvaluation[]>;
}
