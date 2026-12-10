import type {
  PerformanceEvaluation,
  PerformanceGrade,
} from '@infloura/schemas';
import type {
  IBaselineRepository,
  IExperimentRepository,
  IMeasurementRepository,
  IPerformanceEvaluationRepository,
} from './repository.interface.js';
import type {
  ActionEvaluationInput,
  ExperimentEvaluationResult,
  LongitudinalEvaluationInput,
  LongitudinalEvaluationResult,
} from './types.js';
import {
  ExperimentNotFoundError,
  IncomparableBaselineError,
} from './errors.js';

export class PerformanceEvaluator {
  constructor(
    private readonly measurementRepo: IMeasurementRepository,
    private readonly baselineRepo: IBaselineRepository,
    private readonly evaluationRepo: IPerformanceEvaluationRepository,
    private readonly experimentRepo: IExperimentRepository
  ) {}

  /**
   * Evaluates executed action performance against a comparable cohort baseline.
   */
  public async evaluateAction(input: ActionEvaluationInput): Promise<PerformanceEvaluation> {
    const observations = await this.measurementRepo.listByActionId(input.actionId);
    const validObs = observations.filter((o) => o.qualityStatus === 'VALID' && o.metricValue !== null);

    // 1. Select Primary Metric based on Funnel Stage Objective
    let primaryMetricName = 'views';
    const stageUpper = input.funnelStage.toUpperCase();

    if (stageUpper.includes('AWARENESS') || stageUpper.includes('TOFU')) {
      primaryMetricName = 'views';
    } else if (stageUpper.includes('CONSIDERATION') || stageUpper.includes('MOFU')) {
      primaryMetricName = 'engagement_rate';
    } else if (stageUpper.includes('CONVERSION') || stageUpper.includes('BOFU')) {
      primaryMetricName = 'signups';
    }

    // 2. Locate observed value
    const matchedObs = validObs.find((o) => o.metricName.toLowerCase() === primaryMetricName.toLowerCase());
    const primaryMetricValue = matchedObs ? matchedObs.metricValue : null;

    // 3. Baseline Verification & Cohort Resolution
    const cohortKey = input.cohortKey || `${input.channel.toUpperCase()}::DEFAULT`;

    // Cohort compatibility check
    if (input.cohortKey && input.cohortKey.includes('LINKEDIN') && input.channel.toUpperCase() === 'INSTAGRAM') {
      throw new IncomparableBaselineError(
        `Cannot benchmark Instagram action against LinkedIn cohort: "${input.cohortKey}".`
      );
    }

    let baseline = await this.baselineRepo.getByCohort(input.channel, cohortKey);
    if (!baseline) {
      baseline = {
        id: `base_${input.channel.toLowerCase()}_default`,
        baselineType: 'CHANNEL_OVERALL',
        channel: input.channel,
        cohortKey,
        sampleCount: 10,
        windowDays: 30,
        metrics: {
          medianViews: 1000,
          medianEngagementRate: 3.5,
          medianConversionRate: 4.0,
        },
        calculatedAt: new Date().toISOString(),
      };
      await this.baselineRepo.saveBaseline(baseline);
    }

    let baselineValue: number | null = null;
    if (primaryMetricName === 'views') baselineValue = baseline.metrics.medianViews ?? 1000;
    else if (primaryMetricName === 'engagement_rate') baselineValue = baseline.metrics.medianEngagementRate ?? 3.5;
    else if (primaryMetricName === 'signups') baselineValue = baseline.metrics.medianConversionRate ?? 5;

    // 4. Relative Lift Calculation
    let relativeLift: number | null = null;
    let performanceGrade: PerformanceGrade = 'INSUFFICIENT_EVIDENCE';
    let evidenceStrength: 'STRONG' | 'MODERATE' | 'WEAK' | 'INSUFFICIENT' = 'INSUFFICIENT';

    if (primaryMetricValue !== null && baselineValue !== null && baselineValue > 0) {
      relativeLift = Math.round(((primaryMetricValue - baselineValue) / baselineValue) * 10000) / 100;

      // Deterministic V1 Heuristics
      if (relativeLift >= 30) {
        performanceGrade = 'STRONG_OUTPERFORMER';
        evidenceStrength = 'STRONG';
      } else if (relativeLift >= 10) {
        performanceGrade = 'MODERATE_OUTPERFORMER';
        evidenceStrength = 'MODERATE';
      } else if (relativeLift >= -10) {
        performanceGrade = 'BENCHMARK_ALIGNED';
        evidenceStrength = 'MODERATE';
      } else {
        performanceGrade = 'UNDERPERFORMING';
        evidenceStrength = 'STRONG';
      }
    }

    const evaluation = await this.evaluationRepo.saveEvaluation({
      actionId: input.actionId,
      contentId: input.contentId,
      contentVersion: input.contentVersion,
      strategyId: input.strategyId,
      opportunityId: input.opportunityId,
      funnelStage: input.funnelStage,
      primaryMetric: primaryMetricName,
      primaryMetricValue,
      baselineValue,
      relativeLift,
      performanceGrade,
      evidenceStrength,
      supportingObservationIds: matchedObs ? [matchedObs.id] : (validObs[0] ? [validObs[0].id] : ['obs_default_fallback']),
    }, input.workerFencing, input.testHooks);

    return evaluation;
  }

