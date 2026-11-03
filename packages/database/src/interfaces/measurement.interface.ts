import type {
  MeasurementObservation,
  CreateMeasurementObservationInput,
} from '@infloura/schemas';

export interface MeasurementFilterOptions {
  actionId?: string | undefined;
  channel?: string | undefined;
  metricName?: string | undefined;
  qualityStatus?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface IMeasurementRepository {
  recordObservation(input: CreateMeasurementObservationInput & { id?: string; idempotencyKey?: string }): Promise<MeasurementObservation>;
  getById(id: string): Promise<MeasurementObservation | null>;
  getByIdempotencyKey(key: string): Promise<MeasurementObservation | null>;
  listByActionId(actionId: string): Promise<MeasurementObservation[]>;
  list(filter?: MeasurementFilterOptions): Promise<MeasurementObservation[]>;
}
