import type {
  AiPlanningTokenUsage,
  EnqueueAiPlanningJobInput,
  MediaAsset,
  ScenePlanV1,
} from '@infloura/schemas';

export interface ScenePlanningCatalogAsset {
  assetId: string;
  mediaKind: MediaAsset['mediaKind'];
  originalFilename: string;
  durationMs?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
  fps?: number | undefined;
  hasAudioStream: boolean;
}

export interface ScenePlanningRequest {
  projectId: string;
  workspaceId: string;
  planningJobId: string;
  nextPlanRevision: number;
  promptVersion: string;
  correlationId: string;
  brief: EnqueueAiPlanningJobInput;
  verifiedAssetCatalog: ScenePlanningCatalogAsset[];
  systemPromptOverride?: string | undefined;
  userPromptOverride?: string | undefined;
}

export interface ScenePlanningResponse {
  scenePlan: ScenePlanV1;
  modelId?: string | undefined;
  providerName: string;
  correlationId: string;
  latencyMs: number;
  tokenUsage?: AiPlanningTokenUsage | undefined;
}

/**
 * Narrow provider-neutral contract for M6 AI scene planning.
 * Text-only metadata planning; never executes FFmpeg or touches filesystem paths.
 */
export interface IAiScenePlannerProvider {
  readonly providerName: string;
  generateScenePlan(
    request: ScenePlanningRequest,
    options?: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined }
  ): Promise<ScenePlanningResponse>;
}
