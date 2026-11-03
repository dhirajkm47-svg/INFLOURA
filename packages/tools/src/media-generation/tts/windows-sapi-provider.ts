import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type {
  ITextToSpeechProvider,
  TtsSynthesisInput,
  TtsSynthesisResult,
  WordTiming,
} from '../types.js';
import { TtsSynthesisError } from '../errors.js';

export interface WindowsSapiProviderOptions {
  timeoutMs?: number;
  spawnFn?: typeof spawn;
}

/**
 * Windows SAPI (System.Speech) Desktop TTS Adapter
 *
 * ACTUAL OPERATIONAL PROFILE & LIMITATIONS:
 * - 100% Offline: Operates entirely on the local Windows OS using Microsoft Desktop voices (e.g. David, Zira).
 * - Zero Financial Cost: Uses the operating system's built-in speech engine.
 * - Voice Quality Limitation: Voices sound mechanical/robotic compared to modern neural models.
 * - Timing Limitation: When invoked via headless script, Windows SAPI does NOT emit word-boundary events.
 *   Word timings are calculated via character-proportional estimation and are STRICTLY marked with
 *   isEstimated: true and timingSource: 'ESTIMATED'.
 */
export class WindowsSapiTextToSpeechProvider implements ITextToSpeechProvider {
  public readonly providerName = 'windows-sapi';
  public readonly isOffline = true;

  private readonly timeoutMs: number;
  private readonly spawnFn: typeof spawn;

  constructor(options?: WindowsSapiProviderOptions) {
    this.timeoutMs = options?.timeoutMs ?? 30_000;
    this.spawnFn = options?.spawnFn ?? spawn;
  }

