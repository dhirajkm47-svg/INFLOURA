import {
  ORDERED_CYCLE_STAGES,
  type CycleStageType,
  type CycleState,
  type MarketingCycle,
} from '@infloura/schemas';
import type { ApiHealthState } from '../layout/Navbar.js';
import type { HudTone } from '../hud/HudPanel.js';

export type AiBrainVisualState =
  | 'idle'
  | 'processing'
  | 'reasoning'
  | 'waiting-for-approval'
  | 'completed'
  | 'offline'
  | 'degraded';

export interface AiBrainVisualContract {
  readonly visualState: AiBrainVisualState;
  readonly tone: HudTone;
  readonly badgeLabel: string;
  readonly headline: string;
  readonly detail: string;
  readonly shouldPulse: boolean;
  readonly currentStage: CycleStageType | null;
  readonly stageIndex: number | null;
  readonly totalStages: number;
  readonly isIllustrativeDemo: boolean;
  readonly demoLabel: string | null;
}

export interface DeriveAiBrainStateInput {
  readonly activeCycle?: Pick<MarketingCycle, 'state' | 'currentStage' | 'failureReason'> | null | undefined;
  readonly pendingApprovalsCount?: number | null | undefined;
  readonly apiHealthState?: ApiHealthState | null | undefined;
  readonly isIllustrativeDemo?: boolean | undefined;
}

const KNOWN_CYCLE_STATES = new Set<CycleState>([
  'CREATED',
  'RUNNING',
  'WAITING_FOR_APPROVAL',
  'WAITING_FOR_DEPENDENCY',
  'PAUSED',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'FAILED',
  'CANCELLED',
]);

const KNOWN_STAGE_INDEX = new Map<CycleStageType, number>(
  ORDERED_CYCLE_STAGES.map((stage, idx) => [stage, idx])
);

const REASONING_STAGES = new Set<CycleStageType>([
  'RESEARCH',
  'TREND_ANALYSIS',
  'OPPORTUNITY_ANALYSIS',
  'CONTENT_STRATEGY',
  'LEARNING',
  'OPTIMIZATION',
]);

const STAGE_LABELS: Record<CycleStageType, string> = {
  RESEARCH: 'Web Research',
  TREND_ANALYSIS: 'Trend Analysis',
  OPPORTUNITY_ANALYSIS: 'Opportunity Scoring',
  CONTENT_STRATEGY: 'Content Strategy',
  CONTENT_GENERATION: 'Content Synthesis',
  VALIDATION: 'Claim Validation',
  HUMAN_APPROVAL: 'Human Approval Gate',
  EXECUTION: 'Execution Dispatch',
  MEASUREMENT: 'Telemetry Measurement',
  LEARNING: 'Evidence Learning',
  OPTIMIZATION: 'Policy Optimization',
};

function resolveValidStage(rawStage: unknown): {
  readonly currentStage: CycleStageType | null;
  readonly stageIndex: number | null;
} {
  if (typeof rawStage !== 'string') {
    return { currentStage: null, stageIndex: null };
  }
  const idx = KNOWN_STAGE_INDEX.get(rawStage as CycleStageType);
  if (idx === undefined) {
    return { currentStage: null, stageIndex: null };
  }
  return { currentStage: rawStage as CycleStageType, stageIndex: idx };
}

function resolveValidCycleState(rawState: unknown): CycleState | null {
  if (typeof rawState !== 'string') return null;
  return KNOWN_CYCLE_STATES.has(rawState as CycleState) ? (rawState as CycleState) : null;
}

/**
 * Pure deterministic mapper translating authentic INFLOURA cycle, approval, and API health
 * contracts into AI Brain visualization state. Precedence:
 * offline -> checking -> degraded -> waiting-for-approval -> reasoning/processing -> completed -> idle.
 */
