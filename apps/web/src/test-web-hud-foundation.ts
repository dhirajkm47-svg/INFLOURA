import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMAND_CENTER_TABS,
  DESKTOP_BREAKPOINT_MEDIA_QUERY,
  registerDesktopBreakpointListener,
  resolveApiHealthPresentation,
} from './components/layout/Navbar.js';
import { canDismissOperatorAuthModal } from './components/auth/OperatorAuthModal.js';
import {
  deriveSystemTelemetrySummary,
  STATIC_ARCHITECTURE_SUBSYSTEMS,
} from './pages/SystemPage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runWebHudFoundationTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning INFLOURA UI Foundation Phase 1 Deterministic Suite...\n');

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

  // 1. All 5 primary navigation targets preserved cleanly
  test('1. COMMAND_CENTER_TABS preserves all 5 required navigation targets and labels', () => {
    assert.deepStrictEqual(COMMAND_CENTER_TABS, [
      { id: 'runs', label: 'Agent Runs' },
      { id: 'approvals', label: 'HITL Approvals' },
      { id: 'intelligence', label: 'Market Intelligence' },
      { id: 'optimization', label: 'Optimization & Policies' },
      { id: 'system', label: 'System Health' },
    ]);
  });

  // 2. Tri-state API health mapping avoids optimistic false online state
  test('2. resolveApiHealthPresentation maps checking, online, and offline truthfully', () => {
    const checking = resolveApiHealthPresentation('checking');
    assert.strictEqual(checking.label, 'CHECKING');
    assert.strictEqual(checking.variant, 'cyan');
    assert.strictEqual(checking.pulse, false);

    const online = resolveApiHealthPresentation('online');
    assert.strictEqual(online.label, 'API ONLINE');
    assert.strictEqual(online.variant, 'emerald');
    assert.strictEqual(online.pulse, true);

    const offline = resolveApiHealthPresentation('offline');
    assert.strictEqual(offline.label, 'API OFFLINE');
    assert.strictEqual(offline.variant, 'rose');
    assert.strictEqual(offline.pulse, false);
  });

  // 3. SystemPage initial state reports CHECKING rather than OK
  test('3. deriveSystemTelemetrySummary reports CHECKING while initial probes are in flight', () => {
    const summary = deriveSystemTelemetrySummary({
      liveness: null,
      readiness: null,
      instaFlowHealth: null,
      isInitialLoading: true,
    });
    assert.strictEqual(summary.processStatusLabel, 'CHECKING');
    assert.strictEqual(summary.readinessStatus, 'CHECKING');
    assert.strictEqual(summary.databaseStatus, 'CHECKING');
    assert.strictEqual(summary.orchestratorStatus, 'CHECKING');
    assert.strictEqual(summary.instaFlowStatus, 'CHECKING');
    assert.strictEqual(summary.uptimeSeconds, null);
    assert.strictEqual(summary.allProbesUnavailable, false);
  });

  // 4. Null/failed probes never fabricate OK, version, or uptime
  test('4. deriveSystemTelemetrySummary never falls back to OK when probes return null', () => {
    const summary = deriveSystemTelemetrySummary({
      liveness: null,
      readiness: null,
      instaFlowHealth: null,
      isInitialLoading: false,
    });
    assert.strictEqual(summary.processStatusLabel, 'OFFLINE');
    assert.strictEqual(summary.serviceName, 'UNAVAILABLE');
    assert.strictEqual(summary.version, 'UNAVAILABLE');
    assert.strictEqual(summary.uptimeSeconds, null);
    assert.strictEqual(summary.readinessStatus, 'UNAVAILABLE');
    assert.strictEqual(summary.databaseStatus, 'UNKNOWN');
    assert.strictEqual(summary.orchestratorStatus, 'UNKNOWN');
    assert.strictEqual(summary.instaFlowStatus, 'UNAVAILABLE');
    assert.strictEqual(summary.instaFlowVersion, 'UNKNOWN');
    assert.strictEqual(summary.instaFlowLatencyMs, null);
    assert.strictEqual(summary.allProbesUnavailable, true);
  });

  // 5. Live probes populate real version, uptime, database and orchestrator status
  test('5. deriveSystemTelemetrySummary populates live values when probes succeed', () => {
    const summary = deriveSystemTelemetrySummary({
      liveness: {
        status: 'ok',
        service: 'infloura-api',
        version: '0.1.0',
        uptimeSeconds: 3665,
        timestamp: '2026-12-07T06:00:00.000Z',
      },
      readiness: {
        status: 'READY',
        service: 'infloura-api',
        version: '0.1.0',
        timestamp: '2026-12-07T06:00:00.000Z',
        checks: {
          database: { status: 'OK' },
          orchestrator: { status: 'OK' },
        },
      },
      instaFlowHealth: {
        status: 'HEALTHY',
        service: 'instaflow',
        apiVersion: 'v1.2',
        timestamp: '2026-12-07T06:00:00.000Z',
        latencyMs: 14,
      },
      isInitialLoading: false,
    });
    assert.strictEqual(summary.processStatusLabel, 'LIVE');
    assert.strictEqual(summary.serviceName, 'infloura-api');
    assert.strictEqual(summary.version, '0.1.0');
    assert.strictEqual(summary.uptimeSeconds, 3665);
    assert.strictEqual(summary.readinessStatus, 'READY');
    assert.strictEqual(summary.databaseStatus, 'OK');
    assert.strictEqual(summary.orchestratorStatus, 'OK');
    assert.strictEqual(summary.instaFlowStatus, 'HEALTHY');
    assert.strictEqual(summary.instaFlowVersion, 'v1.2');
    assert.strictEqual(summary.instaFlowLatencyMs, 14);
    assert.strictEqual(summary.allProbesUnavailable, false);
  });

  // 6. Static architecture inventory remains strictly metadata-only
  test('6. STATIC_ARCHITECTURE_SUBSYSTEMS contains all 8 documented subsystems', () => {
    assert.strictEqual(STATIC_ARCHITECTURE_SUBSYSTEMS.length, 8);
  });

  // 7. Authentication modal dismissal matrix across all (canDismiss, isLoading) combinations
  test('7. canDismissOperatorAuthModal enforces locked/in-flight non-dismissibility', () => {
    assert.strictEqual(canDismissOperatorAuthModal(false, false), false);
    assert.strictEqual(canDismissOperatorAuthModal(false, true), false);
    assert.strictEqual(canDismissOperatorAuthModal(true, true), false);
    assert.strictEqual(canDismissOperatorAuthModal(true, false), true);
  });

  // 8. Responsive mobile drawer breakpoint listener triggers strictly on >=768px and cleans up
  test('8. registerDesktopBreakpointListener fires on min-width: 768px cross and cleans up', () => {
    assert.strictEqual(DESKTOP_BREAKPOINT_MEDIA_QUERY, '(min-width: 768px)');

    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    let queriedWith = '';
    const fakeMatchMedia = (query: string): MediaQueryList => {
      queriedWith = query;
      return {
        matches: false,
        media: query,
        onchange: null,
        addEventListener: (_type: string, fn: EventListenerOrEventListenerObject) => {
          listeners.add(fn as (e: MediaQueryListEvent) => void);
        },
        removeEventListener: (_type: string, fn: EventListenerOrEventListenerObject) => {
          listeners.delete(fn as (e: MediaQueryListEvent) => void);
        },
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => true,
      };
    };

    let crossCount = 0;
    const unsubscribe = registerDesktopBreakpointListener(fakeMatchMedia, () => {
      crossCount++;
    });

    assert.strictEqual(queriedWith, '(min-width: 768px)');
    assert.strictEqual(listeners.size, 1);

    for (const listener of listeners) {
      listener({ matches: false } as MediaQueryListEvent);
    }
    assert.strictEqual(crossCount, 0);

    for (const listener of listeners) {
      listener({ matches: true } as MediaQueryListEvent);
    }
    assert.strictEqual(crossCount, 1);

    unsubscribe();
    assert.strictEqual(listeners.size, 0);
  });

  // 9. Reduced-motion rules suppress HUD animations, animate-ping, and animate-spin
  test('9. hud-tokens.css reduced-motion rules cover HUD animations, animate-ping, and animate-spin', () => {
    const tokensCss = fs.readFileSync(path.join(__dirname, 'styles', 'hud-tokens.css'), 'utf8');
    const reducedBlockMatch = tokensCss.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*)\}\s*$/);
    assert.ok(reducedBlockMatch, 'prefers-reduced-motion media query block must exist');
    const reducedBlock = reducedBlockMatch[1]!;
    assert.ok(reducedBlock.includes('.hud-fade-in'), 'must suppress .hud-fade-in');
    assert.ok(reducedBlock.includes('.hud-panel-enter'), 'must suppress .hud-panel-enter');
    assert.ok(reducedBlock.includes('.animate-ping'), 'must suppress .animate-ping');
    assert.ok(reducedBlock.includes('.animate-spin'), 'must suppress .animate-spin');

    const tailwindCfg = fs.readFileSync(path.join(__dirname, '..', 'tailwind.config.js'), 'utf8');
    assert.ok(!tailwindCfg.includes('hud-fade-in'), 'unused Tailwind hud-fade-in animation should be removed');
    assert.ok(!tailwindCfg.includes('hud-panel-enter'), 'unused Tailwind hud-panel-enter animation should be removed');
  });

  console.log(`\nINFLOURA UI Foundation Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-hud-foundation.ts') ||
  process.argv[1]?.endsWith('test-web-hud-foundation.js')
) {
  runWebHudFoundationTests()
    .then((result) => {
      console.log('Web HUD Foundation Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Web HUD Foundation Tests FAILED:', err);
      process.exit(1);
    });
}
