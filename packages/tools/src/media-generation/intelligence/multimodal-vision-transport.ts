import { SecretSanitizer } from '@infloura/shared';
import type { MultimodalProviderCapabilities } from '@infloura/schemas';
import type {
  IMultimodalSceneUnderstandingProvider,
  MultimodalProviderRawResponse,
  MultimodalProviderRequest,
} from './multimodal-scene-analyzer.js';

export class VisionTransportError extends Error {
  constructor(
    message: string,
    public readonly code: 'DISABLED' | 'UNSAFE_URL' | 'PAYLOAD_EXCEEDED' | 'TIMEOUT' | 'HTTP_ERROR' | 'OVERSIZED_RESPONSE'
  ) {
    super(message);
    this.name = 'VisionTransportError';
  }
}

export interface OpenAICompatibleVisionProviderOptions {
  enabled?: boolean | undefined;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  model?: string | undefined;
  supportsImages?: boolean | undefined;
  supportsVideoFrames?: boolean | undefined;
  enforceHttps?: boolean | undefined;
  timeoutMs?: number | undefined;
  maxRequestBytes?: number | undefined;
  maxResponseBytes?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

function isPrivateOrMetadataHost(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === 'metadata.google.internal' || clean === '169.254.169.254') return true;
  if (/^10\./.test(clean) || /^192\.168\./.test(clean) || /^172\.(1[6-9]|2\d|3[01])\./.test(clean)) {
    return true;
  }
  return false;
}

export function validateVisionEndpointUrl(rawUrl: string, enforceHttps: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new VisionTransportError('Invalid vision gateway URL.', 'UNSAFE_URL');
  }
  if (parsed.username || parsed.password) {
    throw new VisionTransportError('Vision endpoint URL cannot embed credentials.', 'UNSAFE_URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new VisionTransportError('Vision endpoint must use HTTP or HTTPS.', 'UNSAFE_URL');
  }
  if (isPrivateOrMetadataHost(parsed.hostname)) {
    throw new VisionTransportError('Blocked private or metadata host for vision endpoint.', 'UNSAFE_URL');
  }
  const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (enforceHttps && parsed.protocol !== 'https:' && !isLoopback) {
    throw new VisionTransportError('Non-HTTPS vision endpoint blocked in strict mode.', 'UNSAFE_URL');
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * M7.2 Separate provider-neutral OpenAI-compatible Vision HTTP transport.
 * Supports base64 data-URI `image_url` parts derived exclusively from local verified frame samples
 * (never fetches remote image URLs and stays disabled by default).
 */
export class OpenAICompatibleVisionProvider implements IMultimodalSceneUnderstandingProvider {
  public readonly providerName = 'openai-compatible-vision';
  public readonly enabled: boolean;
  public readonly capabilities: MultimodalProviderCapabilities;

  private readonly endpointBaseUrl?: string;
  private readonly apiKey?: string;
  private readonly model?: string;
  private readonly timeoutMs: number;
  private readonly maxRequestBytes: number;
  private readonly maxResponseBytes: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleVisionProviderOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.maxRequestBytes = options.maxRequestBytes ?? 2_097_152;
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

    const supportsImg = configured && (options.supportsImages ?? true);
    const supportsVid = configured && (options.supportsVideoFrames ?? true);
    this.capabilities = {
      supportsImages: supportsImg,
      supportsVideoFrames: supportsVid,
      textTransportOnly: !supportsImg,
      maxImagesPerRequest: supportsImg ? 8 : 0,
      maxImageBytes: supportsImg ? 524_288 : 0,
    };
  }

  public async analyzeVisualSamples(
    request: MultimodalProviderRequest,
    options?: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined }
  ): Promise<MultimodalProviderRawResponse> {
    if (!this.enabled || !this.endpointBaseUrl || !this.apiKey || !this.model) {
      throw new VisionTransportError('Vision provider is disabled or unconfigured.', 'DISABLED');
    }

    const startMs = Date.now();
    const contentParts: Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    > = [
      {
        type: 'text',
        text: `Analyze ${request.frames.length} extracted video frames for project brief alignment. Respond strictly as JSON {"observations":[{timestampMs,frameIndex,evidenceOrigin:"ACTUAL_VISUAL_ANALYSIS",summary,detectedSubjects,confidence}]}. ${request.promptHint ?? ''}`,
      },
    ];

    for (const f of request.frames) {
      if (!f.mimeType.startsWith('image/')) {
        throw new VisionTransportError(`Disallowed frame MIME type "${f.mimeType}".`, 'PAYLOAD_EXCEEDED');
      }
      contentParts.push({
        type: 'image_url',
        image_url: {
          url: `data:${f.mimeType};base64,${f.buffer.toString('base64')}`,
        },
      });
    }

    const bodyStr = JSON.stringify({
      model: this.model,
      stream: false,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'You are a concise computer-vision video frame analyzer returning strict JSON.',
        },
        {
          role: 'user',
          content: contentParts,
        },
      ],
    });

    const reqBytes = Buffer.byteLength(bodyStr, 'utf-8');
    if (reqBytes > this.maxRequestBytes) {
      throw new VisionTransportError(
        `Vision payload ${reqBytes} bytes exceeds limit ${this.maxRequestBytes}.`,
        'PAYLOAD_EXCEEDED'
      );
    }

    const effectiveTimeout = options?.timeoutMs ?? this.timeoutMs;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('Vision HTTP request timed out')), effectiveTimeout);
    const onCallerAbort = () => ac.abort(options?.signal?.reason);
    options?.signal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      const resp = await this.fetchImpl(`${this.endpointBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          'x-correlation-id': request.correlationId,
        },
        body: bodyStr,
        redirect: 'manual',
        signal: ac.signal,
      });

      if (!resp.ok || (resp.status >= 300 && resp.status < 400)) {
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
        throw new VisionTransportError(`Vision gateway HTTP status ${resp.status}.`, 'HTTP_ERROR');
      }

      const reader = resp.body?.getReader();
      let chunks: Buffer[] = [];
      let total = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > this.maxResponseBytes) {
              await reader.cancel().catch(() => undefined);
              throw new VisionTransportError(
                `Vision response exceeded ${this.maxResponseBytes} bytes.`,
                'OVERSIZED_RESPONSE'
              );
            }
            chunks.push(Buffer.from(value));
          }
        }
      } else {
        const textFallback = await resp.text();
        const b = Buffer.from(textFallback, 'utf-8');
        if (b.length > this.maxResponseBytes) {
          throw new VisionTransportError(
            `Vision response exceeded ${this.maxResponseBytes} bytes.`,
            'OVERSIZED_RESPONSE'
          );
        }
        chunks = [b];
      }

      const rawJson = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const content = rawJson.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        throw new VisionTransportError('Vision gateway returned non-string completion content.', 'HTTP_ERROR');
      }

      return {
        providerName: this.providerName,
        rawTextOrJson: content,
        latencyMs: Math.max(1, Date.now() - startMs),
      };
    } catch (err: unknown) {
      if (err instanceof VisionTransportError) throw err;
      const clean = SecretSanitizer.sanitizeString(err instanceof Error ? err.message : 'Vision request failed');
      throw new VisionTransportError(clean, 'HTTP_ERROR');
    } finally {
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', onCallerAbort);
    }
  }
}
