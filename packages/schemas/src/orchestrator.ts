import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';
import { ContentFormatSchema, ContentPlatformSchema } from './content.js';
import { PolicyScopeSchema } from './optimization.js';

/**
 * Business-Agnostic Campaign Brief Schema (Working Prototype P1)
 * Captures user-supplied campaign objective, product context, platforms, formats, voice, and constraints.
 */
export const CampaignBriefSchema = z
  .object({
    businessName: z.string().trim().min(1, 'Business name is required').max(160),
    productSummary: z.string().trim().min(1, 'Product summary is required').max(1000),
    targetAudience: z.string().trim().min(1, 'Target audience is required').max(500),
    marketingObjective: z.string().trim().min(1, 'Marketing objective is required').max(500),
    platforms: z.array(ContentPlatformSchema).min(1, 'At least one platform is required').max(6),
    desiredFormats: z.array(ContentFormatSchema).min(1, 'At least one desired format is required').max(5),
    brandVoice: z.string().trim().min(1, 'Brand voice is required').max(500),
    keyConstraints: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  })
  .strict();
export type CampaignBrief = z.infer<typeof CampaignBriefSchema>;

/**
 * Truthful Research Provenance Modes
 */
export const ResearchProvenanceModeSchema = z.enum([
  'LIVE_RESEARCH',
  'MOCK_RESEARCH',
  'BRIEF_ONLY_ASSUMPTION',
]);
export type ResearchProvenanceMode = z.infer<typeof ResearchProvenanceModeSchema>;

export const VerifiedResearchFindingItemSchema = z.object({
  title: z.string(),
  sourceUrl: z.string().url(),
  domain: z.string(),
  snippet: z.string(),
  publishedAt: z.string().nullable().optional(),
  retrievedAt: z.string(),
  isVerifiedExternal: z.literal(true),
  corroborated: z.boolean(),
});
export type VerifiedResearchFindingItem = z.infer<typeof VerifiedResearchFindingItemSchema>;

export const MockResearchFixtureItemSchema = z.object({
  title: z.string(),
  sourceUrl: z.string().url(),
  domain: z.string(),
  snippet: z.string(),
  publishedAt: z.string().nullable().optional(),
  retrievedAt: z.string(),
  isVerifiedExternal: z.literal(false),
  provenance: z.literal('MOCK_RESEARCH'),
  corroborated: z.boolean(),
});
export type MockResearchFixtureItem = z.infer<typeof MockResearchFixtureItemSchema>;

export const GeneratedAssumptionItemSchema = z.object({
  id: z.string(),
  category: z.enum([
    'AUDIENCE',
    'OBJECTIVE',
    'PRODUCT_POSITIONING',
    'CHANNEL_FORMAT',
    'EVIDENCE_GAP',
  ]),
  statement: z.string().min(1),
  basis: z.literal('CAMPAIGN_BRIEF'),
  isVerifiedExternal: z.literal(false),
});
export type GeneratedAssumptionItem = z.infer<typeof GeneratedAssumptionItemSchema>;

export const IntelligenceCorroborationSummarySchema = z.object({
  passed: z.boolean(),
  independentDomainCount: z.number().int().nonnegative(),
  creditedCitationCount: z.number().int().nonnegative(),
  creditedDomains: z.array(z.string()),
});

/**
 * Separated Marketing Intelligence Report (Findings vs. Mock Fixtures vs. Generated Assumptions)
 */
export const IntelligenceReportSchema = z.object({
  provenance: ResearchProvenanceModeSchema,
  providerName: z.string(),
  researchQuery: z.string(),
  corroboration: IntelligenceCorroborationSummarySchema,
  researchFindings: z.array(VerifiedResearchFindingItemSchema),
  mockFixtures: z.array(MockResearchFixtureItemSchema),
  generatedAssumptions: z.array(GeneratedAssumptionItemSchema),
  warnings: z.array(z.string()).default([]),
});
export type IntelligenceReport = z.infer<typeof IntelligenceReportSchema>;

