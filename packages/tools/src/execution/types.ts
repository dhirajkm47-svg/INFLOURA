import type { InstaFlowOutboxEvent } from '@infloura/schemas';
import type { WorkerFencingContext, WriterTestHooks } from '@infloura/database';

export interface ActionLease {
  ownerId: string;
  expiresAt: string;
}

export interface ActionDispatchState {
  readonly attempt: number;
  readonly initiatedAt: string;
  readonly correlationId: string;
}

export interface ExecutableActionPayload {
  cycleId?: string | undefined;
  actionId: string;
  approvalId: string;
  contentId: string;
  contentVersion: number;
  actionType: string;
  channel: string;
  idempotencyKey: string;
  correlationId: string;
  content: {
    title: string;
    hookText: string;
    primaryBody: string;
    caption: string;
    callToActionText: string;
    keywordTrigger?: string | undefined;
    hashtags: string[];
    structuredContent?: unknown;
  };
  lease?: ActionLease | null | undefined;
  dispatchState?: ActionDispatchState | null | undefined;
  safeMetadata?: Record<string, unknown> | undefined;
}

export interface EnqueueActionInput {
  cycleId?: string | undefined;
  approvalId: string;
  contentId: string;
  contentVersion: number;
  actionType: string;
  channel: string;
  correlationId?: string | undefined;
  workerFencing?: WorkerFencingContext | undefined;
  testHooks?: WriterTestHooks | undefined;
}

export interface EnqueueActionResult {
  actionId: string;
  idempotencyKey: string;
  enqueued: boolean;
  isDuplicate: boolean;
  status: string;
  event: InstaFlowOutboxEvent;
}

export interface ExecutionContext {
  actionId: string;
  idempotencyKey: string;
  correlationId: string;
  channel: string;
  actionType: string;
  content: {
    title: string;
    hookText: string;
    primaryBody: string;
    caption: string;
    callToActionText: string;
    keywordTrigger?: string | undefined;
    hashtags: string[];
    structuredContent?: unknown;
  };
  attemptNumber: number; // 1 to 5 (TOTAL attempts)
  maxAttempts: number; // 5
  abortSignal?: AbortSignal | undefined;
}

export interface NormalizedExecutionResult {
  actionId: string;
  idempotencyKey: string;
  status: 'COMPLETED' | 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'SUPERSEDED_ORPHAN';
  success: boolean;
  isRetryable: boolean;
  errorCategory?: string | undefined;
  errorMessage?: string | undefined;
  externalReferenceId?: string | undefined;
  executedAt: string;
  correlationId: string;
  durationMs: number;
  attemptNumber: number;
  safeMetadata: Record<string, unknown>;
}

export interface WorkerDrainResult {
  drained: boolean;
  completedCount: number;
  timedOutCount: number;
  activeJobIds: string[];
}

