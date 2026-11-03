import type {
  MarketingLearningRecord,
  CreateMarketingLearningInput,
  LearningCategory,
  LearningStatus,
} from '@infloura/schemas';

export interface LearningFilterOptions {
  category?: LearningCategory | undefined;
  status?: LearningStatus | undefined;
  confidenceLevel?: 'HIGH' | 'MEDIUM' | 'LOW' | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ILearningRepository {
  saveLearning(input: CreateMarketingLearningInput & { id?: string }): Promise<MarketingLearningRecord>;
  updateLearning(id: string, updates: Partial<MarketingLearningRecord>): Promise<MarketingLearningRecord | null>;
  getById(id: string): Promise<MarketingLearningRecord | null>;
  listValidLearnings(category?: string): Promise<MarketingLearningRecord[]>;
  list(filter?: LearningFilterOptions): Promise<MarketingLearningRecord[]>;
  delete?(id: string): Promise<boolean>;
}
