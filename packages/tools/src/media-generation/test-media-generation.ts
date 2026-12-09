import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  MockTextToSpeechProvider,
  createSilentWavBuffer,
  EdgeTextToSpeechProvider,
  WindowsSapiTextToSpeechProvider,
  KineticSubtitleGenerator,
  buildAssContent,
  buildSrtContent,
  DEFAULT_SAFE_ZONE,
  escapeAssWord,
  formatAssTimestamp,
  formatSrtTimestamp,
  parseTimestampRange,
  validateSubtitleCues,
  TtsSynthesisError,
  SubtitleTimingValidationError,
  FfmpegBinaryResolver,
  MockVideoRenderer,
  VideoRenderError,
  FfmpegVideoRenderer,
  buildReelFiltergraphArguments,
  escapeFilterPath,
  probeMediaFile,
  verifyPhysicalMediaAsset,
  ReelMediaOrchestrator,
  reconcileManagedMediaAssets,
  DraftConcurrencyConflictError,
  MediaAssetAlreadyExistsError,
  TtsSynthesisValidationError,
  createSyntheticMp4Buffer,
  runRealRenderSmokeTest,
} from './index.js';
import type {
  WordTiming,
  ScriptBeatInput,
  SubtitleCue,
  IVideoRenderer,
  VideoRenderInput,
  VideoRenderResult,
} from './types.js';
import type { RenderedMediaAsset } from '@infloura/schemas';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteContentDraftRepository,
  SqliteApprovalRepository,
} from '@infloura/database';

/**
 * Focused Unit Test Suite for Step 54 Phase 2 & Phase 3 Stages 1-3: TTS, Subtitles, Compositor, Renderer & Orchestrator
 */
