import assert from 'node:assert/strict';
import {
  OpenAICompatibleScenePlannerProvider,
  ScenePlannerProviderError,
  createScenePlannerProvider,
  DisabledScenePlannerProvider,
  type ScenePlanningRequest,
} from './index.js';

function makeSampleRequest(): ScenePlanningRequest {
  return {
    projectId: 'vproj_test_1',
    workspaceId: 'ws_test_1',
    planningJobId: 'vapj_test_1',
    nextPlanRevision: 1,
    promptVersion: 'scene-planner-v1.0',
    correlationId: 'corr_test_m62',
    brief: {
      profile: 'REEL_9_16',
      targetDurationMs: 10_000,
      brief: 'Product launch hook and CTA.',
      maxAttempts: 3,
    },
    verifiedAssetCatalog: [
      {
        assetId: 'mast_clip_1',
        mediaKind: 'VIDEO',
        originalFilename: 'intro.mp4',
        durationMs: 12_000,
        width: 1080,
        height: 1920,
        fps: 30,
        hasAudioStream: true,
      },
    ],
  };
}

function makeValidScenePlanJson(req: ScenePlanningRequest) {
  return {
    schemaVersion: '1.0',
    projectId: req.projectId,
    workspaceId: req.workspaceId,
    planRevision: req.nextPlanRevision,
    sourcePlanningJobId: req.planningJobId,
    promptVersion: req.promptVersion,
    profile: 'REEL_9_16',
    fpsNum: 30,
    fpsDen: 1,
    targetDurationMs: 10_000,
    narrativeSummary: 'Launch narrative.',
    scenes: [
      {
        sceneId: 'sc_1',
        orderIndex: 0,
        narrativePurpose: 'HOOK',
        objective: 'Hook viewers',
        startFrame: 0,
        endFrame: 300,
        scriptSegment: 'Watch this!',
        visualIntent: 'Product clip',
        shotType: 'CLOSE_UP',
        cameraMovement: 'STATIC',
        suggestedAssetId: 'mast_clip_1',
        suggestedSourceInFrame: 0,
        suggestedSourceOutFrame: 300,
        transitionToNext: { type: 'NONE', durationFrames: 0 },
        confidence: 0.92,
        explanation: 'High energy opener',
      },
    ],
  };
}