export function deriveAiBrainVisualState(input: DeriveAiBrainStateInput): AiBrainVisualContract {
  const safePendingCount =
    typeof input?.pendingApprovalsCount === 'number' &&
    Number.isFinite(input.pendingApprovalsCount) &&
    input.pendingApprovalsCount > 0
      ? Math.floor(input.pendingApprovalsCount)
      : 0;

  const health: ApiHealthState =
    input?.apiHealthState === 'online' || input?.apiHealthState === 'offline'
      ? input.apiHealthState
      : 'checking';

  const cycleState = resolveValidCycleState(input?.activeCycle?.state);
  const { currentStage, stageIndex } = resolveValidStage(input?.activeCycle?.currentStage);
  const totalStages = ORDERED_CYCLE_STAGES.length;
  const demoLabel = input?.isIllustrativeDemo ? 'ILLUSTRATIVE DEMO STATE' : null;
  const isIllustrativeDemo = Boolean(input?.isIllustrativeDemo);

  // 1. Offline API always overrides processing/reasoning state
  if (health === 'offline') {
    return {
      visualState: 'offline',
      tone: 'rose',
      badgeLabel: 'API OFFLINE',
      headline: 'Command API Unreachable',
      detail: 'Orchestration status paused until API recovers.',
      shouldPulse: false,
      currentStage,
      stageIndex,
      totalStages,
      isIllustrativeDemo,
      demoLabel,
    };
  }

  // 2. Checking probe status never reports healthy active processing
  if (health === 'checking') {
    return {
      visualState: 'idle',
      tone: 'cyan',
      badgeLabel: 'CHECKING',
      headline: 'Probing System Health',
      detail: 'Verifying API health before telemetry display.',
      shouldPulse: false,
      currentStage,
      stageIndex,
      totalStages,
      isIllustrativeDemo,
      demoLabel,
    };
  }

  // 3. Cycle failure or partial completion reports explicit degraded condition
  if (cycleState === 'FAILED' || cycleState === 'PARTIALLY_COMPLETED') {
    const failureNote =
      typeof input?.activeCycle?.failureReason === 'string' && input.activeCycle.failureReason.trim()
        ? input.activeCycle.failureReason.trim()
        : 'Inspect stage checkpoints for recovery.';
    return {
      visualState: 'degraded',
      tone: 'rose',
      badgeLabel: cycleState === 'FAILED' ? 'CYCLE FAILED' : 'PARTIAL RUN',
      headline: cycleState === 'FAILED' ? 'Pipeline Attention Required' : 'Partial Completion',
      detail: failureNote,
      shouldPulse: false,
      currentStage,
      stageIndex,
      totalStages,
      isIllustrativeDemo,
      demoLabel,
    };
  }

  // 4. Waiting on human-in-the-loop gate or external dependency
  if (
    cycleState === 'WAITING_FOR_APPROVAL' ||
    cycleState === 'WAITING_FOR_DEPENDENCY' ||
    safePendingCount > 0
  ) {
    const stageText = currentStage ? STAGE_LABELS[currentStage] : 'Approval Gate';
    return {
      visualState: 'waiting-for-approval',
      tone: 'amber',
      badgeLabel: safePendingCount > 0 ? `${safePendingCount} APPROVAL PENDING` : 'AWAITING HITL',
      headline: 'Human Operator Gate Active',
      detail:
        safePendingCount > 0
          ? `${safePendingCount} approval decision(s) required.`
          : `Paused at ${stageText}.`,
      shouldPulse: true,
      currentStage,
      stageIndex,
      totalStages,
      isIllustrativeDemo,
      demoLabel,
    };
  }

  // 5. Genuine active pipeline stages (split analytically between reasoning vs synthesis/execution)
  if (cycleState === 'RUNNING' || cycleState === 'CREATED') {
    const isReasoningStage =
      cycleState === 'RUNNING' && currentStage !== null && REASONING_STAGES.has(currentStage);
    const stageText = currentStage ? STAGE_LABELS[currentStage] : 'Initialization';
    return {
      visualState: isReasoningStage ? 'reasoning' : 'processing',
      tone: 'cyan',
      badgeLabel: stageText.toUpperCase(),
      headline: isReasoningStage ? `Analyzing: ${stageText}` : `Processing: ${stageText}`,
      detail:
        stageIndex !== null
          ? `Stage ${stageIndex + 1} of ${totalStages} active.`
          : 'Cycle queued for execution.',
      shouldPulse: true,
      currentStage,
      stageIndex,
      totalStages,
      isIllustrativeDemo,
      demoLabel,
    };
  }

  // 6. Completed active cycle
  if (cycleState === 'COMPLETED') {
    return {
      visualState: 'completed',
      tone: 'emerald',
      badgeLabel: 'CYCLE COMPLETED',
      headline: 'Pipeline Run Complete',
      detail: 'All checkpoints resolved.',
      shouldPulse: false,
      currentStage,
      stageIndex,
      totalStages,
      isIllustrativeDemo,
      demoLabel,
    };
  }

  // 7. Standby / Paused / Cancelled / Null cycle
  const idleBadge =
    cycleState === 'PAUSED' ? 'PAUSED' : cycleState === 'CANCELLED' ? 'CANCELLED' : 'STANDBY';
  return {
    visualState: 'idle',
    tone: 'neutral',
    badgeLabel: idleBadge,
    headline:
      cycleState === 'PAUSED'
        ? 'Cycle Paused'
        : cycleState === 'CANCELLED'
          ? 'Cycle Cancelled'
          : 'Intelligence Standby',
    detail: 'Launch or select a cycle to view progression.',
    shouldPulse: false,
    currentStage,
    stageIndex,
    totalStages,
    isIllustrativeDemo,
    demoLabel,
  };
}
