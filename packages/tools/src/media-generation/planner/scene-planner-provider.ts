import crypto from 'node:crypto';
import {
  ScenePlanV1Schema,
  EDL_PROFILE_DEFAULTS,
  msToFrames,
  type ScenePlanV1,
} from '@infloura/schemas';
import {
  OpenAICompatibleTransport,
  OpenAICompatibleTransportError,
  SecretSanitizer,
} from '@infloura/shared';
import type {
  IAiScenePlannerProvider,
  ScenePlanningRequest,
  ScenePlanningResponse,
} from './scene-planner.interface.js';

export type ScenePlannerErrorCode =
  | 'PROVIDER_DISABLED'
  | 'SSRF_BLOCKED'
  | 'VALIDATION_ERROR'
  | 'AUTH_ERROR'
  | 'RATE_LIMIT'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'RESPONSE_TOO_LARGE'
  | 'MALFORMED_JSON'
  | 'SCHEMA_INVALID'
  | 'CONTEXT_LIMIT'
  | 'PROVIDER_ERROR';

export class ScenePlannerProviderError extends Error {
  constructor(
    message: string,
    public readonly code: ScenePlannerErrorCode,
    public readonly retryable: boolean,
    public readonly statusCode?: number | undefined,
    public readonly correlationId?: string | undefined
  ) {
    super(message);
    this.name = 'ScenePlannerProviderError';
  }
}

const LOOPBACK_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  '[0:0:0:0:0:0:0:1]',
  '0:0:0:0:0:0:0:1',
]);

function isPrivateOrMetadataIp(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (LOOPBACK_HOSTS.has(host) || /^127\./.test(host)) {
    return false; // explicit loopback handled separately
  }
  if (host === '0.0.0.0' || host === '::') return true;
  if (/^169\.254\./.test(host)) return true; // link-local / cloud metadata
  if (/^10\./.test(host)) return true; // RFC1918
  if (/^192\.168\./.test(host)) return true; // RFC1918
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^(fc|fd)[0-9a-f:]+$/i.test(host)) return true; // IPv6 ULA
  if (/^fe80:/i.test(host)) return true; // IPv6 link-local
  if (host === 'metadata.google.internal' || host.endsWith('.internal')) return true;
  return false;
}

/**
 * Validates endpoint destination against SSRF, embedded credentials, and non-HTTPS remote hosts.
 */
export function validateSafePlannerEndpoint(
  rawBaseUrl: string,
  options?: { allowLoopbackHttp?: boolean | undefined }
): string {
  if (!rawBaseUrl || typeof rawBaseUrl !== 'string' || !rawBaseUrl.trim()) {
    throw new ScenePlannerProviderError(
      'Planner endpoint baseUrl is required.',
      'VALIDATION_ERROR',
      false
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(rawBaseUrl.trim());
  } catch {
    throw new ScenePlannerProviderError(
      'Planner endpoint baseUrl is not a valid URL.',
      'VALIDATION_ERROR',
      false
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ScenePlannerProviderError(
      `Unsupported endpoint protocol "${parsed.protocol}". Only https: (or http: on loopback) is allowed.`,
      'SSRF_BLOCKED',
      false
    );
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new ScenePlannerProviderError(
      'Planner endpoint URL must not include credentials, query parameters, or fragments.',
      'SSRF_BLOCKED',
      false
    );
  }
  const hostLower = parsed.hostname.toLowerCase();
  if (isPrivateOrMetadataIp(hostLower)) {
    throw new ScenePlannerProviderError(
      `Blocked private or metadata endpoint hostname "${hostLower}".`,
      'SSRF_BLOCKED',
      false
    );
  }
  const isLoopback = LOOPBACK_HOSTS.has(hostLower) || /^127\./.test(hostLower);
  if (parsed.protocol !== 'https:') {
    if (!(options?.allowLoopbackHttp && isLoopback)) {
      throw new ScenePlannerProviderError(
        `Remote planner endpoint "${hostLower}" must use https://.`,
        'SSRF_BLOCKED',
        false
      );
    }
  }
  return rawBaseUrl.trim().replace(/\/+$/, '');
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1]!.trim() : trimmed;
}

export interface OpenAICompatibleScenePlannerOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  providerPrefix?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  maxTokens?: number | undefined;
  maxResponseBytes?: number | undefined;
  temperature?: number | undefined;
  supportsJsonResponseFormat?: boolean | undefined;
  allowLoopbackHttp?: boolean | undefined;
  extraHeaders?: Record<string, string> | undefined;
  fetchFn?: typeof fetch | undefined;
}

