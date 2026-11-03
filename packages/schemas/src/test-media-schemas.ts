import {
  RenderedMediaAssetSchema,
  CreateRenderedMediaAssetInputSchema,
  MediaTypeSchema,
  MediaStorageModeSchema,
  MediaDimensionsSchema,
  MediaCodecInfoSchema,
  ReelSafeZoneConfigSchema,
  ContentDraftSchema,
  isRealRenderedMediaAsset,
} from './index.js';

/**
 * Focused Unit Test Suite for Step 54 Phase 1: Media Schemas & Domain Contracts
 */
export async function runMediaSchemaTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 39;

  const validValidHexHash = 'a'.repeat(64); // 64-char lowercase hex
  const validIsoNow = new Date().toISOString();

  const validReelAsset = {
    assetId: 'asset_reel_001',
    draftId: 'drf_reel_001',
    mediaType: 'VIDEO_REEL' as const,
    storageMode: 'LOCAL_FILE' as const,
    filePath: '.infloura/assets/reels/asset_reel_001.mp4',
    localPreviewUrl: '/v1/media/reels/asset_reel_001.mp4',
    publicMediaUrl: null,
    durationSeconds: 28.5,
    dimensions: {
      width: 1080,
      height: 1920,
    },
    fps: 30,
    codec: {
      video: 'h264',
      audio: 'aac',
    },
    sha256Hash: validValidHexHash,
    fileSizeBytes: 4_520_100,
    renderedAt: validIsoNow,
    rendererEngine: 'ffmpeg',
    ttsVoice: 'en-US-ChristopherNeural',
    safeZone: {
      topMarginPx: 220,
      bottomMarginPx: 380,
      leftMarginPx: 80,
      rightMarginPx: 140,
    },
  };

  // Test 1: Complete valid asset passes validation
  const parsed1 = RenderedMediaAssetSchema.safeParse(validReelAsset);
  if (!parsed1.success) {
    throw new Error(`Test 1 Failed: Expected valid asset to parse, got: ${JSON.stringify(parsed1.error.issues)}`);
  }
  testsPassed++;

  // Test 2: Asset with minimal fields uses proper defaults
  const minimalAsset = {
    assetId: 'asset_min_001',
    filePath: '.infloura/assets/reels/min.mp4',
    localPreviewUrl: 'http://127.0.0.1:3000/v1/media/reels/min.mp4',
    durationSeconds: 15,
    dimensions: { width: 1080, height: 1920 },
    sha256Hash: 'b'.repeat(64),
    renderedAt: validIsoNow,
  };
  const parsed2 = RenderedMediaAssetSchema.safeParse(minimalAsset);
  if (!parsed2.success) {
    throw new Error(`Test 2 Failed: Expected minimal asset to parse with defaults, got: ${JSON.stringify(parsed2.error.issues)}`);
  }
  if (
    parsed2.data.mediaType !== 'VIDEO_REEL' ||
    parsed2.data.storageMode !== 'LOCAL_FILE' ||
    parsed2.data.publicMediaUrl !== null ||
    parsed2.data.fps !== 30 ||
    parsed2.data.codec.video !== 'h264' ||
    parsed2.data.codec.audio !== 'aac' ||
    parsed2.data.rendererEngine !== 'ffmpeg' ||
    parsed2.data.safeZone.topMarginPx !== 220 ||
    parsed2.data.safeZone.bottomMarginPx !== 380
  ) {
    throw new Error(`Test 2 Failed: Defaults were not correctly populated: ${JSON.stringify(parsed2.data)}`);
  }
  testsPassed++;

  // Test 3: Invalid SHA-256 hash - non-hex characters rejected
  const invalidHashNonHex = {
    ...validReelAsset,
    sha256Hash: 'g'.repeat(64), // 'g' is not hex
  };
  const parsed3 = RenderedMediaAssetSchema.safeParse(invalidHashNonHex);
  if (parsed3.success) {
    throw new Error('Test 3 Failed: Expected non-hex hash to be rejected');
  }
  testsPassed++;

  // Test 4: Invalid SHA-256 hash - short hash (32 chars) rejected
  const invalidHashShort = {
    ...validReelAsset,
    sha256Hash: 'a'.repeat(32),
  };
  const parsed4 = RenderedMediaAssetSchema.safeParse(invalidHashShort);
  if (parsed4.success) {
    throw new Error('Test 4 Failed: Expected short hash to be rejected');
  }
  testsPassed++;

  // Test 5: Invalid SHA-256 hash - oversized hash (65 chars) rejected
  const invalidHashLong = {
    ...validReelAsset,
    sha256Hash: 'a'.repeat(65),
  };
  const parsed5 = RenderedMediaAssetSchema.safeParse(invalidHashLong);
  if (parsed5.success) {
    throw new Error('Test 5 Failed: Expected 65-char hash to be rejected');
  }
  testsPassed++;

  // Test 6: Invalid SHA-256 hash - empty string rejected
  const invalidHashEmpty = {
    ...validReelAsset,
    sha256Hash: '',
  };
  const parsed6 = RenderedMediaAssetSchema.safeParse(invalidHashEmpty);
  if (parsed6.success) {
    throw new Error('Test 6 Failed: Expected empty hash to be rejected');
  }
  testsPassed++;

  // Test 7: Invalid duration - zero duration rejected
  const invalidDurationZero = {
    ...validReelAsset,
    durationSeconds: 0,
  };
  const parsed7 = RenderedMediaAssetSchema.safeParse(invalidDurationZero);
  if (parsed7.success) {
    throw new Error('Test 7 Failed: Expected zero duration to be rejected');
  }
  testsPassed++;

  // Test 8: Invalid duration - negative duration rejected
  const invalidDurationNegative = {
    ...validReelAsset,
    durationSeconds: -10,
  };
  const parsed8 = RenderedMediaAssetSchema.safeParse(invalidDurationNegative);
  if (parsed8.success) {
    throw new Error('Test 8 Failed: Expected negative duration to be rejected');
  }
  testsPassed++;

  // Test 9: Invalid duration - exceeding 60s Reel limit rejected
  const invalidDurationTooLong = {
    ...validReelAsset,
    durationSeconds: 61,
  };
  const parsed9 = RenderedMediaAssetSchema.safeParse(invalidDurationTooLong);
  if (parsed9.success) {
    throw new Error('Test 9 Failed: Expected duration > 60s to be rejected');
  }
  testsPassed++;

  // Test 10: Invalid dimensions - negative width rejected
  const invalidWidthNegative = {
    ...validReelAsset,
    dimensions: { width: -1080, height: 1920 },
  };
  const parsed10 = RenderedMediaAssetSchema.safeParse(invalidWidthNegative);
  if (parsed10.success) {
    throw new Error('Test 10 Failed: Expected negative width to be rejected');
  }
  testsPassed++;

  // Test 11: Invalid dimensions - zero height rejected
  const invalidHeightZero = {
    ...validReelAsset,
    dimensions: { width: 1080, height: 0 },
  };
  const parsed11 = RenderedMediaAssetSchema.safeParse(invalidHeightZero);
  if (parsed11.success) {
    throw new Error('Test 11 Failed: Expected zero height to be rejected');
  }
  testsPassed++;

  // Test 12: Invalid dimensions - non-integer dimensions rejected
  const invalidDimensionFloat = {
    ...validReelAsset,
    dimensions: { width: 1080.5, height: 1920 },
  };
  const parsed12 = RenderedMediaAssetSchema.safeParse(invalidDimensionFloat);
  if (parsed12.success) {
    throw new Error('Test 12 Failed: Expected fractional width to be rejected');
  }
  testsPassed++;

  // Test 13: Invalid dimensions - horizontal video (1920x1080) for VIDEO_REEL rejected
  const invalidOrientationHorizontal = {
    ...validReelAsset,
    dimensions: { width: 1920, height: 1080 },
  };
  const parsed13 = RenderedMediaAssetSchema.safeParse(invalidOrientationHorizontal);
  if (parsed13.success) {
    throw new Error('Test 13 Failed: Expected horizontal dimensions for VIDEO_REEL to be rejected');
  }
  testsPassed++;

  // Test 14: DEF-54.1 - localPreviewUrl must be non-empty
  const invalidLocalUrlEmpty = {
    ...validReelAsset,
    localPreviewUrl: '',
  };
  const parsed14 = RenderedMediaAssetSchema.safeParse(invalidLocalUrlEmpty);
  if (parsed14.success) {
    throw new Error('Test 14 Failed: Expected empty localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14b: DEF-54.1 - protocol-relative URL rejected
  const invalidLocalProtoRelative = {
    ...validReelAsset,
    localPreviewUrl: '//attacker.com/malicious.mp4',
  };
  const parsed14b = RenderedMediaAssetSchema.safeParse(invalidLocalProtoRelative);
  if (parsed14b.success) {
    throw new Error('Test 14b Failed: Expected protocol-relative localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14c: DEF-54.1 - dangerous scheme javascript: rejected
  const invalidLocalJs = {
    ...validReelAsset,
    localPreviewUrl: 'javascript:alert(1)',
  };
  const parsed14c = RenderedMediaAssetSchema.safeParse(invalidLocalJs);
  if (parsed14c.success) {
    throw new Error('Test 14c Failed: Expected javascript: localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14d: DEF-54.1 - dangerous scheme file: rejected
  const invalidLocalFile = {
    ...validReelAsset,
    localPreviewUrl: 'file:///C:/Windows/System32/cmd.exe',
  };
  const parsed14d = RenderedMediaAssetSchema.safeParse(invalidLocalFile);
  if (parsed14d.success) {
    throw new Error('Test 14d Failed: Expected file: localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14e: DEF-54.1 - dangerous scheme data: rejected
  const invalidLocalData = {
    ...validReelAsset,
    localPreviewUrl: 'data:text/html,<script>alert(1)</script>',
  };
  const parsed14e = RenderedMediaAssetSchema.safeParse(invalidLocalData);
  if (parsed14e.success) {
    throw new Error('Test 14e Failed: Expected data: localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14f: DEF-54.1 - dangerous scheme vbscript: rejected
  const invalidLocalVbs = {
    ...validReelAsset,
    localPreviewUrl: 'vbscript:msgbox(1)',
  };
  const parsed14f = RenderedMediaAssetSchema.safeParse(invalidLocalVbs);
  if (parsed14f.success) {
    throw new Error('Test 14f Failed: Expected vbscript: localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14g: DEF-54.1 - embedded credentials rejected
  const invalidLocalCredentials = {
    ...validReelAsset,
    localPreviewUrl: 'http://admin:secret@localhost:3000/v1/media/reels/reel.mp4',
  };
  const parsed14g = RenderedMediaAssetSchema.safeParse(invalidLocalCredentials);
  if (parsed14g.success) {
    throw new Error('Test 14g Failed: Expected embedded credentials in localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14h: DEF-54.1 - non-loopback host rejected
  const invalidLocalNonLoopback = {
    ...validReelAsset,
    localPreviewUrl: 'http://example.com/v1/media/reels/reel.mp4',
  };
  const parsed14h = RenderedMediaAssetSchema.safeParse(invalidLocalNonLoopback);
  if (parsed14h.success) {
    throw new Error('Test 14h Failed: Expected non-loopback host in localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14i: DEF-54.1 - valid loopback IPv6 accepted
  const validLocalIpv6 = {
    ...validReelAsset,
    localPreviewUrl: 'http://[::1]:3000/v1/media/reels/reel.mp4',
  };
  const parsed14i = RenderedMediaAssetSchema.safeParse(validLocalIpv6);
  if (!parsed14i.success) {
    throw new Error(`Test 14i Failed: Expected valid loopback IPv6 to pass: ${JSON.stringify(parsed14i.error.issues)}`);
  }
  testsPassed++;

  // Test 14j: DEF-54.2 - backslash prefix /\\ and /\\evil.com rejected
  const invalidLocalBackslashPrefix = {
    ...validReelAsset,
    localPreviewUrl: '/\\evil.com/video.mp4',
  };
  const parsed14j = RenderedMediaAssetSchema.safeParse(invalidLocalBackslashPrefix);
  if (parsed14j.success) {
    throw new Error('Test 14j Failed: Expected backslash prefix in localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14k: DEF-54.2 - internal backslashes rejected
  const invalidLocalInternalBackslash = {
    ...validReelAsset,
    localPreviewUrl: '/v1/media\\reels/video.mp4',
  };
  const parsed14k = RenderedMediaAssetSchema.safeParse(invalidLocalInternalBackslash);
  if (parsed14k.success) {
    throw new Error('Test 14k Failed: Expected internal backslash in localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14l: DEF-54.2 - NUL byte \0 rejected
  const invalidLocalNul = {
    ...validReelAsset,
    localPreviewUrl: '/v1/media/\0reel.mp4',
  };
  const parsed14l = RenderedMediaAssetSchema.safeParse(invalidLocalNul);
  if (parsed14l.success) {
    throw new Error('Test 14l Failed: Expected NUL byte in localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14m: DEF-54.2 - ASCII control characters CR/LF rejected
  const invalidLocalCrLf = {
    ...validReelAsset,
    localPreviewUrl: '/v1/media/\r\nreel.mp4',
  };
  const parsed14m = RenderedMediaAssetSchema.safeParse(invalidLocalCrLf);
  if (parsed14m.success) {
    throw new Error('Test 14m Failed: Expected CRLF in localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 14n: DEF-54.2 - surrounding whitespace rejected
  const invalidLocalSurroundingWhitespace = {
    ...validReelAsset,
    localPreviewUrl: '  /v1/media/reels/reel.mp4  ',
  };
  const parsed14n = RenderedMediaAssetSchema.safeParse(invalidLocalSurroundingWhitespace);
  if (parsed14n.success) {
    throw new Error('Test 14n Failed: Expected surrounding whitespace in localPreviewUrl to be rejected');
  }
  testsPassed++;

  // Test 15: Local vs Public URL - publicMediaUrl must be null or unset in Step 54
  const invalidPublicUrlSet = {
    ...validReelAsset,
    publicMediaUrl: 'https://cdn.infloura.com/reels/asset_reel_001.mp4',
  };
  const parsed15 = RenderedMediaAssetSchema.safeParse(invalidPublicUrlSet);
  if (parsed15.success) {
    throw new Error('Test 15 Failed: Expected publicMediaUrl with string value to be rejected in Step 54');
  }
  testsPassed++;

  // Test 16: Local vs Public URL - attempting to set publicMediaUrl to localhost rejected
  const invalidPublicUrlLocalhost = {
    ...validReelAsset,
    publicMediaUrl: 'http://localhost:3000/assets/reels/asset_reel_001.mp4',
  };
  const parsed16 = RenderedMediaAssetSchema.safeParse(invalidPublicUrlLocalhost);
  if (parsed16.success) {
    throw new Error('Test 16 Failed: Expected publicMediaUrl with localhost to be rejected in Step 54');
  }
  testsPassed++;

  // Test 17: Local vs Public URL - valid local preview with publicMediaUrl: null succeeds
  const validLocalWithExplicitNull = {
    ...validReelAsset,
    localPreviewUrl: 'http://localhost:3000/v1/media/reels/reel.mp4',
    publicMediaUrl: null,
  };
  const parsed17 = RenderedMediaAssetSchema.safeParse(validLocalWithExplicitNull);
  if (!parsed17.success) {
    throw new Error(`Test 17 Failed: Expected valid local preview with explicit null publicMediaUrl to pass: ${JSON.stringify(parsed17.error.issues)}`);
  }
  testsPassed++;

  // Test 18: Safe-zone config - negative top margin rejected
  const invalidSafeZoneNegative = {
    ...validReelAsset,
    safeZone: {
      topMarginPx: -10,
      bottomMarginPx: 380,
      leftMarginPx: 80,
      rightMarginPx: 140,
    },
  };
  const parsed18 = RenderedMediaAssetSchema.safeParse(invalidSafeZoneNegative);
  if (parsed18.success) {
    throw new Error('Test 18 Failed: Expected negative safe-zone margin to be rejected');
  }
  testsPassed++;

  // Test 19: Safe-zone schema standalone validation
  const defaultSafeZone = ReelSafeZoneConfigSchema.parse({});
  if (
    defaultSafeZone.topMarginPx !== 220 ||
    defaultSafeZone.bottomMarginPx !== 380 ||
    defaultSafeZone.leftMarginPx !== 80 ||
    defaultSafeZone.rightMarginPx !== 140
  ) {
    throw new Error(`Test 19 Failed: Safe-zone defaults mismatch: ${JSON.stringify(defaultSafeZone)}`);
  }
  testsPassed++;

  // Test 20: Backward compatibility - ContentDraftSchema without mediaAsset parses successfully
  const legacyDraft = {
    id: 'drf_legacy_001',
    opportunityId: 'opp_001',
    platform: 'INSTAGRAM' as const,
    format: 'POST' as const,
    status: 'DRAFT' as const,
    hook: { hookText: 'Legacy Hook' },
    body: 'Legacy Body',
    callToAction: 'Comment FLOW',
    hashtags: ['#automation'],
    visualSuggestions: ['Split screen'],
    payloadHash: 'c'.repeat(64),
    createdAt: validIsoNow,
    updatedAt: validIsoNow,
  };
  const parsed20 = ContentDraftSchema.safeParse(legacyDraft);
  if (!parsed20.success) {
    throw new Error(`Test 20 Failed: Expected legacy draft without mediaAsset to parse: ${JSON.stringify(parsed20.error.issues)}`);
  }
  if (parsed20.data.mediaAsset !== undefined) {
    throw new Error('Test 20 Failed: Expected mediaAsset to be undefined on legacy draft');
  }
  testsPassed++;

  // Test 21: Backward compatibility - ContentDraftSchema with valid mediaAsset parses successfully
  const draftWithMedia = {
    ...legacyDraft,
    id: 'drf_with_media_001',
    mediaAsset: validReelAsset,
  };
  const parsed21 = ContentDraftSchema.safeParse(draftWithMedia);
  if (!parsed21.success) {
    throw new Error(`Test 21 Failed: Expected draft with valid mediaAsset to parse: ${JSON.stringify(parsed21.error.issues)}`);
  }
  if (parsed21.data.mediaAsset?.assetId !== 'asset_reel_001') {
    throw new Error('Test 21 Failed: mediaAsset data was not properly bound to parsed draft');
  }
  testsPassed++;

  // Test 22: ContentDraftSchema with invalid mediaAsset fails validation
  const draftWithBadMedia = {
    ...legacyDraft,
    id: 'drf_bad_media_001',
    mediaAsset: {
      ...validReelAsset,
      sha256Hash: 'invalid-hash',
    },
  };
  const parsed22 = ContentDraftSchema.safeParse(draftWithBadMedia);
  if (parsed22.success) {
    throw new Error('Test 22 Failed: Expected draft with bad mediaAsset hash to be rejected');
  }
  testsPassed++;

  // Test 23: CreateRenderedMediaAssetInputSchema omits renderedAt and accepts valid creation payload
  const createInputPayload = {
    assetId: 'asset_create_001',
    filePath: '.infloura/assets/reels/create.mp4',
    localPreviewUrl: '/v1/media/reels/create.mp4',
    durationSeconds: 20,
    dimensions: { width: 1080, height: 1920 },
    sha256Hash: 'd'.repeat(64),
  };
  const parsed23 = CreateRenderedMediaAssetInputSchema.safeParse(createInputPayload);
  if (!parsed23.success) {
    throw new Error(`Test 23 Failed: Expected CreateRenderedMediaAssetInputSchema to parse: ${JSON.stringify(parsed23.error.issues)}`);
  }
  testsPassed++;

  // Test 24: MediaCodecInfoSchema validates default and custom video/audio codecs
  const defaultCodec = MediaCodecInfoSchema.parse({});
  const customCodec = MediaCodecInfoSchema.parse({ video: 'h264_nvenc', audio: 'aac' });
  if (defaultCodec.video !== 'h264' || defaultCodec.audio !== 'aac' || customCodec.video !== 'h264_nvenc') {
    throw new Error('Test 24 Failed: MediaCodecInfoSchema validation mismatch');
  }
  testsPassed++;

  // Test 25: Taxonomy validation for MediaTypeSchema, MediaStorageModeSchema, MediaDimensionsSchema
  const validMediaType = MediaTypeSchema.safeParse('VIDEO_REEL');
  const invalidMediaType = MediaTypeSchema.safeParse('TIKTOK_AUDIO');
  const validStorageMode = MediaStorageModeSchema.safeParse('LOCAL_FILE');
  const validDims = MediaDimensionsSchema.safeParse({ width: 1080, height: 1920 });
  if (!validMediaType.success || invalidMediaType.success || !validStorageMode.success || !validDims.success) {
    throw new Error('Test 25 Failed: Taxonomy schema validation mismatch');
  }
  testsPassed++;

  // Test 39: AUD-54.1 - isMock discriminator defaults to false, accepts true, and isRealRenderedMediaAsset guards mock boundary
  const parsedReal = RenderedMediaAssetSchema.parse(validReelAsset);
  if (parsedReal.isMock !== false || !isRealRenderedMediaAsset(parsedReal)) {
    throw new Error('Test 39 Failed: Expected default isMock to be false and recognized as real asset');
  }

  const mockAssetInput = {
    ...validReelAsset,
    assetId: 'asset_mock_001',
    isMock: true,
  };
  const parsedMock = RenderedMediaAssetSchema.parse(mockAssetInput);
  if (parsedMock.isMock !== true || isRealRenderedMediaAsset(parsedMock)) {
    throw new Error('Test 39 Failed: Expected explicit isMock=true to be preserved and rejected by isRealRenderedMediaAsset');
  }

  // Ensure an asset with isMock=false but mock-video-renderer engine is rejected
  const mockEngineAsset = {
    ...validReelAsset,
    rendererEngine: 'mock-video-renderer',
    isMock: false,
  };
  const parsedMockEngine = RenderedMediaAssetSchema.parse(mockEngineAsset);
  if (isRealRenderedMediaAsset(parsedMockEngine)) {
    throw new Error('Test 39 Failed: Expected mock-video-renderer engine to be rejected by isRealRenderedMediaAsset even if isMock=false');
  }
  testsPassed++;

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}
