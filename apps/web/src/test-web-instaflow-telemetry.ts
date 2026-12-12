import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  intelligenceApi,
  type InstaFlowAttributionResponse,
  type InstaFlowMetricsResponse,
  type InstaFlowProductFacts,
} from './api/intelligence.js';
import {
  InstaFlowTelemetryView,
  normalizeInstaFlowProductFacts,
  normalizeProductCapabilities,
} from './components/intelligence/InstaFlowTelemetryView.js';

export async function runWebInstaFlowTelemetryTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning INFLOURA InstaFlow Product & Telemetry Contract Tests...\n');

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

  // 1. Canonical /v1/instaflow/product payload (object capabilities, omitted description & verifiedClaims)
  await test('1. Canonical API product payload renders cleanly with capability metadata and honest missing-claim states', () => {
    const canonicalProduct: InstaFlowProductFacts = {
      productName: 'InstaFlow',
      version: '2.4.0',
      supportedChannels: ['INSTAGRAM'],
      supportedAutomationTypes: ['KEYWORD_DM_TRIGGER', 'STORY_REPLY_AUTOMATION'],
      capabilities: [
        {
          featureId: 'feat_keyword_dm',
          featureName: 'Keyword Triggered Direct Messages',
          status: 'ACTIVE',
          verifiedDescription: 'Instantly sends structured resource links when users comment or DM specified keywords.',
          limitations: ['Requires Business/Creator account'],
        },
        {
          featureId: 'feat_meta_graph_api',
          featureName: 'Official Meta Graph API Integration',
          status: 'ACTIVE',
          verifiedDescription: '100% compliant with Meta Platform Policies; never uses unofficial scrapers.',
        },
      ],
      retrievedAt: '2026-12-09T08:00:00.000Z',
    };

    const html = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: canonicalProduct,
        metrics: null,
        attribution: null,
      })
    );

    assert.ok(html.includes('InstaFlow v2.4.0'));
    assert.ok(html.includes('Keyword Triggered Direct Messages'));
    assert.ok(html.includes('ACTIVE'));
    assert.ok(html.includes('#feat_keyword_dm'));
    assert.ok(html.includes('Instantly sends structured resource links'));
    assert.ok(html.includes('Requires Business/Creator account'));
    assert.ok(html.includes('No narrative description provided in product contract'));
    assert.ok(html.includes('No standalone verified claims returned by /v1/instaflow/product.'));
    assert.ok(!html.includes('[object Object]'));
  });

  // 2. Empty capabilities and empty verifiedClaims arrays render honest empty states
  await test('2. Empty capabilities and empty verifiedClaims arrays render honest empty states', () => {
    const emptyCollectionsProduct: InstaFlowProductFacts = {
      productName: 'InstaFlow',
      version: '2.4.0',
      supportedChannels: ['INSTAGRAM'],
      supportedAutomationTypes: [],
      capabilities: [],
      verifiedClaims: [],
      retrievedAt: '2026-12-09T08:00:00.000Z',
    };

    const html = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: emptyCollectionsProduct,
        metrics: null,
        attribution: null,
      })
    );

    assert.ok(html.includes('No supported capabilities reported by the product API.'));
    assert.ok(html.includes('No verified marketing claims recorded.'));
  });

  // 3. Missing runtime arrays (capabilities/verifiedClaims undefined) never throw .map() TypeError
  await test('3. Missing runtime capabilities and verifiedClaims fields do not crash .map()', () => {
    const partialRuntimeProduct = {
      productName: 'InstaFlow',
      version: '2.4.0',
    } as unknown as InstaFlowProductFacts;

    const normalized = normalizeInstaFlowProductFacts(partialRuntimeProduct);
    assert.ok(normalized);
    assert.strictEqual(normalized.capabilities.length, 0);
    assert.strictEqual(normalized.verifiedClaims.length, 0);
    assert.strictEqual(normalized.hasVerifiedClaimsField, false);
    assert.strictEqual(normalized.description, null);

    const html = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: partialRuntimeProduct,
        metrics: null,
        attribution: null,
      })
    );

    assert.ok(html.includes('No supported capabilities reported by the product API.'));
    assert.ok(html.includes('No standalone verified claims returned by /v1/instaflow/product.'));
  });

  // 4. Present optional description and verifiedClaims remain displayed accurately
  await test('4. Present optional description and verifiedClaims remain correctly displayed', () => {
    const richProduct: InstaFlowProductFacts = {
      productName: 'InstaFlow Pro',
      version: '2.5.0',
      description: 'Official Instagram DM automation workflow engine.',
      capabilities: [
        {
          featureId: 'feat_funnel_analytics',
          featureName: 'Conversational Funnel Analytics',
          status: 'BETA',
          verifiedDescription: 'Tracks delivery rates, open rates, and link clicks inside Instagram DMs.',
        },
      ],
      verifiedClaims: [
        'Uses official Meta Graph API webhooks',
        'Supports keyword-triggered DM flows',
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: richProduct,
        metrics: null,
        attribution: null,
      })
    );

    assert.ok(html.includes('Official Instagram DM automation workflow engine.'));
    assert.ok(html.includes('Conversational Funnel Analytics'));
    assert.ok(html.includes('BETA'));
    assert.ok(html.includes('Uses official Meta Graph API webhooks'));
    assert.ok(html.includes('Supports keyword-triggered DM flows'));
  });

  // 5. Object-vs-string capability normalization preserves canonical objects and safely handles legacy strings
  await test('5. normalizeProductCapabilities distinguishes canonical object shape from legacy string entries', () => {
    const mixed = normalizeProductCapabilities([
      {
        featureId: 'feat_1',
        featureName: 'Canonical Object Feature',
        status: 'ACTIVE',
        verifiedDescription: 'Canonical verified description',
        limitations: ['Rate-limited to Meta API quotas'],
      },
      'Legacy string capability',
      null,
      {},
      '   ',
    ]);

    assert.strictEqual(mixed.length, 2);
    assert.strictEqual(mixed[0]!.shape, 'object');
    assert.strictEqual(mixed[0]!.featureId, 'feat_1');
    assert.strictEqual(mixed[0]!.featureName, 'Canonical Object Feature');
    assert.strictEqual(mixed[0]!.status, 'ACTIVE');
    assert.deepStrictEqual(mixed[0]!.limitations, ['Rate-limited to Meta API quotas']);

    assert.strictEqual(mixed[1]!.shape, 'string');
    assert.strictEqual(mixed[1]!.featureName, 'Legacy string capability');

    const html = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: {
          productName: 'InstaFlow',
          version: '2.4.0',
          capabilities: ['Legacy string capability'],
        } as unknown as InstaFlowProductFacts,
        metrics: null,
        attribution: null,
      })
    );
    assert.ok(html.includes('Legacy string capability'));
    assert.ok(!html.includes('[object Object]'));
  });

  // 6. Null productFacts, canonical metrics (`value`), and canonical attributions (`attributions`) render cleanly
  await test('6. Null productFacts plus canonical metrics/attribution shapes render without crashing', () => {
    const metrics: InstaFlowMetricsResponse = {
      source: 'INSTAFLOW_API_V1',
      retrievedAt: '2026-12-09T08:00:00.000Z',
      metrics: [
        {
          metricName: 'signups',
          value: 142,
          unit: 'COUNT',
          windowStart: '2026-12-08T08:00:00.000Z',
          windowEnd: '2026-12-09T08:00:00.000Z',
          channel: 'INSTAGRAM',
        },
      ],
    };

    const attribution: InstaFlowAttributionResponse = {
      source: 'INSTAFLOW_API_V1',
      retrievedAt: '2026-12-09T08:00:00.000Z',
      attributions: [
        {
          actionId: 'act_mock_creator_reel_001',
          conversionsCount: 8,
          attributedSignups: 34,
          attributedRevenueInr: 40000,
          lastEventAt: '2026-12-09T08:00:00.000Z',
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: null,
        metrics,
        attribution,
      })
    );

    assert.ok(html.includes('Product grounding metadata is unavailable from /v1/instaflow/product.'));
    assert.ok(html.includes('signups'));
    assert.ok(html.includes('142'));
    assert.ok(html.includes('Conversions: 8'));
    assert.ok(html.includes('40,000'));
    assert.ok(
      html.includes('Mock sandbox telemetry via controlled Step 21/22 API boundary (non-live data)'),
      'act_mock_* attribution action IDs must render mock sandbox telemetry subtitle'
    );

    const verifiedLiveHtml = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: null,
        metrics,
        attribution: {
          ...attribution,
          attributions: [
            {
              actionId: 'act_live_creator_reel_001',
              conversionsCount: 8,
              attributedSignups: 34,
              attributedRevenueInr: 40000,
              lastEventAt: '2026-12-09T08:00:00.000Z',
            },
          ],
        },
        instaFlowApiVersion: '2.4.0',
      })
    );
    assert.ok(
      verifiedLiveHtml.includes('Verified telemetry ingested via controlled Step 21/22 API boundary'),
      'Non-mock source + non-mock action ID must render verified telemetry subtitle'
    );

    const mockVersionHtml = renderToStaticMarkup(
      React.createElement(InstaFlowTelemetryView, {
        productFacts: null,
        metrics,
        attribution: null,
        instaFlowApiVersion: '1.0.0-mock',
      })
    );
    assert.ok(
      mockVersionHtml.includes('Mock sandbox telemetry via controlled Step 21/22 API boundary (non-live data)'),
      '1.0.0-mock health version must render honest mock sandbox telemetry subtitle'
    );
  });

  // 7. intelligenceApi.getInstaFlowProduct decodes canonical API response shape cleanly
  await test('7. intelligenceApi.getInstaFlowProduct resolves canonical InstaFlowProductInfo payload', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              productName: 'InstaFlow',
              version: '2.4.0',
              supportedChannels: ['INSTAGRAM'],
              supportedAutomationTypes: ['KEYWORD_DM_TRIGGER'],
              capabilities: [
                {
                  featureId: 'feat_keyword_dm',
                  featureName: 'Keyword Triggered Direct Messages',
                  status: 'ACTIVE',
                  verifiedDescription: 'Sends DM replies.',
                },
              ],
              retrievedAt: '2026-12-09T08:00:00.000Z',
            },
            timestamp: '2026-12-09T08:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof globalThis.fetch;

      const product = await intelligenceApi.getInstaFlowProduct();
      assert.strictEqual(product.productName, 'InstaFlow');
      assert.strictEqual(product.capabilities.length, 1);
      assert.strictEqual(product.capabilities[0]?.featureId, 'feat_keyword_dm');
      assert.strictEqual(product.verifiedClaims, undefined);
      assert.strictEqual(product.description, undefined);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  console.log(`\nWeb InstaFlow Telemetry Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-instaflow-telemetry.ts') ||
  process.argv[1]?.endsWith('test-web-instaflow-telemetry.js')
) {
  runWebInstaFlowTelemetryTests()
    .then((result) => {
      console.log('Web InstaFlow Telemetry Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Web InstaFlow Telemetry Tests FAILED:', err);
      process.exit(1);
    });
}
