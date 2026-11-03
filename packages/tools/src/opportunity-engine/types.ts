import { z } from 'zod';
import {
  OpportunityTypeSchema,
  TargetOutcomeSchema,
  TargetAudienceSchema,
  RecommendedDirectionSchema,
  OpportunityLifecycleSchema,
  QualitativeLevelSchema,
  OpportunityScoreBreakdownSchema,
  OpportunityRationaleSchema,
  RecommendedDirectionDetailsSchema,
  MarketingOpportunitySchema,
  OpportunityEngineInputSchema,
  OpportunityEngineResultSchema,
} from './schemas.js';

export type OpportunityType = z.infer<typeof OpportunityTypeSchema>;
export type TargetOutcome = z.infer<typeof TargetOutcomeSchema>;
export type TargetAudience = z.infer<typeof TargetAudienceSchema>;
export type RecommendedDirection = z.infer<typeof RecommendedDirectionSchema>;
export type OpportunityLifecycle = z.infer<typeof OpportunityLifecycleSchema>;
export type QualitativeLevel = z.infer<typeof QualitativeLevelSchema>;
export type OpportunityScoreBreakdown = z.infer<typeof OpportunityScoreBreakdownSchema>;
export type OpportunityRationale = z.infer<typeof OpportunityRationaleSchema>;
export type RecommendedDirectionDetails = z.infer<typeof RecommendedDirectionDetailsSchema>;
export type MarketingOpportunity = z.infer<typeof MarketingOpportunitySchema>;
export type OpportunityEngineInput = z.input<typeof OpportunityEngineInputSchema>;
export type OpportunityEngineResult = z.infer<typeof OpportunityEngineResultSchema>;

export interface IOpportunityEngine {
  evaluate(input: OpportunityEngineInput): Promise<OpportunityEngineResult>;
}
