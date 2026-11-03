import { request, requestDirect } from './client.js';

export interface LivenessResponse {
  status: 'ok';
  service: string;
  version: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface ReadinessCheckItem {
  status: 'OK' | 'UNAVAILABLE' | 'DEGRADED' | 'NOT_CONFIGURED' | 'ERROR' | 'HEALTHY' | 'INITIALIZING' | 'SKIPPED' | string;
  latencyMs?: number;
  message?: string;
  provider?: string;
  driver?: string;
  walEnabled?: boolean;
  activeWorkersCount?: number;
  staleWorkersCount?: number;
}

export interface ReadinessResponse {
  status: 'READY' | 'NOT_READY' | 'DEGRADED';
  service: string;
  version: string;
  timestamp: string;
  checks: {
    database: ReadinessCheckItem;
    orchestrator: ReadinessCheckItem;
    workers?: ReadinessCheckItem;
    instaflow?: ReadinessCheckItem;
  };
}

export interface InstaFlowHealthResponse {
  status: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE';
  service: string;
  apiVersion: string;
  timestamp: string;
  latencyMs?: number;
}

export const healthApi = {
  async getLiveness(): Promise<LivenessResponse> {
    return requestDirect<LivenessResponse>('/health');
  },

  async getReadiness(): Promise<ReadinessResponse> {
    return requestDirect<ReadinessResponse>('/health/readiness');
  },

  async getInstaFlowHealth(): Promise<InstaFlowHealthResponse> {
    return request<InstaFlowHealthResponse>('/instaflow/health');
  },
};