export class OpenAICompatibleScenePlannerProvider implements IAiScenePlannerProvider {
  public readonly providerName: string;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly transport: OpenAICompatibleTransport;
  private readonly maxTokens: number;
  private readonly temperature: number;
  private readonly supportsJsonResponseFormat: boolean;

  constructor(options: OpenAICompatibleScenePlannerOptions) {
    if (!options.apiKey || options.apiKey.trim().length === 0) {
      throw new ScenePlannerProviderError(
        'Planner provider apiKey must not be empty.',
        'VALIDATION_ERROR',
        false
      );
    }
    if (!options.model || options.model.trim().length === 0) {
      throw new ScenePlannerProviderError(
        'Planner provider model must not be empty (no invented defaults).',
        'VALIDATION_ERROR',
        false
      );
    }

    const safeBaseUrl = validateSafePlannerEndpoint(options.baseUrl, {
      allowLoopbackHttp: options.allowLoopbackHttp ?? false,
    });

    this.apiKey = options.apiKey.trim();
    this.model = options.model.trim();
    const prefix = options.providerPrefix?.trim() || 'omniroute';
    this.providerName = `${prefix}:${this.model}`;
    this.maxTokens = Math.min(8192, Math.max(256, options.maxTokens ?? 2048));
    this.temperature = options.temperature ?? 0.2;
    this.supportsJsonResponseFormat = options.supportsJsonResponseFormat ?? true;

    const maxResponseBytes = Math.min(1024 * 1024, Math.max(4096, options.maxResponseBytes ?? 262_144));

    this.transport = new OpenAICompatibleTransport({
      baseUrl: safeBaseUrl,
      apiKey: this.apiKey,
      model: this.model,
      timeoutMs: options.timeoutMs ?? 30_000,
      maxRetries: Math.min(3, Math.max(0, options.maxRetries ?? 1)),
      maxResponseBytes,
      enforceHttps: !(options.allowLoopbackHttp ?? false),
      extraHeaders: options.extraHeaders,
      fetchFn: options.fetchFn,
    });
  }

  private scrub(text: string): string {
    let clean = text || '';
    if (this.apiKey.length >= 4) {
      clean = clean.split(this.apiKey).join('[REDACTED_API_KEY]');
    }
    return SecretSanitizer.sanitizeString(clean);
  }

