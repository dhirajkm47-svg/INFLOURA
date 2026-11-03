import crypto from 'node:crypto';
import type {
  ITextToSpeechProvider,
  TtsSynthesisInput,
  TtsSynthesisResult,
  WordTiming,
} from '../types.js';
import { TtsSynthesisError } from '../errors.js';

const EDGE_WS_BASE = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const EDGE_TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';

export interface EdgeTtsProviderOptions {
  timeoutMs?: number;
  defaultVoice?: string;
}

/**
 * Microsoft Edge Neural Text-to-Speech Adapter
 *
 * IMPORTANT OPERATIONAL NOTICE:
 * - Network-Dependent: This provider transmits text over public HTTPS/WSS to an online service.
 * - Best-Effort / No SLA: This connects to an undocumented consumer endpoint. There is NO guarantee
 *   of permanent access, uptime, or unthrottled availability. Microsoft may block, rate-limit,
 *   or shut down access at any time.
 * - Do NOT rely on this provider for guaranteed offline execution. For offline environments or CI,
 *   use MockTextToSpeechProvider.
 */
export class EdgeTextToSpeechProvider implements ITextToSpeechProvider {
  public readonly providerName = 'edge-tts';
  public readonly isOffline = false;

  private readonly timeoutMs: number;
  private readonly defaultVoice: string;

  constructor(options?: EdgeTtsProviderOptions) {
    this.timeoutMs = options?.timeoutMs ?? 15_000;
    this.defaultVoice = options?.defaultVoice ?? 'en-US-ChristopherNeural';
  }

  public async synthesize(
    input: TtsSynthesisInput,
    options?: { signal?: AbortSignal }
  ): Promise<TtsSynthesisResult> {
    const text = input.text?.trim();
    if (!text) {
      throw new TtsSynthesisError('Synthesis input text cannot be empty', 'INVALID_INPUT', this.providerName, false);
    }

    if (typeof globalThis.WebSocket !== 'function') {
      throw new TtsSynthesisError(
        'Native globalThis.WebSocket is unavailable in this Node.js runtime environment',
        'PROVIDER_UNAVAILABLE',
        this.providerName,
        false
      );
    }

    const voice = input.voice || this.defaultVoice;
    const connectionId = crypto.randomUUID().replace(/-/g, '');
    const wsUrl = `${EDGE_WS_BASE}?TrustedClientToken=${EDGE_TRUSTED_TOKEN}&ConnectionId=${connectionId}`;

    return new Promise<TtsSynthesisResult>((resolve, reject) => {
      let isSettled = false;
      const audioChunks: Buffer[] = [];
      const wordTimings: WordTiming[] = [];

      const cleanup = () => {
        clearTimeout(timer);
        if (options?.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
      };

      const fail = (err: TtsSynthesisError) => {
        if (isSettled) return;
        isSettled = true;
        cleanup();
        reject(err);
      };

      const succeed = (result: TtsSynthesisResult) => {
        if (isSettled) return;
        isSettled = true;
        cleanup();
        resolve(result);
      };

      const timer = setTimeout(() => {
        fail(new TtsSynthesisError(`Synthesis timed out after ${this.timeoutMs}ms`, 'TIMEOUT', this.providerName, true));
      }, this.timeoutMs);

      const onAbort = () => {
        fail(new TtsSynthesisError('Synthesis aborted by caller signal', 'TIMEOUT', this.providerName, true));
      };

      if (options?.signal) {
        if (options.signal.aborted) {
          return fail(new TtsSynthesisError('Synthesis aborted prior to connection', 'TIMEOUT', this.providerName, true));
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      let ws: WebSocket;
      try {
        ws = new globalThis.WebSocket(wsUrl);
      } catch (err) {
        return fail(new TtsSynthesisError(`Failed to initialize WebSocket: ${(err as Error).message}`, 'NETWORK_ERROR', this.providerName, true, err));
      }

      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        try {
          // 1. Send speech.config message
          const configPayload = JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {
                    sentenceBoundaryEnabled: 'false',
                    wordBoundaryEnabled: 'true',
                  },
                  outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
                },
              },
            },
          });
          const configMsg = `X-Timestamp:${new Date().toISOString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${configPayload}`;
          ws.send(configMsg);

          // 2. Send SSML synthesis request
          const requestId = crypto.randomUUID().replace(/-/g, '');
          const escapedText = text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
          const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${voice}'>${escapedText}</voice></speak>`;
          const ssmlMsg = `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${new Date().toISOString()}\r\nPath:ssml\r\n\r\n${ssml}`;
          ws.send(ssmlMsg);
        } catch (err) {
          fail(new TtsSynthesisError(`Failed to send SSML payload: ${(err as Error).message}`, 'NETWORK_ERROR', this.providerName, true, err));
        }
      };

