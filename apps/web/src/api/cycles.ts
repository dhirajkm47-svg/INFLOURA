import { request } from './client.js';
import type {
  ApprovalAuditEntry,
  ApprovalRequest,
  CampaignBrief,
  ContentDraft,
  ContentFormat,
  ContentPlatform,
  CycleEvent,
  CycleStage,
  CycleStageType,
  CycleState,
  DryRunExportArtifact,
  MarketingCycle,
  PolicyScope,
} from '@infloura/schemas';

export const SUPPORTED_CAMPAIGN_PLATFORM_FORMATS: readonly {
  readonly platform: CampaignBrief['platforms'][number];
  readonly format: CampaignBrief['desiredFormats'][number];
  readonly label: string;
}[] = [
  { platform: 'INSTAGRAM', format: 'SHORT_VIDEO_SCRIPT', label: 'INSTAGRAM × SHORT_VIDEO_SCRIPT (Reel)' },
  { platform: 'INSTAGRAM', format: 'CAROUSEL_OUTLINE', label: 'INSTAGRAM × CAROUSEL_OUTLINE' },
  { platform: 'LINKEDIN', format: 'POST', label: 'LINKEDIN × POST' },
  { platform: 'LINKEDIN', format: 'CAROUSEL_OUTLINE', label: 'LINKEDIN × CAROUSEL_OUTLINE' },
  { platform: 'YOUTUBE_SHORTS', format: 'SHORT_VIDEO_SCRIPT', label: 'YOUTUBE_SHORTS × SHORT_VIDEO_SCRIPT' },
  { platform: 'BLOG', format: 'ARTICLE', label: 'BLOG × ARTICLE' },
  { platform: 'NEWSLETTER', format: 'ARTICLE', label: 'NEWSLETTER × ARTICLE' },
];

export function resolveValidCampaignPairs(
  platforms: readonly ContentPlatform[],
  formats: readonly ContentFormat[]
): Array<{ platform: ContentPlatform; format: ContentFormat }> {
  const valid: Array<{ platform: ContentPlatform; format: ContentFormat }> = [];
  for (const p of platforms) {
    for (const f of formats) {
      if (SUPPORTED_CAMPAIGN_PLATFORM_FORMATS.some((pair) => pair.platform === p && pair.format === f)) {
        valid.push({ platform: p, format: f });
      }
    }
  }
  return valid;
}

export interface CreateCyclePayload {
  triggerType?:
    | 'MANUAL_OPERATOR'
    | 'SCHEDULED_CADENCE'
    | 'EVENT_DRIVEN_WEBHOOK'
    | 'RETRY_RECOVERY'
    | 'OPTIMIZATION_RETEST'
    | 'SCHEDULED_CRON'
    | 'EVENT_TRIGGER'
    | 'OPTIMIZATION_FEEDBACK'
    | 'EXPERIMENT_RUN'
    | undefined;
  scope: PolicyScope;
  correlationId?: string | undefined;
  idempotencyKey?: string | undefined;
  maxStageAttempts?: number | undefined;
  executionMode?: 'AUTO_RUN_UNTIL_PAUSE' | 'STEP_BY_STEP' | 'DRY_RUN_EXPORT' | undefined;
  campaignExecutionMode?: 'DRY_RUN_EXPORT' | undefined;
  brief?: CampaignBrief | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface ListCyclesParams {
  state?: CycleState | undefined;
  currentStage?: CycleStageType | undefined;
  correlationId?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface CycleStatusBundle {
  cycle: MarketingCycle;
  campaignBrief: CampaignBrief | null;
  executionMode: 'DRY_RUN_EXPORT' | 'LIVE_OUTBOX' | null;
  isLocked: boolean;
  canResume: boolean;
  canPause: boolean;
  canCancel: boolean;
  waitingReason?: string | undefined;
  stages: CycleStage[];
  events: CycleEvent[];
  intelligence: Record<string, unknown> | null;
  strategy: Record<string, unknown> | null;
  drafts: ContentDraft[];
  approvals: ApprovalRequest[];
  approvalAuditHistory: ApprovalAuditEntry[];
  dryRunResult: DryRunExportArtifact | null;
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

  async getCycleStatus(id: string): Promise<CycleStatusBundle> {
    return request<CycleStatusBundle>(`/cycles/${id}/status`);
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
