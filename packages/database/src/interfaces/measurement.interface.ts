import type {
  MeasurementObservation,
  CreateMeasurementObservationInput,
} from '@infloura/schemas';
import type { WorkerFencingContext, WriterTestHooks } from './cycle.interface.js';

export interface MeasurementFilterOptions {
  actionId?: string | undefined;
  channel?: string | undefined;
  metricName?: string | undefined;
  qualityStatus?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface IMeasurementRepository {
  recordObservation(
    input: CreateMeasurementObservationInput & { id?: string; idempotencyKey?: string },
    workerFencing?: WorkerFencingContext,
    testHooks?: WriterTestHooks
  ): Promise<MeasurementObservation>;
  getById(id: string): Promise<MeasurementObservation | null>;
  getByIdempotencyKey(key: string): Promise<MeasurementObservation | null>;
  listByActionId(actionId: string): Promise<MeasurementObservation[]>;
  list(filter?: MeasurementFilterOptions): Promise<MeasurementObservation[]>;
}