/**
 * Cycle Trigger Types
 */
export const CycleTriggerTypeSchema = z.enum([
  'SCHEDULED_CRON',
  'MANUAL_OPERATOR',
  'EVENT_TRIGGER',
  'OPTIMIZATION_FEEDBACK',
  'EXPERIMENT_RUN',
]);
export type CycleTriggerType = z.infer<typeof CycleTriggerTypeSchema>;

/**
 * Cycle Lifecycle States
 */
export const CycleStateSchema = z.enum([
  'CREATED',
  'RUNNING',
  'WAITING_FOR_APPROVAL',
  'WAITING_FOR_DEPENDENCY',
  'PAUSED',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'FAILED',
  'CANCELLED',
]);
export type CycleState = z.infer<typeof CycleStateSchema>;

/**
 * Stage Execution Statuses
 */
export const StageStatusSchema = z.enum([
  'PENDING',
  'RUNNING',
  'WAITING',
  'COMPLETED',
  'SKIPPED',
  'FAILED',
  'CANCELLED',
]);
export type StageStatus = z.infer<typeof StageStatusSchema>;

/**
 * Ordered Stage Sequence Types
 */
export const CycleStageTypeSchema = z.enum([
  'RESEARCH',
  'TREND_ANALYSIS',
  'OPPORTUNITY_ANALYSIS',
  'CONTENT_STRATEGY',
  'CONTENT_GENERATION',
  'VALIDATION',
  'HUMAN_APPROVAL',
  'EXECUTION',
  'MEASUREMENT',
  'LEARNING',
  'OPTIMIZATION',
]);
export type CycleStageType = z.infer<typeof CycleStageTypeSchema>;

/**
 * Ordered sequence array constant for stage progression
 */
export const ORDERED_CYCLE_STAGES: readonly CycleStageType[] = [
  'RESEARCH',
  'TREND_ANALYSIS',
  'OPPORTUNITY_ANALYSIS',
  'CONTENT_STRATEGY',
  'CONTENT_GENERATION',
  'VALIDATION',
  'HUMAN_APPROVAL',
  'EXECUTION',
  'MEASUREMENT',
  'LEARNING',
  'OPTIMIZATION',
] as const;

/**
 * Cycle Stage Checkpoint Schema
 */
export const CycleStageSchema = z.object({
  id: IdSchema,
  cycleId: IdSchema,
  stageType: CycleStageTypeSchema,
  sequenceOrder: z.number().int().nonnegative(),
  status: StageStatusSchema,
  idempotencyKey: z.string().min(1),
  inputReferences: z.record(z.unknown()).default({}),
  outputReferences: z.record(z.unknown()).default({}),
  attemptCount: z.number().int().nonnegative().default(0),
  maxAttempts: z.number().int().positive().default(3),
  startedAt: IsoDateTimeSchema.nullable().default(null),
  completedAt: IsoDateTimeSchema.nullable().default(null),
  lastHeartbeatAt: IsoDateTimeSchema.nullable().default(null),
  errorName: z.string().nullable().default(null),
  errorMessage: z.string().nullable().default(null),
  isRetryable: z.boolean().default(true),
});
export type CycleStage = z.infer<typeof CycleStageSchema>;

/**
 * Marketing Cycle Schema
 */
