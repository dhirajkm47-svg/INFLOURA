import type { BaselineBenchmark } from '@infloura/schemas';

export interface IBaselineRepository {
  saveBaseline(baseline: BaselineBenchmark): Promise<BaselineBenchmark>;
  getByCohort(channel: string, cohortKey: string): Promise<BaselineBenchmark | null>;
  list(): Promise<BaselineBenchmark[]>;
}
