import type { IInstaFlowClient } from './provider.interface.js';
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

export interface MockInstaFlowClientOptions {
  healthStatus?: InstaFlowHealthStatus | undefined;
  productInfo?: InstaFlowProductInfo | undefined;
  growthMetrics?: InstaFlowGrowthMetrics | undefined;
  attributionData?: InstaFlowAttributionData | undefined;
  publishResponse?: PublishInstagramPostResponse | undefined;
  simulatedDelayMs?: number | undefined;
  shouldFail?: boolean | undefined;
  failureError?: Error | undefined;
}

/**
 * Deterministic Mock InstaFlow Client for Local Testing & Unit Tests.
 * Strictly forbidden from being used as a silent fallback in production.
 */
export class MockInstaFlowClient implements IInstaFlowClient {
  public readonly name: string = 'mock-instaflow-client-v1';
  private readonly options: MockInstaFlowClientOptions;

  constructor(options: MockInstaFlowClientOptions = {}) {
    this.options = options;
  }

  public async checkHealth(abortSignal?: AbortSignal): Promise<InstaFlowHealthStatus> {
    this.checkAbortAndFail(abortSignal);
    await this.simulateDelay();

    return (
      this.options.healthStatus || {
        status: 'HEALTHY',
        apiVersion: 'v1.0.0-mock',
        timestamp: new Date().toISOString(),
      }
    );
  }

  public async getProductInfo(abortSignal?: AbortSignal): Promise<InstaFlowProductInfo> {
    this.checkAbortAndFail(abortSignal);
    await this.simulateDelay();

    return (
      this.options.productInfo || {
        productName: 'InstaFlow',
        version: '2.4.0',
        supportedChannels: ['INSTAGRAM'],
        supportedAutomationTypes: [
          'KEYWORD_DM_TRIGGER',
          'STORY_REPLY_AUTOMATION',
          'COMMENT_TO_DM_FUNNEL',
          'LEAD_MAGNET_DELIVERY',
        ],
        capabilities: [
          {
            featureId: 'feat_keyword_dm',
            featureName: 'Keyword Triggered Direct Messages',
            status: 'ACTIVE',
            verifiedDescription: 'Instantly sends structured resource links when users comment or DM specified keywords.',
          },
          {
            featureId: 'feat_meta_graph_api',
            featureName: 'Official Meta Graph API Integration',
            status: 'ACTIVE',
            verifiedDescription: '100% compliant with Meta Platform Policies; never uses unofficial scrapers.',
          },
          {
            featureId: 'feat_funnel_analytics',
            featureName: 'Conversational Funnel Analytics',
            status: 'ACTIVE',
            verifiedDescription: 'Tracks delivery rates, open rates, and link clicks inside Instagram DMs.',
          },
        ],
        retrievedAt: new Date().toISOString(),
      }
    );
  }

  public async getGrowthMetrics(
    query: MetricsQuery,
    abortSignal?: AbortSignal
  ): Promise<InstaFlowGrowthMetrics> {
    this.checkAbortAndFail(abortSignal);
    await this.simulateDelay();

    if (this.options.growthMetrics) {
      return this.options.growthMetrics;
    }

    const start = query.windowStart || new Date(Date.now() - 7 * 86400000).toISOString();
    const end = query.windowEnd || new Date().toISOString();

    return {
      metrics: [
        {
          metricName: 'signups',
          value: 142,
          unit: 'COUNT',
          windowStart: start,
          windowEnd: end,
          channel: query.channel || 'INSTAGRAM',
          campaignId: query.campaignId,
        },
        {
          metricName: 'active_connections',
          value: 89,
          unit: 'COUNT',
          windowStart: start,
          windowEnd: end,
          channel: query.channel || 'INSTAGRAM',
          campaignId: query.campaignId,
        },
        {
          metricName: 'activated_users',
          value: 76,
          unit: 'COUNT',
          windowStart: start,
          windowEnd: end,
          channel: query.channel || 'INSTAGRAM',
          campaignId: query.campaignId,
        },
        {
          metricName: 'paid_conversions',
          value: 19,
          unit: 'COUNT',
          windowStart: start,
          windowEnd: end,
          channel: query.channel || 'INSTAGRAM',
          campaignId: query.campaignId,
        },
        {
          metricName: 'mrr_inr',
          value: 95000,
          unit: 'CURRENCY_INR',
          windowStart: start,
          windowEnd: end,
          channel: query.channel || 'INSTAGRAM',
          campaignId: query.campaignId,
        },
      ],
      retrievedAt: new Date().toISOString(),
      source: 'INSTAFLOW_API_V1',
    };
  }

  public async getAttributionMetrics(
    query: AttributionQuery,
    abortSignal?: AbortSignal
  ): Promise<InstaFlowAttributionData> {
    this.checkAbortAndFail(abortSignal);
    await this.simulateDelay();

    if (this.options.attributionData) {
      return this.options.attributionData;
    }

    const actionId = query.actionIds?.[0] || 'act_mock_creator_reel_001';
    const campaignId = query.campaignIds?.[0] || 'camp_mock_creator_dm_001';
    const referralCode = query.referralCodes?.[0] || 'FLOW';

    return {
      attributions: [
        {
          actionId,
          campaignId,
          referralCode,
          conversionsCount: 8,
          attributedSignups: 34,
          attributedRevenueInr: 40000,
          lastEventAt: new Date().toISOString(),
        },
      ],
      retrievedAt: new Date().toISOString(),
      source: 'INSTAFLOW_API_V1',
    };
  }

  public async publishInstagramPost(
    command: PublishInstagramPostCommand,
    abortSignal?: AbortSignal
  ): Promise<PublishInstagramPostResponse> {
    this.checkAbortAndFail(abortSignal);
    await this.simulateDelay();

    if (this.options.publishResponse) {
      return this.options.publishResponse;
    }

    return {
      success: true,
      externalMediaId: `ig_media_mock_${Date.now()}`,
      publishedAt: new Date().toISOString(),
      channel: 'INSTAGRAM',
      safeMetadata: {
        containerId: `ig_container_${Date.now()}`,
        targetAccountRef: command.targetAccountRef || 'act_primary_instagram',
        idempotencyKey: command.idempotencyKey,
      },
    };
  }

  private checkAbortAndFail(abortSignal?: AbortSignal): void {
    if (abortSignal?.aborted) {
      const err = new Error('Operation was cancelled by caller.');
      err.name = 'AbortError';
      throw err;
    }

    if (this.options.shouldFail) {
      throw this.options.failureError || new Error('Mock InstaFlow service error.');
    }
  }

  private async simulateDelay(): Promise<void> {
    if (this.options.simulatedDelayMs && this.options.simulatedDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.options.simulatedDelayMs));
    }
  }
}