  public async synthesize(
    input: TtsSynthesisInput,
    options?: { signal?: AbortSignal }
  ): Promise<TtsSynthesisResult> {
    if (process.platform !== 'win32' && !options?.signal && this.spawnFn === spawn) {
      throw new TtsSynthesisError(
        'Windows SAPI speech synthesis is only supported on Windows operating systems',
        'PROVIDER_UNAVAILABLE',
        this.providerName,
        false
      );
    }

    const text = input.text?.trim();
    if (!text) {
      throw new TtsSynthesisError('Synthesis input text cannot be empty', 'INVALID_INPUT', this.providerName, false);
    }

    if (options?.signal?.aborted) {
      throw new TtsSynthesisError('Synthesis aborted by caller signal', 'TIMEOUT', this.providerName, true);
    }

    const tmpFile = path.join(os.tmpdir(), `sapi_${crypto.randomUUID()}.wav`);

    // Escape single quotes for PowerShell
    const escapedText = text.replace(/'/g, "''");
    const voiceSetting = input.voice ? `$s.SelectVoice('${input.voice.replace(/'/g, "''")}');` : '';

    const psScript = `
Add-Type -AssemblyName System.Speech;
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;
${voiceSetting}
$s.SetOutputToWaveFile('${tmpFile.replace(/'/g, "''")}');
$s.Speak('${escapedText}');
$s.Dispose();
`;

    let timer: NodeJS.Timeout | null = null;
    let timedOut = false;
    let child: ReturnType<typeof spawn> | null = null;

    try {
      await new Promise<void>((resolve, reject) => {
        try {
          child = this.spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
            windowsHide: true,
          });
        } catch (err: any) {
          return reject(
            new TtsSynthesisError(
              `Failed to spawn PowerShell: ${err.message}`,
              err.code === 'ENOENT' ? 'PROVIDER_UNAVAILABLE' : 'SYNTHESIS_FAILED',
              this.providerName,
              false,
              err
            )
          );
        }

        const killChild = () => {
          try {
            child?.kill('SIGTERM');
            setTimeout(() => {
              try {
                child?.kill('SIGKILL');
              } catch {}
            }, 1000).unref?.();
          } catch {}
        };

        timer = setTimeout(() => {
          timedOut = true;
          killChild();
        }, this.timeoutMs);

        const onAbort = () => {
          killChild();
        };

        if (options?.signal) {
          options.signal.addEventListener('abort', onAbort, { once: true });
        }

        let stderr = '';
        child.stderr?.on('data', (d) => {
          stderr += d.toString();
        });

        child.on('error', (err: any) => {
          if (timer) clearTimeout(timer);
          if (options?.signal) options.signal.removeEventListener('abort', onAbort);
          const isNotFound = err.code === 'ENOENT';
          reject(
            new TtsSynthesisError(
              isNotFound ? 'PowerShell executable not found on system' : `PowerShell execution failed: ${err.message}`,
              isNotFound ? 'PROVIDER_UNAVAILABLE' : 'SYNTHESIS_FAILED',
              this.providerName,
              false,
              err
            )
          );
        });

        child.on('close', (code) => {
          if (timer) clearTimeout(timer);
          if (options?.signal) options.signal.removeEventListener('abort', onAbort);

          if (timedOut) {
            return reject(
              new TtsSynthesisError(
                `Windows SAPI execution timed out after ${this.timeoutMs}ms`,
                'TIMEOUT',
                this.providerName,
                true
              )
            );
          }

          if (options?.signal?.aborted) {
            return reject(
              new TtsSynthesisError('Synthesis aborted by caller signal', 'TIMEOUT', this.providerName, true)
            );
          }

          if (code === 0) {
            resolve();
          } else {
            const isSpeechMissing = stderr.includes('System.Speech') || stderr.includes('Add-Type');
            reject(
              new TtsSynthesisError(
                isSpeechMissing
                  ? `System.Speech assembly unavailable in Windows environment: ${stderr.trim()}`
                  : `PowerShell exited with code ${code}: ${stderr.trim()}`,
                isSpeechMissing ? 'PROVIDER_UNAVAILABLE' : 'SYNTHESIS_FAILED',
                this.providerName,
                false
              )
            );
          }
        });
      });

      const audioBuffer = await fs.readFile(tmpFile);

      // Validate WAV header structure (RIFF, WAVE, fmt, data)
      if (audioBuffer.length < 44) {
        throw new TtsSynthesisError(
          `Synthesized audio output is truncated or invalid WAV (length: ${audioBuffer.length} bytes)`,
          'SYNTHESIS_FAILED',
          this.providerName,
          false
        );
      }

      const riffTag = audioBuffer.subarray(0, 4).toString('ascii');
      const waveTag = audioBuffer.subarray(8, 12).toString('ascii');
      if (riffTag !== 'RIFF' || waveTag !== 'WAVE') {
        throw new TtsSynthesisError(
          `Synthesized audio is not a valid RIFF/WAVE file (magic: ${riffTag}/${waveTag})`,
          'SYNTHESIS_FAILED',
          this.providerName,
          false
        );
      }

      let offset = 12;
      let byteRate = 0;
      let dataSize = 0;
      while (offset + 8 <= audioBuffer.length) {
        const chunkId = audioBuffer.subarray(offset, offset + 4).toString('ascii');
        const chunkSize = audioBuffer.readUInt32LE(offset + 4);
        if (chunkId === 'fmt ' && chunkSize >= 16) {
          byteRate = audioBuffer.readUInt32LE(offset + 8 + 8);
        } else if (chunkId === 'data') {
          dataSize = chunkSize;
          break;
        }
        offset += 8 + chunkSize;
        if (chunkSize % 2 !== 0) offset++;
      }

      if (byteRate <= 0 || dataSize <= 0) {
        throw new TtsSynthesisError(
          'Synthesized audio lacks valid WAV fmt/data chunks for duration calculation',
          'SYNTHESIS_FAILED',
          this.providerName,
          false
        );
      }

      const durationMs = Math.round((dataSize / byteRate) * 1000);

      // Calculate estimated word timings (marked strictly as isEstimated: true)
      const rawTokens = text.split(/\s+/).filter((t) => t.length > 0);
      const totalChars = rawTokens.reduce((acc, t) => acc + t.length, 0);
      const wordTimings: WordTiming[] = [];
      let currentMs = 100;
      const usableMs = Math.max(500, durationMs - 200);

      for (const token of rawTokens) {
        const cleanWord = token.replace(/^[^\w]+|[^\w]+$/g, '');
        const wordFrac = totalChars > 0 ? token.length / totalChars : 1 / rawTokens.length;
        const wordDuration = Math.round(usableMs * wordFrac);

        wordTimings.push({
          word: cleanWord || token,
          startMs: currentMs,
          endMs: currentMs + wordDuration,
          isEstimated: true, // STRICTLY MARKED AS ESTIMATED
        });

        currentMs += wordDuration;
      }

      return {
        audioBuffer,
        audioFormat: 'wav',
        durationMs,
        wordTimings,
        timingSource: 'ESTIMATED', // STRICTLY MARKED AS ESTIMATED
        providerName: this.providerName,
        voiceUsed: input.voice || 'Windows Desktop Default',
      };
    } catch (err: any) {
      if (err instanceof TtsSynthesisError) throw err;
      throw new TtsSynthesisError(`Windows SAPI synthesis failed: ${err.message}`, 'SYNTHESIS_FAILED', this.providerName, false, err);
    } finally {
      if (timer) clearTimeout(timer);
      await fs.unlink(tmpFile).catch(() => {});
    }
  }
}
