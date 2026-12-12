import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORDERED_CYCLE_STAGES, type CycleState } from '@infloura/schemas';
import { deriveAiBrainVisualState } from './components/intelligence/ai-brain-state.js';
import { resolveBrainCssPulsePlayState } from './components/intelligence/AiBrainVisualizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runWebAiBrainTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning INFLOURA WP-R2 AI Brain State Engine & Visualizer Tests...\n');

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

  // 1. Offline & Checking API precedence over active cycles
  test('1. Offline and checking API health never report active processing/reasoning', () => {
    const runningCycle = { state: 'RUNNING' as const, currentStage: 'TREND_ANALYSIS' as const, failureReason: null };

    const offline = deriveAiBrainVisualState({
      activeCycle: runningCycle,
      pendingApprovalsCount: 2,
      apiHealthState: 'offline',
    });
    assert.strictEqual(offline.visualState, 'offline');
    assert.strictEqual(offline.shouldPulse, false);
    assert.strictEqual(offline.tone, 'rose');

    const checking = deriveAiBrainVisualState({
      activeCycle: runningCycle,
      pendingApprovalsCount: 0,
      apiHealthState: 'checking',
    });
    assert.strictEqual(checking.visualState, 'idle');
    assert.strictEqual(checking.badgeLabel, 'CHECKING');
    assert.strictEqual(checking.shouldPulse, false);
  });

  // 2. Every actual CycleState enum value maps deterministically
  test('2. Every CycleState enum value maps deterministically to valid visual states', () => {
    const expectedByState: Record<CycleState, string> = {
      CREATED: 'processing',
      RUNNING: 'reasoning', // with TREND_ANALYSIS stage
      WAITING_FOR_APPROVAL: 'waiting-for-approval',
      WAITING_FOR_DEPENDENCY: 'waiting-for-approval',
      PAUSED: 'idle',
      COMPLETED: 'completed',
      PARTIALLY_COMPLETED: 'degraded',
      FAILED: 'degraded',
      CANCELLED: 'idle',
    };

    for (const [cycleState, expectedVisual] of Object.entries(expectedByState)) {
      const res = deriveAiBrainVisualState({
        activeCycle: {
          state: cycleState as CycleState,
          currentStage: 'TREND_ANALYSIS',
          failureReason: cycleState === 'FAILED' ? 'Provider timeout' : null,
        },
        pendingApprovalsCount: 0,
        apiHealthState: 'online',
      });
      assert.strictEqual(res.visualState, expectedVisual, `Unexpected mapping for ${cycleState}`);
    }
  });

  // 3. All 11 CycleStageType stages index correctly and preserve totalStages=11
  test('3. All 11 ORDERED_CYCLE_STAGES resolve accurate stage indices and processing/reasoning splits', () => {
    assert.strictEqual(ORDERED_CYCLE_STAGES.length, 11);

    ORDERED_CYCLE_STAGES.forEach((stage, expectedIdx) => {
      const res = deriveAiBrainVisualState({
        activeCycle: { state: 'RUNNING', currentStage: stage, failureReason: null },
        pendingApprovalsCount: 0,
        apiHealthState: 'online',
      });
      assert.strictEqual(res.currentStage, stage);
      assert.strictEqual(res.stageIndex, expectedIdx);
      assert.strictEqual(res.totalStages, 11);
      assert.strictEqual(res.shouldPulse, true);
      assert.ok(res.visualState === 'reasoning' || res.visualState === 'processing');
    });
  });

  // 4. Pending approvals count overrides running/completed to waiting-for-approval
  test('4. Positive pendingApprovalsCount elevates state cleanly to waiting-for-approval', () => {
    const res = deriveAiBrainVisualState({
      activeCycle: { state: 'COMPLETED', currentStage: 'OPTIMIZATION', failureReason: null },
      pendingApprovalsCount: 3,
      apiHealthState: 'online',
    });
    assert.strictEqual(res.visualState, 'waiting-for-approval');
    assert.strictEqual(res.tone, 'amber');
    assert.strictEqual(res.shouldPulse, true);
    assert.ok(res.badgeLabel.includes('3'));
  });

  // 5. Null, malformed, NaN pending count & illustrative demo handling
  test('5. Null and malformed inputs sanitize safely without fake telemetry', () => {
    const empty = deriveAiBrainVisualState({
      activeCycle: null,
      pendingApprovalsCount: Number.NaN,
      apiHealthState: 'online',
      isIllustrativeDemo: true,
    });
    assert.strictEqual(empty.visualState, 'idle');
    assert.strictEqual(empty.currentStage, null);
    assert.strictEqual(empty.stageIndex, null);
    assert.strictEqual(empty.demoLabel, 'ILLUSTRATIVE DEMO STATE');

    const malformed = deriveAiBrainVisualState({
      activeCycle: {
        state: 'INVALID_STATE' as CycleState,
        currentStage: 'FAKE_STAGE' as (typeof ORDERED_CYCLE_STAGES)[number],
        failureReason: null,
      },
      pendingApprovalsCount: -5,
      apiHealthState: 'online',
    });
    assert.strictEqual(malformed.visualState, 'idle');
    assert.strictEqual(malformed.currentStage, null);
  });

  // 6. Reduced-motion, off-screen & hidden tab pulse gating + zero JARVIS branding
  test('6. CSS pulse lifecycle pauses off-screen/hidden/reduced-motion and respects CSS media rules', () => {
    assert.deepStrictEqual(
      resolveBrainCssPulsePlayState({
        shouldPulse: true,
        prefersReducedMotion: false,
        isVisible: true,
        isPageVisible: true,
      }),
      { animateClass: 'hud-brain-pulse', animationPlayState: 'running' }
    );
    assert.deepStrictEqual(
      resolveBrainCssPulsePlayState({
        shouldPulse: true,
        prefersReducedMotion: false,
        isVisible: false,
        isPageVisible: true,
      }),
      { animateClass: 'hud-brain-pulse', animationPlayState: 'paused' }
    );
    assert.deepStrictEqual(
      resolveBrainCssPulsePlayState({
        shouldPulse: true,
        prefersReducedMotion: true,
        isVisible: true,
        isPageVisible: true,
      }),
      { animateClass: '', animationPlayState: 'paused' }
    );

    const tokensCss = fs.readFileSync(path.join(__dirname, 'styles/hud-tokens.css'), 'utf8');
    const brainSrc = fs.readFileSync(
      path.join(__dirname, 'components/intelligence/AiBrainVisualizer.tsx'),
      'utf8'
    );
    const stateSrc = fs.readFileSync(
      path.join(__dirname, 'components/intelligence/ai-brain-state.ts'),
      'utf8'
    );

    assert.ok(tokensCss.includes('.hud-brain-pulse'));
    assert.ok(!/jarvis/i.test(brainSrc) && !/jarvis/i.test(stateSrc));
    assert.ok(!/from\s+['"]three['"]/.test(brainSrc));
  });

  console.log(`\nINFLOURA AI Brain Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-ai-brain.ts') ||
  process.argv[1]?.endsWith('test-web-ai-brain.js')
) {
  runWebAiBrainTests()
    .then((result) => {
      console.log('AI Brain Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('AI Brain Tests FAILED:', err);
      process.exit(1);
    });
}
