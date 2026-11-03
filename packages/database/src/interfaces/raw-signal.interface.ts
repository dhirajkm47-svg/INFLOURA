import type { RawSignal, CreateRawSignalInput, TrendSourceType } from '@infloura/schemas';

export interface RawSignalFilterOptions {
  sourceType?: TrendSourceType | undefined;
  since?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface IRawSignalRepository {
  create(input: CreateRawSignalInput & { id?: string }): Promise<RawSignal>;
  getById(id: string): Promise<RawSignal | null>;
  list(options?: RawSignalFilterOptions): Promise<RawSignal[]>;
  count(options?: Omit<RawSignalFilterOptions, 'limit' | 'offset'>): Promise<number>;
  delete(id: string): Promise<boolean>;
}
