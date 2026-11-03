import type { AttributionRecord } from '@infloura/schemas';

export interface IAttributionRepository {
  recordAttribution(record: AttributionRecord): Promise<AttributionRecord>;
  getById(id: string): Promise<AttributionRecord | null>;
  listByActionId(actionId: string): Promise<AttributionRecord[]>;
  list(): Promise<AttributionRecord[]>;
}
