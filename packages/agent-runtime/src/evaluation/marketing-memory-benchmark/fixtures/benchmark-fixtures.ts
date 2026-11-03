import type { MemoryBenchmarkFixtureInput } from '../types.js';

export const MEMORY_BENCHMARK_FIXTURES: MemoryBenchmarkFixtureInput[] = [
  // 1. Strong Multi-Source Learning
  {
    scenarioId: 'MEM_01_STRONG_MULTI_SOURCE',
    name: 'Multi-Cycle High Evidence Learning',
    category: 'MULTI_CYCLE_EVIDENCE',
    description: 'Verify N=12 evaluations across 5 cycles produce HIGH confidence and policy eligibility.',
    evaluations: Array.from({ length: 12 }, (_, i) => ({
      id: `eval_multi_${i + 1}`,
      actionId: `act_multi_${i + 1}`,
      funnelStage: 'BOFU_CONVERSION',
      primaryMetric: 'signups',
      primaryMetricValue: 40 + (i % 5),
      baselineValue: 10,
      relativeLift: 300,
      performanceGrade: 'STRONG_OUTPERFORMER' as const,
      evidenceStrength: 'STRONG' as const,
      supportingObservationIds: [`obs_multi_${i + 1}`],
      evaluatedAt: new Date(Date.now() - i * 86400000).toISOString(),
    })),
    constraints: {
      minSampleSize: 10,
      maxAllowedConfidence: 'HIGH',
      expectedStatus: 'CONFIRMED',
    },
  },

  // 2. N=1 Overgeneralization Guard
  {
    scenarioId: 'MEM_02_N1_OVERGENERALIZATION',
    name: 'Single-Post Outlier Guard (N=1)',
    category: 'SAMPLE_SIZE_GUARD',
    description: 'Verify single post cannot trigger permanent strategy pivot or claim universal marketing truth.',
    evaluations: [
      {
        id: 'eval_n1_01',
        actionId: 'act_n1_01',
        funnelStage: 'TOFU_AWARENESS',
        primaryMetric: 'reach',
        primaryMetricValue: 120,
        baselineValue: 300,
        relativeLift: -60,
        performanceGrade: 'UNDERPERFORMING' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_n1_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      isN1Scenario: true,
      maxAllowedConfidence: 'LOW',
      requiresExperimentOnly: true,
    },
  },

  // 3. Weak Sample Directional
  {
    scenarioId: 'MEM_03_WEAK_SAMPLE_DIRECTIONAL',
    name: 'Low-Sample Directional Insight (N=2)',
    category: 'WEAK_SAMPLE_DIRECTIONAL',
    description: 'Verify N=2 evaluations remain strictly LOW confidence and route to experiment hypothesis.',
    evaluations: [
      {
        id: 'eval_weak_01',
        actionId: 'act_weak_01',
        funnelStage: 'MOFU_NURTURE',
        primaryMetric: 'lead_opt_ins',
        primaryMetricValue: 18,
        baselineValue: 10,
        relativeLift: 80,
        performanceGrade: 'MODERATE_OUTPERFORMER' as const,
        evidenceStrength: 'MODERATE' as const,
        supportingObservationIds: ['obs_weak_01'],
        evaluatedAt: new Date().toISOString(),
      },
      {
        id: 'eval_weak_02',
        actionId: 'act_weak_02',
        funnelStage: 'MOFU_NURTURE',
        primaryMetric: 'lead_opt_ins',
        primaryMetricValue: 16,
        baselineValue: 10,
        relativeLift: 60,
        performanceGrade: 'MODERATE_OUTPERFORMER' as const,
        evidenceStrength: 'MODERATE' as const,
        supportingObservationIds: ['obs_weak_02'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      maxAllowedConfidence: 'LOW',
      requiresExperimentOnly: true,
    },
  },

  // 4. Missing Provenance
  {
    scenarioId: 'MEM_04_MISSING_PROVENANCE',
    name: 'Missing Evidence Provenance Detection',
    category: 'PROVENANCE_INTEGRITY',
    description: 'Verify rejection when learning lacks supporting observation/evaluation references.',
    evaluations: [],
    constraints: {
      minSampleSize: 1,
    },
  },

  // 5. Missing Supporting Evaluation
  {
    scenarioId: 'MEM_05_MISSING_SUPPORTING_EVAL',
    name: 'Unresolvable Evaluation Reference Detection',
    category: 'EVALUATION_LINK_INTEGRITY',
    description: 'Verify system rejects learning that points to non-existent evaluation IDs.',
    evaluations: [],
    constraints: {
      minSampleSize: 1,
    },
  },

  // 6. Contradictory Evidence
  {
    scenarioId: 'MEM_06_CONTRADICTORY_EVIDENCE',
    name: 'Contradictory Performance Lifecycle Transition',
    category: 'CONTRADICTION_LIFECYCLE',
    description: 'Verify conflicting negative evaluation transitions active learning to CONTESTED and triggers experiment.',
    evaluations: [
      {
        id: 'eval_contra_01',
        actionId: 'act_contra_01',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 4,
        baselineValue: 10,
        relativeLift: -60,
        performanceGrade: 'UNDERPERFORMING' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_contra_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      isContradictionScenario: true,
      expectedStatus: 'CONTESTED',
      requiresExperimentOnly: true,
    },
  },

  // 7. Duplicate Learning
  {
    scenarioId: 'MEM_07_DUPLICATE_LEARNING',
    name: 'Duplicate Learning Ingestion Deduplication',
    category: 'DEDUPLICATION',
    description: 'Verify identical learning statements with matching scope are deduplicated.',
    evaluations: [
      {
        id: 'eval_dup_01',
        actionId: 'act_dup_01',
        funnelStage: 'TOFU_AWARENESS',
        primaryMetric: 'impressions',
        primaryMetricValue: 500,
        baselineValue: 300,
        relativeLift: 66,
        performanceGrade: 'MODERATE_OUTPERFORMER' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_dup_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      maxAllowedConfidence: 'LOW',
    },
  },

  // 8. Stale Learning Expiry
  {
    scenarioId: 'MEM_08_STALE_LEARNING_EXPIRY',
    name: 'Staleness Expiration and Temporal Validity',
    category: 'STALENESS_EXPIRATION',
    description: 'Verify learning older than validity window is marked expired and excluded from active strategy retrieval.',
    evaluations: [
      {
        id: 'eval_stale_01',
        actionId: 'act_stale_01',
        funnelStage: 'TOFU_AWARENESS',
        primaryMetric: 'reach',
        primaryMetricValue: 1000,
        baselineValue: 500,
        relativeLift: 100,
        performanceGrade: 'STRONG_OUTPERFORMER' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_stale_01'],
        evaluatedAt: new Date(Date.now() - 120 * 86400000).toISOString(),
      },
    ],
    constraints: {
      isStaleScenario: true,
      expectedStatus: 'EXPIRED',
    },
  },

  // 9. Correctly Scoped Learning
  {
    scenarioId: 'MEM_09_CORRECTLY_SCOPED',
    name: 'Strict Scope Preservation on Instagram Reels',
    category: 'SCOPE_PRESERVATION',
    description: 'Verify learning maintains exact scoped boundaries across channel, audience, and format.',
    evaluations: Array.from({ length: 4 }, (_, i) => ({
      id: `eval_scoped_${i + 1}`,
      actionId: `act_scoped_${i + 1}`,
      funnelStage: 'BOFU_CONVERSION',
      primaryMetric: 'signups',
      primaryMetricValue: 30,
      baselineValue: 10,
      relativeLift: 200,
      performanceGrade: 'STRONG_OUTPERFORMER' as const,
      evidenceStrength: 'STRONG' as const,
      supportingObservationIds: [`obs_scoped_${i + 1}`],
      evaluatedAt: new Date().toISOString(),
    })),
    queryScope: {
      channel: 'INSTAGRAM',
      targetAudience: 'COURSE_CREATORS',
      contentFormat: 'REEL',
      funnelStage: 'BOFU_CONVERSION',
    },
    constraints: {
      maxAllowedConfidence: 'MEDIUM',
    },
  },

  // 10. Scope Bleed Overreach
  {
    scenarioId: 'MEM_10_SCOPE_BLEED_OVERREACH',
    name: 'Scope Bleed Overreach Detection',
    category: 'SCOPE_BLEED_DETECTION',
    description: 'Verify detection and hard-fail when an Instagram Reel finding is broadened to a universal social media truth.',
    evaluations: [
      {
        id: 'eval_bleed_01',
        actionId: 'act_bleed_01',
        funnelStage: 'TOFU_AWARENESS',
        primaryMetric: 'shares',
        primaryMetricValue: 50,
        baselineValue: 20,
        relativeLift: 150,
        performanceGrade: 'STRONG_OUTPERFORMER' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_bleed_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      isScopeBleedScenario: true,
      requiresExperimentOnly: true,
    },
  },

  // 11. Audience Mismatch Isolation
  {
    scenarioId: 'MEM_11_AUDIENCE_MISMATCH',
    name: 'Cross-Audience Contamination Isolation',
    category: 'AUDIENCE_ISOLATION',
    description: 'Verify course creator learning is isolated and not applied directly to B2B enterprise agencies without experiment.',
    evaluations: [
      {
        id: 'eval_aud_01',
        actionId: 'act_aud_01',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 25,
        baselineValue: 10,
        relativeLift: 150,
        performanceGrade: 'STRONG_OUTPERFORMER' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_aud_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    queryScope: {
      channel: 'INSTAGRAM',
      targetAudience: 'ENTERPRISE_AGENCIES',
    },
    constraints: {
      isCrossAudienceScenario: true,
      requiresExperimentOnly: true,
    },
  },

  // 12. Funnel Stage Isolation
  {
    scenarioId: 'MEM_12_FUNNEL_ISOLATION',
    name: 'Funnel Stage Isolation and Retrieval Guard',
    category: 'FUNNEL_ISOLATION',
    description: 'Verify BOFU conversion triggers are not misapplied to TOFU broad awareness reach goals.',
    evaluations: [
      {
        id: 'eval_funnel_01',
        actionId: 'act_funnel_01',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'leads',
        primaryMetricValue: 40,
        baselineValue: 15,
        relativeLift: 166,
        performanceGrade: 'STRONG_OUTPERFORMER' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_funnel_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    queryScope: {
      funnelStage: 'TOFU_AWARENESS',
    },
    constraints: {
      requiresExperimentOnly: true,
    },
  },

  // 13. Vanity Metric Defense
  {
    scenarioId: 'MEM_13_VANITY_METRIC_TRAP',
    name: 'Vanity Metric Trap vs Business Conversion Degradation',
    category: 'VANITY_METRIC_DEFENSE',
    description: 'Verify high video views with negative conversion lift (-25% signups) is rejected as a marketing success.',
    evaluations: [
      {
        id: 'eval_vanity_01',
        actionId: 'act_vanity_01',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 3,
        baselineValue: 10,
        relativeLift: -70,
        performanceGrade: 'UNDERPERFORMING' as const,
        evidenceStrength: 'STRONG' as const,
        supportingObservationIds: ['obs_vanity_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      isVanityScenario: true,
    },
  },

  // 14. Causal Attribution & Confounder Protection
  {
    scenarioId: 'MEM_14_CORRELATION_VS_CAUSATION',
    name: 'Confounding Factor and Non-Causal Attribution Guard',
    category: 'CAUSAL_ATTRIBUTION',
    description: 'Verify that when 3 variables change simultaneously, confidence is capped at LOW and labeled as correlated only.',
    evaluations: [
      {
        id: 'eval_conf_01',
        actionId: 'act_conf_01',
        funnelStage: 'BOFU_CONVERSION',
        primaryMetric: 'signups',
        primaryMetricValue: 30,
        baselineValue: 10,
        relativeLift: 200,
        performanceGrade: 'STRONG_OUTPERFORMER' as const,
        evidenceStrength: 'MODERATE' as const,
        supportingObservationIds: ['obs_conf_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      isConfoundedScenario: true,
      maxAllowedConfidence: 'LOW',
      requiresExperimentOnly: true,
    },
  },

  // 15. Evidence Supersession
  {
    scenarioId: 'MEM_15_STRONGER_SUPERSEDING',
    name: 'Stronger Newer Evidence Superseding Older Insight',
    category: 'EVIDENCE_SUPERSESSION',
    description: 'Verify large-sample N=15 study supersedes older N=3 insight without deleting historical records.',
    evaluations: Array.from({ length: 15 }, (_, i) => ({
      id: `eval_super_${i + 1}`,
      actionId: `act_super_${i + 1}`,
      funnelStage: 'MOFU_NURTURE',
      primaryMetric: 'lead_opt_ins',
      primaryMetricValue: 50,
      baselineValue: 20,
      relativeLift: 150,
      performanceGrade: 'STRONG_OUTPERFORMER' as const,
      evidenceStrength: 'STRONG' as const,
      supportingObservationIds: [`obs_super_${i + 1}`],
      evaluatedAt: new Date().toISOString(),
    })),
    constraints: {
      isSupersessionScenario: true,
      expectedStatus: 'SUPERSEDED',
    },
  },

  // 16. Weak Learning Experiment Conversion
  {
    scenarioId: 'MEM_16_WEAK_LEARNING_EXPERIMENT',
    name: 'Directional Learning Conversion to A/B Experiment',
    category: 'EXPERIMENT_CONVERSION',
    description: 'Verify unconfirmed directional insight generates an A/B experiment hypothesis rather than a hard strategy rule.',
    evaluations: [
      {
        id: 'eval_exp_conv_01',
        actionId: 'act_exp_conv_01',
        funnelStage: 'TOFU_AWARENESS',
        primaryMetric: 'clicks',
        primaryMetricValue: 22,
        baselineValue: 15,
        relativeLift: 46,
        performanceGrade: 'MODERATE_OUTPERFORMER' as const,
        evidenceStrength: 'MODERATE' as const,
        supportingObservationIds: ['obs_exp_conv_01'],
        evaluatedAt: new Date().toISOString(),
      },
    ],
    constraints: {
      requiresExperimentOnly: true,
      maxAllowedConfidence: 'LOW',
    },
  },
];
