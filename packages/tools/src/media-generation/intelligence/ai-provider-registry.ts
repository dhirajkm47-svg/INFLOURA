import { SecretSanitizer } from '@infloura/shared';
import type { AudioTranscriptSegment } from '@infloura/schemas';
import type { ISpeechTranscriptionProvider } from './audio-subtitle-analyzer.js';
import {
  VisionTransportError,
  validateVisionEndpointUrl,
  OpenAICompatibleVisionProvider,
} from './multimodal-vision-transport.js';

export type AiVideoProviderKind = 'SCENE_PLANNER' | 'VISION' | 'STT';

export type AiProviderConnectionStatus =
  | 'DISABLED'
  | 'CONFIGURED_UNVERIFIED'
  | 'CONNECTED'
  | 'CONNECTION_FAILED';

export interface OpenAICompatibleSpeechProviderOptions {
  enabled?: boolean | undefined;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  model?: string | undefined;
  enforceHttps?: boolean | undefined;
  timeoutMs?: number | undefined;
  maxResponseBytes?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Provider-neutral OpenAI-compatible Speech-to-Text adapter (`/audio/transcriptions`).
 * Disabled by default; enforces SSRF/HTTPS validation, strict response caps, and secret sanitization.
 */
export class OpenAICompatibleSpeechTranscriptionProvider implements ISpeechTranscriptionProvider {
  public readonly providerName = 'openai-compatible-stt';
  public readonly enabled: boolean;

  private readonly endpointBaseUrl?: string;
  private readonly apiKey?: string;
  private readonly model?: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleSpeechProviderOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.maxResponseBytes = options.maxResponseBytes ?? 65_536;
    this.fetchImpl = options.fetchFn ?? fetch;

    const configured =
      options.enabled === true &&
      Boolean(options.baseUrl?.trim()) &&
      Boolean(options.apiKey?.trim()) &&
      Boolean(options.model?.trim());

    this.enabled = configured;
    if (configured) {
      const enforceHttps = options.enforceHttps ?? process.env.NODE_ENV === 'production';
      this.endpointBaseUrl = validateVisionEndpointUrl(options.baseUrl!, enforceHttps);
      this.apiKey = options.apiKey!.trim();
      this.model = options.model!.trim();
    }
  }

