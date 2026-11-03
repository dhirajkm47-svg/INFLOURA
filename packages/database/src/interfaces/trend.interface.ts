import type { TrendRecord, CreateTrendRecordInput, TrendStatus } from '@infloura/schemas';

export interface TrendFilterOptions {
  status?: TrendStatus | undefined;
  minCompositeScore?: number | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ITrendRepository {
  create(input: CreateTrendRecordInput & { id?: string }): Promise<TrendRecord>;
  getById(id: string): Promise<TrendRecord | null>;
  getBySignalId(signalId: string): Promise<TrendRecord | null>;
  list(options?: TrendFilterOptions): Promise<TrendRecord[]>;
  updateStatus(id: string, status: TrendStatus): Promise<TrendRecord | null>;
  delete(id: string): Promise<boolean>;
}