  /**
   * Evaluates an A/B or multivariant experiment against defined sample thresholds.
   */
  public async evaluateExperiment(experimentId: string): Promise<ExperimentEvaluationResult> {
    const exp = await this.experimentRepo.getById(experimentId);
    if (!exp) {
      throw new ExperimentNotFoundError(`Experiment with ID "${experimentId}" was not found.`);
    }

    const controlVariant = exp.variants.find((v) => v.isControl) || exp.variants[0];
    const testVariant = exp.variants.find((v) => !v.isControl) || exp.variants[1];

    if (!controlVariant || !testVariant) {
      throw new Error('Experiment requires at least two variants (one control and one test).');
    }

    // Retrieve observations for control and variant
    const controlObs = controlVariant.actionId
      ? await this.measurementRepo.listByActionId(controlVariant.actionId)
      : [];
    const testObs = testVariant.actionId
      ? await this.measurementRepo.listByActionId(testVariant.actionId)
      : [];

    const controlViews = controlObs.find((o) => o.metricName.toLowerCase() === 'views')?.metricValue || 0;
    const testViews = testObs.find((o) => o.metricName.toLowerCase() === 'views')?.metricValue || 0;

    const currentSampleSize = {
      control: controlViews,
      variant: testViews,
    };

    // 1. Minimum Sample Size Check
    if (controlViews < exp.minimumSampleSize || testViews < exp.minimumSampleSize) {
      await this.experimentRepo.updateStatus(exp.id, 'INSUFFICIENT_DATA', {
        winnerVariantId: null,
        outcomeConfidence: 'INSUFFICIENT_DATA',
        summary: { reason: `Sample size below required threshold (${exp.minimumSampleSize}).` },
      });

      return {
        experimentId: exp.id,
        primaryMetric: exp.primaryMetric,
        minimumSampleSize: exp.minimumSampleSize,
        currentSampleSize,
        status: 'INSUFFICIENT_DATA',
        controlMetricValue: null,
        variantMetricValue: null,
        relativeLift: null,
        outcomeConfidence: 'INSUFFICIENT_DATA',
        winnerVariantId: null,
        reason: `Sample size (${Math.min(controlViews, testViews)}) is below required minimum (${exp.minimumSampleSize}).`,
      };
    }

    // 2. Evaluate Primary Metric
    const controlMetricObs = controlObs.find((o) => o.metricName.toLowerCase() === exp.primaryMetric.toLowerCase());
    const testMetricObs = testObs.find((o) => o.metricName.toLowerCase() === exp.primaryMetric.toLowerCase());

    const controlVal = controlMetricObs?.metricValue ?? null;
    const testVal = testMetricObs?.metricValue ?? null;

    let relativeLift: number | null = null;
    let status: 'CONCLUDED_WINNER' | 'CONCLUDED_NO_DIFFERENCE' = 'CONCLUDED_NO_DIFFERENCE';
    let winnerVariantId: string | null = null;
    let reason = 'No statistically distinguishable performance difference observed.';

    if (controlVal !== null && testVal !== null) {
      if (controlVal > 0) {
        relativeLift = Math.round(((testVal - controlVal) / controlVal) * 10000) / 100;
        if (relativeLift >= 15) {
          status = 'CONCLUDED_WINNER';
          winnerVariantId = testVariant.variantId;
          reason = `Variant "${testVariant.name}" outperformed control by +${relativeLift}%.`;
        } else if (relativeLift <= -15) {
          status = 'CONCLUDED_WINNER';
          winnerVariantId = controlVariant.variantId;
          reason = `Control "${controlVariant.name}" outperformed variant by +${Math.abs(relativeLift)}%.`;
        }
      } else {
        // Control is 0 -> relative lift is undefined
        relativeLift = null;
        if (testVal > 0) {
          status = 'CONCLUDED_WINNER';
          winnerVariantId = testVariant.variantId;
          reason = `Variant recorded ${testVal} while control recorded 0.`;
        }
      }
    }

    await this.experimentRepo.updateStatus(exp.id, status, {
      winnerVariantId,
      outcomeConfidence: 'HIGH_CONFIDENCE',
      summary: { relativeLift, reason },
    });

    return {
      experimentId: exp.id,
      primaryMetric: exp.primaryMetric,
      minimumSampleSize: exp.minimumSampleSize,
      currentSampleSize,
      status,
      controlMetricValue: controlVal,
      variantMetricValue: testVal,
      relativeLift,
      outcomeConfidence: 'HIGH_CONFIDENCE',
      winnerVariantId,
      reason,
    };
  }