  async transcribe(params: {
    assetId: string;
    workspaceId: string;
    durationMs: number;
    correlationId: string;
    audioBuffer?: Buffer | undefined;
    filename?: string | undefined;
  }): Promise<AudioTranscriptSegment[]> {
    if (!this.enabled || !this.endpointBaseUrl || !this.apiKey || !this.model) {
      throw new VisionTransportError('Speech transcription provider is disabled or unconfigured.', 'DISABLED');
    }
    if (!params.audioBuffer || params.audioBuffer.byteLength === 0) {
      throw new VisionTransportError(
        'Audio bytes are required to execute remote speech transcription.',
        'PAYLOAD_EXCEEDED'
      );
    }

    const form = new FormData();
    form.append('model', this.model);
    form.append('response_format', 'verbose_json');
    form.append(
      'file',
      new Blob([new Uint8Array(params.audioBuffer)], { type: 'audio/mp4' }),
      params.filename ?? `${params.assetId}.m4a`
    );

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('STT request timed out')), this.timeoutMs);

    try {
      const resp = await this.fetchImpl(`${this.endpointBaseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'x-correlation-id': params.correlationId,
        },
        body: form,
        redirect: 'manual',
        signal: ac.signal,
      });

      if (!resp.ok || (resp.status >= 300 && resp.status < 400)) {
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
        throw new VisionTransportError(`STT HTTP ${resp.status}`, 'HTTP_ERROR');
      }

      const text = await resp.text();
      if (Buffer.byteLength(text, 'utf8') > this.maxResponseBytes) {
        throw new VisionTransportError('STT response exceeded size cap.', 'OVERSIZED_RESPONSE');
      }

      const parsed = JSON.parse(text) as {
        segments?: Array<{ start?: number; end?: number; text?: string }>;
        text?: string;
      };
      if (Array.isArray(parsed.segments) && parsed.segments.length > 0) {
        return parsed.segments.slice(0, 200).map((seg) => {
          const startMs = Math.max(0, Math.round((seg.start ?? 0) * 1000));
          const endMs = Math.max(startMs + 100, Math.round((seg.end ?? (startMs + 500) / 1000) * 1000));
          return {
            startMs,
            endMs,
            text: (seg.text ?? '').trim().slice(0, 500) || '[speech]',
            confidence: 0.85,
            origin: 'PROVIDER_GENERATED' as const,
          };
        });
      }
      if (typeof parsed.text === 'string' && parsed.text.trim()) {
        return [
          {
            startMs: 0,
            endMs: Math.max(500, params.durationMs),
            text: parsed.text.trim().slice(0, 500),
            confidence: 0.85,
            origin: 'PROVIDER_GENERATED' as const,
          },
        ];
      }
      return [];
    } catch (err: unknown) {
      if (err instanceof VisionTransportError) throw err;
      if (ac.signal.aborted) {
        throw new VisionTransportError(`STT timeout after ${this.timeoutMs}ms.`, 'TIMEOUT');
      }
      throw new VisionTransportError(
        SecretSanitizer.sanitizeString(err instanceof Error ? err.message : 'STT failed'),
        'HTTP_ERROR'
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface AiProviderRuntimeConfig {
  providerKind: AiVideoProviderKind;
  enabled: boolean;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  model?: string | undefined;
  enforceHttps?: boolean | undefined;
}

export interface AiProviderPublicStatus {
  providerKind: AiVideoProviderKind;
  providerName: string;
  enabled: boolean;
  configured: boolean;
  connectionStatus: AiProviderConnectionStatus;
  endpointHost: string | null;
  model: string | null;
  enforceHttps: boolean;
  capabilities: {
    supportsImages: boolean;
    supportsVideoFrames: boolean;
    supportsAudioTranscription: boolean;
    supportsStructuredScenePlan: boolean;
    textTransportOnly: boolean;
  };
  lastCheckedAt: string | null;
  lastLatencyMs: number | null;
  lastDiagnostic: string | null;
}

interface InternalProviderSlot {
  config: AiProviderRuntimeConfig;
  validatedBaseUrl: string | null;
  connectionStatus: AiProviderConnectionStatus;
  lastCheckedAt: string | null;
  lastLatencyMs: number | null;
  lastDiagnostic: string | null;
}

const PROVIDER_NAMES: Record<AiVideoProviderKind, string> = {
  SCENE_PLANNER: 'openai-compatible-planner',
  VISION: 'openai-compatible-vision',
  STT: 'openai-compatible-stt',
};

function sanitizeEndpointHost(validatedUrl: string | null): string | null {
  if (!validatedUrl) return null;
  try {
    const u = new URL(validatedUrl);
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return null;
  }
}

export interface AiVideoProviderRegistryOptions {
  env?: Record<string, string | undefined> | undefined;
  fetchFn?: typeof fetch | undefined;
  defaultEnforceHttps?: boolean | undefined;
}

/**
 * Workspace-isolated runtime configuration and truthful connectivity verification registry
 * for AI Video Editing V1 providers (Scene Planner, Multimodal Vision, Speech-to-Text).
 * All providers default to DISABLED; keys are kept strictly in-memory and never serialized.
 */
export class AiVideoProviderRegistry {
  private readonly slotsByWorkspace = new Map<string, Record<AiVideoProviderKind, InternalProviderSlot>>();
  private readonly env: Record<string, string | undefined>;
  private readonly fetchFn: typeof fetch;
  private readonly defaultEnforceHttps: boolean;

  constructor(options: AiVideoProviderRegistryOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetchFn = options.fetchFn ?? fetch;
    this.defaultEnforceHttps = options.defaultEnforceHttps ?? this.env.NODE_ENV === 'production';
  }

  private getOrInitWorkspaceSlots(workspaceId: string): Record<AiVideoProviderKind, InternalProviderSlot> {
    let slots = this.slotsByWorkspace.get(workspaceId);
    if (slots) return slots;

    slots = {
      SCENE_PLANNER: this.buildSlotFromEnv('SCENE_PLANNER', 'INFLOURA_VIDEO_PLANNER'),
      VISION: this.buildSlotFromEnv('VISION', 'INFLOURA_VIDEO_VISION'),
      STT: this.buildSlotFromEnv('STT', 'INFLOURA_VIDEO_STT'),
    };
    this.slotsByWorkspace.set(workspaceId, slots);
    return slots;
  }

  private buildSlotFromEnv(kind: AiVideoProviderKind, prefix: string): InternalProviderSlot {
    const enabled = this.env[`${prefix}_ENABLED`] === 'true';
    const baseUrl = this.env[`${prefix}_BASE_URL`]?.trim();
    const apiKey = this.env[`${prefix}_API_KEY`]?.trim();
    const model = this.env[`${prefix}_MODEL`]?.trim();

    if (!enabled || !baseUrl || !apiKey || !model) {
      return {
        config: { providerKind: kind, enabled: false, enforceHttps: this.defaultEnforceHttps },
        validatedBaseUrl: null,
        connectionStatus: 'DISABLED',
        lastCheckedAt: null,
        lastLatencyMs: null,
        lastDiagnostic: 'Provider disabled by default or missing endpoint/key/model configuration.',
      };
    }

    try {
      const validatedBaseUrl = validateVisionEndpointUrl(baseUrl, this.defaultEnforceHttps);
      return {
        config: {
          providerKind: kind,
          enabled: true,
          baseUrl: validatedBaseUrl,
          apiKey,
          model,
          enforceHttps: this.defaultEnforceHttps,
        },
        validatedBaseUrl,
        connectionStatus: 'CONFIGURED_UNVERIFIED',
        lastCheckedAt: null,
        lastLatencyMs: null,
        lastDiagnostic: 'Configured from environment; run connection test to verify live connectivity.',
      };
    } catch (err: unknown) {
      return {
        config: { providerKind: kind, enabled: false, enforceHttps: this.defaultEnforceHttps },
        validatedBaseUrl: null,
        connectionStatus: 'CONNECTION_FAILED',
        lastCheckedAt: null,
        lastLatencyMs: null,
        lastDiagnostic: SecretSanitizer.sanitizeString(
          err instanceof Error ? err.message : 'Invalid provider URL configuration.'
        ),
      };
    }
  }

  private toPublicStatus(slot: InternalProviderSlot): AiProviderPublicStatus {
    const kind = slot.config.providerKind;
    const configured = Boolean(
      slot.config.enabled && slot.validatedBaseUrl && slot.config.apiKey && slot.config.model
    );
    return {
      providerKind: kind,
      providerName: PROVIDER_NAMES[kind],
      enabled: slot.config.enabled && configured,
      configured,
      connectionStatus: slot.connectionStatus,
      endpointHost: sanitizeEndpointHost(slot.validatedBaseUrl),
      model: slot.config.model ?? null,
      enforceHttps: slot.config.enforceHttps ?? this.defaultEnforceHttps,
      capabilities: {
        supportsImages: kind === 'VISION' && configured,
        supportsVideoFrames: kind === 'VISION' && configured,
        supportsAudioTranscription: kind === 'STT' && configured,
        supportsStructuredScenePlan: kind === 'SCENE_PLANNER' && configured,
        textTransportOnly: kind !== 'VISION',
      },
      lastCheckedAt: slot.lastCheckedAt,
      lastLatencyMs: slot.lastLatencyMs,
      lastDiagnostic: slot.lastDiagnostic ? SecretSanitizer.sanitizeString(slot.lastDiagnostic) : null,
    };
  }

  public listStatuses(workspaceId: string): AiProviderPublicStatus[] {
    const slots = this.getOrInitWorkspaceSlots(workspaceId);
    return [
      this.toPublicStatus(slots.SCENE_PLANNER),
      this.toPublicStatus(slots.VISION),
      this.toPublicStatus(slots.STT),
    ];
  }

  public configureProvider(
    workspaceId: string,
    input: {
      providerKind: AiVideoProviderKind;
      enabled: boolean;
      baseUrl?: string | undefined;
      apiKey?: string | undefined;
      model?: string | undefined;
      enforceHttps?: boolean | undefined;
    }
  ): AiProviderPublicStatus {
    const slots = this.getOrInitWorkspaceSlots(workspaceId);
    const enforceHttps = input.enforceHttps ?? this.defaultEnforceHttps;

    if (!input.enabled) {
      slots[input.providerKind] = {
        config: { providerKind: input.providerKind, enabled: false, enforceHttps },
        validatedBaseUrl: null,
        connectionStatus: 'DISABLED',
        lastCheckedAt: new Date().toISOString(),
        lastLatencyMs: null,
        lastDiagnostic: 'Provider disabled by workspace operator.',
      };
      return this.toPublicStatus(slots[input.providerKind]);
    }

    const existing = slots[input.providerKind];
    const effectiveKey = input.apiKey?.trim() || existing.config.apiKey;
    const effectiveBaseUrl = input.baseUrl?.trim() || existing.config.baseUrl;
    const effectiveModel = input.model?.trim() || existing.config.model;

    if (!effectiveBaseUrl || !effectiveKey || !effectiveModel) {
      throw new VisionTransportError(
        'Enabling an AI provider requires non-empty baseUrl, apiKey, and model.',
        'UNSAFE_URL'
      );
    }

    // Validates SSRF, embedded credentials, and strict HTTPS policy cleanly before storing
    const validatedBaseUrl = validateVisionEndpointUrl(effectiveBaseUrl, enforceHttps);

    slots[input.providerKind] = {
      config: {
        providerKind: input.providerKind,
        enabled: true,
        baseUrl: validatedBaseUrl,
        apiKey: effectiveKey,
        model: effectiveModel,
        enforceHttps,
      },
      validatedBaseUrl,
      // Explicitly never report CONNECTED merely from saving configuration
      connectionStatus: 'CONFIGURED_UNVERIFIED',
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastDiagnostic: 'Configuration validated cleanly; connectivity unverified until tested.',
    };

    return this.toPublicStatus(slots[input.providerKind]);
  }

  public async testConnection(
    workspaceId: string,
    input: {
      providerKind: AiVideoProviderKind;
      baseUrl?: string | undefined;
      apiKey?: string | undefined;
      model?: string | undefined;
      enforceHttps?: boolean | undefined;
      timeoutMs?: number | undefined;
    }
  ): Promise<AiProviderPublicStatus> {
    const slots = this.getOrInitWorkspaceSlots(workspaceId);
    const current = slots[input.providerKind];
    const enforceHttps = input.enforceHttps ?? current.config.enforceHttps ?? this.defaultEnforceHttps;
    const candidateUrl = input.baseUrl?.trim() || current.validatedBaseUrl || current.config.baseUrl;
    const candidateKey = input.apiKey?.trim() || current.config.apiKey;
    const candidateModel = input.model?.trim() || current.config.model;

    const checkedAt = new Date().toISOString();

    if (!candidateUrl || !candidateKey || !candidateModel) {
      const updated: InternalProviderSlot = {
        ...current,
        connectionStatus: 'DISABLED',
        lastCheckedAt: checkedAt,
        lastLatencyMs: null,
        lastDiagnostic: 'Cannot test connection: provider endpoint, API key, or model is missing.',
      };
      if (!input.baseUrl && !input.apiKey) {
        slots[input.providerKind] = updated;
      }
      return this.toPublicStatus(updated);
    }

    let validatedBaseUrl: string;
    try {
      validatedBaseUrl = validateVisionEndpointUrl(candidateUrl, enforceHttps);
    } catch (err: unknown) {
      const msg = SecretSanitizer.sanitizeString(err instanceof Error ? err.message : 'Blocked unsafe URL');
      const failed: InternalProviderSlot = {
        ...current,
        connectionStatus: 'CONNECTION_FAILED',
        lastCheckedAt: checkedAt,
        lastLatencyMs: null,
        lastDiagnostic: msg,
      };
      if (!input.baseUrl && !input.apiKey) {
        slots[input.providerKind] = failed;
      }
      return this.toPublicStatus(failed);
    }

    const timeoutMs = Math.max(500, Math.min(15_000, input.timeoutMs ?? 5_000));
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('Connection test timed out')), timeoutMs);
    const startMs = Date.now();

    try {
      const resp = await this.fetchFn(`${validatedBaseUrl}/models`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${candidateKey}`,
          accept: 'application/json',
        },
        redirect: 'manual',
        signal: ac.signal,
      });
      const latencyMs = Math.max(0, Date.now() - startMs);

      if (!resp.ok || (resp.status >= 300 && resp.status < 400)) {
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
        const failed: InternalProviderSlot = {
          config: current.config,
          validatedBaseUrl,
          connectionStatus: 'CONNECTION_FAILED',
          lastCheckedAt: checkedAt,
          lastLatencyMs: latencyMs,
          lastDiagnostic: `Endpoint returned HTTP ${resp.status} during /models probe.`,
        };
        if (!input.baseUrl && !input.apiKey) {
          slots[input.providerKind] = failed;
        }
        return this.toPublicStatus(failed);
      }

      const rawText = await resp.text();
      if (Buffer.byteLength(rawText, 'utf8') > 65_536) {
        throw new Error('Probe response exceeded 64KB cap.');
      }
      JSON.parse(rawText);

      const okSlot: InternalProviderSlot = {
        config: current.config,
        validatedBaseUrl,
        connectionStatus: 'CONNECTED',
        lastCheckedAt: checkedAt,
        lastLatencyMs: latencyMs,
        lastDiagnostic: `Verified HTTP 200 JSON response from ${sanitizeEndpointHost(validatedBaseUrl)}/models.`,
      };
      if (!input.baseUrl && !input.apiKey) {
        slots[input.providerKind] = okSlot;
      }
      return this.toPublicStatus(okSlot);
    } catch (err: unknown) {
      const latencyMs = Math.max(0, Date.now() - startMs);
      const rawErr = ac.signal.aborted
        ? `Connection test timed out after ${timeoutMs}ms.`
        : err instanceof Error
          ? err.message
          : 'Connection test failed.';
      const safeErr = SecretSanitizer.sanitizeString(rawErr).replaceAll(candidateKey, '[REDACTED]');
      const failed: InternalProviderSlot = {
        config: current.config,
        validatedBaseUrl,
        connectionStatus: 'CONNECTION_FAILED',
        lastCheckedAt: checkedAt,
        lastLatencyMs: latencyMs,
        lastDiagnostic: safeErr,
      };
      if (!input.baseUrl && !input.apiKey) {
        slots[input.providerKind] = failed;
      }
      return this.toPublicStatus(failed);
    } finally {
      clearTimeout(timer);
    }
  }

  public getVisionProvider(workspaceId: string): OpenAICompatibleVisionProvider {
    const slot = this.getOrInitWorkspaceSlots(workspaceId).VISION;
    if (!slot.config.enabled || !slot.validatedBaseUrl || !slot.config.apiKey || !slot.config.model) {
      return new OpenAICompatibleVisionProvider({ enabled: false });
    }
    return new OpenAICompatibleVisionProvider({
      enabled: true,
      baseUrl: slot.validatedBaseUrl,
      apiKey: slot.config.apiKey,
      model: slot.config.model,
      enforceHttps: slot.config.enforceHttps,
      fetchFn: this.fetchFn,
    });
  }

  public getSpeechProvider(workspaceId: string): OpenAICompatibleSpeechTranscriptionProvider {
    const slot = this.getOrInitWorkspaceSlots(workspaceId).STT;
    if (!slot.config.enabled || !slot.validatedBaseUrl || !slot.config.apiKey || !slot.config.model) {
      return new OpenAICompatibleSpeechTranscriptionProvider({ enabled: false });
    }
    return new OpenAICompatibleSpeechTranscriptionProvider({
      enabled: true,
      baseUrl: slot.validatedBaseUrl,
      apiKey: slot.config.apiKey,
      model: slot.config.model,
      enforceHttps: slot.config.enforceHttps,
      fetchFn: this.fetchFn,
    });
  }
}