  public async generateScenePlan(
    request: ScenePlanningRequest,
    options?: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined }
  ): Promise<ScenePlanningResponse> {
    const startMs = Date.now();
    const correlationId = request.correlationId || `corr_${crypto.randomUUID()}`;

    const systemPrompt =
      request.systemPromptOverride ||
      [
        'You are a text-only video scene planner for Infloura.',
        'Return ONLY valid JSON matching ScenePlanV1.',
        'Use ONLY assetIds explicitly listed in the verifiedAssetCatalog (or null if none fits).',
        'Never invent file paths, URLs, FFmpeg flags, or unverified assetIds.',
      ].join(' ');

    const userPrompt =
      request.userPromptOverride ||
      JSON.stringify({
        projectId: request.projectId,
        workspaceId: request.workspaceId,
        planRevision: request.nextPlanRevision,
        sourcePlanningJobId: request.planningJobId,
        promptVersion: request.promptVersion,
        profile: request.brief.profile,
        targetDurationMs: request.brief.targetDurationMs,
        brief: request.brief.brief,
        script: request.brief.script,
        tone: request.brief.tone,
        targetAudience: request.brief.targetAudience,
        verifiedAssetCatalog: request.verifiedAssetCatalog,
      });

    try {
      const completion = await this.transport.createChatCompletion(
        {
          model: this.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: this.temperature,
          max_tokens: this.maxTokens,
          ...(this.supportsJsonResponseFormat
            ? { response_format: { type: 'json_object' as const } }
            : {}),
        },
        {
          timeoutMs: options?.timeoutMs,
          abortSignal: options?.signal,
        }
      );

      const latencyMs = Math.max(0, Date.now() - startMs);
      const rawContent = completion.choices?.[0]?.message?.content;
      if (typeof rawContent !== 'string' || !rawContent.trim()) {
        throw new ScenePlannerProviderError(
          'Provider returned empty message content.',
          'MALFORMED_JSON',
          true,
          502,
          correlationId
        );
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(stripMarkdownFences(rawContent));
      } catch {
        throw new ScenePlannerProviderError(
          'Provider returned malformed JSON output.',
          'MALFORMED_JSON',
          true,
          502,
          correlationId
        );
      }

      // Enforce trusted project/workspace/revision/job envelope before Zod validation
      if (parsedJson !== null && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
        const obj = parsedJson as Record<string, unknown>;
        if (
          (obj.workspaceId !== undefined && obj.workspaceId !== request.workspaceId) ||
          (obj.projectId !== undefined && obj.projectId !== request.projectId)
        ) {
          throw new ScenePlannerProviderError(
            'Model output attempted to override projectId or workspaceId.',
            'SCHEMA_INVALID',
            false,
            422,
            correlationId
          );
        }
      }

      const validated = ScenePlanV1Schema.safeParse(parsedJson);
      if (!validated.success) {
        throw new ScenePlannerProviderError(
          `ScenePlan schema validation failed: ${validated.error.issues.map((i) => i.message).join('; ')}`,
          'SCHEMA_INVALID',
          false,
          422,
          correlationId
        );
      }

      return {
        scenePlan: validated.data,
        modelId: completion.model || this.model,
        providerName: this.providerName,
        correlationId,
        latencyMs,
        tokenUsage: completion.usage
          ? {
              promptTokens: completion.usage.prompt_tokens ?? 0,
              completionTokens: completion.usage.completion_tokens ?? 0,
              totalTokens: completion.usage.total_tokens ?? 0,
            }
          : undefined,
      };
    } catch (err: unknown) {
      if (err instanceof ScenePlannerProviderError) {
        throw err;
      }
      if (err instanceof OpenAICompatibleTransportError) {
        const msg = this.scrub(err.message);
        switch (err.errorType) {
          case 'AUTH':
            throw new ScenePlannerProviderError(msg, 'AUTH_ERROR', false, err.statusCode, correlationId);
          case 'RATE_LIMIT':
            throw new ScenePlannerProviderError(msg, 'RATE_LIMIT', true, err.statusCode, correlationId);
          case 'TIMEOUT':
            throw new ScenePlannerProviderError(msg, 'TIMEOUT', true, err.statusCode, correlationId);
          case 'CANCELLED':
            throw new ScenePlannerProviderError(msg, 'CANCELLED', false, err.statusCode, correlationId);
          case 'CONTEXT_LIMIT':
            throw new ScenePlannerProviderError(msg, 'CONTEXT_LIMIT', false, err.statusCode, correlationId);
          case 'MALFORMED':
            throw new ScenePlannerProviderError(
              msg,
              msg.includes('exceeds maximum size') ? 'RESPONSE_TOO_LARGE' : 'MALFORMED_JSON',
              !msg.includes('exceeds maximum size'),
              err.statusCode,
              correlationId
            );
          case 'UNAVAILABLE':
            throw new ScenePlannerProviderError(msg, 'UNAVAILABLE', true, err.statusCode, correlationId);
          default:
            throw new ScenePlannerProviderError(
              msg,
              'PROVIDER_ERROR',
              err.isRetryable,
              err.statusCode,
              correlationId
            );
        }
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new ScenePlannerProviderError(
        this.scrub(rawMsg),
        'PROVIDER_ERROR',
        false,
        undefined,
        correlationId
      );
    }
  }
}

export class MockScenePlannerProvider implements IAiScenePlannerProvider {
  public readonly providerName = 'mock-scene-planner';