export const MarketingCycleSchema = z.object({
  id: IdSchema,
  triggerType: CycleTriggerTypeSchema,
  correlationId: z.string().min(1),
  scope: PolicyScopeSchema,
  state: CycleStateSchema,
  currentStage: CycleStageTypeSchema,
  activePolicyVersionId: z.string().nullable().default(null),
  idempotencyKey: z.string().min(1),

  // Artifact & Lineage References
  researchSignalIds: z.array(z.string()).default([]),
  trendSignalIds: z.array(z.string()).default([]),
  opportunityIds: z.array(z.string()).default([]),
  strategyPlanId: z.string().nullable().default(null),
  generatedContentDraftIds: z.array(z.string()).default([]),
  approvalRequestIds: z.array(z.string()).default([]),
  outboxMessageIds: z.array(z.string()).default([]),
  observationIds: z.array(z.string()).default([]),
  evaluationIds: z.array(z.string()).default([]),
  learningIds: z.array(z.string()).default([]),
  proposalIds: z.array(z.string()).default([]),

  // Operational Timestamps & State
  createdAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable().default(null),
  completedAt: IsoDateTimeSchema.nullable().default(null),
  pausedAt: IsoDateTimeSchema.nullable().default(null),
  failureReason: z.string().nullable().default(null),
  retryCount: z.number().int().nonnegative().default(0),
  streamEpoch: z.number().int().positive().optional(),
  metadata: z.record(z.unknown()).default({}),
});
export type MarketingCycle = z.infer<typeof MarketingCycleSchema>;

/**
 * Cycle Audit Event Types
 */
export const CycleEventTypeSchema = z.enum([
  'CYCLE_CREATED',
  'CYCLE_STARTED',
  'CYCLE_PAUSED',
  'CYCLE_RESUMED',
  'CYCLE_CANCELLED',
  'CYCLE_COMPLETED',
  'CYCLE_PARTIALLY_COMPLETED',
  'CYCLE_FAILED',
  'STAGE_STARTED',
  'STAGE_COMPLETED',
  'STAGE_FAILED',
  'STAGE_RETRY_SCHEDULED',
  'WAITING_FOR_APPROVAL',
  'APPROVAL_DECISION_RECEIVED',
  'CYCLE_APPROVAL_GRANTED',
  'WORKER_CLAIMED',
  'WAITING_FOR_DEPENDENCY',
  'DEPENDENCY_RESTORED',
  'MEASUREMENT_SCHEDULED',
]);
export type CycleEventType = z.infer<typeof CycleEventTypeSchema>;

/**
 * Cycle Audit Event Schema
 */
export const CycleEventSchema = z.object({
  id: IdSchema,
  cycleId: IdSchema,
  stageType: CycleStageTypeSchema.nullable().default(null),
  eventType: CycleEventTypeSchema,
  correlationId: z.string().min(1),
  actorType: z.enum(['SYSTEM', 'AGENT', 'HUMAN_OPERATOR']),
  actorId: z.string().min(1),
  payload: z.record(z.unknown()).default({}),
  timestamp: IsoDateTimeSchema,
});
export type CycleEvent = z.infer<typeof CycleEventSchema>;

/**
 * Concurrency Lock Record
 */
export const CycleLockSchema = z.object({
  lockKey: z.string().min(1),
  cycleId: IdSchema,
  ownerInstanceId: z.string().optional(),
  ownerProcessEpoch: z.number().int().optional(),
  lockEpoch: z.number().int().optional(),
  isHeld: z.boolean().optional(),
  acquiredAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
});
export type CycleLock = z.infer<typeof CycleLockSchema>;

export const CampaignExecutionModeSchema = z.enum([
  'DRY_RUN_EXPORT',
  'LIVE_OUTBOX',
]);
export type CampaignExecutionMode = z.infer<typeof CampaignExecutionModeSchema>;

export const DryRunExportedDraftItemSchema = z
  .object({
    approvalId: IdSchema,
    draftId: IdSchema,
    payloadHash: z.string().min(1),
    platform: ContentPlatformSchema.optional(),
    format: ContentFormatSchema.optional(),
    title: z.string().nullable().optional(),
  })
  .strict();
export type DryRunExportedDraftItem = z.infer<typeof DryRunExportedDraftItemSchema>;

export const DryRunExportArtifactSchema = z
  .object({
    mode: z.literal('DRY_RUN_EXPORT'),
    cycleId: IdSchema,
    completedAt: IsoDateTimeSchema,
    externalPublishingDisabled: z.literal(true),
    outboxDispatched: z.literal(false),
    publishedCount: z.literal(0),
    outboxEnqueuedCount: z.literal(0),
    approvedDraftCount: z.number().int().nonnegative(),
    exportedDrafts: z.array(DryRunExportedDraftItemSchema),
  })
  .strict();