export async function runVideoEditingV1M62Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 12;

  console.log('\nRunning AI Video Editing V1 Milestone 6.2 AI Planning Provider Tests...\n');

  const req = makeSampleRequest();
  const secretApiKey = 'sk_live_secret_m62_key_998877';

  // 1. Default provider is disabled and fails closed
  {
    const def = createScenePlannerProvider({}, {});
    assert.ok(def instanceof DisabledScenePlannerProvider);
    await assert.rejects(() => def.generateScenePlan(req), (e: any) => e.code === 'PROVIDER_DISABLED');
    testsPassed++;
  }

  // 2. Endpoint validation: SSRF private IP / metadata / non-HTTPS rejected
  {
    for (const badUrl of [
      'http://api.omniroute.example.com/v1',
      'https://169.254.169.254/latest',
      'https://10.0.0.5/v1',
      'https://192.168.1.10/v1',
      'https://user:pass@api.example.com/v1',
      'ftp://api.example.com/v1',
    ]) {
      assert.throws(
        () =>
          new OpenAICompatibleScenePlannerProvider({
            baseUrl: badUrl,
            apiKey: secretApiKey,
            model: 'test-model',
          }),
        (err: any) => err instanceof ScenePlannerProviderError && err.code === 'SSRF_BLOCKED'
      );
    }
    testsPassed++;
  }

  // 3. Successful structured JSON + markdown fence strip + telemetry
  {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: 'test-model',
          choices: [
            {
              message: {
                role: 'assistant',
                content: '```json\n' + JSON.stringify(makeValidScenePlanJson(req)) + '\n```',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      fetchFn: mockFetch,
    });
    const res = await provider.generateScenePlan(req);
    assert.equal(res.scenePlan.scenes.length, 1);
    assert.equal(res.tokenUsage?.totalTokens, 360);
    assert.equal(res.correlationId, req.correlationId);
    assert.ok(res.latencyMs >= 0);
    testsPassed++;
  }

  // 4. Malformed JSON rejected
  {
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      maxRetries: 0,
      fetchFn: async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{broken json' } }] }),
          { status: 200 }
        ),
    });
    await assert.rejects(
      () => provider.generateScenePlan(req),
      (err: any) => err instanceof ScenePlannerProviderError && err.code === 'MALFORMED_JSON'
    );
    testsPassed++;
  }

  // 5. Schema rejection & workspace spoofing rejected
  {
    const spoofed = { ...makeValidScenePlanJson(req), workspaceId: 'ws_other_evil' };
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      maxRetries: 0,
      fetchFn: async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(spoofed) } }] }), {
          status: 200,
        }),
    });
    await assert.rejects(
      () => provider.generateScenePlan(req),
      (err: any) => err instanceof ScenePlannerProviderError && err.code === 'SCHEMA_INVALID'
    );
    testsPassed++;
  }

  // 6. Auth failure (401) & Secret redaction in error message
  {
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      maxRetries: 0,
      fetchFn: async () =>
        new Response(`Invalid token: ${secretApiKey}`, { status: 401 }),
    });
    await assert.rejects(
      () => provider.generateScenePlan(req),
      (err: any) => {
        assert.equal(err.code, 'AUTH_ERROR');
        assert.equal(err.retryable, false);
        assert.equal(err.message.includes(secretApiKey), false, 'API key must be redacted');
        return true;
      }
    );
    testsPassed++;
  }

  // 7. Rate limit (429) classified as retryable RATE_LIMIT
  {
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      maxRetries: 0,
      fetchFn: async () =>
        new Response('Too many requests', { status: 429, headers: { 'retry-after': '1' } }),
    });
    await assert.rejects(
      () => provider.generateScenePlan(req),
      (err: any) => err.code === 'RATE_LIMIT' && err.retryable === true
    );
    testsPassed++;
  }

  // 8. Redirect rejection (302) fails closed
  {
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      maxRetries: 0,
      fetchFn: async () => new Response(null, { status: 302, headers: { location: 'https://evil.test' } }),
    });
    await assert.rejects(
      () => provider.generateScenePlan(req),
      (err: any) => err instanceof ScenePlannerProviderError
    );
    testsPassed++;
  }

  // 9. Response byte limit enforced during streaming (UTF-8 multi-byte chars) & cancels reader
  {
    let readerCancelled = false;
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      maxRetries: 0,
      maxResponseBytes: 4096,
      fetchFn: async () => {
        const chunk = Buffer.from('🚀'.repeat(1500), 'utf-8'); // 6000 bytes > 4096
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(chunk);
          },
          cancel() {
            readerCancelled = true;
          },
        });
        return new Response(stream, { status: 200 });
      },
    });
    await assert.rejects(
      () => provider.generateScenePlan(req),
      (err: any) => err.code === 'RESPONSE_TOO_LARGE'
    );
    assert.equal(readerCancelled, true);
    testsPassed++;
  }

  // 10. Timeout triggers TIMEOUT retryable error
  {
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      timeoutMs: 25,
      maxRetries: 0,
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason || new Error('Aborted')));
        }),
    });
    await assert.rejects(
      () => provider.generateScenePlan(req),
      (err: any) => err.code === 'TIMEOUT' && err.retryable === true
    );
    testsPassed++;
  }

  // 11. External AbortSignal triggers CANCELLED non-retryable error
  {
    const ac = new AbortController();
    const provider = new OpenAICompatibleScenePlannerProvider({
      baseUrl: 'https://omniroute.example.com/v1',
      apiKey: secretApiKey,
      model: 'test-model',
      timeoutMs: 5000,
      maxRetries: 0,
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason || new Error('Aborted')));
        }),
    });
    setTimeout(() => ac.abort(), 15);
    await assert.rejects(
      () => provider.generateScenePlan(req, { signal: ac.signal }),
      (err: any) => err.code === 'CANCELLED' && err.retryable === false
    );
    testsPassed++;
  }

  // 12. MockScenePlannerProvider works deterministically offline
  {
    const mockProvider = createScenePlannerProvider({ provider: 'mock' });
    const res = await mockProvider.generateScenePlan(req);
    assert.equal(res.scenePlan.scenes.length, 2);
    assert.equal(res.scenePlan.scenes[0]!.suggestedAssetId, 'mast_clip_1');
    testsPassed++;
  }

  console.log(`\nAI Video Editing V1 M6.2 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('test-video-editing-v1-m6-2.ts')) {
  runVideoEditingV1M62Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