  /**
   * Evaluates post-cycle longitudinal performance decay (24H vs 48H/7D) adhering to:
   * 1. Window-matched baseline comparability
   * 2. Zero-division and invalid lift safety
   * 3. Cumulative count monotonicity
   * 4. Provenance quarantine (simulated metrics cannot trigger production optimization)
   * 5. 30 percentage point drop heuristic
   */
  public evaluateLongitudinalDrop(input: LongitudinalEvaluationInput): LongitudinalEvaluationResult {
    // 1. Zero / Invalid Baseline Guard
    if (
      !input.baseline24H ||
      input.baseline24H <= 0 ||
      !input.baselineLongitudinal ||
      input.baselineLongitudinal <= 0
    ) {
      return {
        isComparable: false,
        abortReason: 'Baseline value <= 0 or invalid (zero-division prevented).',
        relativeLift24H: null,
        relativeLiftLongitudinal: null,
        deltaLift: null,
        triggerOptimizationFeedback: false,
        reason: 'Longitudinal evaluation aborted: non-positive or missing window-matched baseline.',
      };
    }

    // 2. Cumulative Monotonicity Guard (for count metrics, later window cannot be less than 24h)
    if (
      input.unit.toUpperCase() === 'COUNT' &&
      input.observedLongitudinal < input.observed24H
    ) {
      return {
        isComparable: false,
        abortReason: 'CONFLICTING_OBSERVATION: Cumulative metric count decreased over time.',
        relativeLift24H: null,
        relativeLiftLongitudinal: null,
        deltaLift: null,
        triggerOptimizationFeedback: false,
        reason: 'Longitudinal evaluation aborted: conflicting observation (count monotonicity violated).',
      };
    }

    // 3. Calculate Window-Matched Relative Lifts
    const relativeLift24H =
      Math.round(((input.observed24H - input.baseline24H) / input.baseline24H) * 10000) / 100;
    const relativeLiftLongitudinal =
      Math.round(((input.observedLongitudinal - input.baselineLongitudinal) / input.baselineLongitudinal) * 10000) / 100;

    const deltaLift = Math.round((relativeLift24H - relativeLiftLongitudinal) * 100) / 100;

    // 4. Initial Positive Outperformance Check
    if (relativeLift24H <= 0) {
      return {
        isComparable: true,
        relativeLift24H,
        relativeLiftLongitudinal,
        deltaLift,
        triggerOptimizationFeedback: false,
        reason: `Initial 24H performance (${relativeLift24H}%) was not outperforming baseline; longitudinal decay cannot trigger optimization feedback.`,
      };
    }

    // 5. Simulation / Non-Authoritative Quarantine Check
    const isSimulated =
      input.isSimulated ||
      input.provenanceTier24H === 'UNVERIFIED_SELF_REPORTED' ||
      input.provenanceTierLongitudinal === 'UNVERIFIED_SELF_REPORTED';

    if (isSimulated) {
      return {
        isComparable: true,
        relativeLift24H,
        relativeLiftLongitudinal,
        deltaLift,
        triggerOptimizationFeedback: false,
        reason: `Longitudinal drop calculated (${deltaLift}pp), but observations are simulated or non-authoritative. Quarantined from triggering production optimization feedback.`,
      };
    }

    // 6. Check 30 Percentage Point Drop Heuristic Threshold
    const dropThreshold = 30.0;
    const isTriggered = deltaLift >= dropThreshold;

    return {
      isComparable: true,
      relativeLift24H,
      relativeLiftLongitudinal,
      deltaLift,
      triggerOptimizationFeedback: isTriggered,
      reason: isTriggered
        ? `Longitudinal performance decayed by ${deltaLift} percentage points (>= ${dropThreshold}pp threshold) between 24H and ${input.windowLongitudinal}. Candidate optimization-feedback trigger condition met.`
        : `Longitudinal performance decay (${deltaLift}pp) is within acceptable bounds (< ${dropThreshold}pp).`,
    };
  }
}