export type DryRunExportArtifact = z.infer<typeof DryRunExportArtifactSchema>;

/**
 * Normalizes a persisted dry-run export artifact (including pre-P4.1 P3 rows
 * or legacy stub payloads) to the canonical strict DryRunExportArtifactSchema.
 * Returns null if raw is null/undefined; throws ZodError if safety invariants fail.
 */
export function normalizeDryRunExportArtifact(
  raw: unknown,
  fallbackCycleId?: string
): DryRunExportArtifact | null {
  if (raw === null || raw === undefined) {
    return null;
  }

  const direct = DryRunExportArtifactSchema.safeParse(raw);
  if (direct.success) {
    return direct.data;
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return DryRunExportArtifactSchema.parse(raw);
  }

  const obj = raw as Record<string, unknown>;

  // Pre-P4.1 P3 StageRunner format (missing externalPublishingDisabled / outboxDispatched flags)
  if (
    obj['mode'] === 'DRY_RUN_EXPORT' &&
    obj['publishedCount'] === 0 &&
    obj['outboxEnqueuedCount'] === 0 &&
    Array.isArray(obj['exportedDrafts'])
  ) {
    return DryRunExportArtifactSchema.parse({
      mode: 'DRY_RUN_EXPORT',
      cycleId: typeof obj['cycleId'] === 'string' ? obj['cycleId'] : fallbackCycleId,
      completedAt: obj['completedAt'],
      externalPublishingDisabled: true,
      outboxDispatched: false,
      publishedCount: 0,
      outboxEnqueuedCount: 0,
      approvedDraftCount:
        typeof obj['approvedDraftCount'] === 'number'
          ? obj['approvedDraftCount']
          : obj['exportedDrafts'].length,
      exportedDrafts: obj['exportedDrafts'],
    });
  }

  // Legacy schema stub format (approvedDraftIds / exportedArtifacts without cycleId / counts)
  if (
    obj['mode'] === 'DRY_RUN_EXPORT' &&
    obj['externalPublishingDisabled'] === true &&
    obj['outboxDispatched'] === false &&
    Array.isArray(obj['exportedArtifacts'])
  ) {
    const mappedDrafts = obj['exportedArtifacts'].map((entry: unknown) => {
      const e = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
      return {
        approvalId: typeof e['approvalId'] === 'string' ? e['approvalId'] : 'appr_legacy',
        draftId: e['draftId'],
        payloadHash: e['payloadHash'],
        ...(e['platform'] !== undefined ? { platform: e['platform'] } : {}),
        ...(e['format'] !== undefined ? { format: e['format'] } : {}),
        ...(e['title'] !== undefined ? { title: e['title'] } : {}),
      };
    });

    return DryRunExportArtifactSchema.parse({
      mode: 'DRY_RUN_EXPORT',
      cycleId: typeof obj['cycleId'] === 'string' ? obj['cycleId'] : fallbackCycleId,
      completedAt: obj['completedAt'],
      externalPublishingDisabled: true,
      outboxDispatched: false,
      publishedCount: 0,
      outboxEnqueuedCount: 0,
      approvedDraftCount: mappedDrafts.length,
      exportedDrafts: mappedDrafts,
    });
  }

  return DryRunExportArtifactSchema.parse(raw);
}

/**
 * Input for creating a new marketing cycle
 */
export const CreateMarketingCycleInputSchema = z.object({
  triggerType: CycleTriggerTypeSchema,
  correlationId: z.string().optional(),
  scope: PolicyScopeSchema.default({}),
  idempotencyKey: z.string().optional(),
  brief: CampaignBriefSchema.optional(),
  campaignExecutionMode: CampaignExecutionModeSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
});
export type CreateMarketingCycleInput = z.infer<typeof CreateMarketingCycleInputSchema>;
