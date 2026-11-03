/**
 * INFLOURA — Instagram Execution Adapter Types & Configuration (Step 28)
 */

export type InstagramExecutionMode = 'MOCK' | 'CONTROLLED_INTEGRATION' | 'LIVE';

export type InstagramCapabilityStatus =
  | 'AVAILABLE'
  | 'NOT_CONFIGURED'
  | 'NOT_READY'
  | 'UNAVAILABLE';

export interface InstagramExecutionConfig {
  executionMode: InstagramExecutionMode;
  executionEnabled: boolean; // Kill Switch: false by default
  allowedMediaDomains: string[];
  defaultTargetAccountId: string;
  metaApiVersion: string; // e.g. 'v21.0'
  requiredPermissions: string[];
}

export interface InstagramPublishContent {
  title?: string | undefined;
  caption: string;
  mediaUrl: string;
  hashtags?: string[] | undefined;
  keywordTrigger?: string | undefined;
}

export interface InstagramReconciliationResult {
  isPublished: boolean;
  externalMediaId?: string | undefined;
  publishedAt?: string | undefined;
  status: 'CONFIRMED' | 'NOT_FOUND' | 'INDETERMINATE';
}
