import type {
  MarketingExperiment,
  CreateMarketingExperimentInput,
  ExperimentStatus,
} from '@infloura/schemas';

export interface IExperimentRepository {
  createExperiment(input: CreateMarketingExperimentInput & { id?: string }): Promise<MarketingExperiment>;
  getById(id: string): Promise<MarketingExperiment | null>;
  updateStatus(
    id: string,
    status: ExperimentStatus,
    outcome?: { winnerVariantId?: string | null; outcomeConfidence?: string; summary?: Record<string, unknown> }
  ): Promise<MarketingExperiment | null>;
  list(): Promise<MarketingExperiment[]>;
}
