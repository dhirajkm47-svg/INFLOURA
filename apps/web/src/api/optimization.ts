import { request } from './client.js';
import type {
  OptimizationProposal,
  OptimizationPolicyVersion,
  MarketingLearningRecord,
  MeasurementObservation,
  ProposalStatus,
} from '@infloura/schemas';

export interface ListProposalsParams {
  status?: ProposalStatus;
  limit?: number;
  offset?: number;
}

export interface ListLearningsParams {
  category?: string;
  channel?: string;
  activeOnly?: boolean;
  limit?: number;
  offset?: number;
}

export const optimizationApi = {
  async listProposals(params: ListProposalsParams = {}): Promise<OptimizationProposal[]> {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<OptimizationProposal[]>(`/optimization/proposals${qs ? `?${qs}` : ''}`);
  },

  async getProposal(id: string): Promise<OptimizationProposal> {
    return request<OptimizationProposal>(`/optimization/proposals/${id}`);
  },

  async approveProposal(id: string, feedback?: string): Promise<OptimizationProposal> {
    return request<OptimizationProposal>(`/optimization/proposals/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
    });
  },

  async rejectProposal(id: string, feedback: string): Promise<OptimizationProposal> {
    return request<OptimizationProposal>(`/optimization/proposals/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
    });
  },

  async listPolicies(params: { channel?: string; targetAudience?: string } = {}): Promise<OptimizationPolicyVersion[]> {
    const query = new URLSearchParams();
    if (params.channel) query.set('channel', params.channel);
    if (params.targetAudience) query.set('targetAudience', params.targetAudience);
    const qs = query.toString();
    return request<OptimizationPolicyVersion[]>(`/optimization/policies${qs ? `?${qs}` : ''}`);
  },

  async listLearnings(params: ListLearningsParams = {}): Promise<MarketingLearningRecord[]> {
    const query = new URLSearchParams();
    if (params.category) query.set('category', params.category);
    if (params.channel) query.set('channel', params.channel);
    if (params.activeOnly !== undefined) query.set('activeOnly', String(params.activeOnly));
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<MarketingLearningRecord[]>(`/analytics/learnings${qs ? `?${qs}` : ''}`);
  },

  async listObservations(params: { actionId?: string; channel?: string; metricName?: string } = {}): Promise<MeasurementObservation[]> {
    const query = new URLSearchParams();
    if (params.actionId) query.set('actionId', params.actionId);
    if (params.channel) query.set('channel', params.channel);
    if (params.metricName) query.set('metricName', params.metricName);
    const qs = query.toString();
    return request<MeasurementObservation[]>(`/analytics/observations${qs ? `?${qs}` : ''}`);
  },
};