  public async generateScenePlan(
    request: ScenePlanningRequest
  ): Promise<ScenePlanningResponse> {
    const profileSpec = EDL_PROFILE_DEFAULTS[request.brief.profile];
    const totalFrames = Math.max(
      30,
      msToFrames(request.brief.targetDurationMs, profileSpec.fpsNum, profileSpec.fpsDen)
    );
    const midFrame = Math.floor(totalFrames / 2);
    const firstAsset = request.verifiedAssetCatalog.find(
      (a) => a.mediaKind === 'VIDEO' || a.mediaKind === 'IMAGE'
    );
    const audioAsset = request.verifiedAssetCatalog.find((a) => a.mediaKind === 'AUDIO');

    const scenePlan: ScenePlanV1 = ScenePlanV1Schema.parse({
      schemaVersion: '1.0',
      projectId: request.projectId,
      workspaceId: request.workspaceId,
      planRevision: request.nextPlanRevision,
      sourcePlanningJobId: request.planningJobId,
      promptVersion: request.promptVersion,
      profile: request.brief.profile,
      fpsNum: profileSpec.fpsNum,
      fpsDen: profileSpec.fpsDen,
      targetDurationMs: request.brief.targetDurationMs,
      narrativeSummary: `Mock deterministic plan for: ${request.brief.brief.slice(0, 120)}`,
      scenes: [
        {
          sceneId: 'sc_hook_1',
          orderIndex: 0,
          narrativePurpose: 'HOOK',
          objective: 'Capture viewer attention in opening seconds',
          startFrame: 0,
          endFrame: midFrame,
          scriptSegment: request.brief.script?.slice(0, 120) || request.brief.brief.slice(0, 120),
          visualIntent: 'Primary opening visual',
          shotType: 'CLOSE_UP',
          cameraMovement: 'STATIC',
          suggestedAssetId: firstAsset?.assetId ?? null,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: midFrame,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Opening Hook',
          confidence: 0.9,
          explanation: 'Deterministic mock opening scene',
        },
        {
          sceneId: 'sc_cta_2',
          orderIndex: 1,
          narrativePurpose: 'CTA',
          objective: 'Deliver closing call to action',
          startFrame: midFrame,
          endFrame: totalFrames,
          scriptSegment: 'Follow and learn more.',
          visualIntent: 'Closing CTA visual',
          shotType: 'TITLE_CARD',
          cameraMovement: 'STATIC',
          suggestedAssetId: firstAsset?.assetId ?? null,
          suggestedSourceInFrame: 0,
          suggestedSourceOutFrame: totalFrames - midFrame,
          transitionToNext: { type: 'NONE', durationFrames: 0 },
          subtitleOverlayText: 'Learn More',
          confidence: 0.85,
          explanation: 'Deterministic mock CTA scene',
        },
      ],
      audioPlan: {
        voiceoverAssetId: null,
        backgroundMusicAssetId: audioAsset?.assetId ?? null,
        duckingEnabled: true,
        rationale: 'Mock deterministic audio recommendation',
      },
    });

    return {
      scenePlan,
      modelId: 'mock-deterministic-v1',
      providerName: this.providerName,
      correlationId: request.correlationId,
      latencyMs: 1,
      tokenUsage: { promptTokens: 50, completionTokens: 120, totalTokens: 170 },
    };
  }
}

export class DisabledScenePlannerProvider implements IAiScenePlannerProvider {
  public readonly providerName = 'disabled';

  public async generateScenePlan(request: ScenePlanningRequest): Promise<ScenePlanningResponse> {
    throw new ScenePlannerProviderError(
      'AI Scene Planner provider is disabled by default (INFLOURA_AI_SCENE_PLANNER_PROVIDER=disabled).',
      'PROVIDER_DISABLED',
      false,
      503,
      request.correlationId
    );
  }
}

export interface CreateScenePlannerProviderOptions {
  provider?: 'disabled' | 'mock' | 'omniroute' | 'openai_compatible' | undefined;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  model?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  maxTokens?: number | undefined;
  maxResponseBytes?: number | undefined;
  allowLoopbackHttp?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
}

export function createScenePlannerProvider(
  options?: CreateScenePlannerProviderOptions,
  env: NodeJS.ProcessEnv = process.env
): IAiScenePlannerProvider {
  const mode = (options?.provider || env.INFLOURA_AI_SCENE_PLANNER_PROVIDER || 'disabled').trim();
  switch (mode) {
    case 'disabled':
      return new DisabledScenePlannerProvider();
    case 'mock':
      return new MockScenePlannerProvider();
    case 'omniroute':
    case 'openai_compatible': {
      const baseUrl = options?.baseUrl || env.OMNIROUTE_BASE_URL || env.AI_GATEWAY_BASE_URL || '';
      const apiKey = options?.apiKey || env.OMNIROUTE_API_KEY || env.AI_GATEWAY_API_KEY || '';
      const model = options?.model || env.OMNIROUTE_MODEL || env.AI_GATEWAY_MODEL || '';
      return new OpenAICompatibleScenePlannerProvider({
        baseUrl,
        apiKey,
        model,
        providerPrefix: mode,
        timeoutMs: options?.timeoutMs,
        maxRetries: options?.maxRetries,
        maxTokens: options?.maxTokens,
        maxResponseBytes: options?.maxResponseBytes,
        allowLoopbackHttp: options?.allowLoopbackHttp,
        fetchFn: options?.fetchFn,
      });
    }
    default:
      throw new ScenePlannerProviderError(
        `Unsupported AI scene planner provider "${mode}".`,
        'VALIDATION_ERROR',
        false
      );
  }
}
