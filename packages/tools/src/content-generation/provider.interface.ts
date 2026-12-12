import type { ContentStrategy } from '../content-strategy/types.js';
import type { AudiencePersona } from '@infloura/schemas';
import type {
  BrandVoiceConfig,
  ContentType,
  FormatConstraintConfig,
  StructuredContent,
  VerifiedProductFact,
  ProtectedContentField,
} from './types.js';

export interface ProviderGenerationInput {
  strategy: ContentStrategy;
  contentType: ContentType;
  variant: 'DIRECT' | 'EDUCATIONAL' | 'STORYTELLING';
  brandVoice: BrandVoiceConfig;
  audiencePersona?: AudiencePersona | undefined;
  verifiedProductFacts: VerifiedProductFact[];
  formatConstraints: FormatConstraintConfig;
  revisionReason?: string | undefined;
  protectedFields?: ProtectedContentField[] | undefined;
  existingDraftContent?: Record<string, unknown> | undefined;
}

export interface ProviderGenerationOutput {
  title: string;
  hookText: string;
  primaryBody: string;
  caption: string;
  callToActionText: string;
  keywordTrigger?: string | undefined;
  hashtags: string[];
  visualSuggestions: string[];
  structuredContent: StructuredContent;
  generationMetadata: {
    providerName: string;
    modelName: string;
    durationMs: number;
    payloadHash: string;
  };
}

export interface IContentGenerationProvider {
  name: string;
  generateDraft(input: ProviderGenerationInput): Promise<ProviderGenerationOutput>;
}
