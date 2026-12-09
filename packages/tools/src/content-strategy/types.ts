import { z } from 'zod';
import {
  FunnelStageSchema,
  ContentPillarSchema,
  PositioningApproachSchema,
  NarrativePatternSchema,
  HookTypeSchema,
  ContentFormatSchema,
  DistributionChannelSchema,
  StrategicCtaTypeSchema,
  StrategyStatusSchema,
  StrategyHypothesesSchema,
  HookStrategySchema,
  CtaStrategySchema,
  StrategyVariantSchema,
  StrategyScoreBreakdownSchema,
  CoreMessageSchema,
  StrategyProvenanceSchema,
  ContentStrategySchema,
  ContentStrategyInputSchema,
  ContentStrategyResultSchema,
} from './schemas.js';

export type FunnelStage = z.infer<typeof FunnelStageSchema>;
export type ContentPillar = z.infer<typeof ContentPillarSchema>;
export type PositioningApproach = z.infer<typeof PositioningApproachSchema>;
export type NarrativePattern = z.infer<typeof NarrativePatternSchema>;
export type HookType = z.infer<typeof HookTypeSchema>;
export type ContentFormat = z.infer<typeof ContentFormatSchema>;
export type DistributionChannel = z.infer<typeof DistributionChannelSchema>;
export type StrategicCtaType = z.infer<typeof StrategicCtaTypeSchema>;
export type StrategyStatus = z.infer<typeof StrategyStatusSchema>;
export type StrategyHypotheses = z.infer<typeof StrategyHypothesesSchema>;
export type HookStrategy = z.infer<typeof HookStrategySchema>;
export type CtaStrategy = z.infer<typeof CtaStrategySchema>;
export type StrategyVariant = z.infer<typeof StrategyVariantSchema>;
export type StrategyScoreBreakdown = z.infer<typeof StrategyScoreBreakdownSchema>;
export type CoreMessage = z.infer<typeof CoreMessageSchema>;
export type StrategyProvenance = z.infer<typeof StrategyProvenanceSchema>;
export type ContentStrategy = z.infer<typeof ContentStrategySchema>;
export type ContentStrategyInput = z.input<typeof ContentStrategyInputSchema>;
export type ContentStrategyResult = z.infer<typeof ContentStrategyResultSchema>;

export interface IContentStrategyEngine {
  generate(input: ContentStrategyInput): Promise<ContentStrategyResult>;
}
