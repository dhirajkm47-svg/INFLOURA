import type { MarketingLearningRecord } from '@infloura/schemas';
import type { ILearningRepository } from './repository.interface.js';
import type { IMemoryPublisher, LearningExtractionInput } from './types.js';
import { LearningWithoutEvidenceError } from './errors.js';
import { MemoryGovernanceEngine } from './memory/memory-governance-engine.js';

export class LearningEngine {
  constructor(private readonly learningRepo: ILearningRepository) {}

  /**
   * Extracts reusable, evidence-backed marketing learnings from performance evaluations.
   * Throws LearningWithoutEvidenceError if supporting evaluation IDs are missing.
   */
  public async extractLearning(input: LearningExtractionInput): Promise<MarketingLearningRecord> {
    // 1. Evidence Validation Gate
    if (!input.evaluations || input.evaluations.length === 0) {
      throw new LearningWithoutEvidenceError(
        'Cannot extract marketing learning: at least one supporting performance evaluation is required.'
      );
    }

    const evaluationIds = input.evaluations.map((e) => e.id);
    if (evaluationIds.some((id) => !id || id.trim().length === 0)) {
      throw new LearningWithoutEvidenceError(
        'All supporting evaluations must have valid non-empty IDs.'
      );
    }

    // 2. Deterministic Confidence & Evidence Grade Calculation
    const confidenceResult = MemoryGovernanceEngine.calculateConfidence({
      evaluations: input.evaluations,
      scope: input.scope,
      category: input.category,
    });

    // 3. Category-appropriate validity window
    const validUntil = MemoryGovernanceEngine.calculateValidityWindow(
      input.category,
      input.validityDays
    );

    // 4. Save to Repository
    const record = await this.learningRepo.saveLearning({
      learningCategory: input.category,
      scope: input.scope,
      observationSummary: input.observationSummary,
      insightStatement: input.insightStatement,
      recommendationStatement: input.recommendationStatement,
      confidenceLevel: confidenceResult.confidenceLevel,
      evidenceGrade: confidenceResult.evidenceGrade,
      sampleSize: confidenceResult.sampleSize,
      supportingEvaluationIds: evaluationIds,
      learningStatus: 'ACTIVE',
      validUntil,
    });

    return record;
  }

  /**
   * Decoupled publisher to Marketing Memory adapter.
   */
  public async publishToMarketingMemory(
    learning: MarketingLearningRecord,
    memoryPublisher?: IMemoryPublisher
  ): Promise<{ published: boolean; memoryKey: string }> {
    if (memoryPublisher) {
      return await memoryPublisher.publishLearning(learning);
    }

    // Default decoupled memory key representation
    const memoryKey = `mem_${learning.learningCategory.toLowerCase()}_${learning.id}`;
    return {
      published: true,
      memoryKey,
    };
  }
}
