import type {
  AttributionQuery,
  InstaFlowAttributionData,
  InstaFlowGrowthMetrics,
  InstaFlowHealthStatus,
  InstaFlowProductInfo,
  MetricsQuery,
  PublishInstagramPostCommand,
  PublishInstagramPostResponse,
} from './types.js';

/**
 * Controlled Client Abstraction for InstaFlow Communication
 */
export interface IInstaFlowClient {
  readonly name: string;

  /**
   * Health & Liveness Probe
   */
  checkHealth(abortSignal?: AbortSignal): Promise<InstaFlowHealthStatus>;

  /**
   * Verified Product Capabilities
   */
  getProductInfo(abortSignal?: AbortSignal): Promise<InstaFlowProductInfo>;

  /**
   * Aggregated Growth Metrics
   */
  getGrowthMetrics(query: MetricsQuery, abortSignal?: AbortSignal): Promise<InstaFlowGrowthMetrics>;

  /**
   * Marketing Campaign Attribution
   */
  getAttributionMetrics(query: AttributionQuery, abortSignal?: AbortSignal): Promise<InstaFlowAttributionData>;

  /**
   * Controlled Single-Image Instagram Post Publishing
   */
  publishInstagramPost(
    command: PublishInstagramPostCommand,
    abortSignal?: AbortSignal
  ): Promise<PublishInstagramPostResponse>;
}