      ws.onerror = (evt: any) => {
        const errorDetail = evt?.message || evt?.error?.message || 'WebSocket connection failed';
        fail(new TtsSynthesisError(`WebSocket connection error: ${errorDetail}`, 'PROVIDER_UNAVAILABLE', this.providerName, true));
      };

      ws.onmessage = (event) => {
        try {
          if (typeof event.data === 'string') {
            const raw = event.data;

            // Check for turn.end signal
            if (raw.includes('Path:turn.end')) {
              const combinedAudio = Buffer.concat(audioChunks);
              if (combinedAudio.length === 0) {
                return fail(new TtsSynthesisError('Synthesis completed but produced zero audio bytes', 'SYNTHESIS_FAILED', this.providerName, false));
              }

              // NOTE (DEF-54.5 Limitation): Duration here is an initial estimate calculated from the
              // final word boundary (+300ms cushion) or nominal 48kbps audio bitrate. Authoritative,
              // frame-accurate audio container duration is measured using ffprobe during Phase 3 compositing.
              const lastTiming = wordTimings[wordTimings.length - 1];
              const durationMs = lastTiming ? lastTiming.endMs + 300 : Math.round((combinedAudio.length / (48000 / 8)) * 1000);

              return succeed({
                audioBuffer: combinedAudio,
                audioFormat: 'mp3',
                durationMs,
                wordTimings,
                timingSource: 'MEASURED',
                providerName: this.providerName,
                voiceUsed: voice,
              });
            }

            // Parse metadata word boundaries
            if (raw.includes('Path:audio.metadata')) {
              const headerEndIndex = raw.indexOf('\r\n\r\n');
              if (headerEndIndex !== -1) {
                const bodyJson = raw.slice(headerEndIndex + 4);
                const parsedMeta = JSON.parse(bodyJson);
                const metadataList = parsedMeta.Metadata || (parsedMeta.Type ? [parsedMeta] : []);

                for (const item of metadataList) {
                  if (item.Type === 'WordBoundary' && item.Data) {
                    const offsetTicks = item.Data.Offset ?? 0;
                    const durationTicks = item.Data.Duration ?? 0;
                    const wordText = item.Data.text?.Text || '';
                    if (wordText) {
                      // 1 millisecond = 10,000 ticks (100ns units)
                      const startMs = Math.round(offsetTicks / 10_000);
                      const endMs = Math.round((offsetTicks + durationTicks) / 10_000);
                      wordTimings.push({
                        word: wordText,
                        startMs,
                        endMs,
                        isEstimated: false,
                      });
                    }
                  }
                }
              }
            }
          } else if (event.data instanceof ArrayBuffer) {
            // Binary audio chunk (2-byte header length, followed by headers, followed by raw MP3 bytes)
            const buf = Buffer.from(event.data);
            if (buf.length > 2) {
              const headerLength = buf.readUInt16BE(0);
              if (buf.length > 2 + headerLength) {
                const audioData = buf.subarray(2 + headerLength);
                audioChunks.push(audioData);
              }
            }
          }
        } catch (err) {
          fail(new TtsSynthesisError(`Error processing message chunk: ${(err as Error).message}`, 'SYNTHESIS_FAILED', this.providerName, false, err));
        }
      };

      ws.onclose = (event) => {
        if (!isSettled) {
          if (audioChunks.length > 0) {
            const combinedAudio = Buffer.concat(audioChunks);
            const lastTiming = wordTimings[wordTimings.length - 1];
            const durationMs = lastTiming ? lastTiming.endMs + 300 : 2000;
            return succeed({
              audioBuffer: combinedAudio,
              audioFormat: 'mp3',
              durationMs,
              wordTimings,
              timingSource: wordTimings.length > 0 ? 'MEASURED' : 'ESTIMATED',
              providerName: this.providerName,
              voiceUsed: voice,
            });
          }
          fail(new TtsSynthesisError(`WebSocket closed prematurely (code=${event.code}, reason=${event.reason || 'none'})`, 'PROVIDER_UNAVAILABLE', this.providerName, true));
        }
      };
    });
  }
}