export async function runMediaGenerationTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 87;

  const sampleScript = 'Are you still manually answering every single DM? Here is the fix.';
  const sampleBeats: ScriptBeatInput[] = [
    {
      beatNumber: 1,
      spokenScript: 'Are you still manually answering every single DM?',
      onScreenText: 'Still Manually Answering DMs?',
      timestampSeconds: '0:00-0:04',
    },
    {
      beatNumber: 2,
      spokenScript: 'Here is the fix.',
      onScreenText: 'The 1-Click Fix',
      timestampSeconds: '0:04-0:07',
    },
  ];

  // =========================================================================
  // 1. WAV Buffer Generation
  // =========================================================================
  // Test 1: createSilentWavBuffer produces valid RIFF/WAV header
  const wavBuf = createSilentWavBuffer(1.0, 44100);
  if (
    wavBuf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    wavBuf.subarray(8, 12).toString('ascii') !== 'WAVE' ||
    wavBuf.subarray(12, 16).toString('ascii') !== 'fmt ' ||
    wavBuf.subarray(36, 40).toString('ascii') !== 'data' ||
    wavBuf.readUInt16LE(20) !== 1 || // PCM format
    wavBuf.readUInt32LE(24) !== 44100 // Sample rate
  ) {
    throw new Error('Test 1 Failed: createSilentWavBuffer produced invalid WAV header');
  }
  testsPassed++;

  // =========================================================================
  // 2. Mock TTS Provider Contract & Pacing
  // =========================================================================
  // Test 2: MockTextToSpeechProvider synthesizes valid audio and word timings
  const mockTts = new MockTextToSpeechProvider({ wordsPerMinute: 150 });
  if (mockTts.providerName !== 'mock' || !mockTts.isOffline) {
    throw new Error('Test 2 Failed: Mock TTS provider metadata incorrect');
  }
  const ttsRes = await mockTts.synthesize({ text: sampleScript });
  if (
    !ttsRes.audioBuffer ||
    ttsRes.audioBuffer.length < 44 ||
    ttsRes.durationMs <= 0 ||
    ttsRes.wordTimings.length === 0 ||
    ttsRes.timingSource !== 'MOCK'
  ) {
    throw new Error(`Test 2 Failed: Mock TTS synthesis output invalid: ${JSON.stringify(ttsRes)}`);
  }
  testsPassed++;

  // Test 3: Mock TTS word timings have strictly positive durations and sequential order
  for (let i = 0; i < ttsRes.wordTimings.length; i++) {
    const w = ttsRes.wordTimings[i]!;
    if (w.startMs < 0 || w.endMs <= w.startMs) {
      throw new Error(`Test 3 Failed: Word timing duration invalid at index ${i}: ${JSON.stringify(w)}`);
    }
    if (i > 0 && w.startMs < ttsRes.wordTimings[i - 1]!.startMs) {
      throw new Error(`Test 3 Failed: Word timings out of order at index ${i}`);
    }
  }
  testsPassed++;

  // Test 4: Mock TTS rejects empty input with typed TtsSynthesisError
  let emptyCaught = false;
  try {
    await mockTts.synthesize({ text: '   ' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'INVALID_INPUT') {
      emptyCaught = true;
    }
  }
  if (!emptyCaught) {
    throw new Error('Test 4 Failed: Expected empty text to throw TtsSynthesisError(INVALID_INPUT)');
  }
  testsPassed++;

  // Test 5: Mock TTS handles timeout simulation hook
  let timeoutCaught = false;
  try {
    await mockTts.synthesize({ text: 'Hello [SIMULATE_TIMEOUT] world' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'TIMEOUT' && err.isRetryable) {
      timeoutCaught = true;
    }
  }
  if (!timeoutCaught) {
    throw new Error('Test 5 Failed: Expected simulated timeout to throw retryable TtsSynthesisError(TIMEOUT)');
  }
  testsPassed++;

  // Test 6: Mock TTS handles provider unavailable simulation hook
  let unavailCaught = false;
  try {
    await mockTts.synthesize({ text: 'Hello [SIMULATE_UNAVAILABLE] world' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'PROVIDER_UNAVAILABLE') {
      unavailCaught = true;
    }
  }
  if (!unavailCaught) {
    throw new Error('Test 6 Failed: Expected simulated unavailable to throw TtsSynthesisError(PROVIDER_UNAVAILABLE)');
  }
  testsPassed++;

  // Test 7: Mock TTS handles AbortSignal cancellation
  const abortCtrl = new AbortController();
  abortCtrl.abort();
  let abortCaught = false;
  try {
    await mockTts.synthesize({ text: sampleScript }, { signal: abortCtrl.signal });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'TIMEOUT') {
      abortCaught = true;
    }
  }
  if (!abortCaught) {
    throw new Error('Test 7 Failed: Expected pre-aborted signal to reject synthesis');
  }
  testsPassed++;

  // =========================================================================
  // 3. Edge TTS Adapter Contracts (Network-Dependent, Best-Effort Profile)
  // =========================================================================
  // Test 8: EdgeTextToSpeechProvider contracts & offline flag
  const edgeTts = new EdgeTextToSpeechProvider({ timeoutMs: 5000 });
  if (edgeTts.providerName !== 'edge-tts' || edgeTts.isOffline !== false) {
    throw new Error('Test 8 Failed: Edge TTS provider metadata must indicate isOffline=false');
  }
  testsPassed++;

  // Test 9: Edge TTS rejects empty text locally before network call
  let edgeEmptyCaught = false;
  try {
    await edgeTts.synthesize({ text: '' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'INVALID_INPUT') {
      edgeEmptyCaught = true;
    }
  }
  if (!edgeEmptyCaught) {
    throw new Error('Test 9 Failed: Expected Edge TTS to reject empty text with INVALID_INPUT');
  }
  testsPassed++;

  // Test 10: Edge TTS rejects pre-aborted signal cleanly without hanging
  const edgeAbortCtrl = new AbortController();
  edgeAbortCtrl.abort();
  let edgeAbortCaught = false;
  try {
    await edgeTts.synthesize({ text: 'Test text' }, { signal: edgeAbortCtrl.signal });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'TIMEOUT') {
      edgeAbortCaught = true;
    }
  }
  if (!edgeAbortCaught) {
    throw new Error('Test 10 Failed: Expected Edge TTS to reject pre-aborted signal');
  }
  testsPassed++;

  // =========================================================================
  // 4. Windows SAPI Adapter Contract & Limitations
  // =========================================================================
  // Test 11: WindowsSapiTextToSpeechProvider contracts & estimated timing profile
  const sapiTts = new WindowsSapiTextToSpeechProvider();
  if (sapiTts.providerName !== 'windows-sapi' || !sapiTts.isOffline) {
    throw new Error('Test 11 Failed: Windows SAPI provider metadata incorrect');
  }
  testsPassed++;

  // Test 12: Windows SAPI rejects empty text
  let sapiEmptyCaught = false;
  try {
    await sapiTts.synthesize({ text: '' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'INVALID_INPUT') {
      sapiEmptyCaught = true;
    }
  }
  if (!sapiEmptyCaught) {
    throw new Error('Test 12 Failed: Expected Windows SAPI to reject empty text');
  }
  testsPassed++;

  // =========================================================================
  // 5. Kinetic Subtitle Generation (Measured Timing)
  // =========================================================================
  const subGen = new KineticSubtitleGenerator();

  // Test 13: Subtitles from verified measured timings group words into cues
  const measuredTimings: WordTiming[] = [
    { word: 'Are', startMs: 200, endMs: 400 },
    { word: 'you', startMs: 400, endMs: 600 },
    { word: 'still', startMs: 600, endMs: 900 },
    { word: 'manually', startMs: 900, endMs: 1400 },
    { word: 'answering', startMs: 1400, endMs: 1900 },
    { word: 'every', startMs: 1900, endMs: 2200 },
    { word: 'single', startMs: 2200, endMs: 2600 },
    { word: 'DM?', startMs: 2600, endMs: 3100 },
  ];

  const subResMeasured = subGen.generateSubtitles({
    scriptBeats: sampleBeats,
    wordTimings: measuredTimings,
    timingSource: 'MEASURED',
    maxWordsPerCue: 4,
  });

  if (
    subResMeasured.cues.length !== 2 ||
    subResMeasured.timingSource !== 'MEASURED' ||
    subResMeasured.cues[0]!.isFallbackTiming !== false ||
    subResMeasured.cues[0]!.startMs !== 200 ||
    subResMeasured.cues[0]!.endMs !== 1400 ||
    subResMeasured.cues[1]!.startMs !== 1400 ||
    subResMeasured.cues[1]!.endMs !== 3100
  ) {
    throw new Error(`Test 13 Failed: Measured subtitle timing incorrect: ${JSON.stringify(subResMeasured)}`);
  }
  testsPassed++;

  // Test 14: Subtitles from mock timings preserve timingSource=MOCK and isFallbackTiming=false
  const subResMock = subGen.generateSubtitles({
    scriptBeats: sampleBeats,
    wordTimings: ttsRes.wordTimings,
    timingSource: 'MOCK',
    maxWordsPerCue: 4,
  });
  if (
    subResMock.cues.length === 0 ||
    subResMock.timingSource !== 'MOCK' ||
    subResMock.cues[0]!.isFallbackTiming !== false
  ) {
    throw new Error(`Test 14 Failed: Mock subtitle timing incorrect: ${JSON.stringify(subResMock)}`);
  }
  testsPassed++;

  // =========================================================================
  // 6. Kinetic Subtitle Generation (Fallback Timing Strategy)
  // =========================================================================
  // Test 15: Subtitles without word timing activate marked fallback timing strategy
  const subResFallback = subGen.generateSubtitles({
    scriptBeats: sampleBeats,
    wordTimings: [],
    timingSource: 'ESTIMATED',
    maxWordsPerCue: 4,
  });

  if (
    subResFallback.timingSource !== 'ESTIMATED' ||
    subResFallback.cues.length === 0 ||
    subResFallback.cues[0]!.isFallbackTiming !== true ||
    subResFallback.warnings.length === 0
  ) {
    throw new Error(`Test 15 Failed: Fallback timing strategy was not properly marked: ${JSON.stringify(subResFallback)}`);
  }
  testsPassed++;

  // Test 16: Fallback timing warning message is explicitly diagnostic
  if (!subResFallback.warnings[0]!.includes('unverified speech timing')) {
    throw new Error('Test 16 Failed: Expected fallback warning to mention unverified speech timing');
  }
  testsPassed++;

  // =========================================================================
  // 7. Subtitle Cue Boundary & Chronological Validation
  // =========================================================================
  // Test 17: Negative start time throws SubtitleTimingValidationError
  let negativeStartCaught = false;
  try {
    validateSubtitleCues([
      { index: 1, startMs: -100, endMs: 500, text: 'Test', words: [], isFallbackTiming: false },
    ]);
  } catch (err: any) {
    if (err instanceof SubtitleTimingValidationError) {
      negativeStartCaught = true;
    }
  }
  if (!negativeStartCaught) {
    throw new Error('Test 17 Failed: Expected negative startMs to throw SubtitleTimingValidationError');
  }
  testsPassed++;

  // Test 18: Zero or inverted duration (endMs <= startMs) throws SubtitleTimingValidationError
  let zeroDurationCaught = false;
  try {
    validateSubtitleCues([
      { index: 1, startMs: 500, endMs: 500, text: 'Test', words: [], isFallbackTiming: false },
    ]);
  } catch (err: any) {
    if (err instanceof SubtitleTimingValidationError) {
      zeroDurationCaught = true;
    }
  }
  if (!zeroDurationCaught) {
    throw new Error('Test 18 Failed: Expected zero duration to throw SubtitleTimingValidationError');
  }
  testsPassed++;

  // Test 19: Disordered cues (cues[1].startMs < cues[0].startMs) throw SubtitleTimingValidationError
  let disorderedCaught = false;
  try {
    validateSubtitleCues([
      { index: 1, startMs: 1000, endMs: 2000, text: 'First', words: [], isFallbackTiming: false },
      { index: 2, startMs: 800, endMs: 1500, text: 'Second', words: [], isFallbackTiming: false },
    ]);
  } catch (err: any) {
    if (err instanceof SubtitleTimingValidationError) {
      disorderedCaught = true;
    }
  }
  if (!disorderedCaught) {
    throw new Error('Test 19 Failed: Expected disordered cues to throw SubtitleTimingValidationError');
  }
  testsPassed++;

  // =========================================================================
  // 8. ASS and SRT Formatting & Safe-Zone Alignment
  // =========================================================================
  // Test 20: ASS output contains 1080x1920 PlayRes and safe-zone margins
  const customSafeZone = {
    topMarginPx: 250,
    bottomMarginPx: 420,
    leftMarginPx: 90,
    rightMarginPx: 150,
  };
  const subResAss = subGen.generateSubtitles({
    scriptBeats: sampleBeats,
    wordTimings: measuredTimings,
    timingSource: 'MEASURED',
    safeZone: customSafeZone,
  });

  if (
    !subResAss.assContent.includes('PlayResX: 1080') ||
    !subResAss.assContent.includes('PlayResY: 1920') ||
    !subResAss.assContent.includes(',90,150,420,1') || // MarginL=90, MarginR=150, MarginV=420
    !subResAss.assContent.includes('Dialogue: 0,0:00:00.20,0:00:01.40,ReelDefault')
  ) {
    throw new Error(`Test 20 Failed: ASS content missing safe-zone or dialogue tags:\n${subResAss.assContent}`);
  }
  testsPassed++;

  // Test 21: SRT output contains sequential index, timestamps, and cue text
  if (
    !subResAss.srtContent.includes('1\n00:00:00,200 --> 00:00:01,400\nAre you still manually') ||
    !subResAss.srtContent.includes('2\n00:00:01,400 --> 00:00:03,100\nanswering every single DM?')
  ) {
    throw new Error(`Test 21 Failed: SRT content formatted incorrectly:\n${subResAss.srtContent}`);
  }
  testsPassed++;

  // Test 22: formatAssTimestamp centisecond precision
  const assTs = formatAssTimestamp(65430); // 1 minute, 5.43 seconds
  if (assTs !== '0:01:05.43') {
    throw new Error(`Test 22 Failed: Expected 0:01:05.43, got ${assTs}`);
  }
  testsPassed++;

  // Test 23: formatSrtTimestamp millisecond precision
  const srtTs = formatSrtTimestamp(65430);
  if (srtTs !== '00:01:05,430') {
    throw new Error(`Test 23 Failed: Expected 00:01:05,430, got ${srtTs}`);
  }
  testsPassed++;

  // Test 24: parseTimestampRange parses valid range and rejects invalid
  const validRange = parseTimestampRange('0:03 - 0:07.500');
  const invalidRange = parseTimestampRange('invalid-range');
  const invertedRange = parseTimestampRange('0:10 - 0:05');
  if (
    !validRange ||
    validRange.startMs !== 3000 ||
    validRange.endMs !== 7500 ||
    invalidRange !== null ||
    invertedRange !== null
  ) {
    throw new Error(`Test 24 Failed: parseTimestampRange produced unexpected results`);
  }
  testsPassed++;

  // =========================================================================
  // 9. DEF-54.3 Hardening: ASS Subtitle Escaping, Braces, Backslashes & Formatting
  // =========================================================================
  // Test 25: DEF-54.3 - literal curly braces escaped as \{ and \} while keeping bold style tags
  if (escapeAssWord('{this}') !== '\\{this\\}') {
    throw new Error('Test 25 Failed: escapeAssWord did not escape braces');
  }
  const bracesCues: SubtitleCue[] = [
    { index: 1, startMs: 0, endMs: 1500, text: 'Check {this} secret tool', words: [], isFallbackTiming: false },
  ];
  const assBraces = buildAssContent(bracesCues, DEFAULT_SAFE_ZONE);
  if (!assBraces.includes('{\\b1}CHECK{\\b0} \\{THIS\\} SECRET TOOL')) {
    throw new Error(`Test 25 Failed: Expected literal braces to be escaped as \\{...\\}, got:\n${assBraces}`);
  }
  testsPassed++;

  // Test 26: DEF-54.3 - literal backslashes disarmed with word-joiner
  if (escapeAssWord('C:\\Tools') !== 'C:\\\u2060Tools') {
    throw new Error('Test 26 Failed: escapeAssWord did not disarm backslash');
  }
  const backslashCues: SubtitleCue[] = [
    { index: 1, startMs: 0, endMs: 1500, text: 'Save to C:\\Tools\\App', words: [], isFallbackTiming: false },
  ];
  const assBackslash = buildAssContent(backslashCues, DEFAULT_SAFE_ZONE);
  if (!assBackslash.includes('C:\\\u2060TOOLS\\\u2060APP')) {
    throw new Error(`Test 26 Failed: Expected backslashes to be disarmed with word-joiner, got:\n${assBackslash}`);
  }
  testsPassed++;

  // Test 27: DEF-54.3 - multiline cues formatted as \N in ASS and \n in SRT
  const multilineCues: SubtitleCue[] = [
    { index: 1, startMs: 0, endMs: 2000, text: 'Top Headline\nBottom Subtitle', words: [], isFallbackTiming: false },
  ];
  const assMultiline = buildAssContent(multilineCues, DEFAULT_SAFE_ZONE);
  const srtMultiline = buildSrtContent(multilineCues);
  if (
    !assMultiline.includes('{\\b1}TOP{\\b0} HEADLINE\\NBOTTOM SUBTITLE') ||
    !srtMultiline.includes('Top Headline\nBottom Subtitle')
  ) {
    throw new Error(`Test 27 Failed: Expected multiline formatting in ASS (\\N) and SRT (\\n), got ASS:\n${assMultiline}\nSRT:\n${srtMultiline}`);
  }
  testsPassed++;

  // Test 28: DEF-54.3 - Unicode emojis, accents, and punctuation preserved
  const unicodeCues: SubtitleCue[] = [
    { index: 1, startMs: 0, endMs: 1500, text: 'Café 🚀 100% (really?!)', words: [], isFallbackTiming: false },
  ];
  const assUnicode = buildAssContent(unicodeCues, DEFAULT_SAFE_ZONE);
  if (
    !assUnicode.includes('CAFÉ') ||
    !assUnicode.includes('🚀') ||
    !assUnicode.includes('(REALLY?!)')
  ) {
    throw new Error(`Test 28 Failed: Expected Unicode characters and punctuation preserved, got:\n${assUnicode}`);
  }
  testsPassed++;

  // =========================================================================
  // 10. DEF-54.4 Hardening: Windows SAPI Timeout, Cleanup & Validation
  // =========================================================================
  // Test 29: DEF-54.4 - Process timeout terminates child and throws TIMEOUT
  let timeoutKilled = false;
  const mockTimeoutSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.stderr = new EventEmitter();
    emitter.kill = (sig?: string) => {
      timeoutKilled = true;
      setImmediate(() => emitter.emit('close', null, sig));
    };
    return emitter;
  };

  const sapiTimeoutProvider = new WindowsSapiTextToSpeechProvider({
    timeoutMs: 50,
    spawnFn: mockTimeoutSpawn as any,
  });
  let sapiTimeoutCaught = false;
  try {
    await sapiTimeoutProvider.synthesize({ text: 'Timeout test' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'TIMEOUT' && timeoutKilled) {
      sapiTimeoutCaught = true;
    }
  }
  if (!sapiTimeoutCaught) {
    throw new Error('Test 29 Failed: Expected process timeout to kill child and throw TIMEOUT error');
  }
  testsPassed++;

  // Test 30: DEF-54.4 - Caller AbortSignal cancellation terminates child and throws TIMEOUT
  let cancelKilled = false;
  const mockAbortSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.stderr = new EventEmitter();
    emitter.kill = (sig?: string) => {
      cancelKilled = true;
      setImmediate(() => emitter.emit('close', null, sig));
    };
    return emitter;
  };

  const sapiAbortProvider = new WindowsSapiTextToSpeechProvider({
    timeoutMs: 5000,
    spawnFn: mockAbortSpawn as any,
  });
  const sapiAbortCtrl = new AbortController();
  setTimeout(() => sapiAbortCtrl.abort(), 20);
  let sapiAbortCaught = false;
  try {
    await sapiAbortProvider.synthesize({ text: 'Abort test' }, { signal: sapiAbortCtrl.signal });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'TIMEOUT' && cancelKilled) {
      sapiAbortCaught = true;
    }
  }
  if (!sapiAbortCaught) {
    throw new Error('Test 30 Failed: Expected AbortSignal to kill child and throw TIMEOUT error');
  }
  testsPassed++;

  // Test 31: DEF-54.4 - Missing PowerShell (ENOENT) throws PROVIDER_UNAVAILABLE
  const mockEnoentSpawn = () => {
    const err: any = new Error('spawn powershell.exe ENOENT');
    err.code = 'ENOENT';
    throw err;
  };
  const sapiEnoentProvider = new WindowsSapiTextToSpeechProvider({
    spawnFn: mockEnoentSpawn as any,
  });
  let enoentCaught = false;
  try {
    await sapiEnoentProvider.synthesize({ text: 'ENOENT test' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'PROVIDER_UNAVAILABLE') {
      enoentCaught = true;
    }
  }
  if (!enoentCaught) {
    throw new Error('Test 31 Failed: Expected missing PowerShell to throw PROVIDER_UNAVAILABLE');
  }
  testsPassed++;

  // Test 32: DEF-54.4 - System.Speech unavailable in stderr throws PROVIDER_UNAVAILABLE
  const mockMissingSpeechSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.stderr = new EventEmitter();
    setImmediate(() => {
      emitter.stderr.emit('data', 'Add-Type: Cannot add type [System.Speech.Synthesis.SpeechSynthesizer]');
      emitter.emit('close', 1);
    });
    return emitter;
  };
  const sapiMissingSpeechProvider = new WindowsSapiTextToSpeechProvider({
    spawnFn: mockMissingSpeechSpawn as any,
  });
  let speechMissingCaught = false;
  try {
    await sapiMissingSpeechProvider.synthesize({ text: 'Speech missing test' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'PROVIDER_UNAVAILABLE') {
      speechMissingCaught = true;
    }
  }
  if (!speechMissingCaught) {
    throw new Error('Test 32 Failed: Expected missing System.Speech to throw PROVIDER_UNAVAILABLE');
  }
  testsPassed++;

  // Test 33: DEF-54.4 - Corrupt non-WAV buffer throws SYNTHESIS_FAILED
  const mockCorruptWavSpawn = (_cmd: string, args: string[]) => {
    const emitter = new EventEmitter() as any;
    emitter.stderr = new EventEmitter();
    const match = args[3]?.match(/SetOutputToWaveFile\('([^']+)'\)/);
    const tmp = match ? match[1] : null;
    setImmediate(async () => {
      if (tmp) await fs.writeFile(tmp, 'corrupt not a valid wav header');
      emitter.emit('close', 0);
    });
    return emitter;
  };
  const sapiCorruptProvider = new WindowsSapiTextToSpeechProvider({
    spawnFn: mockCorruptWavSpawn as any,
  });
  let corruptCaught = false;
  try {
    await sapiCorruptProvider.synthesize({ text: 'Corrupt WAV test' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisError && err.code === 'SYNTHESIS_FAILED' && err.message.includes('WAV')) {
      corruptCaught = true;
    }
  }
  if (!corruptCaught) {
    throw new Error('Test 33 Failed: Expected corrupt WAV header to throw SYNTHESIS_FAILED');
  }
  testsPassed++;

  // Test 34: DEF-54.4 - Valid WAV output parsed and labeled with timingSource=ESTIMATED
  const mockValidWavSpawn = (_cmd: string, args: string[]) => {
    const emitter = new EventEmitter() as any;
    emitter.stderr = new EventEmitter();
    const match = args[3]?.match(/SetOutputToWaveFile\('([^']+)'\)/);
    const tmp = match ? match[1] : null;
    setImmediate(async () => {
      if (tmp) await fs.writeFile(tmp, createSilentWavBuffer(2.0, 44100));
      emitter.emit('close', 0);
    });
    return emitter;
  };
  const sapiValidProvider = new WindowsSapiTextToSpeechProvider({
    spawnFn: mockValidWavSpawn as any,
  });
  const sapiRes = await sapiValidProvider.synthesize({ text: 'Three valid words' });
  if (
    sapiRes.durationMs !== 2000 ||
    sapiRes.timingSource !== 'ESTIMATED' ||
    sapiRes.wordTimings.length !== 3 ||
    sapiRes.wordTimings[0]!.isEstimated !== true
  ) {
    throw new Error(`Test 34 Failed: Valid SAPI WAV output parsed incorrectly: ${JSON.stringify(sapiRes)}`);
  }
  testsPassed++;

  // =========================================================================
  // 11. Phase 3 Stage 1: FfmpegBinaryResolver & MockVideoRenderer
  // =========================================================================
  // Test 35: FfmpegBinaryResolver resolves explicit paths when both files exist
  const explicitResolver = new FfmpegBinaryResolver({
    ffmpegPath: '/custom/bin/ffmpeg.exe',
    ffprobePath: '/custom/bin/ffprobe.exe',
    fileExistsFn: async () => true,
  });
  const resExplicit = await explicitResolver.resolveBinaries();
  if (
    !resExplicit.ffmpegPath.includes('ffmpeg.exe') ||
    !resExplicit.ffprobePath.includes('ffprobe.exe') ||
    resExplicit.source !== 'EXPLICIT'
  ) {
    throw new Error(`Test 35 Failed: Explicit resolver failed: ${JSON.stringify(resExplicit)}`);
  }
  testsPassed++;

  // Test 36: FfmpegBinaryResolver throws BINARY_NOT_FOUND when explicit path is missing
  const missingExplicitResolver = new FfmpegBinaryResolver({
    ffmpegPath: '/missing/ffmpeg.exe',
    ffprobePath: '/valid/ffprobe.exe',
    fileExistsFn: async (p) => p.includes('valid'),
  });
  let missingExplicitCaught = false;
  try {
    await missingExplicitResolver.resolveBinaries();
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'BINARY_NOT_FOUND') {
      missingExplicitCaught = true;
    }
  }
  if (!missingExplicitCaught) {
    throw new Error('Test 36 Failed: Expected missing explicit path to throw VideoRenderError(BINARY_NOT_FOUND)');
  }
  testsPassed++;

  // Test 37: FfmpegBinaryResolver resolves paths from environment variables (FFMPEG_PATH, FFPROBE_PATH)
  const envResolver = new FfmpegBinaryResolver({
    env: {
      FFMPEG_PATH: '/env/bin/ffmpeg',
      FFPROBE_PATH: '/env/bin/ffprobe',
    },
    fileExistsFn: async (p) => p.startsWith('/env'),
  });
  const resEnv = await envResolver.resolveBinaries();
  if (
    resEnv.source !== 'ENV' ||
    !resEnv.ffmpegPath.includes('ffmpeg') ||
    !resEnv.ffprobePath.includes('ffprobe')
  ) {
    throw new Error(`Test 37 Failed: ENV resolver failed: ${JSON.stringify(resEnv)}`);
  }
  testsPassed++;

  // Test 38: FfmpegBinaryResolver resolves paths from system PATH lookup
  const pathResolver = new FfmpegBinaryResolver({
    env: {},
    pathLookupFn: async (name) => `/usr/local/bin/${name}`,
    fileExistsFn: async (p) => p.startsWith('/usr/local/bin'),
  });
  const resPath = await pathResolver.resolveBinaries();
  if (resPath.source !== 'SYSTEM_PATH') {
    throw new Error(`Test 38 Failed: SYSTEM_PATH resolver failed: ${JSON.stringify(resPath)}`);
  }
  testsPassed++;

  // Test 39: FfmpegBinaryResolver resolves paths from project-local .infloura/bin fallback
  const localResolver = new FfmpegBinaryResolver({
    projectRoot: '/test/workspace',
    env: {},
    pathLookupFn: async () => null,
    fileExistsFn: async (p) => p.includes('.infloura'),
  });
  const resLocal = await localResolver.resolveBinaries();
  if (resLocal.source !== 'PROJECT_LOCAL') {
    throw new Error(`Test 39 Failed: PROJECT_LOCAL resolver failed: ${JSON.stringify(resLocal)}`);
  }
  testsPassed++;

  // Test 40: FfmpegBinaryResolver throws BINARY_NOT_FOUND with diagnostic hint when both binaries are missing
  const unresolvableResolver = new FfmpegBinaryResolver({
    env: {},
    pathLookupFn: async () => null,
    fileExistsFn: async () => false,
  });
  let unresolvableCaught = false;
  try {
    await unresolvableResolver.resolveBinaries();
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'BINARY_NOT_FOUND' &&
      err.diagnosticHint &&
      err.diagnosticHint.includes('Gyan.FFmpeg')
    ) {
      unresolvableCaught = true;
    }
  }
  if (!unresolvableCaught) {
    throw new Error('Test 40 Failed: Expected unresolvable binaries to throw VideoRenderError with diagnostic hint');
  }
  testsPassed++;

  // Test 41: FfmpegBinaryResolver throws BINARY_NOT_FOUND when FFmpeg is found but FFprobe is missing
  const partialResolver = new FfmpegBinaryResolver({
    env: {},
    pathLookupFn: async (name) => (name === 'ffmpeg' ? '/usr/bin/ffmpeg' : null),
    fileExistsFn: async (p) => p.includes('ffmpeg') && !p.includes('ffprobe'),
  });
  let partialCaught = false;
  try {
    await partialResolver.resolveBinaries();
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'BINARY_NOT_FOUND' &&
      err.message.includes('FFprobe')
    ) {
      partialCaught = true;
    }
  }
  if (!partialCaught) {
    throw new Error('Test 41 Failed: Expected missing FFprobe to throw VideoRenderError mentioning FFprobe');
  }
  testsPassed++;

  // Test 42: FfmpegBinaryResolver.checkAvailability() returns clean status object without throwing
  const availFail = await unresolvableResolver.checkAvailability();
  const availPass = await explicitResolver.checkAvailability();
  if (availFail.isAvailable !== false || !availFail.error || availPass.isAvailable !== true || !availPass.binaries) {
    throw new Error(`Test 42 Failed: checkAvailability produced unexpected result: ${JSON.stringify({ availFail, availPass })}`);
  }
  testsPassed++;

  // Test 43: MockVideoRenderer contracts, input validation, and rendering result
  const mockRenderer = new MockVideoRenderer();
  if (
    mockRenderer.rendererName !== 'mock-video-renderer' ||
    !mockRenderer.isAvailable ||
    mockRenderer.isMock !== true
  ) {
    throw new Error('Test 43 Failed: MockVideoRenderer metadata incorrect');
  }

  // Test empty audio buffer rejection
  let emptyAudioCaught = false;
  try {
    await mockRenderer.render({
      audioBuffer: Buffer.alloc(0),
      audioFormat: 'wav',
      assSubtitles: '[Script Info]\n',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'UNSUPPORTED_CONFIGURATION') {
      emptyAudioCaught = true;
    }
  }
  if (!emptyAudioCaught) {
    throw new Error('Test 43 Failed: Expected empty audio buffer to throw UNSUPPORTED_CONFIGURATION');
  }

  // Test successful render output
  const renderRes = await mockRenderer.render({
    audioBuffer: createSilentWavBuffer(3.0, 44100),
    audioFormat: 'wav',
    assSubtitles: '[Script Info]\nTitle: Test\n',
    durationMs: 3000,
    canvas: { width: 1080, height: 1920, fps: 30 },
  });
  if (
    renderRes.format !== 'mp4' ||
    renderRes.dimensions.width !== 1080 ||
    renderRes.dimensions.height !== 1920 ||
    renderRes.fps !== 30 ||
    renderRes.durationMs !== 3000 ||
    renderRes.codecs.video !== 'h264' ||
    renderRes.codecs.audio !== 'aac' ||
    renderRes.isMock !== true
  ) {
    throw new Error(`Test 43 Failed: Mock render result invalid: ${JSON.stringify(renderRes)}`);
  }
  testsPassed++;

  // Test 44: MockVideoRenderer handles timeout simulation, failure simulation, and AbortSignal cancellation
  let simTimeoutCaught = false;
  try {
    await mockRenderer.render({
      audioBuffer: createSilentWavBuffer(1.0, 44100),
      audioFormat: 'wav',
      assSubtitles: '[Script Info]\n[SIMULATE_TIMEOUT]',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'TIMEOUT') {
      simTimeoutCaught = true;
    }
  }
  if (!simTimeoutCaught) {
    throw new Error('Test 44 Failed: Expected [SIMULATE_TIMEOUT] to throw TIMEOUT');
  }

  let simFailCaught = false;
  try {
    await mockRenderer.render({
      audioBuffer: createSilentWavBuffer(1.0, 44100),
      audioFormat: 'wav',
      assSubtitles: '[Script Info]\n[SIMULATE_RENDER_FAIL]',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'RENDER_FAILED') {
      simFailCaught = true;
    }
  }
  if (!simFailCaught) {
    throw new Error('Test 44 Failed: Expected [SIMULATE_RENDER_FAIL] to throw RENDER_FAILED');
  }

  const cancelCtrl = new AbortController();
  cancelCtrl.abort();
  let simCancelCaught = false;
  try {
    await mockRenderer.render(
      {
        audioBuffer: createSilentWavBuffer(1.0, 44100),
        audioFormat: 'wav',
        assSubtitles: '[Script Info]\n',
      },
      { signal: cancelCtrl.signal }
    );
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'CANCELLED') {
      simCancelCaught = true;
    }
  }
  if (!simCancelCaught) {
    throw new Error('Test 44 Failed: Expected pre-aborted signal to throw CANCELLED');
  }
  testsPassed++;

  // Test 45: AUD-54.2 - FfmpegBinaryResolver rejects directories (including when directory matches binary name)
  const tempTestDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-dir-test-'));
  const subDirPathMatchingBinary = path.join(tempTestDir, 'ffmpeg.exe');
  await fs.mkdir(subDirPathMatchingBinary); // directory named ffmpeg.exe!

  const validFilePath = path.join(tempTestDir, 'ffprobe.exe');
  await fs.writeFile(validFilePath, 'executable content');

  const dirTestResolver = new FfmpegBinaryResolver({
    ffmpegPath: subDirPathMatchingBinary,
    ffprobePath: validFilePath,
  });

  let dirRejected = false;
  try {
    await dirTestResolver.resolveBinaries();
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'BINARY_NOT_FOUND') {
      dirRejected = true;
    }
  }

  // Cleanup temp directory
  await fs.rm(tempTestDir, { recursive: true, force: true });

  if (!dirRejected) {
    throw new Error('Test 45 Failed: Expected directory path matching binary name to be rejected by resolver');
  }
  testsPassed++;

  // Test 46: AUD-54.3 - Case-insensitive PATH, PATHEXT, and direct ENV variable lookup
  const tempEnvDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-env-test-'));
  const isWin = process.platform === 'win32';
  const binaryFileName = isWin ? 'ffmpeg.exe' : 'ffmpeg';
  await fs.writeFile(path.join(tempEnvDir, binaryFileName), 'dummy binary');

  // A. Lowercase 'path' and 'pathext' in environment table
  const lowercaseResolver = new FfmpegBinaryResolver({
    env: {
      path: tempEnvDir,
      pathext: '.exe;.cmd',
    },
  });
  const foundInPath = await (lowercaseResolver as any).pathLookupFn('ffmpeg');
  if (!foundInPath || !foundInPath.includes(tempEnvDir)) {
    await fs.rm(tempEnvDir, { recursive: true, force: true });
    throw new Error(`Test 46 Failed: Expected defaultPathLookup to find binary using lowercase 'path' and 'pathext', got: ${foundInPath}`);
  }

  // B. Mixed-case env variable resolution for FFMPEG_PATH and FFPROBE_PATH
  const mixedCaseResolver = new FfmpegBinaryResolver({
    env: {
      ffmpeg_path: path.join(tempEnvDir, binaryFileName),
      Ffprobe_Path: path.join(tempEnvDir, binaryFileName),
    },
  });
  const mixedRes = await mixedCaseResolver.resolveBinaries();
  if (mixedRes.source !== 'ENV' || !mixedRes.ffmpegPath || !mixedRes.ffprobePath) {
    await fs.rm(tempEnvDir, { recursive: true, force: true });
    throw new Error(`Test 46 Failed: Expected mixed-case FFMPEG_PATH/FFPROBE_PATH to resolve via ENV source, got: ${JSON.stringify(mixedRes)}`);
  }

  await fs.rm(tempEnvDir, { recursive: true, force: true });
  testsPassed++;

  // =========================================================================
  // 12. Phase 3 Stage 2: Filtergraph Builder, Probe & Real FFmpeg Renderer
  // =========================================================================

  // Test 47: Filtergraph Argument Builder and Path Escaping
  const fgArgs = buildReelFiltergraphArguments({
    audioFilePath: '/tmp/audio.wav',
    subtitleFilePath: 'subtitles.ass',
    outputFilePath: '/tmp/output.mp4',
    width: 1080,
    height: 1920,
    fps: 30,
    durationSeconds: 3.5,
    backgroundColorHex: '#0f172a',
    useRelativeSubtitlePath: true,
  });

  if (
    !fgArgs.includes('color=c=0x0f172a:s=1080x1920:r=30:d=4.50') ||
    !fgArgs.includes('[0:v]ass=subtitles.ass[v]') ||
    !fgArgs.includes('-shortest') ||
    !fgArgs.includes('libx264') ||
    !fgArgs.includes('aac') ||
    !fgArgs.includes('/tmp/output.mp4')
  ) {
    throw new Error(`Test 47 Failed: Filtergraph argument array invalid: ${JSON.stringify(fgArgs)}`);
  }

  // Path escaping check for Windows drive letters and special characters (DEF-54.2.1)
  const escapedWinPath = escapeFilterPath('C:\\Users\\John Doe\\subtitles.ass');
  const escapedSpecial = escapeFilterPath('C:\\path[1],2;3\'4.ass');
  if (
    escapedWinPath !== 'C\\:/Users/John\\ Doe/subtitles.ass' ||
    escapedSpecial !== 'C\\:/path\\[1\\]\\,2\\;3\\\'4.ass'
  ) {
    throw new Error(`Test 47 Failed: Path escaping failed: ${JSON.stringify({ escapedWinPath, escapedSpecial })}`);
  }
  testsPassed++;

  // Test 48: Filtergraph Input Validation
  let badCanvasCaught = false;
  try {
    buildReelFiltergraphArguments({
      audioFilePath: 'a.wav',
      subtitleFilePath: 's.ass',
      outputFilePath: 'o.mp4',
      width: 1920,
      height: 1080, // horizontal
      fps: 30,
      durationSeconds: 5,
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'UNSUPPORTED_CONFIGURATION') {
      badCanvasCaught = true;
    }
  }

  let badDurationCaught = false;
  try {
    buildReelFiltergraphArguments({
      audioFilePath: 'a.wav',
      subtitleFilePath: 's.ass',
      outputFilePath: 'o.mp4',
      width: 1080,
      height: 1920,
      fps: 30,
      durationSeconds: 65, // > 60 seconds
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'UNSUPPORTED_CONFIGURATION') {
      badDurationCaught = true;
    }
  }

  if (!badCanvasCaught || !badDurationCaught) {
    throw new Error('Test 48 Failed: Expected invalid canvas and duration to be rejected');
  }
  testsPassed++;

  // Test 49: FFprobe Output Parser & Validation Success
  const mockValidProbeOutput = JSON.stringify({
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '3.000000',
      size: '524288',
    },
    streams: [
      {
        codec_type: 'video',
        codec_name: 'h264',
        width: 1080,
        height: 1920,
        r_frame_rate: '30/1',
        duration: '3.000000',
      },
      {
        codec_type: 'audio',
        codec_name: 'aac',
        sample_rate: '44100',
        channels: 2,
        duration: '3.000000',
      },
    ],
  });

  const mockProbeSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = () => {};
    setImmediate(() => {
      emitter.stdout.emit('data', Buffer.from(mockValidProbeOutput));
      emitter.emit('close', 0);
    });
    return emitter;
  };

  const probedMeta = await probeMediaFile('/mock/output.mp4', '/bin/ffprobe', {
    spawnFn: mockProbeSpawn as any,
    expectedDurationMs: 3000,
    expectedWidth: 1080,
    expectedHeight: 1920,
  });

  if (
    probedMeta.durationMs !== 3000 ||
    probedMeta.sizeBytes !== 524288 ||
    probedMeta.videoStream?.codecName !== 'h264' ||
    probedMeta.videoStream?.width !== 1080 ||
    probedMeta.videoStream?.height !== 1920 ||
    probedMeta.audioStream?.codecName !== 'aac'
  ) {
    throw new Error(`Test 49 Failed: Probed metadata mismatch: ${JSON.stringify(probedMeta)}`);
  }
  testsPassed++;

  // Test 50: FFprobe Metadata Validation Failures
  const createMockProbeSpawner = (outputJson: string, exitCode = 0) => {
    return () => {
      const emitter = new EventEmitter() as any;
      emitter.stdout = new EventEmitter();
      emitter.stderr = new EventEmitter();
      emitter.kill = () => {};
      setImmediate(() => {
        emitter.stdout.emit('data', Buffer.from(outputJson));
        emitter.emit('close', exitCode);
      });
      return emitter;
    };
  };

  // 50a. Malformed JSON
  let malformedCaught = false;
  try {
    await probeMediaFile('/mock/test.mp4', '/bin/ffprobe', {
      spawnFn: createMockProbeSpawner('not json') as any,
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'INVALID_METADATA') {
      malformedCaught = true;
    }
  }

  // 50b. Missing video stream
  let missingVideoCaught = false;
  try {
    await probeMediaFile('/mock/test.mp4', '/bin/ffprobe', {
      spawnFn: createMockProbeSpawner(JSON.stringify({ format: { duration: '3.0' }, streams: [{ codec_type: 'audio', codec_name: 'aac' }] })) as any,
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'INVALID_METADATA' && err.message.includes('video stream')) {
      missingVideoCaught = true;
    }
  }

  // 50c. Duration mismatch beyond tolerance
  let durationMismatchCaught = false;
  try {
    await probeMediaFile('/mock/test.mp4', '/bin/ffprobe', {
      spawnFn: createMockProbeSpawner(mockValidProbeOutput) as any,
      expectedDurationMs: 1500, // probed is 3000ms, tolerance is 500ms
      allowedDurationToleranceMs: 500,
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'INVALID_METADATA' && err.message.includes('tolerance')) {
      durationMismatchCaught = true;
    }
  }

  if (!malformedCaught || !missingVideoCaught || !durationMismatchCaught) {
    throw new Error('Test 50 Failed: Expected probe validation failure cases to throw INVALID_METADATA');
  }
  testsPassed++;

  // Test 51: FfmpegVideoRenderer Success Path (Injected Seams)
  const mockSuccessSpawn = (command: string, args: string[]) => {
    const emitter = new EventEmitter() as any;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = () => {};

    if (command.includes('ffprobe') || args.includes('-print_format')) {
      setImmediate(() => {
        emitter.stdout.emit('data', Buffer.from(mockValidProbeOutput));
        emitter.emit('close', 0);
      });
    } else {
      // FFmpeg rendering: write dummy file to the output target
      const outPath = args[args.length - 1];
      setImmediate(async () => {
        if (outPath) {
          try {
            await fs.writeFile(outPath, Buffer.from('mock mp4 stream data bytes for test'));
          } catch {
            // ignore
          }
        }
        emitter.emit('close', 0);
      });
    }
    return emitter;
  };

  const mockResolver = {
    resolveBinaries: async () => ({
      ffmpegPath: '/mock/bin/ffmpeg.exe',
      ffprobePath: '/mock/bin/ffprobe.exe',
      source: 'EXPLICIT' as const,
    }),
    checkAvailability: async () => ({
      isAvailable: true,
      binaries: {
        ffmpegPath: '/mock/bin/ffmpeg.exe',
        ffprobePath: '/mock/bin/ffprobe.exe',
        source: 'EXPLICIT' as const,
      },
    }),
  };

  const realRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockSuccessSpawn as any,
    timeoutMs: 5000,
  });

  if (realRenderer.isMock !== false || realRenderer.rendererName !== 'ffmpeg-video-renderer' || !realRenderer.isAvailable) {
    throw new Error('Test 51 Failed: FfmpegVideoRenderer metadata mismatch');
  }

  const renderResult = await realRenderer.render({
    audioBuffer: createSilentWavBuffer(3.0, 44100),
    audioFormat: 'wav',
    assSubtitles: '[Script Info]\nTitle: Test\n',
    durationMs: 3000,
    canvas: { width: 1080, height: 1920, fps: 30 },
  });

  if (
    renderResult.isMock !== false ||
    renderResult.format !== 'mp4' ||
    renderResult.durationMs !== 3000 ||
    renderResult.dimensions.width !== 1080 ||
    renderResult.dimensions.height !== 1920 ||
    renderResult.codecs.video !== 'h264' ||
    renderResult.codecs.audio !== 'aac' ||
    renderResult.fileSizeBytes <= 0
  ) {
    throw new Error(`Test 51 Failed: Render result invalid: ${JSON.stringify(renderResult)}`);
  }
  testsPassed++;

  // Test 52: FfmpegVideoRenderer Failure Handling & Bounded Stderr
  const mockFailSpawn = (_command: string, _args: string[]) => {
    const emitter = new EventEmitter() as any;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = () => {};

    setImmediate(() => {
      emitter.stderr.emit('data', Buffer.from('Error initializing output stream: Unknown encoder libx264'));
      emitter.emit('close', 1);
    });
    return emitter;
  };

  const failingRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockFailSpawn as any,
  });

  let renderFailCaught = false;
  try {
    await failingRenderer.render({
      audioBuffer: createSilentWavBuffer(2.0, 44100),
      audioFormat: 'wav',
      assSubtitles: '[Script Info]\n',
      durationMs: 2000,
    });
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'RENDER_FAILED' &&
      err.message.includes('Unknown encoder libx264')
    ) {
      renderFailCaught = true;
    }
  }

  if (!renderFailCaught) {
    throw new Error('Test 52 Failed: Expected FFmpeg non-zero exit to throw RENDER_FAILED with stderr diagnostic');
  }
  testsPassed++;

  // Test 53: FfmpegVideoRenderer Timeout Protection
  let renderTimeoutKilled = false;
  const mockRenderTimeoutSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = (sig?: string) => {
      renderTimeoutKilled = true;
      setImmediate(() => emitter.emit('close', null, sig));
    };
    return emitter;
  };

  const timeoutRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockRenderTimeoutSpawn as any,
    timeoutMs: 30, // fast timeout
  });

  let renderTimeoutCaught = false;
  try {
    await timeoutRenderer.render({
      audioBuffer: createSilentWavBuffer(2.0, 44100),
      audioFormat: 'wav',
      assSubtitles: '[Script Info]\n',
      durationMs: 2000,
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'TIMEOUT' && renderTimeoutKilled) {
      renderTimeoutCaught = true;
    }
  }

  if (!renderTimeoutCaught) {
    throw new Error('Test 53 Failed: Expected timeout to kill child process and throw TIMEOUT error');
  }
  testsPassed++;

  // Test 54: FfmpegVideoRenderer AbortSignal Cancellation
  let renderCancelKilled = false;
  const mockRenderCancelSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = (sig?: string) => {
      renderCancelKilled = true;
      setImmediate(() => emitter.emit('close', null, sig));
    };
    return emitter;
  };

  const cancelRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockRenderCancelSpawn as any,
    timeoutMs: 10000,
  });

  const renderAbortCtrl = new AbortController();
  setTimeout(() => renderAbortCtrl.abort(), 20);

  let renderCancelCaught = false;
  try {
    await cancelRenderer.render(
      {
        audioBuffer: createSilentWavBuffer(2.0, 44100),
        audioFormat: 'wav',
        assSubtitles: '[Script Info]\n',
        durationMs: 2000,
      },
      { signal: renderAbortCtrl.signal }
    );
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'CANCELLED' && renderCancelKilled) {
      renderCancelCaught = true;
    }
  }

  if (!renderCancelCaught) {
    throw new Error('Test 54 Failed: Expected AbortSignal to kill child process and throw CANCELLED error');
  }
  testsPassed++;

  // Test 55: Physical Media Verification Guard (verifyPhysicalMediaAsset)
  const tempVerifyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-verify-'));
  const tempVerifyFile = path.join(tempVerifyDir, 'test_media.mp4');
  const dummyMediaContent = createSyntheticMp4Buffer({ durationSeconds: 15 });
  await fs.writeFile(tempVerifyFile, dummyMediaContent);
  const correctHash = crypto.createHash('sha256').update(dummyMediaContent).digest('hex');

  const validRealAsset: RenderedMediaAsset = {
    assetId: 'ast_real_001',
    mediaType: 'VIDEO_REEL',
    storageMode: 'LOCAL_FILE',
    filePath: tempVerifyFile,
    localPreviewUrl: '/v1/media/reels/test.mp4',
    publicMediaUrl: null,
    durationSeconds: 15,
    dimensions: { width: 1080, height: 1920 },
    fps: 30,
    codec: { video: 'h264', audio: 'aac' },
    sha256Hash: correctHash,
    fileSizeBytes: dummyMediaContent.length,
    renderedAt: new Date().toISOString(),
    rendererEngine: 'ffmpeg',
    isMock: false,
    safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
  };

  // 55a. Valid physical asset passes
  const verifyPass = await verifyPhysicalMediaAsset(validRealAsset);
  if (!verifyPass.isValid) {
    await fs.rm(tempVerifyDir, { recursive: true, force: true });
    throw new Error(`Test 55 Failed: Expected valid physical asset to pass verification: ${verifyPass.error}`);
  }

  // 55b. Mock asset is rejected
  const verifyMockFail = await verifyPhysicalMediaAsset({ ...validRealAsset, isMock: true });
  if (verifyMockFail.isValid || !verifyMockFail.error?.includes('mock')) {
    await fs.rm(tempVerifyDir, { recursive: true, force: true });
    throw new Error('Test 55 Failed: Expected asset with isMock=true to fail physical verification');
  }

  // 55c. Mock rendererEngine is rejected
  const verifyMockEngine = await verifyPhysicalMediaAsset({ ...validRealAsset, rendererEngine: 'mock-video-renderer' });
  if (verifyMockEngine.isValid) {
    await fs.rm(tempVerifyDir, { recursive: true, force: true });
    throw new Error('Test 55 Failed: Expected mock-video-renderer to fail physical verification');
  }

  // 55d. Size mismatch is rejected
  const verifySizeFail = await verifyPhysicalMediaAsset({ ...validRealAsset, fileSizeBytes: 999999 });
  if (verifySizeFail.isValid || !verifySizeFail.error?.includes('size mismatch')) {
    await fs.rm(tempVerifyDir, { recursive: true, force: true });
    throw new Error('Test 55 Failed: Expected size mismatch to fail physical verification');
  }

  // 55e. SHA-256 hash mismatch is rejected
  const verifyHashFail = await verifyPhysicalMediaAsset({ ...validRealAsset, sha256Hash: '0'.repeat(64) });
  if (verifyHashFail.isValid || !verifyHashFail.error?.includes('hash mismatch')) {
    await fs.rm(tempVerifyDir, { recursive: true, force: true });
    throw new Error('Test 55 Failed: Expected hash mismatch to fail physical verification');
  }

  // 55f. Missing physical file is rejected
  const verifyMissingFile = await verifyPhysicalMediaAsset({ ...validRealAsset, filePath: '/nonexistent/file.mp4' });
  if (verifyMissingFile.isValid || !verifyMissingFile.error?.includes('inaccessible')) {
    await fs.rm(tempVerifyDir, { recursive: true, force: true });
    throw new Error('Test 55 Failed: Expected missing file to fail physical verification');
  }

  await fs.rm(tempVerifyDir, { recursive: true, force: true });
  testsPassed++;

  // Test 56: Binary Availability Resolution (structured detection without unhandled failure)
  const systemResolver = new FfmpegBinaryResolver();
  const hostAvail = await systemResolver.checkAvailability();
  if (typeof hostAvail.isAvailable !== 'boolean') {
    throw new Error(`Test 56 Failed: Expected boolean isAvailable flag, got ${JSON.stringify(hostAvail)}`);
  }
  testsPassed++;

  // =========================================================================
  // 13. Phase 3 Stage 2.1: Targeted Defect Regression Tests (DEF-54.2.1 - DEF-54.2.4)
  // =========================================================================

  // Test 57: DEF-54.2.3 - Temporary Workspace Cleanup with Custom Output Path
  const customTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-reg57-temp-'));
  const customCallerDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-reg57-caller-'));
  const customOutPath = path.join(customCallerDir, 'my_custom_reel.mp4');

  const mockReg57Spawn = (command: string, args: string[]) => {
    const emitter = new EventEmitter() as any;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = () => {};

    if (command.includes('ffprobe') || args.includes('-print_format')) {
      setImmediate(() => {
        emitter.stdout.emit('data', Buffer.from(mockValidProbeOutput));
        emitter.emit('close', 0);
      });
    } else {
      const targetOut = args[args.length - 1];
      setImmediate(async () => {
        if (targetOut) {
          await fs.writeFile(targetOut, Buffer.from('rendered-dummy-mp4-data-57'));
        }
        emitter.emit('close', 0);
      });
    }
    return emitter;
  };

  const reg57Renderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockReg57Spawn as any,
    tempBaseDir: customTempDir,
  });

  const reg57Result = await reg57Renderer.render({
    audioBuffer: createSilentWavBuffer(3.0, 44100),
    audioFormat: 'wav',
    assSubtitles: '[Script Info]\n',
    durationMs: 3000,
    outputFilePath: customOutPath,
  });

  // Verify custom file exists and was preserved
  const callerFileStat = await fs.stat(customOutPath);
  if (!callerFileStat.isFile() || reg57Result.outputFilePath !== customOutPath) {
    throw new Error('Test 57 Failed: Custom output file was not preserved at caller path');
  }

  // Verify temporary workspace directory inside customTempDir was cleaned up
  const remainingWorkDirs = await fs.readdir(customTempDir);
  if (remainingWorkDirs.length !== 0) {
    throw new Error(`Test 57 Failed: Temporary workspace leaked on custom output: ${JSON.stringify(remainingWorkDirs)}`);
  }

  await fs.rm(customCallerDir, { recursive: true, force: true });
  await fs.rm(customTempDir, { recursive: true, force: true });
  testsPassed++;

  // Test 58: DEF-54.2.1 - Advanced Path Escaping & Space Handling in Relative and Absolute Subtitle Paths
  const winSpacePath = escapeFilterPath('C:\\Program Files\\Infloura Engine\\sub titles [v1], 2;3\'s.ass');
  const expectedWinEscaped = 'C\\:/Program\\ Files/Infloura\\ Engine/sub\\ titles\\ \\[v1\\]\\,\\ 2\\;3\\\'s.ass';
  if (winSpacePath !== expectedWinEscaped) {
    throw new Error(`Test 58 Failed: Expected "${expectedWinEscaped}", got "${winSpacePath}"`);
  }

  // Verify relative subtitle path with spaces is properly escaped in buildReelFiltergraphArguments
  const fgRelativeArgs = buildReelFiltergraphArguments({
    audioFilePath: 'audio.wav',
    subtitleFilePath: 'my reel subtitles [beat 1].ass',
    outputFilePath: 'out.mp4',
    width: 1080,
    height: 1920,
    fps: 30,
    durationSeconds: 5,
    useRelativeSubtitlePath: true,
  });
  if (!fgRelativeArgs.includes('[0:v]ass=my\\ reel\\ subtitles\\ \\[beat\\ 1\\].ass[v]')) {
    throw new Error(`Test 58 Failed: Relative subtitle path with spaces was not escaped in filter argument: ${JSON.stringify(fgRelativeArgs)}`);
  }
  testsPassed++;

  // Test 59: DEF-54.2.4 - Process Lifecycle Deadlock Prevention on Error Without Close
  let errorSpawnTerminated = false;
  const mockErrorNoCloseSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = (_sig?: string) => {
      errorSpawnTerminated = true;
    };
    setImmediate(() => {
      // Intentionally emit error WITHOUT emitting close
      emitter.emit('error', new Error('Simulated spawn error without close event'));
    });
    return emitter;
  };

  const errorNoCloseRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockErrorNoCloseSpawn as any,
  });

  let errorNoCloseCaught = false;
  try {
    await errorNoCloseRenderer.render({
      audioBuffer: createSilentWavBuffer(2.0, 44100),
      audioFormat: 'wav',
      assSubtitles: '[Script Info]\n',
      durationMs: 2000,
    });
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'RENDER_FAILED' &&
      err.message.includes('Simulated spawn error without close event') &&
      errorSpawnTerminated
    ) {
      errorNoCloseCaught = true;
    }
  }

  if (!errorNoCloseCaught) {
    throw new Error('Test 59 Failed: Expected child error without close to terminate deterministically and kill child');
  }
  testsPassed++;

  // Test 60: DEF-54.2.2a - Probe Rejects Unsupported Video Codec
  const mockVp9ProbeOutput = JSON.stringify({
    format: { format_name: 'webm', duration: '3.000000', size: '524288' },
    streams: [
      { codec_type: 'video', codec_name: 'vp9', width: 1080, height: 1920, duration: '3.000000' },
      { codec_type: 'audio', codec_name: 'aac', duration: '3.000000' },
    ],
  });
  let badVideoCodecCaught = false;
  try {
    await probeMediaFile('/mock/test.mp4', '/bin/ffprobe', {
      spawnFn: createMockProbeSpawner(mockVp9ProbeOutput) as any,
    });
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'INVALID_METADATA' &&
      err.message.includes('video codec') &&
      err.message.includes('vp9')
    ) {
      badVideoCodecCaught = true;
    }
  }
  if (!badVideoCodecCaught) {
    throw new Error('Test 60 Failed: Expected non-H264 video codec to be rejected with INVALID_METADATA');
  }
  testsPassed++;

  // Test 61: DEF-54.2.2b - Probe Rejects Unsupported Audio Codec
  const mockOpusProbeOutput = JSON.stringify({
    format: { format_name: 'mov,mp4', duration: '3.000000', size: '524288' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, duration: '3.000000' },
      { codec_type: 'audio', codec_name: 'opus', duration: '3.000000' },
    ],
  });
  let badAudioCodecCaught = false;
  try {
    await probeMediaFile('/mock/test.mp4', '/bin/ffprobe', {
      spawnFn: createMockProbeSpawner(mockOpusProbeOutput) as any,
    });
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'INVALID_METADATA' &&
      err.message.includes('audio codec') &&
      err.message.includes('opus')
    ) {
      badAudioCodecCaught = true;
    }
  }
  if (!badAudioCodecCaught) {
    throw new Error('Test 61 Failed: Expected non-AAC audio codec to be rejected with INVALID_METADATA');
  }
  testsPassed++;

  // Test 62: DEF-54.2.2c - Probe Handles "N/A" Format Duration & Stream Fallback
  // 62a: Format duration "N/A" with valid video stream duration succeeds via fallback
  const mockNaProbeWithStream = JSON.stringify({
    format: { format_name: 'mov,mp4', duration: 'N/A', size: '524288' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, duration: '3.500000' },
      { codec_type: 'audio', codec_name: 'aac', duration: '3.500000' },
    ],
  });
  const naProbedResult = await probeMediaFile('/mock/test.mp4', '/bin/ffprobe', {
    spawnFn: createMockProbeSpawner(mockNaProbeWithStream) as any,
    expectedDurationMs: 3500,
  });
  if (naProbedResult.durationMs !== 3500) {
    throw new Error(`Test 62 Failed: Expected stream duration fallback of 3500ms, got ${naProbedResult.durationMs}`);
  }

  // 62b: Format duration "N/A" without any stream duration fails with INVALID_METADATA
  const mockNaProbeNoStream = JSON.stringify({
    format: { format_name: 'mov,mp4', duration: 'N/A', size: '524288' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920 },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
  });
  let naNoStreamCaught = false;
  try {
    await probeMediaFile('/mock/test.mp4', '/bin/ffprobe', {
      spawnFn: createMockProbeSpawner(mockNaProbeNoStream) as any,
    });
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'INVALID_METADATA' &&
      err.message.includes('duration')
    ) {
      naNoStreamCaught = true;
    }
  }
  if (!naNoStreamCaught) {
    throw new Error('Test 62 Failed: Expected "N/A" format duration with missing stream duration to throw INVALID_METADATA');
  }
  testsPassed++;

  // =========================================================================
  // 14. Phase 3 Stage 2.2: Process Closure & Cleanup Race Tests (DEF-54.2.5)
  // =========================================================================

  // Test 63: DEF-54.2.5a - Spawn Failure (Process never spawned) cleans up immediately
  const customTempDir63 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-reg63-'));
  const mockSpawnFailure = () => {
    throw new Error('spawn ENOENT: ffmpeg not found in PATH');
  };
  const spawnFailRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockSpawnFailure as any,
    tempBaseDir: customTempDir63,
  });

  let spawnFailCaught = false;
  try {
    await spawnFailRenderer.render({
      audioBuffer: createSilentWavBuffer(1.0, 44100),
      audioFormat: 'wav',
      durationMs: 1000,
      assSubtitles: '[Script Info]\n',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'RENDER_FAILED' && err.message.includes('spawn ENOENT')) {
      spawnFailCaught = true;
    }
  }

  const remainingDirs63 = await fs.readdir(customTempDir63);
  await fs.rm(customTempDir63, { recursive: true, force: true });
  if (!spawnFailCaught || remainingDirs63.length !== 0) {
    throw new Error(`Test 63 Failed: Spawn failure did not clean up immediately: remainingDirs=${JSON.stringify(remainingDirs63)}`);
  }
  testsPassed++;

  // Test 64: DEF-54.2.5b - Process Error on Running Process Does Not Clean Up Before 'close'
  const customTempDir64 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-reg64-'));
  let test64KillCalled = false;
  let test64CleanupOccurredBeforeClose = false;
  let test64CloseFired = false;

  const mockRunningProcessErrorSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.pid = 44444; // Explicitly spawned running OS process
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = (sig?: string) => {
      test64KillCalled = true;
      // Delay emitting close by 60ms to verify cleanup does NOT happen during this window
      setTimeout(async () => {
        // Check if workDir still exists inside customTempDir64
        const dirs = await fs.readdir(customTempDir64);
        if (dirs.length === 0) {
          test64CleanupOccurredBeforeClose = true;
        }
        test64CloseFired = true;
        emitter.emit('close', 1, sig);
      }, 60);
    };

    setImmediate(() => {
      // Running process encounters runtime error
      emitter.emit('error', new Error('Mid-execution stream failure in running process'));
    });
    return emitter;
  };

  const runningErrorRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockRunningProcessErrorSpawn as any,
    tempBaseDir: customTempDir64,
    terminationGracePeriodMs: 1000,
  });

  let runningErrorCaught = false;
  try {
    await runningErrorRenderer.render({
      audioBuffer: createSilentWavBuffer(1.0, 44100),
      audioFormat: 'wav',
      durationMs: 1000,
      assSubtitles: '[Script Info]\n',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'RENDER_FAILED' && err.message.includes('Mid-execution stream failure')) {
      runningErrorCaught = true;
    }
  }

  // Verify that cleanup only occurred AFTER close fired
  const remainingDirs64 = await fs.readdir(customTempDir64);
  await fs.rm(customTempDir64, { recursive: true, force: true });

  if (!runningErrorCaught || !test64KillCalled || !test64CloseFired || test64CleanupOccurredBeforeClose || remainingDirs64.length !== 0) {
    throw new Error(`Test 64 Failed: Cleanup occurred before close or error was not handled properly: ${JSON.stringify({
      runningErrorCaught,
      test64KillCalled,
      test64CloseFired,
      test64CleanupOccurredBeforeClose,
      remainingDirs64,
    })}`);
  }
  testsPassed++;

  // Test 65: DEF-54.2.5c - Eventual Closure After Termination Signal (Graceful Teardown within Grace Period)
  const customTempDir65 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-reg65-'));
  let test65TerminationSignalSent = false;
  let test65ClosedWithinGrace = false;

  const mockEventualCloseSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.pid = 55555;
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = (_sig?: string) => {
      test65TerminationSignalSent = true;
      setTimeout(() => {
        test65ClosedWithinGrace = true;
        emitter.emit('close', null, 'SIGTERM');
      }, 40);
    };
    return emitter;
  };

  const eventualCloseRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockEventualCloseSpawn as any,
    tempBaseDir: customTempDir65,
    timeoutMs: 30, // fast timeout triggers terminateChild()
    terminationGracePeriodMs: 500, // 500ms grace period easily accommodates 40ms close
  });

  let eventualCloseTimeoutCaught = false;
  try {
    await eventualCloseRenderer.render({
      audioBuffer: createSilentWavBuffer(1.0, 44100),
      audioFormat: 'wav',
      durationMs: 1000,
      assSubtitles: '[Script Info]\n',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'TIMEOUT') {
      eventualCloseTimeoutCaught = true;
    }
  }

  const remainingDirs65 = await fs.readdir(customTempDir65);
  await fs.rm(customTempDir65, { recursive: true, force: true });

  if (!eventualCloseTimeoutCaught || !test65TerminationSignalSent || !test65ClosedWithinGrace || remainingDirs65.length !== 0) {
    throw new Error(`Test 65 Failed: Eventual closure after termination did not cleanly clean up: ${JSON.stringify({
      eventualCloseTimeoutCaught,
      test65TerminationSignalSent,
      test65ClosedWithinGrace,
      remainingDirs65,
    })}`);
  }
  testsPassed++;

  // Test 66: DEF-54.2.5d - Closure That Never Arrives (Workspace Preservation & Deferred Cleanup)
  const customTempDir66 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-reg66-'));
  let test66ChildEmitter: any;

  const mockNeverClosingSpawn = () => {
    const emitter = new EventEmitter() as any;
    emitter.pid = 66666; // Running child process
    emitter.stdout = new EventEmitter();
    emitter.stderr = new EventEmitter();
    emitter.kill = () => {}; // Ignores kill signals, simulating stuck process
    test66ChildEmitter = emitter;
    return emitter;
  };

  const neverClosingRenderer = new FfmpegVideoRenderer({
    binaryResolver: mockResolver,
    spawnFn: mockNeverClosingSpawn as any,
    tempBaseDir: customTempDir66,
    timeoutMs: 20, // fast timeout
    terminationGracePeriodMs: 60, // short 60ms grace period expires without close
  });

  let deferredErrorCaught = false;
  let preservedWorkDir = '';
  try {
    await neverClosingRenderer.render({
      audioBuffer: createSilentWavBuffer(1.0, 44100),
      audioFormat: 'wav',
      durationMs: 1000,
      assSubtitles: '[Script Info]\n',
    });
  } catch (err: any) {
    if (
      err instanceof VideoRenderError &&
      err.code === 'RENDER_FAILED' &&
      err.message.includes('Process termination was not confirmed') &&
      err.message.includes('cleanup was deferred')
    ) {
      deferredErrorCaught = true;
      const match = err.message.match(/Workspace preserved at: (.*)$/);
      if (match && match[1]) preservedWorkDir = match[1];
    }
  }

  // 66a. Assert that workspace still exists on disk (NOT deleted while process closure is unconfirmed)
  const dirsDuringHang = await fs.readdir(customTempDir66);
  const workDirStillExists = dirsDuringHang.length > 0;

  // 66b. Now simulate eventual process closure by the OS (deferred listener must reap the directory)
  test66ChildEmitter.emit('close', 0);
  // Give setImmediate/event tick for the deferred listener to execute
  await new Promise((r) => setTimeout(r, 40));
  const dirsAfterEventualClose = await fs.readdir(customTempDir66);

  await fs.rm(customTempDir66, { recursive: true, force: true });

  if (!deferredErrorCaught || !workDirStillExists || dirsAfterEventualClose.length !== 0) {
    throw new Error(`Test 66 Failed: Closure that never arrives did not preserve workspace or deferred listener failed: ${JSON.stringify({
      deferredErrorCaught,
      workDirStillExists,
      dirsDuringHang,
      dirsAfterEventualClose,
      preservedWorkDir,
    })}`);
  }
  testsPassed++;

  // Helper: TestDeterministicRealRenderer simulates a real renderer (rendererName: 'ffmpeg', isMock: false)
  // writing valid deterministic MP4 files without requiring FFmpeg binaries.
  class TestDeterministicRealRenderer implements IVideoRenderer {
    public readonly rendererName = 'ffmpeg';
    public readonly isAvailable = true;
    public readonly isMock = false;

    constructor(
      public readonly options?: {
        simulateFail?: boolean;
        simulateTimeout?: boolean;
        delayMs?: number;
        corruptHash?: boolean;
      }
    ) {}

    async render(
      input: VideoRenderInput,
      options?: { signal?: AbortSignal }
    ): Promise<VideoRenderResult> {
      if (this.options?.delayMs) {
        await new Promise((r) => setTimeout(r, this.options!.delayMs));
      }
      if (options?.signal?.aborted) {
        throw new VideoRenderError('Render cancelled by signal', 'CANCELLED', this.rendererName, true);
      }
      if (this.options?.simulateFail) {
        if (input.outputFilePath) {
          await fs.mkdir(path.dirname(input.outputFilePath), { recursive: true });
          await fs.writeFile(input.outputFilePath, Buffer.from('partial-render-junk-data'));
        }
        throw new VideoRenderError('Simulation failure in renderer', 'RENDER_FAILED', this.rendererName, false);
      }
      if (this.options?.simulateTimeout) {
        throw new VideoRenderError('Simulation timeout in renderer', 'TIMEOUT', this.rendererName, true);
      }

      const outputPath = input.outputFilePath || path.join(os.tmpdir(), `test-reel-${Date.now()}.mp4`);
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      const dummyContent = createSyntheticMp4Buffer({
        durationSeconds: (input.durationMs || 3000) / 1000,
        width: input.canvas?.width || 1080,
        height: input.canvas?.height || 1920,
        dataPayload: Buffer.from('infloura-deterministic-rendered-video-bytes-' + Date.now()),
      });
      await fs.writeFile(outputPath, dummyContent);

      const hash = this.options?.corruptHash
        ? 'f'.repeat(64)
        : crypto.createHash('sha256').update(dummyContent).digest('hex');

      return {
        outputFilePath: outputPath,
        format: 'mp4',
        durationMs: input.durationMs || 3000,
        fileSizeBytes: dummyContent.length,
        dimensions: {
          width: input.canvas?.width || 1080,
          height: input.canvas?.height || 1920,
        },
        fps: input.canvas?.fps || 30,
        codecs: { video: 'h264', audio: 'aac' },
        renderedAt: new Date().toISOString(),
        rendererName: this.rendererName,
        isMock: false,
        sha256Hash: hash,
      };
    }
  }

  // =========================================================================
  // STAGE 3 TESTS: End-to-End Orchestration & Draft Attachment (Tests 67–80)
  // =========================================================================

  // Test 67: Full Orchestration Happy Path
  const testDb67 = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb67);
  const draftRepo67 = new SqliteContentDraftRepository(testDb67.db);
  const approvalRepo67 = new SqliteApprovalRepository(testDb67.db);

  const draft67 = await draftRepo67.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: {
      hookText: 'Are you still manually answering every single DM?',
    },
    body: 'Here is how to automate DMs effortlessly in 2026.',
    callToAction: 'Comment FIX below for the template.',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'initial_hash_67',
    status: 'PENDING_APPROVAL',
  });

  const approval67 = await approvalRepo67.create({
    draftId: draft67.id,
    actionType: 'PUBLISH_SOCIAL_POST',
    payload: { text: draft67.body },
    payloadHash: draft67.payloadHash,
    status: 'PENDING',
  });

  const managedDir67 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch67-'));
  const orchestrator67 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer(),
    draftsRepo: draftRepo67,
    assetStoreDir: managedDir67,
  });

  const result67 = await orchestrator67.orchestrateReel({
    draftId: draft67.id,
    script: sampleScript,
    canvas: { width: 1080, height: 1920, fps: 30 },
  });

  const diskStat67 = await fs.stat(result67.mediaAsset.filePath);
  const fetchedDraft67 = await draftRepo67.getById(draft67.id);
  const fetchedApproval67 = await approvalRepo67.getById(approval67.id);
  const auditRows67 = testDb67.sqlite.prepare('SELECT * FROM approval_audit_entries WHERE approval_id = ?').all(approval67.id) as any[];

  await fs.rm(managedDir67, { recursive: true, force: true });

  if (
    !result67.success ||
    result67.mediaAsset.publicMediaUrl !== null ||
    result67.mediaAsset.isMock !== false ||
    result67.mediaAsset.rendererEngine !== 'ffmpeg' ||
    diskStat67.size !== result67.mediaAsset.fileSizeBytes ||
    !fetchedDraft67?.mediaAsset ||
    fetchedDraft67.mediaAsset.filePath !== result67.mediaAsset.filePath ||
    fetchedDraft67.payloadHash !== result67.newPayloadHash ||
    fetchedApproval67?.status !== 'EXPIRED' ||
    !auditRows67.some((r) => r.previous_status === 'PENDING' && r.new_status === 'EXPIRED')
  ) {
    throw new Error('Test 67 Failed: Full Orchestration Happy Path did not meet all contract requirements');
  }
  testsPassed++;

  // Test 68: Input Validation: Empty / Whitespace Script rejected with INVALID_INPUT
  const orchestrator68 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer(),
  });

  let emptyCaughtCount = 0;
  for (const badScript of ['', '   \t\n  ', { spokenScript: '   ' }]) {
    try {
      await orchestrator68.orchestrateReel({
        draftId: 'draft_68',
        script: badScript as any,
      });
    } catch (err: any) {
      if (err instanceof TtsSynthesisValidationError && err.code === 'INVALID_INPUT') {
        emptyCaughtCount++;
      }
    }
  }

  if (emptyCaughtCount !== 3) {
    throw new Error(`Test 68 Failed: Expected 3 INVALID_INPUT errors for empty script inputs, got ${emptyCaughtCount}`);
  }
  testsPassed++;

  // Test 69: TTS Duration Bounds (69a <1s, 69b >60s, 69c NaN)
  // 69a: < 1000ms
  const shortTtsProvider = {
    providerName: 'mock-short',
    isOffline: true,
    synthesize: async () => ({
      audioBuffer: createSilentWavBuffer(0.5),
      audioFormat: 'wav' as const,
      durationMs: 500,
      sampleRate: 44100,
      wordTimings: [{ word: 'hi', startMs: 0, endMs: 500 }],
      timingSource: 'MEASURED' as const,
      isSynthetic: true,
      providerName: 'mock-short',
      voiceUsed: 'default',
    }),
  };
  let shortCaught = false;
  try {
    const orch69a = new ReelMediaOrchestrator({
      ttsProvider: shortTtsProvider,
      subtitleGenerator: new KineticSubtitleGenerator(),
      videoRenderer: new TestDeterministicRealRenderer(),
    });
    await orch69a.orchestrateReel({ draftId: 'd69a', script: 'Hi there' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisValidationError && err.code === 'INVALID_AUDIO' && err.message.includes('at least 1.0s')) {
      shortCaught = true;
    }
  }

  // 69b: > 60000ms
  const longTtsProvider = {
    providerName: 'mock-long',
    isOffline: true,
    synthesize: async () => ({
      audioBuffer: createSilentWavBuffer(65),
      audioFormat: 'wav' as const,
      durationMs: 65000,
      sampleRate: 44100,
      wordTimings: [{ word: 'long', startMs: 0, endMs: 65000 }],
      timingSource: 'MEASURED' as const,
      isSynthetic: true,
      providerName: 'mock-long',
      voiceUsed: 'default',
    }),
  };
  let longCaught = false;
  try {
    const orch69b = new ReelMediaOrchestrator({
      ttsProvider: longTtsProvider,
      subtitleGenerator: new KineticSubtitleGenerator(),
      videoRenderer: new TestDeterministicRealRenderer(),
    });
    await orch69b.orchestrateReel({ draftId: 'd69b', script: 'Long reel script' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisValidationError && err.code === 'DURATION_EXCEEDED') {
      longCaught = true;
    }
  }

  // 69c: NaN duration
  const nanTtsProvider = {
    providerName: 'mock-nan',
    isOffline: true,
    synthesize: async () => ({
      audioBuffer: createSilentWavBuffer(2),
      audioFormat: 'wav' as const,
      durationMs: NaN,
      sampleRate: 44100,
      wordTimings: [],
      timingSource: 'MEASURED' as const,
      isSynthetic: true,
      providerName: 'mock-nan',
      voiceUsed: 'default',
    }),
  };
  let nanCaught = false;
  try {
    const orch69c = new ReelMediaOrchestrator({
      ttsProvider: nanTtsProvider,
      subtitleGenerator: new KineticSubtitleGenerator(),
      videoRenderer: new TestDeterministicRealRenderer(),
    });
    await orch69c.orchestrateReel({ draftId: 'd69c', script: 'Nan reel script' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisValidationError && err.code === 'INVALID_AUDIO' && err.message.includes('finite number')) {
      nanCaught = true;
    }
  }

  if (!shortCaught || !longCaught || !nanCaught) {
    throw new Error(`Test 69 Failed: Duration bounds checks failed: ${JSON.stringify({ shortCaught, longCaught, nanCaught })}`);
  }
  testsPassed++;

  // Test 70: TTS Timestamp Validation & Fallback (70a empty buffer, 70b disordered/negative fallback)
  // 70a: empty buffer
  const emptyBufTts = {
    providerName: 'mock-empty-buf',
    isOffline: true,
    synthesize: async () => ({
      audioBuffer: Buffer.alloc(0),
      audioFormat: 'wav' as const,
      durationMs: 3000,
      sampleRate: 44100,
      wordTimings: [],
      timingSource: 'MEASURED' as const,
      isSynthetic: true,
      providerName: 'mock-empty-buf',
      voiceUsed: 'default',
    }),
  };
  let emptyBufCaught = false;
  try {
    const orch70a = new ReelMediaOrchestrator({
      ttsProvider: emptyBufTts,
      subtitleGenerator: new KineticSubtitleGenerator(),
      videoRenderer: new TestDeterministicRealRenderer(),
    });
    await orch70a.orchestrateReel({ draftId: 'd70a', script: 'Testing empty buffer' });
  } catch (err: any) {
    if (err instanceof TtsSynthesisValidationError && err.code === 'INVALID_AUDIO' && err.message.includes('empty audio buffer')) {
      emptyBufCaught = true;
    }
  }

  // 70b: disordered/negative timestamps fall back to ESTIMATED timing and succeed
  const disorderedTts = {
    providerName: 'mock-disordered',
    isOffline: true,
    synthesize: async () => ({
      audioBuffer: createSilentWavBuffer(3.0),
      audioFormat: 'wav' as const,
      durationMs: 3000,
      sampleRate: 44100,
      wordTimings: [
        { word: 'defect1', startMs: 500, endMs: 200 }, // endMs < startMs
        { word: 'defect2', startMs: -100, endMs: 400 }, // negative
        { word: 'defect3', startMs: 100, endMs: 600 }, // disordered
      ],
      timingSource: 'MEASURED' as const,
      isSynthetic: true,
      providerName: 'mock-disordered',
      voiceUsed: 'default',
    }),
  };

  const managedDir70 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch70-'));
  const orch70b = new ReelMediaOrchestrator({
    ttsProvider: disorderedTts,
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer(),
    assetStoreDir: managedDir70,
  });

  const res70b = await orch70b.orchestrateReel({
    draftId: 'd70b',
    script: 'defect1 defect2 defect3',
  });
  await fs.rm(managedDir70, { recursive: true, force: true });

  if (!emptyBufCaught || !res70b.success) {
    throw new Error('Test 70 Failed: Empty buffer was not rejected or disordered timestamps failed to recover');
  }
  testsPassed++;

  // Test 71: Video Render Failure & Partial File Cleanup
  const managedDir71 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch71-'));
  const testDb71 = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb71);
  const draftRepo71 = new SqliteContentDraftRepository(testDb71.db);

  const draft71 = await draftRepo71.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 71' },
    body: 'Body 71',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_71',
    status: 'DRAFT',
  });

  const orch71 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer({ simulateFail: true }),
    draftsRepo: draftRepo71,
    assetStoreDir: managedDir71,
  });

  let renderFail71Caught = false;
  try {
    await orch71.orchestrateReel({
      draftId: draft71.id,
      script: 'Will fail during render',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'RENDER_FAILED') {
      renderFail71Caught = true;
    }
  }

  const filesInManagedDir71 = await fs.readdir(managedDir71);
  const draftAfterFail71 = await draftRepo71.getById(draft71.id);
  await fs.rm(managedDir71, { recursive: true, force: true });

  if (!renderFail71Caught || filesInManagedDir71.length !== 0 || Boolean(draftAfterFail71?.mediaAsset)) {
    throw new Error(`Test 71 Failed: Partial file was not cleaned up on render failure: ${JSON.stringify({
      renderFail71Caught,
      filesInManagedDir71,
      draftMediaAsset: draftAfterFail71?.mediaAsset,
    })}`);
  }
  testsPassed++;

  // Test 72: Physical Verification Gate & Tamper Detection
  const managedDir72 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch72-'));
  const testDb72 = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb72);
  const draftRepo72 = new SqliteContentDraftRepository(testDb72.db);

  const draft72 = await draftRepo72.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 72' },
    body: 'Body 72',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_72',
    status: 'DRAFT',
  });

  const orch72 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer({ corruptHash: true }), // Hash will mismatch disk file
    draftsRepo: draftRepo72,
    assetStoreDir: managedDir72,
  });

  let verifFailCaught72 = false;
  try {
    await orch72.orchestrateReel({
      draftId: draft72.id,
      script: 'Will fail physical verification',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'VERIFICATION_FAILED') {
      verifFailCaught72 = true;
    }
  }

  const filesInManagedDir72 = await fs.readdir(managedDir72);
  const draftAfterVerifFail72 = await draftRepo72.getById(draft72.id);
  await fs.rm(managedDir72, { recursive: true, force: true });

  if (!verifFailCaught72 || filesInManagedDir72.length !== 0 || Boolean(draftAfterVerifFail72?.mediaAsset)) {
    throw new Error('Test 72 Failed: Verification failure did not unlink file or leave draft untouched');
  }
  testsPassed++;

  // Test 73: Idempotency & Overwrite Protection (73a rejected without overwrite, 73b replaced with overwrite)
  const managedDir73 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch73-'));
  const testDb73 = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb73);
  const draftRepo73 = new SqliteContentDraftRepository(testDb73.db);

  const draft73 = await draftRepo73.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 73' },
    body: 'Body 73',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_73',
    status: 'DRAFT',
  });

  const orch73 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer(),
    draftsRepo: draftRepo73,
    assetStoreDir: managedDir73,
  });

  // Initial render
  const initialRes73 = await orch73.orchestrateReel({
    draftId: draft73.id,
    script: 'First render version 1',
  });
  const firstFilePath = initialRes73.mediaAsset.filePath;

  // 73a: Attempt overwrite without overwriteExisting flag -> rejected with ASSET_EXISTS
  let assetExistsCaught73 = false;
  try {
    await orch73.orchestrateReel({
      draftId: draft73.id,
      script: 'Attempt overwrite without flag',
      overwriteExisting: false,
    });
  } catch (err: any) {
    if (err instanceof MediaAssetAlreadyExistsError && err.code === 'ASSET_EXISTS') {
      assetExistsCaught73 = true;
    }
  }

  // 73b: Attempt overwrite with overwriteExisting: true -> succeeds, replaces asset, deletes old file
  const overwriteRes73 = await orch73.orchestrateReel({
    draftId: draft73.id,
    script: 'Attempt overwrite with flag',
    overwriteExisting: true,
  });

  let oldFileStillExists = true;
  try {
    await fs.stat(firstFilePath);
  } catch {
    oldFileStillExists = false;
  }

  const newFileStat = await fs.stat(overwriteRes73.mediaAsset.filePath);
  const updatedDraft73 = await draftRepo73.getById(draft73.id);
  await fs.rm(managedDir73, { recursive: true, force: true });

  if (
    !assetExistsCaught73 ||
    oldFileStillExists ||
    !newFileStat.isFile() ||
    updatedDraft73?.mediaAsset?.filePath !== overwriteRes73.mediaAsset.filePath
  ) {
    throw new Error('Test 73 Failed: Idempotency or overwrite protection violated');
  }
  testsPassed++;

  // Test 74: Concurrent Render Protection & CAS Stale Commit Rejection
  const managedDir74 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch74-'));
  const testDb74 = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb74);
  const draftRepo74 = new SqliteContentDraftRepository(testDb74.db);

  const draft74 = await draftRepo74.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 74' },
    body: 'Original Body 74',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'initial_hash_74',
    status: 'PENDING_APPROVAL',
  });

  // Renderer will execute a concurrent draft update before finishing
  const concurrentRenderer = new TestDeterministicRealRenderer({ delayMs: 10 });
  const orch74 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: {
      rendererName: 'ffmpeg',
      isAvailable: true,
      isMock: false,
      render: async (input, opts) => {
        // Concurrently mutate the draft while render is occurring
        await draftRepo74.updateContent(draft74.id, {
          body: 'Concurrently updated body text by reviewer',
          payloadHash: 'concurrent_hash_74_mutated',
        });
        return concurrentRenderer.render(input, opts);
      },
    },
    draftsRepo: draftRepo74,
    assetStoreDir: managedDir74,
  });

  let concurrencyConflictCaught74 = false;
  try {
    await orch74.orchestrateReel({
      draftId: draft74.id,
      script: 'Concurrent test script',
    });
  } catch (err: any) {
    if (err instanceof DraftConcurrencyConflictError && err.code === 'CONCURRENCY_CONFLICT') {
      concurrencyConflictCaught74 = true;
    }
  }

  const filesInManagedDir74 = await fs.readdir(managedDir74);
  const winningDraft74 = await draftRepo74.getById(draft74.id);
  await fs.rm(managedDir74, { recursive: true, force: true });

  if (
    !concurrencyConflictCaught74 ||
    filesInManagedDir74.length !== 0 ||
    winningDraft74?.payloadHash !== 'concurrent_hash_74_mutated' ||
    Boolean(winningDraft74?.mediaAsset)
  ) {
    throw new Error('Test 74 Failed: CAS stale commit rejection failed or losing file was not cleaned up');
  }
  testsPassed++;

  // Test 75: Post-Commit Cleanup Resilience & Orphan Reconciler
  // 75a: Post-commit cleanup resilience when old file unlink throws
  const managedDir75a = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch75a-'));
  const testDb75a = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb75a);
  const draftRepo75a = new SqliteContentDraftRepository(testDb75a.db);

  const draft75a = await draftRepo75a.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 75a' },
    body: 'Body 75a',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_75a',
    status: 'DRAFT',
  });

  const orch75a = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer(),
    draftsRepo: draftRepo75a,
    assetStoreDir: managedDir75a,
    unlinkFn: async (filePath) => {
      // If unlinking an existing file, simulate EACCES
      if (filePath.includes('infloura-orch75a-')) {
        throw new Error('EACCES: permission denied, unlink simulation');
      }
      return fs.unlink(filePath);
    },
  });

  await orch75a.orchestrateReel({ draftId: draft75a.id, script: 'Initial asset 75a' });
  // Overwrite render must commit successfully despite old file unlink error
  const overwrite75a = await orch75a.orchestrateReel({
    draftId: draft75a.id,
    script: 'Overwrite asset 75a',
    overwriteExisting: true,
  });

  await fs.rm(managedDir75a, { recursive: true, force: true });
  if (!overwrite75a.success) {
    throw new Error('Test 75a Failed: Post-commit cleanup failure broke orchestration');
  }

  // 75b: reconcileManagedMediaAssets orphan detection & cleanup
  const managedDir75b = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch75b-'));
  const testDb75b = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb75b);
  const draftRepo75b = new SqliteContentDraftRepository(testDb75b.db);

  // File 1: ast_reel_in_flight.mp4 (recent, <60s age)
  const inFlightFile = path.join(managedDir75b, 'ast_reel_in_flight.mp4');
  await fs.writeFile(inFlightFile, 'in-flight-render-bytes');

  // File 2: ast_reel_referenced.mp4 (backdated >60s, but referenced by a DB draft)
  const referencedFile = path.join(managedDir75b, 'ast_reel_referenced.mp4');
  await fs.writeFile(referencedFile, 'referenced-asset-bytes');
  const pastTime = new Date(Date.now() - 120_000);
  await fs.utimes(referencedFile, pastTime, pastTime);

  await draftRepo75b.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 75b' },
    body: 'Body 75b',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_75b',
    status: 'APPROVED',
    mediaAsset: {
      assetId: 'ast_reel_referenced',
      draftId: 'd75b',
      mediaType: 'VIDEO_REEL',
      storageMode: 'LOCAL_FILE',
      filePath: referencedFile,
      localPreviewUrl: '/v1/media/reels/ast_reel_referenced.mp4',
      publicMediaUrl: null,
      durationSeconds: 5,
      dimensions: { width: 1080, height: 1920 },
      fps: 30,
      codec: { video: 'h264', audio: 'aac' },
      sha256Hash: crypto.createHash('sha256').update('referenced-asset-bytes').digest('hex'),
      fileSizeBytes: 22,
      renderedAt: pastTime.toISOString(),
      rendererEngine: 'ffmpeg',
      isMock: false,
      safeZone: DEFAULT_SAFE_ZONE,
    },
  });

  // File 3: ast_reel_orphan.mp4 (backdated >60s, NOT referenced in DB)
  const orphanFile = path.join(managedDir75b, 'ast_reel_orphan.mp4');
  await fs.writeFile(orphanFile, 'abandoned-orphan-bytes');
  await fs.utimes(orphanFile, pastTime, pastTime);

  const reconcileRes = await reconcileManagedMediaAssets(draftRepo75b, {
    assetStoreDir: managedDir75b,
    safetyAgeMs: 60_000,
  });

  const inFlightStillExists = await fs.stat(inFlightFile).then(() => true).catch(() => false);
  const referencedStillExists = await fs.stat(referencedFile).then(() => true).catch(() => false);
  const orphanStillExists = await fs.stat(orphanFile).then(() => true).catch(() => false);

  await fs.rm(managedDir75b, { recursive: true, force: true });

  if (
    !inFlightStillExists ||
    !referencedStillExists ||
    orphanStillExists ||
    reconcileRes.orphansRemoved !== 1
  ) {
    throw new Error(`Test 75b Failed: Orphan reconciler did not properly protect in-flight and referenced files: ${JSON.stringify({
      inFlightStillExists,
      referencedStillExists,
      orphanStillExists,
      reconcileRes,
    })}`);
  }
  testsPassed++;

  // Test 76: Strict Ownership & Caller-Owned Path Preservation
  const callerDir76 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-caller76-'));
  const callerExistingFile = path.join(callerDir76, 'precious_caller_video.mp4');
  const originalCallerContent = 'DO_NOT_OVERWRITE_CALLER_PRECIOUS_DATA';
  await fs.writeFile(callerExistingFile, originalCallerContent);

  const orch76 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer(),
  });

  // 76a: Attempt to render to existing caller file without overwriteExisting -> rejected
  let callerCollisionCaught = false;
  try {
    await orch76.orchestrateReel({
      draftId: 'd76a',
      script: 'Script targeting caller file',
      outputPath: callerExistingFile,
      overwriteExisting: false,
    });
  } catch (err: any) {
    if (err instanceof MediaAssetAlreadyExistsError && err.code === 'ASSET_EXISTS') {
      callerCollisionCaught = true;
    }
  }

  const callerContentAfterCollision = await fs.readFile(callerExistingFile, 'utf8');

  // 76b: Caller destination render failure unlinks partial file without deleting caller parent dir
  const callerTargetFailFile = path.join(callerDir76, 'target_fail.mp4');
  const failOrch76 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer({ simulateFail: true }),
  });

  try {
    await failOrch76.orchestrateReel({
      draftId: 'd76b',
      script: 'Script targeting caller file with failure',
      outputPath: callerTargetFailFile,
      overwriteExisting: true,
    });
  } catch {
    // expected failure
  }

  const callerTargetFailExists = await fs.stat(callerTargetFailFile).then(() => true).catch(() => false);
  const callerDirStillExists = await fs.stat(callerDir76).then(() => true).catch(() => false);
  await fs.rm(callerDir76, { recursive: true, force: true });

  if (!callerCollisionCaught || callerContentAfterCollision !== originalCallerContent || callerTargetFailExists || !callerDirStillExists) {
    throw new Error('Test 76 Failed: Caller-owned file preservation or failure cleanup failed');
  }
  testsPassed++;

  // Test 77: Atomic Database State & Approval Invalidation
  const testDb77 = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb77);
  const draftRepo77 = new SqliteContentDraftRepository(testDb77.db);
  const approvalRepo77 = new SqliteApprovalRepository(testDb77.db);

  const draft77 = await draftRepo77.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 77' },
    body: 'Body 77',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'orig_hash_77',
    status: 'PENDING_APPROVAL',
  });

  const appPending77 = await approvalRepo77.create({
    draftId: draft77.id,
    actionType: 'PUBLISH_SOCIAL_POST',
    payload: { text: draft77.body },
    payloadHash: 'orig_hash_77',
    status: 'PENDING',
  });

  const appRejected77 = await approvalRepo77.create({
    draftId: draft77.id,
    actionType: 'PUBLISH_SOCIAL_POST',
    payload: { text: draft77.body },
    payloadHash: 'orig_hash_77',
    status: 'REJECTED',
  });

  const dummyAsset77: RenderedMediaAsset = {
    assetId: 'ast_77',
    mediaType: 'VIDEO_REEL',
    storageMode: 'LOCAL_FILE',
    filePath: '/tmp/ast_77.mp4',
    localPreviewUrl: '/v1/media/reels/ast_77.mp4',
    publicMediaUrl: null,
    durationSeconds: 10,
    dimensions: { width: 1080, height: 1920 },
    fps: 30,
    codec: { video: 'h264', audio: 'aac' },
    sha256Hash: 'a'.repeat(64),
    fileSizeBytes: 1024,
    renderedAt: new Date().toISOString(),
    rendererEngine: 'ffmpeg',
    isMock: false,
    safeZone: DEFAULT_SAFE_ZONE,
  };

  await draftRepo77.attachMediaAssetAndInvalidateApprovals(
    draft77.id,
    dummyAsset77,
    'new_hash_77_committed',
    {
      expectedOriginalHash: 'orig_hash_77',
      reason: 'Attachment test 77',
    }
  );

  const draftAfter77 = await draftRepo77.getById(draft77.id);
  const appPendingAfter77 = await approvalRepo77.getById(appPending77.id);
  const appRejectedAfter77 = await approvalRepo77.getById(appRejected77.id);
  const auditRows77 = testDb77.sqlite.prepare('SELECT * FROM approval_audit_entries WHERE approval_id = ?').all(appPending77.id) as any[];

  if (
    draftAfter77?.payloadHash !== 'new_hash_77_committed' ||
    draftAfter77?.mediaAsset?.assetId !== 'ast_77' ||
    appPendingAfter77?.status !== 'EXPIRED' ||
    appRejectedAfter77?.status !== 'REJECTED' ||
    !auditRows77.some((a) => a.previous_status === 'PENDING' && a.new_status === 'EXPIRED')
  ) {
    throw new Error('Test 77 Failed: Atomic database state & approval invalidation failed');
  }
  testsPassed++;

  // Test 78: Canvas-Safe Margins & Aspect Ratio Validation
  const subtitleGen78 = new KineticSubtitleGenerator();
  const testTimings78: WordTiming[] = [
    { word: 'Test', startMs: 0, endMs: 500 },
    { word: 'Margins', startMs: 500, endMs: 1000 },
  ];

  // 78a: 1080x1920 canvas
  const sub1080 = subtitleGen78.generate({
    scriptBeats: [],
    wordTimings: testTimings78,
    timingSource: 'MEASURED',
    canvas: { width: 1080, height: 1920 },
    safeZone: DEFAULT_SAFE_ZONE,
    totalAudioDurationMs: 1000,
  });
  const has1080Res = sub1080.assContent.includes('PlayResX: 1080') && sub1080.assContent.includes('PlayResY: 1920');
  const has1080Margins = sub1080.assContent.includes(',80,140,380,1') && sub1080.assContent.includes('ReelDefault,Arial,64,');

  // 78b: 720x1280 canvas
  const sub720 = subtitleGen78.generate({
    scriptBeats: [],
    wordTimings: testTimings78,
    timingSource: 'MEASURED',
    canvas: { width: 720, height: 1280 },
    safeZone: DEFAULT_SAFE_ZONE,
    totalAudioDurationMs: 1000,
  });
  const has720Res = sub720.assContent.includes('PlayResX: 720') && sub720.assContent.includes('PlayResY: 1280');
  const has720Margins = sub720.assContent.includes(',53,93,253,1') && sub720.assContent.includes('ReelDefault,Arial,43,');

  // 78c: Non-9:16 aspect ratio rejected with INVALID_CANVAS
  let invalidAspectCaught = 0;
  for (const badCanvas of [{ width: 1920, height: 1080 }, { width: 1000, height: 1000 }]) {
    try {
      subtitleGen78.generate({
        scriptBeats: [],
        wordTimings: testTimings78,
        timingSource: 'MEASURED',
        canvas: badCanvas,
        safeZone: DEFAULT_SAFE_ZONE,
        totalAudioDurationMs: 1000,
      });
    } catch (err: any) {
      if (err instanceof VideoRenderError && err.code === 'INVALID_CANVAS') {
        invalidAspectCaught++;
      }
    }
  }

  if (!has1080Res || !has1080Margins || !has720Res || !has720Margins || invalidAspectCaught !== 2) {
    throw new Error(`Test 78 Failed: Canvas-safe margins or aspect ratio validation failed: ${JSON.stringify({
      has1080Res,
      has1080Margins,
      has720Res,
      has720Margins,
      invalidAspectCaught,
    })}`);
  }
  testsPassed++;

  // Test 79: Orchestration Cancellation via AbortSignal
  const managedDir79 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch79-'));
  const abortCtrl79 = new AbortController();
  abortCtrl79.abort(); // pre-aborted

  const orch79 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: new TestDeterministicRealRenderer(),
    managedMediaDir: managedDir79,
  });

  let cancelCaught79 = false;
  try {
    await orch79.orchestrateReel(
      {
        draftId: 'd79',
        script: 'Cancellation test script',
      },
      { signal: abortCtrl79.signal }
    );
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'CANCELLED') {
      cancelCaught79 = true;
    }
  }

  const filesInManagedDir79 = await fs.readdir(managedDir79);
  await fs.rm(managedDir79, { recursive: true, force: true });

  if (!cancelCaught79 || filesInManagedDir79.length !== 0) {
    throw new Error('Test 79 Failed: Cancellation via AbortSignal did not throw CANCELLED or clean up');
  }
  testsPassed++;

  // Test 80: Database Migration Parity (fresh vs migrated)
  const legacyDb = createDatabaseClient({ dbPath: ':memory:', wal: false });
  // Create legacy table without media_asset column
  legacyDb.sqlite.exec(`
    CREATE TABLE content_drafts (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT,
      platform TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL,
      hook TEXT NOT NULL,
      body TEXT NOT NULL,
      call_to_action TEXT,
      hashtags TEXT NOT NULL,
      visual_suggestions TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  legacyDb.sqlite.prepare(`
    INSERT INTO content_drafts (
      id, opportunity_id, platform, format, status, hook, body,
      call_to_action, hashtags, visual_suggestions, payload_hash,
      created_at, updated_at
    ) VALUES (
      'draft_legacy_80', NULL, 'INSTAGRAM', 'SHORT_VIDEO_SCRIPT', 'DRAFT', '{"hookText":"Legacy Hook"}',
      'Legacy body', 'Legacy CTA', '[]', '[]', 'hash_legacy_80',
      '2026-10-18T00:00:00Z', '2026-10-18T00:00:00Z'
    );
  `).run();

  // Run initializeSchema on legacy database to trigger idempotent migration
  initializeSchema(legacyDb);

  const legacyColumns = legacyDb.sqlite.prepare('PRAGMA table_info(content_drafts)').all() as any[];
  const hasMediaAssetCol = legacyColumns.some((col) => col.name === 'media_asset');

  // Verify legacy row is preserved intact with media_asset as null
  const legacyDraftRepo = new SqliteContentDraftRepository(legacyDb.db);
  const readLegacyDraft = await legacyDraftRepo.getById('draft_legacy_80');
  const legacyRowPreserved = readLegacyDraft !== null && readLegacyDraft.body === 'Legacy body' && !readLegacyDraft.mediaAsset;

  // Create fresh schema on a new database and compare column schemas
  const freshDb = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(freshDb);
  const freshColumns = freshDb.sqlite.prepare('PRAGMA table_info(content_drafts)').all() as any[];

  const legacyColNames = legacyColumns.map((c) => c.name).sort();
  const freshColNames = freshColumns.map((c) => c.name).sort();
  const schemasMatch = JSON.stringify(legacyColNames) === JSON.stringify(freshColNames);

  if (!hasMediaAssetCol || !legacyRowPreserved || !schemasMatch) {
    throw new Error(`Test 80 Failed: Migration parity failed: ${JSON.stringify({
      hasMediaAssetCol,
      legacyRowPreserved,
      schemasMatch,
      legacyColNames,
      freshColNames,
    })}`);
  }
  testsPassed++;

  // =========================================================================
  // 17. Step 54.4: Physical Verification Hardening & Smoke Test Regression
  // =========================================================================

  // Test 81: Physical Verification: Truncated MP4 Container Rejection
  const tempDir81 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-t81-'));
  const validMp4Buf81 = createSyntheticMp4Buffer({ durationSeconds: 2 });
  // Truncate the file mid-box (strip last 20 bytes so mdat is truncated)
  const truncatedBuf81 = validMp4Buf81.subarray(0, validMp4Buf81.length - 20);
  const truncatedFile81 = path.join(tempDir81, 'truncated.mp4');
  await fs.writeFile(truncatedFile81, truncatedBuf81);

  const truncatedAsset81: RenderedMediaAsset = {
    assetId: 'ast_test_81',
    draftId: 'draft_81',
    mediaType: 'VIDEO_REEL',
    storageMode: 'LOCAL_FILE',
    filePath: truncatedFile81,
    localPreviewUrl: '/v1/media/reels/truncated.mp4',
    publicMediaUrl: null,
    durationSeconds: 2,
    dimensions: { width: 1080, height: 1920 },
    fps: 30,
    codec: { video: 'h264', audio: 'aac' },
    sha256Hash: crypto.createHash('sha256').update(truncatedBuf81).digest('hex'),
    fileSizeBytes: truncatedBuf81.length,
    renderedAt: new Date().toISOString(),
    rendererEngine: 'ffmpeg',
    isMock: false,
    safeZone: DEFAULT_SAFE_ZONE,
  };

  const verif81 = await verifyPhysicalMediaAsset(truncatedAsset81);
  await fs.rm(tempDir81, { recursive: true, force: true });

  if (verif81.isValid || !verif81.error?.toLowerCase().includes('truncated')) {
    throw new Error(`Test 81 Failed: Expected truncated MP4 to fail physical verification: ${JSON.stringify(verif81)}`);
  }
  testsPassed++;

  // Test 82: Physical Verification: Malformed Container Rejection (missing ftyp, missing moov, missing mdat)
  const tempDir82 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-t82-'));

  // 82a: missing ftyp (junk text)
  const junkBuf82 = Buffer.from('NOT_AN_MP4_HEADER_TEXT_BYTES_AT_ALL_123456');
  const junkFile82 = path.join(tempDir82, 'junk.mp4');
  await fs.writeFile(junkFile82, junkBuf82);
  const verif82a = await verifyPhysicalMediaAsset({
    ...truncatedAsset81,
    filePath: junkFile82,
    fileSizeBytes: junkBuf82.length,
    sha256Hash: crypto.createHash('sha256').update(junkBuf82).digest('hex'),
  });

  // 82b: missing moov (ftyp + mdat only)
  const ftypOnly = validMp4Buf81.subarray(0, 32);
  const mdatOnly = validMp4Buf81.subarray(148);
  const missingMoovBuf = Buffer.concat([ftypOnly, mdatOnly]);
  const missingMoovFile = path.join(tempDir82, 'missing_moov.mp4');
  await fs.writeFile(missingMoovFile, missingMoovBuf);
  const verif82b = await verifyPhysicalMediaAsset({
    ...truncatedAsset81,
    filePath: missingMoovFile,
    fileSizeBytes: missingMoovBuf.length,
    sha256Hash: crypto.createHash('sha256').update(missingMoovBuf).digest('hex'),
  });

  // 82c: missing mdat (ftyp + moov only)
  const missingMdatBuf = validMp4Buf81.subarray(0, 148);
  const missingMdatFile = path.join(tempDir82, 'missing_mdat.mp4');
  await fs.writeFile(missingMdatFile, missingMdatBuf);
  const verif82c = await verifyPhysicalMediaAsset({
    ...truncatedAsset81,
    filePath: missingMdatFile,
    fileSizeBytes: missingMdatBuf.length,
    sha256Hash: crypto.createHash('sha256').update(missingMdatBuf).digest('hex'),
  });

  await fs.rm(tempDir82, { recursive: true, force: true });

  const hasFtypErr = !verif82a.isValid && verif82a.error?.includes('missing initial \'ftyp\' box');
  const hasMoovErr = !verif82b.isValid && verif82b.error?.includes('missing mandatory \'moov\'');
  const hasMdatErr = !verif82c.isValid && verif82c.error?.includes('missing mandatory \'mdat\'');

  if (!hasFtypErr || !hasMoovErr || !hasMdatErr) {
    throw new Error(`Test 82 Failed: Malformed container edge cases were not rejected properly: ${JSON.stringify({ verif82a, verif82b, verif82c })}`);
  }
  testsPassed++;

  // Test 83: Physical Verification: Missing Streams Rejection via Probe
  const tempDir83 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-t83-'));
  const validMp4Buf83 = createSyntheticMp4Buffer({ durationSeconds: 3 });
  const validFile83 = path.join(tempDir83, 'valid_struct.mp4');
  await fs.writeFile(validFile83, validMp4Buf83);

  const baseAsset83: RenderedMediaAsset = {
    ...truncatedAsset81,
    filePath: validFile83,
    fileSizeBytes: validMp4Buf83.length,
    sha256Hash: crypto.createHash('sha256').update(validMp4Buf83).digest('hex'),
  };

  // 83a: probe returns missing video stream
  const verif83NoVideo = await verifyPhysicalMediaAsset(baseAsset83, {
    probeFn: async () => ({
      formatName: 'mp4',
      durationMs: 3000,
      sizeBytes: validMp4Buf83.length,
      streams: [{ codecType: 'audio', codecName: 'aac' }],
      audioStream: { codecType: 'audio', codecName: 'aac' },
    }),
  });

  // 83b: probe returns missing audio stream
  const verif83NoAudio = await verifyPhysicalMediaAsset(baseAsset83, {
    probeFn: async () => ({
      formatName: 'mp4',
      durationMs: 3000,
      sizeBytes: validMp4Buf83.length,
      streams: [{ codecType: 'video', codecName: 'h264', width: 1080, height: 1920 }],
      videoStream: { codecType: 'video', codecName: 'h264', width: 1080, height: 1920 },
    }),
  });

  await fs.rm(tempDir83, { recursive: true, force: true });

  if (
    verif83NoVideo.isValid ||
    !verif83NoVideo.error?.includes('missing video stream') ||
    verif83NoAudio.isValid ||
    !verif83NoAudio.error?.includes('missing audio stream')
  ) {
    throw new Error(`Test 83 Failed: Missing stream checks failed: ${JSON.stringify({ verif83NoVideo, verif83NoAudio })}`);
  }
  testsPassed++;

  // Test 84: Physical Verification: Codec & Dimension Mismatch via Probe
  const tempDir84 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-t84-'));
  const validMp4Buf84 = createSyntheticMp4Buffer({ durationSeconds: 3 });
  const validFile84 = path.join(tempDir84, 'valid_84.mp4');
  await fs.writeFile(validFile84, validMp4Buf84);

  const baseAsset84: RenderedMediaAsset = {
    ...truncatedAsset81,
    filePath: validFile84,
    fileSizeBytes: validMp4Buf84.length,
    sha256Hash: crypto.createHash('sha256').update(validMp4Buf84).digest('hex'),
  };

  // 84a: unexpected codec (vp9 instead of h264)
  const verif84BadCodec = await verifyPhysicalMediaAsset(baseAsset84, {
    probeFn: async () => {
      throw new Error('Unsupported or unexpected video codec: expected "h264", got "vp9"');
    },
  });

  // 84b: unexpected dimensions (landscape 1920x1080)
  const verif84BadDims = await verifyPhysicalMediaAsset(baseAsset84, {
    probeFn: async () => {
      throw new Error('Video width mismatch: probed width is 1920, expected 1080');
    },
  });

  await fs.rm(tempDir84, { recursive: true, force: true });

  if (
    verif84BadCodec.isValid ||
    !verif84BadCodec.error?.includes('vp9') ||
    verif84BadDims.isValid ||
    !verif84BadDims.error?.includes('1920')
  ) {
    throw new Error(`Test 84 Failed: Codec/dimension probe validation failed: ${JSON.stringify({ verif84BadCodec, verif84BadDims })}`);
  }
  testsPassed++;

  // Test 85: Orchestrator Truncated/Corrupted Media Cleanup & Asset Preservation
  const managedDir85 = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-orch85-'));
  const testDb85 = createDatabaseClient({ dbPath: ':memory:', wal: false });
  initializeSchema(testDb85);
  const draftRepo85 = new SqliteContentDraftRepository(testDb85.db);

  const draft85 = await draftRepo85.create({
    platform: 'INSTAGRAM',
    format: 'SHORT_VIDEO_SCRIPT',
    hook: { hookText: 'Hook 85' },
    body: 'Body 85',
    hashtags: [],
    visualSuggestions: [],
    payloadHash: 'hash_85',
    status: 'DRAFT',
  });

  // Renderer will write a truncated MP4 file
  const corruptRenderer85: IVideoRenderer = {
    rendererName: 'ffmpeg',
    isAvailable: true,
    isMock: false,
    render: async (renderInput) => {
      const truncatedBuf = createSyntheticMp4Buffer().subarray(0, 50); // cut mid-stream
      await fs.mkdir(path.dirname(renderInput.outputFilePath!), { recursive: true });
      await fs.writeFile(renderInput.outputFilePath!, truncatedBuf);
      return {
        outputFilePath: renderInput.outputFilePath!,
        format: 'mp4',
        durationMs: 3000,
        fileSizeBytes: truncatedBuf.length,
        dimensions: { width: 1080, height: 1920 },
        fps: 30,
        codecs: { video: 'h264', audio: 'aac' },
        renderedAt: new Date().toISOString(),
        rendererName: 'ffmpeg',
        isMock: false,
        sha256Hash: crypto.createHash('sha256').update(truncatedBuf).digest('hex'),
      };
    },
  };

  const orch85 = new ReelMediaOrchestrator({
    ttsProvider: new MockTextToSpeechProvider(),
    subtitleGenerator: new KineticSubtitleGenerator(),
    videoRenderer: corruptRenderer85,
    draftsRepo: draftRepo85,
    assetStoreDir: managedDir85,
  });

  let verifErrorCaught85 = false;
  try {
    await orch85.orchestrateReel({
      draftId: draft85.id,
      script: 'Test script for truncated render cleanup',
    });
  } catch (err: any) {
    if (err instanceof VideoRenderError && err.code === 'VERIFICATION_FAILED') {
      verifErrorCaught85 = true;
    }
  }

  const filesInManagedDir85 = await fs.readdir(managedDir85);
  const draftAfterFail85 = await draftRepo85.getById(draft85.id);
  await fs.rm(managedDir85, { recursive: true, force: true });

  if (!verifErrorCaught85 || filesInManagedDir85.length !== 0 || Boolean(draftAfterFail85?.mediaAsset)) {
    throw new Error(`Test 85 Failed: Corrupted MP4 output was not rejected and unlinked, or draft was mutated: ${JSON.stringify({
      verifErrorCaught85,
      filesInManagedDir85,
      draftMediaAsset: draftAfterFail85?.mediaAsset,
    })}`);
  }
  testsPassed++;

  // Test 86: Real-Render Smoke Test Contract & Explicit Prerequisite Reporting
  const smokeResult = await runRealRenderSmokeTest();
  if (smokeResult.status === 'SKIPPED') {
    // Explicitly verify the contract when host lacks binaries:
    // 1. status is 'SKIPPED' (not PASSED)
    // 2. skippedReason is non-empty and identifies the missing binary
    // 3. verifiedPlayable is strictly false
    if (!smokeResult.skippedReason || !smokeResult.skippedReason.includes('FFmpeg or FFprobe') || smokeResult.verifiedPlayable !== false) {
      throw new Error(`Test 86 Failed: Invalid SKIPPED smoke test contract: ${JSON.stringify(smokeResult)}`);
    }
  } else if (smokeResult.status === 'PASSED') {
    // Verified real render succeeded
    if (!smokeResult.verifiedPlayable || smokeResult.codecs?.video !== 'h264' || smokeResult.codecs?.audio !== 'aac') {
      throw new Error(`Test 86 Failed: Real render smoke test did not produce verified playable H.264/AAC media: ${JSON.stringify(smokeResult)}`);
    }
  } else {
    throw new Error(`Test 86 Failed: Real-render smoke test failed: ${smokeResult.error}`);
  }
  testsPassed++;

  // Test 87: M18A-R1 Filtergraph includes explicit millisecond-precision '-t' duration cap before output path
  const fgBoundedArgs = buildReelFiltergraphArguments({
    audioFilePath: '/tmp/audio.wav',
    subtitleFilePath: 'subtitles.ass',
    outputFilePath: '/tmp/output.mp4',
    width: 1080,
    height: 1920,
    fps: 30,
    durationSeconds: 1.525,
    useRelativeSubtitlePath: true,
  });
  const tFlagIndex = fgBoundedArgs.indexOf('-t');
  if (
    tFlagIndex === -1 ||
    fgBoundedArgs[tFlagIndex + 1] !== '1.525' ||
    fgBoundedArgs[fgBoundedArgs.length - 1] !== '/tmp/output.mp4' ||
    !fgBoundedArgs.includes('-shortest')
  ) {
    throw new Error(`Test 87 Failed: Expected explicit '-t 1.525' duration bound before output path, got: ${JSON.stringify(fgBoundedArgs)}`);
  }
  testsPassed++;

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}
