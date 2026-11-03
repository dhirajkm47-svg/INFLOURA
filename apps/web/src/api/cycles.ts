import { request } from './client.js';
import type {
  MarketingCycle,
  CycleStage,
  CycleState,
  CycleStageType,
  PolicyScope,
} from '@infloura/schemas';

export interface CreateCyclePayload {
  triggerType?: 'MANUAL_OPERATOR' | 'SCHEDULED_CRON' | 'EVENT_TRIGGER' | 'OPTIMIZATION_FEEDBACK' | 'EXPERIMENT_RUN';
  scope: PolicyScope;
  correlationId?: string;
  idempotencyKey?: string;
  maxStageAttempts?: number;
  metadata?: Record<string, unknown>;
}

export interface ListCyclesParams {
  state?: CycleState;
  currentStage?: CycleStageType;
  correlationId?: string;
  limit?: number;
  offset?: number;
}

export const cyclesApi = {
  async createCycle(payload: CreateCyclePayload): Promise<MarketingCycle> {
    return request<MarketingCycle>('/cycles', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listCycles(params: ListCyclesParams = {}): Promise<MarketingCycle[]> {
    const query = new URLSearchParams();
    if (params.state) query.set('state', params.state);
    if (params.currentStage) query.set('currentStage', params.currentStage);
    if (params.correlationId) query.set('correlationId', params.correlationId);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));

    const qs = query.toString();
    return request<MarketingCycle[]>(`/cycles${qs ? `?${qs}` : ''}`);
  },

  async getCycle(id: string): Promise<MarketingCycle> {
    return request<MarketingCycle>(`/cycles/${id}`);
  },

  async getCycleStages(id: string): Promise<CycleStage[]> {
    return request<CycleStage[]>(`/cycles/${id}/stages`);
  },

  async pauseCycle(id: string, reason: string): Promise<MarketingCycle> {
    return request<MarketingCycle>(`/cycles/${id}/pause`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  async resumeCycle(id: string, reason?: string): Promise<MarketingCycle> {
    return request<MarketingCycle>(`/cycles/${id}/resume`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  async cancelCycle(id: string, reason: string): Promise<MarketingCycle> {
    return request<MarketingCycle>(`/cycles/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  async retryStage(id: string, stageType: CycleStageType, reason?: string): Promise<MarketingCycle> {
    return request<MarketingCycle>(`/cycles/${id}/retry`, {
      method: 'POST',
      body: JSON.stringify({
        stageType,
        reason: reason || 'Operator retry via console',
      }),
    });
  },
};
