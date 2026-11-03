import crypto from 'node:crypto';
import type { AttributionRecord, AttributionType } from '@infloura/schemas';
import type { IAttributionRepository } from './repository.interface.js';
import type {
  AttributionResolutionInput,
  AttributionResolutionResult,
} from './types.js';
import { AttributionMismatchError } from './errors.js';

export class AttributionEngine {
  constructor(private readonly attributionRepo: IAttributionRepository) {}

  /**
   * Evaluates conversion events and determines attribution classification with explicit evidence.
   */
  public async resolveAttribution(input: AttributionResolutionInput): Promise<AttributionResolutionResult> {
    let attributionType: AttributionType = 'UNKNOWN';
    let evidenceStrength: 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT' = 'INSUFFICIENT';
    let attributionModel: 'DIRECT_UTM_MATCH' | 'KEYWORD_CTA_TRIGGER' | 'LAST_TOUCH_24H' | 'TEMPORAL_CORRELATION' | 'UNATTRIBUTED' = 'UNATTRIBUTED';

    // 1. Direct UTM Match
    if (input.utmContent && input.actionId && input.utmContent.includes(input.actionId)) {
      attributionType = 'DIRECTLY_OBSERVED';
      evidenceStrength = 'HIGH';
      attributionModel = 'DIRECT_UTM_MATCH';
    }
    // 2. Direct Keyword CTA Trigger
    else if (input.keywordTrigger && input.keywordTrigger.trim().length > 0) {
      attributionType = 'DIRECTLY_OBSERVED';
      evidenceStrength = 'HIGH';
      attributionModel = 'KEYWORD_CTA_TRIGGER';
    }
    // 3. Last Touch within 24h Window
    else if (input.actionId && input.supportingObservationIds && input.supportingObservationIds.length > 0) {
      attributionType = 'ATTRIBUTED';
      evidenceStrength = 'MEDIUM';
      attributionModel = 'LAST_TOUCH_24H';
    }
    // 4. Temporal / Campaign Correlation
    else if (input.actionId || input.contentId) {
      attributionType = 'CORRELATED';
      evidenceStrength = 'LOW';
      attributionModel = 'TEMPORAL_CORRELATION';
    }
    // 5. Unattributed
    else {
      attributionType = 'UNKNOWN';
      evidenceStrength = 'INSUFFICIENT';
      attributionModel = 'UNATTRIBUTED';
    }

    const record: AttributionRecord = {
      id: `attr_${crypto.randomUUID()}`,
      actionId: input.actionId,
      contentId: input.contentId,
      conversionEvent: input.conversionEvent,
      attributionType,
      evidenceStrength,
      attributionModel,
      supportingObservationIds: input.supportingObservationIds || [],
      conversionTimestamp: input.conversionTimestamp,
      metadata: input.metadata || {},
    };

    await this.attributionRepo.recordAttribution(record);

    return {
      attributionType,
      evidenceStrength,
      attributionModel,
      record,
    };
  }

  /**
   * Validates that an attribution claim has minimum acceptable evidence.
   */
  public assertValidAttribution(record: AttributionRecord): void {
    if (record.attributionType === 'DIRECTLY_OBSERVED' && record.evidenceStrength !== 'HIGH') {
      throw new AttributionMismatchError(
        'DIRECTLY_OBSERVED attribution requires HIGH evidence strength (e.g., UTM or Keyword Trigger).'
      );
    }
  }
}
