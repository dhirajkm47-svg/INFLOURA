import type {
  ITextToSpeechProvider,
  TtsSynthesisInput,
  TtsSynthesisResult,
  WordTiming,
} from '../types.js';
import { TtsSynthesisError } from '../errors.js';

/**
 * Creates a valid RIFF/WAV binary buffer with silent 16-bit mono PCM audio.
 */
export function createSilentWavBuffer(durationSeconds: number, sampleRate = 44100): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const totalSamples = Math.max(1, Math.floor(durationSeconds * sampleRate));
  const dataSize = totalSamples * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);

  // "fmt " subchunk
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // Subchunk1Size for PCM
  buffer.writeUInt16LE(1, 20); // AudioFormat (1 = PCM)
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28); // ByteRate
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32); // BlockAlign
  buffer.writeUInt16LE(bitsPerSample, 34);

  // "data" subchunk
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  // Remaining bytes are initialized to 0 (silence) by Buffer.alloc
  return buffer;
}

/**
 * Deterministic In-Memory Mock TTS Provider for Test Suites
 * Operates 100% offline, generates valid PCM audio buffers and synthetic word timestamps in <5ms.
 */
export class MockTextToSpeechProvider implements ITextToSpeechProvider {
  public readonly providerName = 'mock';
  public readonly isOffline = true;

  constructor(
    private readonly options?: {
      wordsPerMinute?: number;
      defaultVoice?: string;
    }
  ) {}

  public async synthesize(
    input: TtsSynthesisInput,
    options?: { signal?: AbortSignal }
  ): Promise<TtsSynthesisResult> {
    if (options?.signal?.aborted) {
      throw new TtsSynthesisError('Synthesis aborted by caller signal', 'TIMEOUT', this.providerName, true);
    }

    const text = input.text?.trim();
    if (!text) {
      throw new TtsSynthesisError('Synthesis input text cannot be empty', 'INVALID_INPUT', this.providerName, false);
    }

    // Diagnostic failure simulation hooks for testing error recovery
    if (text.includes('[SIMULATE_TIMEOUT]')) {
      throw new TtsSynthesisError('Simulated network timeout', 'TIMEOUT', this.providerName, true);
    }
    if (text.includes('[SIMULATE_UNAVAILABLE]')) {
      throw new TtsSynthesisError('Simulated upstream TTS provider unavailable', 'PROVIDER_UNAVAILABLE', this.providerName, true);
    }
    if (text.includes('[SIMULATE_RATE_LIMITED]')) {
      throw new TtsSynthesisError('Simulated provider rate limit exceeded', 'RATE_LIMITED', this.providerName, true);
    }

    // Split text into words, stripping punctuation for words while preserving pacing
    const rawTokens = text.split(/\s+/).filter((t) => t.length > 0);
    const wordsPerMinute = this.options?.wordsPerMinute ?? 160;
    const msPerWord = Math.round((60 * 1000) / wordsPerMinute); // ~375ms per word

    const wordTimings: WordTiming[] = [];
    let currentMs = 100; // 100ms initial breath buffer

    for (const token of rawTokens) {
      const cleanWord = token.replace(/^[^\w]+|[^\w]+$/g, '');
      const hasPausePunctuation = /[.,!?;:]$/.test(token);
      const wordDuration = Math.max(150, Math.round(msPerWord * (cleanWord.length / 5)));
      const pauseDuration = hasPausePunctuation ? 250 : 60;

      wordTimings.push({
        word: cleanWord || token,
        startMs: currentMs,
        endMs: currentMs + wordDuration,
        isEstimated: false,
      });

      currentMs += wordDuration + pauseDuration;
    }

    const totalDurationMs = currentMs + 200; // trailing buffer
    const durationSeconds = totalDurationMs / 1000;
    const audioBuffer = createSilentWavBuffer(durationSeconds);

    return {
      audioBuffer,
      audioFormat: input.audioFormat || 'wav',
      durationMs: totalDurationMs,
      wordTimings,
      timingSource: 'MOCK',
      providerName: this.providerName,
      voiceUsed: input.voice || this.options?.defaultVoice || 'mock-en-voice-01',
    };
  }
}
