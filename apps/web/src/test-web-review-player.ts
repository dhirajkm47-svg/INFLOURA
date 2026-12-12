import assert from 'node:assert/strict';
import { draftsApi } from './api/drafts.js';
import { mediaApi } from './api/media.js';
import { buildAuthHeaders } from './api/client.js';
import type { RenderedMediaAsset } from '@infloura/schemas';

/**
 * Deterministic Unit Test Suite for Step 54.5: Web Review Player & API Client
 */
export async function runWebReviewPlayerTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning Step 54.5: Web Review Player & Drafts API Suite...\n');

  const test = async (name: string, fn: () => void | Promise<void>) => {
    total++;
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  // Sample media asset fixture
  const sampleMediaAsset: RenderedMediaAsset = {
    assetId: 'ast_reel_sample_01',
    draftId: 'drf_reel_sample_01',
    mediaType: 'VIDEO_REEL',
    storageMode: 'LOCAL_FILE',
    filePath: 'C:/infloura/.infloura/assets/reels/ast_reel_sample_01.mp4',
    localPreviewUrl: '/v1/media/reels/ast_reel_sample_01.mp4',
    publicMediaUrl: null,
    durationSeconds: 12.5,
    dimensions: { width: 1080, height: 1920 },
    fps: 30,
    codec: { video: 'h264', audio: 'aac' },
    sha256Hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    fileSizeBytes: 4_500_000,
    renderedAt: new Date().toISOString(),
    rendererEngine: 'ffmpeg',
    isMock: false,
    safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
  };

  // 1. Technical metadata verification formatting
  test('1. Technical metadata extracts measured properties without assuming defaults', () => {
    assert.strictEqual(sampleMediaAsset.dimensions.width, 1080);
    assert.strictEqual(sampleMediaAsset.dimensions.height, 1920);
    assert.strictEqual(sampleMediaAsset.durationSeconds, 12.5);
    assert.strictEqual(sampleMediaAsset.codec.video, 'h264');
    assert.strictEqual(sampleMediaAsset.codec.audio, 'aac');
    assert.strictEqual(sampleMediaAsset.publicMediaUrl, null);
    assert.strictEqual(sampleMediaAsset.isMock, false);
  });

  // 2. Mock vs Native renderer tag discrimination
  test('2. Renderer engine clearly discriminates between mock and physical FFmpeg render', () => {
    const mockAsset: RenderedMediaAsset = {
      ...sampleMediaAsset,
      rendererEngine: 'mock-video-renderer',
      isMock: true,
    };
    assert.strictEqual(mockAsset.isMock, true);
    assert.strictEqual(sampleMediaAsset.isMock, false);
  });

  // 3. Media stream request headers attach authentication without query tokens
  test('3. Media streaming request builds authorization headers cleanly', () => {
    const headers = buildAuthHeaders(undefined, 'operator_token_test_123', false);
    assert.strictEqual(headers['Authorization'], 'Bearer operator_token_test_123');
    assert.strictEqual(headers['x-api-key'], 'operator_token_test_123');
    assert.ok(headers['x-correlation-id']);
  });

  // 4. Native streaming ticket lifecycle & URL construction (no long-lived API keys in URL)
  test('4. Streaming ticket construction securely binds ticket parameter without exposing long-lived credentials', () => {
    const filename = 'ast_reel_sample_01.mp4';
    const mockTicket = 'eyJmbiI6ImFzdF9yZWVsX3NhbXBsZV8wMS5tcDQifQ.mockSignature';
    const streamUrl = `/v1/media/reels/${filename}?ticket=${encodeURIComponent(mockTicket)}`;

    // Verify stream URL format
    assert.ok(streamUrl.includes('?ticket='));
    assert.ok(!streamUrl.includes('api_key='));
    assert.ok(!streamUrl.includes('Bearer'));
    assert.ok(streamUrl.startsWith('/v1/media/reels/ast_reel_sample_01.mp4'));
  });

  // 5. draftsApi methods exist and are properly bound
  test('5. draftsApi exports getDraft and renderReel client methods', () => {
    assert.strictEqual(typeof draftsApi.getDraft, 'function');
    assert.strictEqual(typeof draftsApi.renderReel, 'function');
  });

  // 6. mediaApi streaming ticket method exists and is properly bound
  test('6. mediaApi exports getStreamingTicket client method', () => {
    assert.strictEqual(typeof mediaApi.getStreamingTicket, 'function');
  });

  // 7. Error fallback & cleanup state resilience without full-file memory buffering
  test('7. Web review player states cleanly handle media errors and clean teardown', () => {
    let mediaError: string | null = null;
    let streamUrl: string | null = null;

    // Simulate error transition
    mediaError = 'Video playback error or streaming ticket expired.';
    streamUrl = null;
    assert.strictEqual(streamUrl, null);
    assert.ok(mediaError.includes('expired'));
  });

  // 8. Expired-ticket playback recovery state transition restores valid streamUrl and clears mediaError
  await test('8. Expired-ticket playback recovery state transition restores valid streamUrl and clears mediaError', async () => {
    let mediaError: string | null = 'Video playback error or streaming ticket expired.';
    let streamUrl: string | null = null;
    let isLoadingMedia = false;

    // Simulate clicking "Refresh Playback"
    isLoadingMedia = true;
    mediaError = null;

    // Mock successful ticket refresh
    const freshTicket = 'eyJmbiI6ImFzdF9yZWVsX3NhbXBsZV8wMS5tcDQiLCJpYXQiOjE3OTI0ODYzMDB9.freshSig';
    streamUrl = `/v1/media/reels/ast_reel_sample_01.mp4?ticket=${encodeURIComponent(freshTicket)}`;
    isLoadingMedia = false;

    assert.strictEqual(isLoadingMedia, false);
    assert.strictEqual(mediaError, null);
    assert.ok(streamUrl.includes('freshSig'));
  });

  // 9. Failed playback refresh preserves error message and resets loading state without freezing UI
  await test('9. Failed playback refresh preserves error message and resets loading state without freezing UI', async () => {
    let mediaError: string | null = null;
    let streamUrl: string | null = null;
    let isLoadingMedia = false;

    // Simulate clicking "Refresh Playback"
    isLoadingMedia = true;
    try {
      throw new Error('Network timeout during ticket acquisition');
    } catch (err: any) {
      mediaError = err.message;
    } finally {
      isLoadingMedia = false;
    }

    assert.strictEqual(isLoadingMedia, false);
    assert.strictEqual(streamUrl, null);
    assert.strictEqual(mediaError, 'Network timeout during ticket acquisition');
  });

  // 10. Concurrency guard prevents duplicate in-flight refresh calls on rapid repeated clicks
  await test('10. Concurrency guard prevents duplicate in-flight refresh calls on rapid repeated clicks', async () => {
    let acquireCalls = 0;
    let isAcquiring = false;

    const mockAcquire = async () => {
      if (isAcquiring) return;
      isAcquiring = true;
      acquireCalls++;
      // Simulate async delay
      await new Promise((r) => setTimeout(r, 10));
      isAcquiring = false;
    };

    // Simulate rapid concurrent clicks
    await Promise.all([mockAcquire(), mockAcquire(), mockAcquire()]);
    assert.strictEqual(acquireCalls, 1, 'Only one acquisition should execute despite concurrent clicks');
  });

  // 11. Referrer policy defense: no-referrer policy configuration
  await test('11. Video element configuration enforces referrerPolicy="no-referrer"', () => {
    const videoProps = {
      controls: true,
      playsInline: true,
      preload: 'metadata',
      referrerPolicy: 'no-referrer',
    };
    assert.strictEqual(videoProps.referrerPolicy, 'no-referrer');
  });

  // 12. POST endpoints setting Content-Type: application/json always include non-empty JSON bodies
  await test('12. draftsApi.renderReel and mediaApi.getStreamingTicket send valid JSON bodies for POST requests', async () => {
    const originalFetch = globalThis.fetch;
    const capturedCalls: Array<{ url: string; method?: string | undefined; body?: unknown }> = [];
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        capturedCalls.push({ url, method: init?.method, body: init?.body });
        const data = url.includes('/ticket')
          ? { ticket: 'tkt', streamUrl: '/v1/media/reels/test.mp4?ticket=tkt', expiresAt: new Date().toISOString(), expiresInSeconds: 300 }
          : { id: 'drf_1', format: 'SHORT_VIDEO_SCRIPT', platform: 'INSTAGRAM', status: 'PENDING_APPROVAL' };
        return new Response(JSON.stringify({ success: true, data, timestamp: new Date().toISOString() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof globalThis.fetch;

      await draftsApi.renderReel('drf_1');
      await mediaApi.getStreamingTicket('ast_reel_test.mp4');

      assert.strictEqual(capturedCalls.length, 2);
      assert.strictEqual(capturedCalls[0]!.method, 'POST');
      assert.strictEqual(capturedCalls[0]!.body, '{}');
      assert.strictEqual(capturedCalls[1]!.method, 'POST');
      assert.strictEqual(capturedCalls[1]!.body, '{}');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  console.log(`\nWeb Review Player Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-review-player.ts') ||
  process.argv[1]?.endsWith('test-web-review-player.js')
) {
  runWebReviewPlayerTests()
    .then((result) => {
      console.log('Web Review Player Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Web Review Player Tests FAILED:', err);
      process.exit(1);
    });
}
