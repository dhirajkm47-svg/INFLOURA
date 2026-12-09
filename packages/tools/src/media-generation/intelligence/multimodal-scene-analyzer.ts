import crypto from 'node:crypto';
import { z } from 'zod';
import {
  MultimodalAssetAnalysisResultV1Schema,
  MultimodalLimitsSchema,
  MultimodalVisualObservationSchema,
  type MediaAsset,
  type MultimodalAssetAnalysisResultV1,
  type MultimodalFrameSampleRef,
  type MultimodalLimits,
  type MultimodalProviderCapabilities,
  type MultimodalVisualObservation,
} from '@infloura/schemas';
import { SecretSanitizer } from '@infloura/shared';
import type { IMediaAssetRepository } from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';

export class MultimodalAnalysisError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'ASSET_NOT_FOUND'
      | 'CROSS_WORKSPACE_FORBIDDEN'
      | 'ASSET_NOT_VALIDATED'
      | 'ASSET_NOT_LINKED'
      | 'ASSET_DELETED'
      | 'PAYLOAD_LIMIT_EXCEEDED'
      | 'UNSUPPORTED_FORMAT'
  ) {
    super(message);
    this.name = 'MultimodalAnalysisError';
  }
}

export interface MultimodalFrameBuffer {
  timestampMs: number;
  frameIndex: number;
  mimeType: string;
  buffer: Buffer;
  extractionMethod: 'IMAGE_DIRECT' | 'LOCAL_FRAME_SAMPLE';
}

export interface MultimodalProviderRequest {
  assetId: string;
  workspaceId: string;
  correlationId: string;
  frames: MultimodalFrameBuffer[];
  promptHint?: string | undefined;
}

export interface MultimodalProviderRawResponse {
  providerName: string;
  rawTextOrJson: string;
  latencyMs: number;
}

export interface IMultimodalSceneUnderstandingProvider {
  readonly providerName: string;
  readonly enabled: boolean;
  readonly capabilities: MultimodalProviderCapabilities;
  analyzeVisualSamples(
    request: MultimodalProviderRequest,
    options?: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined }
  ): Promise<MultimodalProviderRawResponse>;
}

/**
 * Reflects the inspected capability of packages/shared OpenAICompatibleTransport:
 * OpenAIChatMessage.content is strictly string | null (text-only), so it does not support visual/image parts.
 */
export const TEXT_ONLY_TRANSPORT_CAPABILITIES: MultimodalProviderCapabilities = {
  supportsImages: false,
  supportsVideoFrames: false,
  textTransportOnly: true,
  maxImagesPerRequest: 0,
  maxImageBytes: 0,
};

export class DisabledMultimodalProvider implements IMultimodalSceneUnderstandingProvider {
  public readonly providerName = 'disabled-multimodal';
  public readonly enabled = false;
  public readonly capabilities: MultimodalProviderCapabilities = TEXT_ONLY_TRANSPORT_CAPABILITIES;

  async analyzeVisualSamples(): Promise<MultimodalProviderRawResponse> {
    throw new Error('Multimodal scene understanding provider is disabled.');
  }
}

export class MockMultimodalSceneUnderstandingProvider implements IMultimodalSceneUnderstandingProvider {
  public readonly providerName = 'mock-multimodal-vision';
  public readonly enabled = true;
  public readonly capabilities: MultimodalProviderCapabilities = {
    supportsImages: true,
    supportsVideoFrames: true,
    textTransportOnly: false,
    maxImagesPerRequest: 8,
    maxImageBytes: 524_288,
  };

  async analyzeVisualSamples(
    request: MultimodalProviderRequest
  ): Promise<MultimodalProviderRawResponse> {
    const observations = request.frames.map((f) => ({
      timestampMs: f.timestampMs,
      frameIndex: f.frameIndex,
      evidenceOrigin: 'PROVIDER_INTERPRETATION' as const,
      summary: `Mock vision analysis of ${f.mimeType} (${f.buffer.length} bytes) at ${f.timestampMs}ms.`,
      detectedSubjects: ['subject_placeholder', 'product_frame'],
      confidence: 0.85,
    }));

    return {
      providerName: this.providerName,
      latencyMs: 5,
      rawTextOrJson: JSON.stringify({ observations }),
    };
  }
}

export interface IVideoFrameSampler {
  sampleFrames(params: {
    asset: MediaAsset;
    maxFrames: number;
    maxImageBytes: number;
    store: IStreamingMediaObjectStore;
  }): Promise<MultimodalFrameBuffer[]>;
}

const ProviderObservationsPayloadSchema = z.object({
  observations: z.array(MultimodalVisualObservationSchema).max(32),
});

function sanitizeProviderErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Unknown multimodal provider error';
  const strippedPaths = raw.replace(/[a-zA-Z]:\\[^\s"']+|\/(?:tmp|var|home|Users|app)[^\s"']*/g, '[PATH_REDACTED]');
  return SecretSanitizer.sanitizeString(strippedPaths).slice(0, 380);
}

async function readBoundedStream(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new MultimodalAnalysisError(
        `Asset payload exceeds configured cap (${maxBytes} bytes).`,
        'PAYLOAD_LIMIT_EXCEEDED'
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

const SUPPORTED_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export interface MultimodalSceneUnderstandingServiceOptions {
  assetRepo: IMediaAssetRepository;
  store: IStreamingMediaObjectStore;
  provider?: IMultimodalSceneUnderstandingProvider | undefined;
  frameSampler?: IVideoFrameSampler | undefined;
  limits?: Partial<MultimodalLimits> | undefined;
  clock?: (() => string) | undefined;
}

export class MultimodalSceneUnderstandingService {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly store: IStreamingMediaObjectStore;
  private readonly provider: IMultimodalSceneUnderstandingProvider;
  private readonly frameSampler?: IVideoFrameSampler | undefined;
  private readonly limits: MultimodalLimits;
  private readonly clock: () => string;

  constructor(options: MultimodalSceneUnderstandingServiceOptions) {
    this.assetRepo = options.assetRepo;
    this.store = options.store;
    this.provider = options.provider ?? new DisabledMultimodalProvider();
    this.frameSampler = options.frameSampler;
    this.limits = MultimodalLimitsSchema.parse(options.limits ?? {});
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  public getProviderCapabilities(): MultimodalProviderCapabilities {
    return { ...this.provider.capabilities };
  }

  public async analyzeAsset(params: {
    assetId: string;
    workspaceId: string;
    projectId?: string | undefined;
    promptHint?: string | undefined;
    correlationId?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<MultimodalAssetAnalysisResultV1> {
    const startMs = Date.now();
    const correlationId = params.correlationId || `mm_${crypto.randomUUID()}`;

    const asset = await this.assetRepo.getByIdInWorkspace(params.assetId, params.workspaceId);
    if (!asset) {
      throw new MultimodalAnalysisError(
        `Asset "${params.assetId}" not found in workspace "${params.workspaceId}".`,
        'ASSET_NOT_FOUND'
      );
    }
    if (asset.workspaceId !== params.workspaceId) {
      throw new MultimodalAnalysisError('Cross-workspace asset access forbidden.', 'CROSS_WORKSPACE_FORBIDDEN');
    }
    if (asset.objectDeletedAt) {
      throw new MultimodalAnalysisError(`Asset "${params.assetId}" is deleted.`, 'ASSET_DELETED');
    }
    if (asset.status !== 'VALIDATED' || asset.storageState !== 'COMMITTED' || !asset.storageKey) {
      throw new MultimodalAnalysisError(
        `Asset "${params.assetId}" must be VALIDATED+COMMITTED (got ${asset.status}/${asset.storageState}).`,
        'ASSET_NOT_VALIDATED'
      );
    }
    if (params.projectId) {
      const linked = await this.assetRepo.listAssetsByProject(params.projectId, params.workspaceId);
      if (!linked.some((l) => l.assetId === params.assetId)) {
        throw new MultimodalAnalysisError(
          `Asset "${params.assetId}" is not linked to project "${params.projectId}".`,
          'ASSET_NOT_LINKED'
        );
      }
    }

    const unavailableReasons: string[] = [];

    if (asset.mediaKind === 'AUDIO') {
      unavailableReasons.push('Audio assets have no visual frames to inspect.');
      return MultimodalAssetAnalysisResultV1Schema.parse({
        schemaVersion: '1.0',
        assetId: asset.id,
        workspaceId: params.workspaceId,
        mediaKind: asset.mediaKind,
        analysisMode: 'UNAVAILABLE',
        evidenceOrigin: 'UNAVAILABLE',
        resultStatus: 'PROVIDER_UNAVAILABLE',
        submittedImageEvidenceToProvider: false,
        isMetadataOnlyFallback: false,
        providerName: this.provider.providerName,
        capabilities: this.provider.capabilities,
        frameSamples: [],
        visualObservations: [],
        unavailableReasons,
        correlationId,
        latencyMs: Math.max(0, Date.now() - startMs),
        sanitizedError: null,
        analyzedAt: this.clock(),
      });
    }

    if (
      asset.mediaKind === 'VIDEO' &&
      asset.metadataJson?.durationMs &&
      asset.metadataJson.durationMs > this.limits.maxDurationMs
    ) {
      unavailableReasons.push(
        `Video duration ${asset.metadataJson.durationMs}ms exceeds bounded multimodal limit (${this.limits.maxDurationMs}ms).`
      );
      return MultimodalAssetAnalysisResultV1Schema.parse({
        schemaVersion: '1.0',
        assetId: asset.id,
        workspaceId: params.workspaceId,
        mediaKind: asset.mediaKind,
        analysisMode: 'METADATA_ONLY',
        evidenceOrigin: 'METADATA_ONLY',
        resultStatus: 'ANALYSIS_FAILED',
        submittedImageEvidenceToProvider: true,
        isMetadataOnlyFallback: true,
        providerName: this.provider.providerName,
        capabilities: this.provider.capabilities,
        frameSamples: [],
        visualObservations: [],
        unavailableReasons,
        correlationId,
        latencyMs: Math.max(0, Date.now() - startMs),
        sanitizedError: null,
        analyzedAt: this.clock(),
      });
    }

    const providerSupportsVision =
      this.provider.enabled &&
      !this.provider.capabilities.textTransportOnly &&
      this.provider.capabilities.supportsImages;

    // Extract bounded local frames / image samples first when image asset or local frameSampler exists
    let samples: MultimodalFrameBuffer[] = [];
    if (asset.mediaKind === 'IMAGE' && providerSupportsVision) {
      const mime = (asset.detectedMimeType || asset.declaredMimeType || '').toLowerCase();
      if (!SUPPORTED_IMAGE_MIMES.has(mime)) {
        unavailableReasons.push(`Unsupported image format "${mime}" for multimodal analysis.`);
      } else {
        const streamRes = await this.store.getStream({ objectKey: asset.storageKey });
        if (!streamRes) {
          unavailableReasons.push('Local storage object missing for image asset.');
        } else {
          try {
            const buf = await readBoundedStream(streamRes.stream, this.limits.maxImageBytes);
            samples = [
              {
                timestampMs: 0,
                frameIndex: 0,
                mimeType: mime,
                buffer: buf,
                extractionMethod: 'IMAGE_DIRECT',
              },
            ];
          } catch (err: unknown) {
            unavailableReasons.push(sanitizeProviderErrorMessage(err));
          }
        }
      }
    } else if (asset.mediaKind === 'VIDEO') {
      if (!this.frameSampler || (providerSupportsVision && !this.provider.capabilities.supportsVideoFrames)) {
        unavailableReasons.push(
          'Video frame extraction is unavailable offline without a configured local frame sampler.'
        );
      } else {
        try {
          samples = await this.frameSampler.sampleFrames({
            asset,
            maxFrames: this.limits.maxFramesPerAsset,
            maxImageBytes: this.limits.maxImageBytes,
            store: this.store,
          });
        } catch (err: unknown) {
          unavailableReasons.push(sanitizeProviderErrorMessage(err));
        }
      }
    }

    // Enforce hard bounds on extracted frames & total payload size
    if (samples.length > this.limits.maxFramesPerAsset) {
      samples = samples.slice(0, this.limits.maxFramesPerAsset);
    }
    let totalBytes = 0;
    const boundedSamples: MultimodalFrameBuffer[] = [];
    for (const s of samples) {
      if (s.buffer.length > this.limits.maxImageBytes) {
        unavailableReasons.push(`Frame ${s.frameIndex} rejected: ${s.buffer.length} bytes exceeds limit ${this.limits.maxImageBytes}.`);
        continue;
      }
      if (totalBytes + s.buffer.length > this.limits.maxTotalPayloadBytes) {
        unavailableReasons.push('Total multimodal payload cap reached.');
        break;
      }
      totalBytes += s.buffer.length;
      boundedSamples.push(s);
    }

    const frameSamples: MultimodalFrameSampleRef[] = boundedSamples.map((s) => ({
      assetId: asset.id,
      timestampMs: s.timestampMs,
      frameIndex: s.frameIndex,
      mimeType: s.mimeType,
      byteSize: s.buffer.length,
      sha256Hex: crypto.createHash('sha256').update(s.buffer).digest('hex'),
      extractionMethod: s.extractionMethod,
    }));

    if (!providerSupportsVision) {
      unavailableReasons.push(
        !this.provider.enabled
          ? 'Multimodal provider is disabled by default configuration.'
          : 'Configured transport/provider is text-only and lacks image/frame capability.'
      );
      return MultimodalAssetAnalysisResultV1Schema.parse({
        schemaVersion: '1.0',
        assetId: asset.id,
        workspaceId: params.workspaceId,
        mediaKind: asset.mediaKind,
        analysisMode: 'METADATA_ONLY',
        evidenceOrigin: 'METADATA_ONLY',
        resultStatus: frameSamples.length > 0 ? 'FRAME_EXTRACTED' : 'PROVIDER_UNAVAILABLE',
        submittedImageEvidenceToProvider: false,
        isMetadataOnlyFallback: true,
        providerName: this.provider.providerName,
        capabilities: this.provider.capabilities,
        frameSamples,
        visualObservations: [],
        unavailableReasons,
        correlationId,
        latencyMs: Math.max(0, Date.now() - startMs),
        sanitizedError: null,
        analyzedAt: this.clock(),
      });
    }

    if (boundedSamples.length === 0) {
      return MultimodalAssetAnalysisResultV1Schema.parse({
        schemaVersion: '1.0',
        assetId: asset.id,
        workspaceId: params.workspaceId,
        mediaKind: asset.mediaKind,
        analysisMode: 'METADATA_ONLY',
        evidenceOrigin: 'METADATA_ONLY',
        resultStatus: 'ANALYSIS_FAILED',
        submittedImageEvidenceToProvider: true,
        isMetadataOnlyFallback: true,
        providerName: this.provider.providerName,
        capabilities: this.provider.capabilities,
        frameSamples: [],
        visualObservations: [],
        unavailableReasons:
          unavailableReasons.length > 0
            ? unavailableReasons
            : ['No visual frame samples available; falling back to metadata-only representation.'],
        correlationId,
        latencyMs: Math.max(0, Date.now() - startMs),
        sanitizedError: null,
        analyzedAt: this.clock(),
      });
    }

    // Call provider with strict timeout + response byte cap + schema validation
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('Multimodal provider timed out')), this.limits.timeoutMs);
      const onCallerAbort = () => controller.abort(params.signal?.reason);
      params.signal?.addEventListener('abort', onCallerAbort, { once: true });

      let rawResp: MultimodalProviderRawResponse;
      try {
        rawResp = await Promise.race([
          this.provider.analyzeVisualSamples(
            {
              assetId: asset.id,
              workspaceId: params.workspaceId,
              correlationId,
              frames: boundedSamples,
              promptHint: params.promptHint,
            },
            { signal: controller.signal, timeoutMs: this.limits.timeoutMs }
          ),
          new Promise<never>((_, reject) => {
            controller.signal.addEventListener(
              'abort',
              () => reject(new Error(`Multimodal request timed out after ${this.limits.timeoutMs}ms`)),
              { once: true }
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onCallerAbort);
      }

      const byteLen = Buffer.byteLength(rawResp.rawTextOrJson, 'utf-8');
      if (byteLen > this.limits.maxResponseBytes) {
        throw new Error(`Provider response size ${byteLen} bytes exceeds cap ${this.limits.maxResponseBytes}`);
      }

      const parsed = ProviderObservationsPayloadSchema.parse(JSON.parse(rawResp.rawTextOrJson));
      const observations: MultimodalVisualObservation[] = parsed.observations.map((o) => ({
        ...o,
        evidenceOrigin: 'PROVIDER_INTERPRETATION',
      }));

      return MultimodalAssetAnalysisResultV1Schema.parse({
        schemaVersion: '1.0',
        assetId: asset.id,
        workspaceId: params.workspaceId,
        mediaKind: asset.mediaKind,
        analysisMode: 'PROVIDER_INTERPRETATION',
        evidenceOrigin: 'PROVIDER_INTERPRETATION',
        resultStatus: 'ACTUAL_VISUAL_ANALYSIS',
        submittedImageEvidenceToProvider: true,
        isMetadataOnlyFallback: false,
        providerName: rawResp.providerName,
        capabilities: this.provider.capabilities,
        frameSamples,
        visualObservations: observations,
        unavailableReasons,
        correlationId,
        latencyMs: Math.max(0, Date.now() - startMs),
        sanitizedError: null,
        analyzedAt: this.clock(),
      });
    } catch (err: unknown) {
      const sanitized = sanitizeProviderErrorMessage(err);
      unavailableReasons.push(`Multimodal provider failure: ${sanitized}`);
      return MultimodalAssetAnalysisResultV1Schema.parse({
        schemaVersion: '1.0',
        assetId: asset.id,
        workspaceId: params.workspaceId,
        mediaKind: asset.mediaKind,
        analysisMode: 'METADATA_ONLY',
        evidenceOrigin: 'METADATA_ONLY',
        resultStatus: 'ANALYSIS_FAILED',
        submittedImageEvidenceToProvider: true,
        isMetadataOnlyFallback: true,
        providerName: this.provider.providerName,
        capabilities: this.provider.capabilities,
        frameSamples,
        visualObservations: [],
        unavailableReasons,
        correlationId,
        latencyMs: Math.max(0, Date.now() - startMs),
        sanitizedError: sanitized,
        analyzedAt: this.clock(),
      });
    }
  }
}
