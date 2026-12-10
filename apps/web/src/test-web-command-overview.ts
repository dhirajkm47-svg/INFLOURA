import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ApprovalRequest, MarketingCycle } from '@infloura/schemas';
import {
  EMPTY_OVERVIEW_SNAPSHOT,
  canApplyBackgroundHealthUpdate,
  canApplyBackgroundPendingCount,
  canApplyOverviewResponse,
  canApplyVerificationOutcome,
  canTriggerHealthRecovery,
  createInvalidatedSessionOverviewState,
  mapSettledOverviewResults,
  resolveInitialAuthState,
  shouldAcceptSessionUnauthorizedEvent,
  shouldMountCommandOverview,
} from './App.js';
import { getSessionEpoch, setStoredApiKey, clearStoredApiKey, getStoredApiKey } from './api/client.js';
import {
  CommandOverviewDeck,
  buildCountBarSeries,
  deriveCommandOverviewSummary,
  partitionMetricsByUnit,
} from './components/command/CommandOverviewDeck.js';
import { AiBrainVisualizer } from './components/intelligence/AiBrainVisualizer.js';
import { CycleLauncherModal } from './components/cycles/CycleLauncherModal.js';
import { CycleTable } from './components/cycles/CycleTable.js';
import { ProposalCard } from './components/optimization/ProposalCard.js';
import { DraftReviewCard } from './components/approvals/DraftReviewCard.js';
import { COMMAND_CENTER_TABS } from './components/layout/Navbar.js';
import { CommandShell } from './components/layout/CommandShell.js';
import { SIDEBAR_NAV_ITEMS } from './components/layout/CommandSidebar.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runWebCommandOverviewTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning INFLOURA WP-R3 Command Overview Deck & Data Truthfulness Tests...\n');

  const test = (name: string, fn: () => void) => {
    total++;
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  // 1. Null and empty collections report honest zero/empty states with no fake data
  test('1. Null and empty inputs yield honest empty states without fabricated counters', () => {
    const empty = deriveCommandOverviewSummary({
      cycles: [],
      approvals: [],
      metricsResponse: null,
    });
    assert.strictEqual(empty.cyclesStatus, 'empty');
    assert.strictEqual(empty.totalCyclesCount, 0);
    assert.strictEqual(empty.activeCycle, null);
    assert.strictEqual(empty.activeStage, null);
    assert.strictEqual(empty.approvalsStatus, 'empty');
    assert.strictEqual(empty.pendingApprovalsCount, 0);
    assert.strictEqual(empty.metricsStatus, 'empty');
    assert.strictEqual(empty.metricsObservations.length, 0);

    const nullInputs = deriveCommandOverviewSummary({
      cycles: null,
      approvals: null,
      metricsResponse: undefined,
    });
    assert.strictEqual(nullInputs.cyclesStatus, 'empty');
    assert.strictEqual(nullInputs.metricsStatus, 'empty');
  });

  // 2. API errors produce unavailable status and never appear as healthy empty zero metrics
  test('2. API errors classify sections as unavailable rather than misleading zero success', () => {
    const errored = deriveCommandOverviewSummary({
      cycles: [],
      cyclesError: '503 Service Unavailable',
      approvals: [],
      approvalsError: 'Unauthorized',
      metricsResponse: { source: 'mock', apiVersion: 'v1', metrics: [] },
      metricsError: 'Timeout',
    });
    assert.strictEqual(errored.cyclesStatus, 'unavailable');
    assert.strictEqual(errored.approvalsStatus, 'unavailable');
    assert.strictEqual(errored.metricsStatus, 'unavailable');
  });

  // 3. Populated real cycle, approval & InstaFlow metric summaries match input lengths
  test('3. Populated cycles, approvals, and metrics compute exact array-backed counters', () => {
    const cycles: Partial<MarketingCycle>[] = [
      { id: 'c1', state: 'COMPLETED', currentStage: 'OPTIMIZATION' },
      { id: 'c2', state: 'RUNNING', currentStage: 'TREND_ANALYSIS' },
    ];
    const approvals: Partial<ApprovalRequest>[] = [
      { id: 'a1', status: 'PENDING' },
      { id: 'a2', status: 'APPROVED' },
      { id: 'a3', status: 'PENDING' },
      { id: 'a4', status: 'REJECTED' },
    ];
    const metricsResponse = {
      source: 'instaflow',
      apiVersion: 'v1',
      metrics: [
        {
          channel: 'instagram',
          metricName: 'reach',
          metricValue: 1420,
          unit: 'users',
          windowStart: '2026-12-01T00:00:00Z',
          windowEnd: '2026-12-07T00:00:00Z',
          retrievedAt: '2026-12-07T00:00:00Z',
        },
      ],
    };

    const res = deriveCommandOverviewSummary({
      cycles: cycles as MarketingCycle[],
      approvals: approvals as ApprovalRequest[],
      metricsResponse,
    });

    assert.strictEqual(res.cyclesStatus, 'ready');
    assert.strictEqual(res.totalCyclesCount, 2);
    assert.strictEqual(res.runningCyclesCount, 1);
    assert.strictEqual(res.activeCycle?.id, 'c2');
    assert.strictEqual(res.activeStage, 'TREND_ANALYSIS');
    assert.strictEqual(res.activeStageIndex, 1);
    assert.strictEqual(res.approvalsStatus, 'ready');
    assert.strictEqual(res.totalApprovalsCount, 4);
    assert.strictEqual(res.pendingApprovalsCount, 2);
    assert.strictEqual(res.approvedCount, 1);
    assert.strictEqual(res.rejectedOrRevisionCount, 1);
    assert.strictEqual(res.metricsStatus, 'ready');
    assert.strictEqual(res.metricsObservations.length, 1);
    assert.strictEqual(res.metricsObservations[0]!.metricValue, 1420);
  });

  // 4. Presentational isolation & controlled Phase 3C App.tsx integration contracts
  test('4. CommandOverviewDeck performs zero API polling and integrates cleanly behind App auth/tab gates', () => {
    const deckSrc = fs.readFileSync(
      path.join(__dirname, 'components/command/CommandOverviewDeck.tsx'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.join(__dirname, 'App.tsx'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(__dirname, 'main.tsx'), 'utf8');

    assert.ok(!/setInterval|fetch\s*\(|approvalsApi|cyclesApi|intelligenceApi|ApprovalDecisionModal|CycleLauncherModal/.test(deckSrc));
    assert.ok(deckSrc.includes('onOpenNewRunModal'));
    assert.ok(deckSrc.includes("onSelectTab?.('approvals')"));
    assert.ok(deckSrc.includes("onSelectTab?.('system')"));
    assert.ok(deckSrc.includes('NO OBSERVATIONS'));
    assert.ok(!/jarvis/i.test(deckSrc));

    assert.ok(appSrc.includes('CommandOverviewDeck'), 'App.tsx must integrate CommandOverviewDeck in Phase 3C');
    assert.ok(appSrc.includes('shouldMountCommandOverview(isProductionGated, activeTab)'));
    assert.ok(appSrc.includes('Promise.allSettled'));
    assert.ok(appSrc.includes('isLoading={isOverviewLoading}'));
    assert.ok(!/isIllustrativeDemo=\{true\}/.test(appSrc), 'App.tsx must never enable illustrative demo mode');
    assert.ok(!/\bfrom\s+['"]three['"]|EarthWebGLCanvas/.test(appSrc), 'App.tsx must not statically import Three.js');
    assert.ok(!/\bfrom\s+['"]three['"]|EarthWebGLCanvas/.test(mainSrc), 'main.tsx entry must not import Three.js');

    assert.strictEqual(COMMAND_CENTER_TABS.length, 5);
    assert.deepStrictEqual(
      COMMAND_CENTER_TABS.map((t) => t.id),
      ['runs', 'approvals', 'intelligence', 'optimization', 'system']
    );
  });

  // 5. Authenticated Runs gating & tab-switch isolation
  test('5. CommandOverviewDeck mounts exclusively in authenticated Runs view across all 5 tabs', () => {
    assert.strictEqual(shouldMountCommandOverview(true, 'runs'), false);
    assert.strictEqual(shouldMountCommandOverview(false, 'runs'), true);

    for (const tab of ['approvals', 'intelligence', 'optimization', 'system'] as const) {
      assert.strictEqual(shouldMountCommandOverview(false, tab), false);
      assert.strictEqual(shouldMountCommandOverview(true, tab), false);
    }
  });

  // 6. Initial loading state vs genuinely empty state
  test('6. Initial loading renders synchronizing state instead of misleading empty counters', () => {
    const loadingSummary = deriveCommandOverviewSummary({
      cycles: null,
      approvals: null,
      metricsResponse: null,
      isLoading: true,
    });
    assert.strictEqual(loadingSummary.cyclesStatus, 'loading');
    assert.strictEqual(loadingSummary.approvalsStatus, 'loading');
    assert.strictEqual(loadingSummary.metricsStatus, 'loading');

    const loadingHtml = renderToStaticMarkup(
      React.createElement(CommandOverviewDeck, {
        cycles: null,
        approvals: null,
        metricsResponse: null,
        apiHealthState: 'checking',
        isLoading: true,
      })
    );
    assert.ok(loadingHtml.includes('SYNCHRONIZING'));
    assert.ok(loadingHtml.includes('Probing System Health'));
    assert.ok(!loadingHtml.includes('NO ACTIVE CYCLE'));
    assert.ok(!loadingHtml.includes('NO OBSERVATIONS'));
    assert.ok(!loadingHtml.includes('No Approval Requests Recorded'));

    const emptyHtml = renderToStaticMarkup(
      React.createElement(CommandOverviewDeck, {
        cycles: [],
        approvals: [],
        metricsResponse: { source: 'mock', apiVersion: 'v1', metrics: [] },
        apiHealthState: 'online',
        isLoading: false,
      })
    );
    assert.ok(emptyHtml.includes('NO ACTIVE CYCLE'));
    assert.ok(emptyHtml.includes('NO OBSERVATIONS'));
    assert.ok(emptyHtml.includes('No Approval Requests Recorded'));
  });

  // 7. Independent Promise.allSettled endpoint failure handling without fake telemetry
  test('7. mapSettledOverviewResults preserves healthy endpoints when another endpoint fails', () => {
    const mockCycle: Partial<MarketingCycle> = {
      id: 'cycle-1',
      state: 'RUNNING',
      currentStage: 'CONTENT_GENERATION',
    };
    const mapped = mapSettledOverviewResults({
      cyclesResult: { status: 'fulfilled', value: [mockCycle as MarketingCycle] },
      approvalsResult: { status: 'rejected', reason: new Error('Approvals API 503') },
      metricsResult: {
        status: 'fulfilled',
        value: { source: 'mock', apiVersion: 'v1', metrics: [] },
      },
    });

    assert.strictEqual(mapped.cycles?.length, 1);
    assert.strictEqual(mapped.cyclesError, null);
    assert.strictEqual(mapped.approvals, null);
    assert.strictEqual(mapped.approvalsError, 'Approvals API 503');
    assert.strictEqual(mapped.metricsResponse?.metrics.length, 0);
    assert.strictEqual(mapped.metricsError, null);

    const html = renderToStaticMarkup(
      React.createElement(CommandOverviewDeck, {
        cycles: mapped.cycles,
        cyclesError: mapped.cyclesError,
        approvals: mapped.approvals,
        approvalsError: mapped.approvalsError,
        metricsResponse: mapped.metricsResponse,
        metricsError: mapped.metricsError,
        apiHealthState: 'online',
        isLoading: false,
      })
    );
    assert.ok(html.includes('Approval Queue Unavailable'));
    assert.ok(html.includes('Approvals API 503'));
    assert.ok(html.includes('NO OBSERVATIONS'));
    assert.ok(html.includes('Processing: Content Synthesis'));
    assert.ok(!html.includes('ILLUSTRATIVE DEMO STATE'));
  });

  // 8. Session invalidation & verification failure isolation (no previous-session overview leakage)
  test('8. Unauthorized & verification failure paths reset overview state and reject stale in-flight writes', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, 'App.tsx'), 'utf8');

    // Both session-invalidation paths + sign-out reuse unified resetSessionState()
    const resetCalls = appSrc.match(/resetSessionState\(\)/g) ?? [];
    assert.ok(
      resetCalls.length >= 3,
      'verifyCurrentSession catch, onUnauthorized, and handleSignOut must invoke resetSessionState()'
    );
    assert.ok(appSrc.includes('verifyCurrentSession') && /catch\s*\{[\s\S]*?resetSessionState\(\)/.test(appSrc));
    assert.ok(/onUnauthorized\([\s\S]*?resetSessionState\(\)/.test(appSrc));
    assert.ok(/resetSessionState[\s\S]*?clearStoredApiKey\(\)/.test(appSrc));
    assert.ok(/handleSignOut[\s\S]*?resetSessionState\(\)/.test(appSrc));

    // Step 1: Simulate in-flight request seq=4 for previous operator, interrupted by 401/verify failure
    const inFlightReqId = 4;
    const invalidated = createInvalidatedSessionOverviewState(inFlightReqId);

    assert.strictEqual(invalidated.nextRequestSeq, 5);
    assert.strictEqual(invalidated.isRunsOverviewActive, false);
    assert.strictEqual(invalidated.isAuthenticated, false);
    assert.strictEqual(invalidated.operatorIdentity, null);
    assert.strictEqual(invalidated.pendingApprovalsCount, 0);
    assert.strictEqual(invalidated.isOverviewLoading, true);
    assert.strictEqual(invalidated.isAuthModalOpen, true);
    assert.deepStrictEqual(invalidated.overviewSnapshot, EMPTY_OVERVIEW_SNAPSHOT);
    assert.strictEqual(shouldMountCommandOverview(!invalidated.isAuthenticated, 'runs'), false);

    // Step 2: Late response from old session cannot overwrite cleared state
    assert.strictEqual(
      canApplyOverviewResponse({
        requestId: inFlightReqId,
        currentSeq: invalidated.nextRequestSeq,
        isRunsOverviewActive: invalidated.isRunsOverviewActive,
        isProductionGated: true,
      }),
      false
    );

    // Step 3: Even if a new session unlocks immediately (seq bumps to 6), old reqId=4 stays blocked
    const nextSessionReqId = invalidated.nextRequestSeq + 1;
    assert.strictEqual(
      canApplyOverviewResponse({
        requestId: inFlightReqId,
        currentSeq: nextSessionReqId,
        isRunsOverviewActive: true,
        isProductionGated: false,
      }),
      false
    );

    // Step 4: New operator session starts cleanly in loading state and accepts only fresh seq=6 response
    assert.strictEqual(shouldMountCommandOverview(false, 'runs'), true);
    assert.strictEqual(
      canApplyOverviewResponse({
        requestId: nextSessionReqId,
        currentSeq: nextSessionReqId,
        requestEpoch: 2,
        currentEpoch: 2,
        isRunsOverviewActive: true,
        isProductionGated: false,
      }),
      true
    );
  });

  // 9. Unauthorized-event & verification outcome session ownership guards (Issue A)
  test('9. Stale unauthorized events and delayed verifyCurrentSession results are rejected across session epochs', () => {
    // Unauthorized event guard in PROD vs DEV
    assert.strictEqual(shouldAcceptSessionUnauthorizedEvent(1, 1, false), true);
    assert.strictEqual(shouldAcceptSessionUnauthorizedEvent(undefined, 1, false), true);
    assert.strictEqual(shouldAcceptSessionUnauthorizedEvent(1, 2, false), false);
    assert.strictEqual(shouldAcceptSessionUnauthorizedEvent(2, 2, true), false);

    // Delayed verification resolution/rejection from older verifySeq or older epoch is rejected
    assert.strictEqual(
      canApplyVerificationOutcome({
        requestSeq: 1,
        currentSeq: 2,
        requestEpoch: 1,
        currentEpoch: 1,
      }),
      false
    );
    assert.strictEqual(
      canApplyVerificationOutcome({
        requestSeq: 1,
        currentSeq: 1,
        requestEpoch: 1,
        currentEpoch: 2,
      }),
      false
    );
    // Current verifySeq and current epoch are accepted
    assert.strictEqual(
      canApplyVerificationOutcome({
        requestSeq: 2,
        currentSeq: 2,
        requestEpoch: 2,
        currentEpoch: 2,
      }),
      true
    );

    // Overview response epoch guard rejects delayed overview write even if seq somehow matched
    assert.strictEqual(
      canApplyOverviewResponse({
        requestId: 3,
        currentSeq: 3,
        requestEpoch: 1,
        currentEpoch: 2,
        isRunsOverviewActive: true,
        isProductionGated: false,
      }),
      false
    );
  });

  // 10. Background approvals & offline->online health recovery guards (Issue B + App.tsx wiring)
  test('10. Delayed background status updates and recovery fetches are blocked after session reset or superseding checks', () => {
    // Background health update requires matching check sequence
    assert.strictEqual(canApplyBackgroundHealthUpdate({ requestSeq: 4, currentSeq: 5 }), false);
    assert.strictEqual(canApplyBackgroundHealthUpdate({ requestSeq: 5, currentSeq: 5 }), true);

    // Delayed approvals response rejected after sign-out / unauthenticated reset or epoch change
    assert.strictEqual(
      canApplyBackgroundPendingCount({
        requestSeq: 4,
        currentSeq: 4,
        requestEpoch: 1,
        currentEpoch: 2,
        isAuthenticatedNow: true,
        isDevMode: false,
      }),
      false
    );
    assert.strictEqual(
      canApplyBackgroundPendingCount({
        requestSeq: 4,
        currentSeq: 4,
        requestEpoch: 2,
        currentEpoch: 2,
        isAuthenticatedNow: false,
        isDevMode: false,
      }),
      false
    );
    assert.strictEqual(
      canApplyBackgroundPendingCount({
        requestSeq: 3,
        currentSeq: 4,
        requestEpoch: 2,
        currentEpoch: 2,
        isAuthenticatedNow: true,
        isDevMode: false,
      }),
      false
    );
    assert.strictEqual(
      canApplyBackgroundPendingCount({
        requestSeq: 4,
        currentSeq: 4,
        requestEpoch: 2,
        currentEpoch: 2,
        isAuthenticatedNow: true,
        isDevMode: false,
      }),
      true
    );
    // Dev mode works without explicit production authentication gate
    assert.strictEqual(
      canApplyBackgroundPendingCount({
        requestSeq: 4,
        currentSeq: 4,
        requestEpoch: 1,
        currentEpoch: 1,
        isAuthenticatedNow: false,
        isDevMode: true,
      }),
      true
    );

    // Offline -> online recovery requires current seq, matching epoch, wasOffline, online nextHealth, active runs tab, and auth (or dev)
    assert.strictEqual(
      canTriggerHealthRecovery({
        requestSeq: 7,
        currentSeq: 7,
        requestEpoch: 2,
        currentEpoch: 2,
        wasOffline: true,
        nextHealth: 'online',
        isRunsOverviewActive: true,
        isAuthenticatedNow: true,
        isDevMode: false,
      }),
      true
    );
    // Blocked when signed out / wrong epoch / superseded check / not on runs tab / still offline
    assert.strictEqual(
      canTriggerHealthRecovery({
        requestSeq: 7,
        currentSeq: 7,
        requestEpoch: 1,
        currentEpoch: 2,
        wasOffline: true,
        nextHealth: 'online',
        isRunsOverviewActive: true,
        isAuthenticatedNow: true,
        isDevMode: false,
      }),
      false
    );
    assert.strictEqual(
      canTriggerHealthRecovery({
        requestSeq: 6,
        currentSeq: 7,
        requestEpoch: 2,
        currentEpoch: 2,
        wasOffline: true,
        nextHealth: 'online',
        isRunsOverviewActive: true,
        isAuthenticatedNow: true,
        isDevMode: false,
      }),
      false
    );
    assert.strictEqual(
      canTriggerHealthRecovery({
        requestSeq: 7,
        currentSeq: 7,
        requestEpoch: 2,
        currentEpoch: 2,
        wasOffline: true,
        nextHealth: 'online',
        isRunsOverviewActive: true,
        isAuthenticatedNow: false,
        isDevMode: false,
      }),
      false
    );
    assert.strictEqual(
      canTriggerHealthRecovery({
        requestSeq: 7,
        currentSeq: 7,
        requestEpoch: 2,
        currentEpoch: 2,
        wasOffline: true,
        nextHealth: 'online',
        isRunsOverviewActive: false,
        isAuthenticatedNow: true,
        isDevMode: false,
      }),
      false
    );

    // Verify App.tsx wires these exact session ownership and background race guards before state commits
    const appSrc = fs.readFileSync(path.join(__dirname, 'App.tsx'), 'utf8');
    assert.ok(appSrc.includes('shouldAcceptSessionUnauthorizedEvent('));
    assert.ok(appSrc.includes('canApplyVerificationOutcome('));
    assert.ok(appSrc.includes('canApplyBackgroundHealthUpdate('));
    assert.ok(appSrc.includes('canApplyBackgroundPendingCount('));
    assert.ok(appSrc.includes('canTriggerHealthRecovery('));
    assert.ok(appSrc.includes('clearStoredApiKey()'));
    assert.ok(appSrc.includes('getSessionEpoch()'));
    assert.ok(appSrc.includes('verifySeqRef.current'));
    assert.ok(appSrc.includes('backgroundStatusSeqRef.current'));
    assert.ok(appSrc.includes('isAuthenticatedRef.current'));
  });

  // 11. IntelligencePage shares one identical reporting window across metrics and attribution
  test('11. IntelligencePage shares one reporting window for metrics and attribution while preserving error truthfulness', () => {
    const pageSrc = fs.readFileSync(
      path.join(__dirname, 'pages/IntelligencePage.tsx'),
      'utf8'
    );
    assert.ok(pageSrc.includes('const reportingWindow = createDefaultInstaFlowWindow()'));
    assert.ok(pageSrc.includes('intelligenceApi.getInstaFlowMetrics(reportingWindow)'));
    assert.ok(pageSrc.includes('intelligenceApi.getInstaFlowAttribution(reportingWindow)'));

    // Unavailable telemetry continues reporting unavailable state without fabricated metrics
    const unavailableSummary = deriveCommandOverviewSummary({
      cycles: [],
      approvals: [],
      metricsResponse: null,
      metricsError: '400 Bad Request',
    });
    assert.strictEqual(unavailableSummary.metricsStatus, 'unavailable');
    assert.strictEqual(unavailableSummary.metricsObservations.length, 0);
  });

  // 12. Fail-closed initial auth state and verification-first overview/background gating
  test('12. Production initialization stays fail-closed even with stored key until verification succeeds', () => {
    try {
      setStoredApiKey('unverified_or_rejected_key_on_reload');
      assert.strictEqual(getStoredApiKey(), 'unverified_or_rejected_key_on_reload');

      // Production MUST initialize false despite stored key; DEV remains true
      assert.strictEqual(resolveInitialAuthState(false), false);
      assert.strictEqual(resolveInitialAuthState(true), true);

      // While unverified/locked in production, CommandOverviewDeck and background recovery remain blocked
      assert.strictEqual(shouldMountCommandOverview(true, 'runs'), false);
      assert.strictEqual(
        canApplyBackgroundPendingCount({
          requestSeq: 1,
          currentSeq: 1,
          requestEpoch: getSessionEpoch(),
          currentEpoch: getSessionEpoch(),
          isAuthenticatedNow: false,
          isDevMode: false,
        }),
        false
      );
      assert.strictEqual(
        canApplyOverviewResponse({
          requestId: 1,
          currentSeq: 1,
          requestEpoch: getSessionEpoch(),
          currentEpoch: getSessionEpoch(),
          isRunsOverviewActive: false,
          isProductionGated: true,
        }),
        false
      );

      // Single clearStoredApiKey() inside reset advances sessionEpoch by exactly 1
      const beforeEpoch = getSessionEpoch();
      clearStoredApiKey();
      assert.strictEqual(getStoredApiKey(), null);
      assert.strictEqual(getSessionEpoch(), beforeEpoch + 1);

      // Source check: App initializes via resolveInitialAuthState(import.meta.env.DEV), never Boolean(getStoredApiKey())
      const appSrc = fs.readFileSync(path.join(__dirname, 'App.tsx'), 'utf8');
      assert.ok(appSrc.includes('resolveInitialAuthState(import.meta.env.DEV)'));
      assert.ok(!/useState<boolean>\(\(\)\s*=>\s*\{[\s\S]{0,80}Boolean\(getStoredApiKey\(\)\)/.test(appSrc));
      assert.ok(appSrc.includes('if (!import.meta.env.DEV && !getStoredApiKey())'));
    } finally {
      clearStoredApiKey();
    }
  });

  // 13. CommandOverviewDeck supports both canonical metric `value` and legacy `metricValue` cleanly
  test('13. CommandOverviewDeck renders canonical value, legacy metricValue, and fallback dash accurately', () => {
    const html = renderToStaticMarkup(
      React.createElement(CommandOverviewDeck, {
        apiHealthState: 'online',
        cycles: [],
        approvals: [],
        metricsResponse: {
          source: 'INSTAFLOW_API_V1',
          retrievedAt: '2026-12-09T00:00:00.000Z',
          metrics: [
            {
              metricName: 'signups',
              value: 142,
              unit: 'COUNT',
              windowStart: '2026-12-08T00:00:00.000Z',
              windowEnd: '2026-12-09T00:00:00.000Z',
            },
            {
              metricName: 'legacy_reach',
              metricValue: 1420,
              unit: 'COUNT',
              windowStart: '2026-12-08T00:00:00.000Z',
              windowEnd: '2026-12-09T00:00:00.000Z',
            },
            {
              metricName: 'missing_metric',
              unit: 'COUNT',
              windowStart: '2026-12-08T00:00:00.000Z',
              windowEnd: '2026-12-09T00:00:00.000Z',
            },
          ],
        },
      })
    );

    assert.ok(html.includes('142'));
    assert.ok(html.includes('1,420'));
    assert.ok(html.includes('—'));
    assert.ok(!html.includes('undefined'));
  });

  // 14. CycleLauncherModal scopes demo channel selector to INSTAGRAM and disables unimplemented adapters
  test('14. CycleLauncherModal selects INSTAGRAM and disables unimplemented execution targets', () => {
    const html = renderToStaticMarkup(
      React.createElement(CycleLauncherModal, {
        isOpen: true,
        onClose: () => {},
        onSubmit: async () => {},
      })
    );

    assert.ok(html.includes('value="INSTAGRAM" selected=""') || html.includes('INSTAGRAM'));
    assert.ok(/<option value="LINKEDIN"[^>]*disabled=""/.test(html));
    assert.ok(/<option value="TWITTER"[^>]*disabled=""/.test(html));
    assert.ok(/<option value="YOUTUBE"[^>]*disabled=""/.test(html));
  });

  // 15. App launch handler propagates new cycle refresh signal and ID immediately to RunsPage
  test('15. App launch handler propagates launchRefreshNonce and launchedCycleId to RunsPage', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, 'App.tsx'), 'utf8');
    const runsSrc = fs.readFileSync(path.join(__dirname, 'pages/RunsPage.tsx'), 'utf8');
    assert.ok(appSrc.includes('const createdCycle = await cyclesApi.createCycle(payload);'));
    assert.ok(appSrc.includes('launchRefreshNonce={runsLaunchSignal?.nonce}'));
    assert.ok(appSrc.includes('launchedCycleId={runsLaunchSignal?.cycleId}'));
    assert.ok(runsSrc.includes('if (!launchRefreshNonce) return;'));
    assert.ok(runsSrc.includes('setSelectedCycleId(launchedCycleId);'));
  });

  // 16. ProposalCard header wraps badges and CycleTable exposes Inspect cleanly with full ID tooltip
  test('16. ProposalCard wraps badges for narrow viewports and CycleTable includes full-ID title tooltip', () => {
    const proposalHtml = renderToStaticMarkup(
      React.createElement(ProposalCard, {
        proposal: {
          id: 'prop_wrap_check_001',
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
          targetType: 'OPPORTUNITY_SCORING',
          targetScope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
          status: 'REJECTED',
          confidence: 'LOW',
          riskLevel: 'MEDIUM',
          rationale: 'Wrap check rationale',
          evidenceSummary: 'Wrap check evidence',
          currentConfiguration: {},
          proposedConfiguration: {},
        } as any,
        onApprove: () => {},
        onReject: () => {},
      })
    );
    assert.ok(proposalHtml.includes('flex-wrap'));
    assert.ok(proposalHtml.includes('Confidence: LOW'));
    assert.ok(proposalHtml.includes('Risk: MEDIUM'));

    const cycleTableHtml = renderToStaticMarkup(
      React.createElement(CycleTable, {
        cycles: [
          {
            id: 'cyc_1796826011801_84yf8',
            triggerType: 'MANUAL_OPERATOR',
            correlationId: 'corr_1',
            idempotencyKey: 'idem_1',
            scope: { channel: 'INSTAGRAM', targetAudience: 'CREATORS' },
            state: 'WAITING_FOR_APPROVAL',
            currentStage: 'HUMAN_APPROVAL',
            maxStageAttempts: 3,
            generatedContentDraftIds: [],
            approvalRequestIds: [],
            outboxMessageIds: [],
            observationIds: [],
            evaluationIds: [],
            learningIds: [],
            proposalIds: [],
            metadata: {},
            createdAt: '2026-12-09T14:20:11.000Z',
            updatedAt: '2026-12-09T14:20:11.000Z',
          } as any,
        ],
        selectedCycleId: 'cyc_1796826011801_84yf8',
        onSelectCycle: () => {},
      })
    );
    assert.ok(cycleTableHtml.includes('title="cyc_1796826011801_84yf8"'));
    assert.ok(cycleTableHtml.includes('Inspect'));
  });

  // 17. DraftReviewCard hides Render Reel Video CTA when approval request is EXPIRED or REJECTED
  test('17. DraftReviewCard withholds Render Reel Video CTA for non-PENDING approval cards', () => {
    const expiredHtml = renderToStaticMarkup(
      React.createElement(DraftReviewCard, {
        request: {
          id: 'appr_expired_001',
          draftId: 'draft_reel_001',
          actionType: 'PUBLISH_SOCIAL_POST',
          status: 'EXPIRED',
          payloadHash: 'hash_123',
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
          payload: {
            platform: 'INSTAGRAM',
            format: 'SHORT_VIDEO_SCRIPT',
            hookText: 'Test hook',
            primaryBody: 'Test body',
          },
        } as any,
        onApprove: () => {},
        onReject: () => {},
        onRefresh: () => {},
      })
    );
    assert.ok(!expiredHtml.includes('Render Reel Video'));
    assert.ok(!expiredHtml.includes('Re-render Reel'));
  });

  // 18. Futuristic Left Sidebar + Top Command Bar + Reference Bento Grid render honestly from real props
  test('18. CommandShell renders 8-entry left sidebar, top command bar, assistant standby card, and Bento overview grid', () => {
    const shellHtml = renderToStaticMarkup(
      React.createElement(CommandShell, {
        activeTab: 'runs',
        onSelectTab: () => {},
        pendingApprovalsCount: 2,
        apiHealthState: 'online',
        isAuthenticated: true,
        onOpenNewRunModal: () => {},
        children: React.createElement(CommandOverviewDeck, {
          cycles: [],
          approvals: [],
          metricsResponse: { source: 'mock', apiVersion: 'v1', metrics: [] },
          apiHealthState: 'online',
          isLoading: false,
        }),
      })
    );
    assert.ok(shellHtml.includes('<aside'), 'Reference transformation must include left sidebar');
    assert.ok(shellHtml.includes('All Systems Operational'));
    assert.ok(shellHtml.includes('AI-Powered Marketing Intelligence &amp; Execution'));
    assert.ok(shellHtml.includes('Standby telemetry link'));
    assert.ok(shellHtml.includes('Active Campaigns'));
    assert.ok(shellHtml.includes('Approvals Pending'));
    assert.ok(shellHtml.includes('Success Rate'));
    assert.ok(shellHtml.includes('Observed Telemetry'));
    assert.ok(shellHtml.includes('GROWTH OVERVIEW'));
    assert.ok(shellHtml.includes('AI Intelligence'));
    assert.ok(shellHtml.includes('CONTENT PIPELINE'));
    assert.ok(shellHtml.includes('Approval Center'));
    assert.ok(shellHtml.includes('Execution Monitor'));
    for (const item of SIDEBAR_NAV_ITEMS) {
      assert.ok(shellHtml.includes(item.label), `Left sidebar must render nav item ${item.label}`);
    }
    assert.strictEqual(SIDEBAR_NAV_ITEMS.length, 8);
  });

  // 19. Read-Only Demo UI reflects read-only status cleanly and disables Launch/Start mutations
  test('19. Read-Only Demo mode surfaces READONLY DEMO posture and disables launch triggers in UI', () => {
    const demoHtml = renderToStaticMarkup(
      React.createElement(CommandShell, {
        activeTab: 'runs',
        onSelectTab: () => {},
        pendingApprovalsCount: 0,
        apiHealthState: 'online',
        isAuthenticated: true,
        isReadOnly: true,
        operatorRole: 'READONLY',
        onOpenAuthModal: () => {},
        onOpenNewRunModal: () => {},
        children: React.createElement(CommandOverviewDeck, {
          cycles: [],
          approvals: [],
          metricsResponse: { source: 'mock', apiVersion: 'v1', metrics: [] },
          apiHealthState: 'online',
          isLoading: false,
          isReadOnly: true,
        }),
      })
    );
    assert.ok(demoHtml.includes('READONLY DEMO'));
    assert.ok(demoHtml.includes('READ-ONLY'));
    assert.ok(demoHtml.includes('Operator Sign In'));
    assert.ok(demoHtml.includes('Disabled in Read-Only Demo Mode'));
  });

  // 20. Visual polish integrity: sticky sidebar, unwrapped Intelligence Standby heading, and COUNT vs INR unit separation
  test('20. Growth Overview separates INR from COUNT scale, sidebar stays sticky, and AI headline avoids truncate clipping', () => {
    const sampleMetrics = [
      { metricName: 'signups', value: 142, unit: 'COUNT', windowStart: '2026-12-09T00:00:00Z', windowEnd: '2026-12-10T00:00:00Z' },
      { metricName: 'active_connections', value: 89, unit: 'COUNT', windowStart: '2026-12-09T00:00:00Z', windowEnd: '2026-12-10T00:00:00Z' },
      { metricName: 'activated_users', value: 76, unit: 'COUNT', windowStart: '2026-12-09T00:00:00Z', windowEnd: '2026-12-10T00:00:00Z' },
      { metricName: 'paid_conversions', value: 19, unit: 'COUNT', windowStart: '2026-12-09T00:00:00Z', windowEnd: '2026-12-10T00:00:00Z' },
      { metricName: 'mrr_inr', value: 95000, unit: 'CURRENCY_INR', windowStart: '2026-12-09T00:00:00Z', windowEnd: '2026-12-10T00:00:00Z' },
    ];
    const partitioned = partitionMetricsByUnit(sampleMetrics);
    assert.strictEqual(partitioned.countMetrics.length, 4);
    assert.strictEqual(partitioned.monetaryMetrics.length, 1);

    const barSeries = buildCountBarSeries(partitioned.countMetrics);
    assert.strictEqual(barSeries.maxCount, 142, 'COUNT scale max must exclude 95000 INR metric');
    assert.strictEqual(barSeries.bars.length, 4);
    assert.strictEqual(barSeries.bars[0]!.ratioPct, 100);

    const shellHtml = renderToStaticMarkup(
      React.createElement(CommandShell, {
        activeTab: 'runs',
        onSelectTab: () => {},
        pendingApprovalsCount: 0,
        apiHealthState: 'online',
        isAuthenticated: true,
        onOpenNewRunModal: () => {},
        children: React.createElement(CommandOverviewDeck, {
          cycles: [],
          approvals: [],
          metricsResponse: { source: 'mock', apiVersion: 'v1', metrics: sampleMetrics },
          apiHealthState: 'online',
          isLoading: false,
        }),
      })
    );
    assert.ok(shellHtml.includes('lg:sticky lg:top-16'));
    assert.ok(shellHtml.includes('hidden lg:flex items-center'));
    assert.ok(shellHtml.includes('Scale: 0–142'));
    assert.ok(shellHtml.includes('Monetary • Separate Scale'));
    assert.ok(
      !/truncate[^"]*">[^<]*Monetary • Separate Scale/.test(shellHtml) &&
        !/<div class="[^"]*truncate[^"]*">mrr_inr/.test(shellHtml),
      'Monetary INR descriptor must not apply truncate ellipsis clipping'
    );
    assert.ok(shellHtml.includes('₹95,000'));

    const aiHtml = renderToStaticMarkup(
      React.createElement(AiBrainVisualizer, {
        activeCycle: null,
        pendingApprovalsCount: 0,
        apiHealthState: 'online',
        compact: true,
      })
    );
    assert.ok(aiHtml.includes('Intelligence Standby'));
    assert.ok(!/<h4[^>]*truncate/.test(aiHtml), 'AiBrainVisualizer headline must not truncate with ellipsis');
  });

  console.log(`\nINFLOURA Command Overview Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-command-overview.ts') ||
  process.argv[1]?.endsWith('test-web-command-overview.js')
) {
  runWebCommandOverviewTests()
    .then((result) => {
      console.log('Command Overview Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Command Overview Tests FAILED:', err);
      process.exit(1);
    });
}
