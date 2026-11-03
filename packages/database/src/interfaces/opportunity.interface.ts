import type {
  MarketingOpportunity,
  CreateMarketingOpportunityInput,
  OpportunityStatus,
  ContentPillar,
} from '@infloura/schemas';

export interface OpportunityFilterOptions {
  status?: OpportunityStatus | undefined;
  contentPillar?: ContentPillar | undefined;
  minCompositeScore?: number | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface IOpportunityRepository {
  create(input: CreateMarketingOpportunityInput & { id?: string }): Promise<MarketingOpportunity>;
  getById(id: string): Promise<MarketingOpportunity | null>;
  list(options?: OpportunityFilterOptions): Promise<MarketingOpportunity[]>;
  updateStatus(id: string, status: OpportunityStatus): Promise<MarketingOpportunity | null>;
  delete(id: string): Promise<boolean>;
}
