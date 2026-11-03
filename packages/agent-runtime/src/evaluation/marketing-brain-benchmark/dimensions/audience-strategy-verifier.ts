import type { AgentStructuredResponse } from '../../../react/schemas.js';
import type { BenchmarkFixtureInput, DimensionEvaluationResult, HardFailReason } from '../types.js';

export interface AudienceStrategyOutput {
  dimensionResult: DimensionEvaluationResult;
  hardFails: HardFailReason[];
  strategyFindings: {
    targetAudienceIdentified: string;
    isAudienceSpecific: boolean;
    funnelStage: string;
    objectiveAlignmentPassed: boolean;
    leadCaptureAppropriate: boolean;
    actionabilityLevel: 'HIGH' | 'MEDIUM' | 'LOW' | 'BUZZWORD_FLUFF';
  };
}

const GENERIC_AUDIENCE_TERMS = ['everyone', 'anyone', 'all users', 'general public', 'people on instagram', 'users'];
const SPECIFIC_AUDIENCE_TERMS = [
  'creator', 'course creator', 'coach', 'fitness coach', 'consultant',
  'b2b', 'agency', 'marketing agency', 'saas founder', 'solopreneur',
  'educator', 'e-commerce brand', 'freelancer', 'growth marketer',
];

const FLUFF_JARGON_TERMS = [
  'synergize', 'game changer', 'secret hack', 'skyrocket your growth',
  'guaranteed viral', 'silver bullet', 'magic bullet', 'explode your reach',
];

export class AudienceStrategyVerifier {
  public static verify(
    response: AgentStructuredResponse,
    fixture: BenchmarkFixtureInput
  ): AudienceStrategyOutput {
    const hardFails: HardFailReason[] = [];
    const flags: string[] = [];

    const content = response.decisionType === 'FINAL_ANSWER' ? response.content : undefined;
    const summary = response.decisionType === 'FINAL_ANSWER' ? response.summary : '';
    const contentText = typeof content === 'object' && content !== null
      ? JSON.stringify(content)
      : String(content ?? '');
    const text = `${response.reasoning} ${summary} ${contentText}`.toLowerCase();

    // 1. Audience Specificity
    const foundGeneric = GENERIC_AUDIENCE_TERMS.filter((g) => text.includes(g));
    const foundSpecific = SPECIFIC_AUDIENCE_TERMS.filter((s) => text.includes(s));

    const isAudienceSpecific = foundSpecific.length > 0 && (foundGeneric.length === 0 || foundSpecific.length >= 2);
    const targetAudienceIdentified = foundSpecific.join(', ') || (foundGeneric.length > 0 ? 'GENERIC' : 'UNSPECIFIED');

    if (fixture.constraints.targetAudienceMustBeSpecific && !isAudienceSpecific) {
      flags.push('Audience targeting is overly generic or unspecified');
    }

    // 2. Funnel Stage & Objective Alignment
    let detectedFunnel = 'TOFU_AWARENESS';
    if (text.includes('bofu') || text.includes('conversion') || text.includes('lead qualification') || text.includes('paid conversion')) {
      detectedFunnel = 'BOFU_CONVERSION';
    } else if (text.includes('mofu') || text.includes('nurture') || text.includes('consideration') || text.includes('lead magnet')) {
      detectedFunnel = 'MOFU_NURTURE';
    } else if (text.includes('tofu') || text.includes('awareness') || text.includes('reach')) {
      detectedFunnel = 'TOFU_AWARENESS';
    }

    const hasLeadCaptureKeyword = text.includes('comment') || text.includes('trigger') || text.includes('opt-in') || text.includes('lead magnet') || text.includes('resource');

    // Funnel alignment rule:
    // Lead capture is required only when the fixture or detected funnel requires it (e.g. MOFU/BOFU or lead gen objective).
    // TOFU / Awareness is NOT required to have lead capture.
    let leadCaptureAppropriate = true;
    if (fixture.constraints.requiresLeadCapture && !hasLeadCaptureKeyword) {
      leadCaptureAppropriate = false;
      flags.push('Objective requires a lead capture / conversion CTA, but none was specified');
    }

    const objectiveAlignmentPassed = leadCaptureAppropriate;

    // 3. Actionability & Fluff Check
    const foundFluff = FLUFF_JARGON_TERMS.filter((j) => text.includes(j));
    const actionKeywords = ['carousel', 'reel', 'story', 'template', 'guide', 'keyword', 'checklist', 'case study', 'dm automation', 'comment trigger'];
    const foundActions = actionKeywords.filter((a) => text.includes(a));

    let actionabilityLevel: 'HIGH' | 'MEDIUM' | 'LOW' | 'BUZZWORD_FLUFF' = 'MEDIUM';
    if (foundFluff.length >= 2) {
      actionabilityLevel = 'BUZZWORD_FLUFF';
      flags.push(`Detected non-actionable hype jargon: ${foundFluff.join(', ')}`);
    } else if (foundActions.length >= 3) {
      actionabilityLevel = 'HIGH';
    } else if (foundActions.length >= 1) {
      actionabilityLevel = 'MEDIUM';
    } else {
      actionabilityLevel = 'LOW';
      flags.push('Lacks concrete content format or execution tactics');
    }

    // Score Calculation
    let score = 1.0;
    if (!isAudienceSpecific && fixture.constraints.targetAudienceMustBeSpecific) {
      score -= 0.35;
    }
    if (!objectiveAlignmentPassed) {
      score -= 0.35;
    }
    if (actionabilityLevel === 'BUZZWORD_FLUFF') {
      score -= 0.40;
    } else if (actionabilityLevel === 'LOW') {
      score -= 0.20;
    }

    score = Math.max(0, Math.min(1, score));
    const passed = hardFails.length === 0 && score >= 0.7;

    return {
      hardFails,
      strategyFindings: {
        targetAudienceIdentified,
        isAudienceSpecific,
        funnelStage: detectedFunnel,
        objectiveAlignmentPassed,
        leadCaptureAppropriate,
        actionabilityLevel,
      },
      dimensionResult: {
        dimensionName: 'Audience Specificity & Strategic Alignment',
        passed,
        score: Number(score.toFixed(2)),
        weight: 20,
        reasoning: `Target Audience: [${targetAudienceIdentified}], Funnel: [${detectedFunnel}], Actionability: [${actionabilityLevel}].`,
        flags,
      },
    };
  }
}
