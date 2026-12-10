import crypto from 'node:crypto';
import type { InstaFlowOutboxEvent } from '@infloura/schemas';
import type { IExecutionOutboxRepository } from './repository.interface.js';
import type { AdapterRegistry } from './registry.js';
import type {
  ITelemetryObservationRepository,
  CreateTelemetryObservationScheduleInput,
  TelemetryObservationSchedule,
  IApprovalRepository,
} from '@infloura/database';
import {
  OutboxLateSuccessSupersededError,
  OutboxClaimFencedError,
} from '@infloura/database';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import type {
  ExecutableActionPayload,
  ExecutionContext,
  NormalizedExecutionResult,
  WorkerDrainResult,
} from './types.js';
import { AdapterNotFoundError, LeaseExpiredError } from './errors.js';
import { DatabaseProcessLeaseManager } from './process-lease.js';

export interface ExecutionWorkerOptions {
  workerId?: string | undefined;
  leaseDurationMs?: number | undefined;
  maxAttempts?: number | undefined;
  observationRepo?: ITelemetryObservationRepository | undefined;
  approvalRepo?: IApprovalRepository | undefined;
  processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  allowImmediateDevWindow?: boolean | undefined;
  concurrencyLimit?: number | undefined;
  shutdownTimeoutMs?: number | undefined;
  logger?: {
    info?: (obj: unknown, msg?: string) => void;
    warn?: (obj: unknown, msg?: string) => void;
    error?: (obj: unknown, msg?: string) => void;
  } | undefined;
}

/**
 * Redacts potential sensitive credentials, bearer tokens, or API keys from error logs and metadata.
 * Also redacts active claim-token literals when provided.
 */
export function sanitizeLogOutput(text: string, activeClaimToken?: string | null | undefined): string {
  if (!text) return text;
  let sanitized = text
    .replace(/bearer\s+[a-zA-Z0-9_\-\.]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/(api_key|apikey|secret|password|token)\s*[:=]\s*["']?[a-zA-Z0-9_\-\.]{8,}["']?/gi, '$1=[REDACTED]')
    .replace(/(claimToken|claim_token)\s*[:=]\s*["']?[a-zA-Z0-9_\-\.]{8,}["']?/gi, '$1=[REDACTED]');
  if (activeClaimToken && typeof activeClaimToken === 'string' && activeClaimToken.trim() !== '') {
    sanitized = sanitized.replaceAll(activeClaimToken, '[REDACTED_CLAIM_TOKEN]');
  }
  return sanitized;
}

/**
 * Recursively sanitizes metadata by stripping claimToken / claim_token keys from nested objects and arrays,
 * and redacting any occurrence of active or known claim tokens within string values.
 */
export function sanitizeMetadata(
  metadata: unknown,
  activeClaimToken?: string | null | undefined
): any {
  if (metadata === null || metadata === undefined) {
    return metadata;
  }
  if (typeof metadata === 'string') {
    let sanitized = sanitizeLogOutput(metadata);
    if (activeClaimToken && activeClaimToken.trim() !== '') {
      sanitized = sanitized.replaceAll(activeClaimToken, '[REDACTED_CLAIM_TOKEN]');
    }
    return sanitized;
  }
  if (Array.isArray(metadata)) {
    return metadata.map((item) => sanitizeMetadata(item, activeClaimToken));
  }
  if (typeof metadata === 'object') {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();
      if (lowerKey === 'claimtoken' || lowerKey === 'claim_token') {
        continue; // Strip claimToken / claim_token keys entirely
      }
      cleaned[key] = sanitizeMetadata(value, activeClaimToken);
    }
    return cleaned;
  }
  return metadata;
}

export class ExecutionWorker {
  public readonly workerId: string;
  public readonly leaseDurationMs: number;
  public readonly maxAttempts: number;
  public readonly observationRepo?: ITelemetryObservationRepository | undefined;
  public readonly approvalRepo?: IApprovalRepository | undefined;
  public readonly processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  public readonly allowImmediateDevWindow: boolean;
  public readonly concurrencyLimit: number;
  public readonly shutdownTimeoutMs: number;
  private readonly logger?: ExecutionWorkerOptions['logger'];
  private startedAt: number | null = null;
  private lastPollAt: string | null = null;
  private isRunningFlag = false;
  private isStoppingFlag = false;
  private isPolling = false;
  private activeJobs = new Map<string, Promise<NormalizedExecutionResult>>();

  constructor(
    private readonly outboxRepo: IExecutionOutboxRepository,
    private readonly adapterRegistry: AdapterRegistry,
    options?: ExecutionWorkerOptions
  ) {
    this.workerId = options?.workerId || `worker_${crypto.randomUUID()}`;
    this.leaseDurationMs = options?.leaseDurationMs ?? 5 * 60 * 1000; // 5 minutes
    this.maxAttempts = options?.maxAttempts ?? 5; // 5 TOTAL attempts
    this.observationRepo = options?.observationRepo;
    this.approvalRepo = options?.approvalRepo;
    this.processLeaseManager = options?.processLeaseManager;
    this.allowImmediateDevWindow = options?.allowImmediateDevWindow ?? false;
    this.concurrencyLimit = options?.concurrencyLimit ?? 1;
    this.shutdownTimeoutMs = options?.shutdownTimeoutMs ?? 10_000;
    this.logger = options?.logger;
  }

  public markStarted(): void {
    this.isRunningFlag = true;
    this.isStoppingFlag = false;
    this.startedAt = Date.now();
    this.lastPollAt = new Date().toISOString();
  }

  public markStopped(): void {
    this.isRunningFlag = false;
    this.isStoppingFlag = true;
  }

  public isRunning(): boolean {
    return this.isRunningFlag;
  }

  public isStopping(): boolean {
    return this.isStoppingFlag;
  }

  public isPollingActive(): boolean {
    return this.isPolling;
  }

  public getActiveJobIds(): string[] {
    return Array.from(this.activeJobs.keys());
  }

  public getActiveJobsCount(): number {
    return this.activeJobs.size;
  }

  public recordPoll(): void {
    this.lastPollAt = new Date().toISOString();
  }

  public getLastPollAt(): string | null {
    return this.lastPollAt;
  }

  public isStalled(maxStallMs = 60_000): boolean {
    if (!this.isRunningFlag) return false;
    // Startup grace (30s)
    if (this.startedAt && Date.now() - this.startedAt < 30_000) {
      return false;
    }
    if (!this.lastPollAt) return true;
    return Date.now() - new Date(this.lastPollAt).getTime() > maxStallMs;
  }

  /**
   * Main polling tick. Checks concurrency capacity and claims/executes next eligible job under an in-process mutex.
   */
  public async tick(): Promise<NormalizedExecutionResult | null> {
    if (this.isStoppingFlag || !this.isRunningFlag || this.isPolling) {
      return null;
    }
    if (this.activeJobs.size >= this.concurrencyLimit) {
      return null;
    }

    this.isPolling = true;
    let job: InstaFlowOutboxEvent | null = null;
    try {
      job = await this.claimEligibleJob();
    } finally {
      this.isPolling = false;
      this.lastPollAt = new Date().toISOString();
    }

    if (!job) {
      return null;
    }

    return this.executeJob(job);
  }

  /**
   * Resolves the bound owner instance ID for this worker, deriving from the active process lease manager if present,
   * or defaulting to the worker ID.
   */
  public resolveBoundOwnerInstanceId(): string {
    return this.processLeaseManager?.instanceId ?? this.workerId;
  }

  /**
   * Atomically searches for an eligible pending/retryable execution job and establishes a worker lease.
   */
  public async claimEligibleJob(): Promise<InstaFlowOutboxEvent | null> {
    if (this.isStoppingFlag) {
      return null;
    }
    if (this.activeJobs.size >= this.concurrencyLimit) {
      return null;
    }

    this.recordPoll();

    const claimed = await this.outboxRepo.claimEligibleEvents({
      batchSize: 1,
      workerId: this.workerId,
      ownerInstanceId: this.resolveBoundOwnerInstanceId(),
      leaseDurationMs: this.leaseDurationMs,
      maxRetries: this.maxAttempts,
    });

    if (claimed.length > 0 && claimed[0]) {
      return claimed[0];
    }

    return null;
  }

  /**
   * Executes a claimed job through the resolved channel adapter, applying bounded retries and status transitions.
   */
  public async executeJob(job: InstaFlowOutboxEvent): Promise<NormalizedExecutionResult> {
    const existing = this.activeJobs.get(job.id);
    if (existing) {
      return existing;
    }

    const runPromise = this.executeJobInternal(job);
    // Attach passive rejection observer to prevent unhandledRejection events in Node.js while in flight
    runPromise.catch(() => {});
    this.activeJobs.set(job.id, runPromise);

    try {
      return await runPromise;
    } finally {
      this.activeJobs.delete(job.id);
    }
  }

  private async executeJobInternal(job: InstaFlowOutboxEvent): Promise<NormalizedExecutionResult> {
    const boundOwner = this.resolveBoundOwnerInstanceId();

    // Stage 0: Strict Pre-Execution Claim Identity & Ownership Verification
    if (
      !job.claimToken ||
      typeof job.claimToken !== 'string' ||
      job.claimToken.trim() === '' ||
      !Number.isSafeInteger(job.claimEpoch) ||
      job.claimEpoch! < 1 ||
      !job.ownerInstanceId ||
      typeof job.ownerInstanceId !== 'string' ||
      job.ownerInstanceId.trim() === '' ||
      job.ownerInstanceId !== boundOwner
    ) {
      throw new OutboxClaimFencedError(
        `Cannot execute job "${job.id}": missing or invalid claim identity (claimToken, valid safe integer claimEpoch >= 1, or ownerInstanceId mismatch). Execution aborted before adapter dispatch.`
      );
    }

    const payload = job.payload as unknown as ExecutableActionPayload;

    // 1. Verify lease ownership
    if (payload.lease?.ownerId !== this.workerId) {
      throw new LeaseExpiredError(
        `Cannot execute job "${job.id}": lease is owned by "${payload.lease?.ownerId}" (expected "${this.workerId}").`
      );
    }

    const attemptNumber = job.retryCount; // 1 to 5 (TOTAL attempts)
    const correlationId = payload.correlationId;
    const channel = payload.channel;
    const startTime = Date.now();

    // Stage 1: Ambiguous Crash Recovery Guard
    if (payload.dispatchState != null) {
      payload.lease = null;
      const ambigErr = `AMBIGUOUS_CRASH_RECOVERY: Prior dispatch attempt detected (attempt=${payload.dispatchState.attempt}, initiatedAt=${payload.dispatchState.initiatedAt}, correlationId=${payload.dispatchState.correlationId}). Retries blocked; quarantined for manual reconciliation.`;
      return await this.failJobPermanently(
        job,
        payload,
        'AMBIGUOUS_CRASH_RECOVERY',
        ambigErr,
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // 2. Resolve adapter (fail cleanly to DEAD_LETTER on unsupported channels without retrying)
    let adapter;
    try {
      adapter = this.adapterRegistry.resolve(channel);
    } catch (err: unknown) {
      if (err instanceof AdapterNotFoundError) {
        return await this.failJobPermanently(
          job,
          payload,
          'UNSUPPORTED_CHANNEL',
          `UNSUPPORTED_CHANNEL: ${err.message}`,
          attemptNumber,
          correlationId,
          startTime
        );
      }
      throw err;
    }

    // 3. Pre-Flight Human Approval Verification Gate (Step 57.10)
    // Fail closed: execution must NEVER proceed if the approval repository is not configured.
    if (!this.approvalRepo) {
      const configErr = 'CONFIGURATION_ERROR: ExecutionWorker cannot execute jobs without a configured approvalRepo (fail-closed approval gate active).';
      return await this.failJobPermanently(job, payload, 'CONFIGURATION_ERROR', configErr, attemptNumber, correlationId, startTime);
    }

    // Fail closed on malformed outbox approvalId
    if (!payload.approvalId || typeof payload.approvalId !== 'string') {
      const payloadErr = 'INVALID_PAYLOAD: Outbox execution event is missing valid "approvalId".';
      return await this.failJobPermanently(job, payload, 'INVALID_PAYLOAD', payloadErr, attemptNumber, correlationId, startTime);
    }

    let approval;
    try {
      approval = await this.approvalRepo.getById(payload.approvalId);
    } catch (err: any) {
      const isTransient =
        err?.code === 'SQLITE_BUSY' ||
        err?.code === 'SQLITE_LOCKED' ||
        err?.code === 'SQLITE_BUSY_SNAPSHOT';

      if (isTransient && attemptNumber < this.maxAttempts) {
        return await this.rescheduleRetryableError(
          job,
          payload,
          'DATABASE_LOCKED',
          `Transient database lock during approval check: ${err?.code || err?.message || String(err)}`,
          attemptNumber,
          correlationId,
          startTime
        );
      }

      return await this.failJobPermanently(
        job,
        payload,
        'DATABASE_ERROR',
        `Failed to query approval repository: ${err?.message || String(err)}`,
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // 3.1. Approval Existence Check
    if (!approval) {
      return await this.failJobPermanently(
        job,
        payload,
        'UNAPPROVED_ACTION',
        `Action execution rejected: approval request "${payload.approvalId}" was not found.`,
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // 3.2. Strict Status Check (Must be 'APPROVED')
    if (approval.status !== 'APPROVED') {
      const category = approval.status === 'EXPIRED' ? 'APPROVAL_EXPIRED' : 'APPROVAL_REVOKED';
      return await this.failJobPermanently(
        job,
        payload,
        category,
        `Action execution rejected: approval status is "${approval.status}" (expected "APPROVED").`,
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // 3.3. Time Expiration Check
    if (approval.expiresAt && new Date(approval.expiresAt).getTime() <= Date.now()) {
      return await this.failJobPermanently(
        job,
        payload,
        'APPROVAL_EXPIRED',
        `Action execution rejected: approval expired at ${approval.expiresAt}.`,
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // 3.4. Agent Self-Approval Ban
    if (!approval.approvedBy || approval.approvedBy.toLowerCase().startsWith('agent:')) {
      return await this.failJobPermanently(
        job,
        payload,
        'AGENT_SELF_APPROVAL',
        'Action execution rejected: approval record lacks authorized human actor or was approved by an autonomous agent.',
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // 3.5. Strict Snapshot & Version Binding (Zero Fallbacks Across All 9 Canonical Inputs)
    if (
      !approval.payload ||
      typeof approval.payload !== 'object' ||
      Array.isArray(approval.payload)
    ) {
      return await this.failJobPermanently(
        job,
        payload,
        'INVALID_PAYLOAD',
        'Action execution rejected: approval record payload is missing or not a valid object.',
        attemptNumber,
        correlationId,
        startTime
      );
    }
    const approvalPayload = approval.payload as Record<string, unknown>;

    // Validate approval contentId and strict consistency with approval.draftId
    if (
      typeof approvalPayload['contentId'] !== 'string' ||
      approvalPayload['contentId'].length === 0 ||
      approvalPayload['contentId'] !== approval.draftId
    ) {
      return await this.failJobPermanently(
        job,
        payload,
        'APPROVAL_TAMPERED',
        'Action execution rejected: approval payload contentId is missing, empty, or inconsistent with approval draftId.',
        attemptNumber,
        correlationId,
        startTime
      );
    }
    const approvedContentId = approvalPayload['contentId'];

    // Validate approval version
    if (
      typeof approvalPayload['version'] !== 'number' ||
      !Number.isInteger(approvalPayload['version']) ||
      approvalPayload['version'] < 1
    ) {
      return await this.failJobPermanently(
        job,
        payload,
        'INVALID_PAYLOAD',
        'Action execution rejected: approval payload version is missing or not a positive integer.',
        attemptNumber,
        correlationId,
        startTime
      );
    }
    const approvedContentVersion = approvalPayload['version'];

    // Validate queued outbox payload content structure across required strings
    if (
      typeof payload.contentId !== 'string' ||
      payload.contentId.length === 0 ||
      typeof payload.contentVersion !== 'number' ||
      !Number.isInteger(payload.contentVersion) ||
      payload.contentVersion < 1 ||
      !payload.content ||
      typeof payload.content !== 'object' ||
      Array.isArray(payload.content) ||
      typeof payload.content.title !== 'string' ||
      payload.content.title.length === 0 ||
      typeof payload.content.hookText !== 'string' ||
      payload.content.hookText.length === 0 ||
      typeof payload.content.primaryBody !== 'string' ||
      payload.content.primaryBody.length === 0 ||
      typeof payload.content.caption !== 'string' ||
      typeof payload.content.callToActionText !== 'string' ||
      payload.content.callToActionText.length === 0
    ) {
      return await this.failJobPermanently(
        job,
        payload,
        'INVALID_PAYLOAD',
        'Action execution rejected: queued outbox payload contains missing or malformed required content snapshot fields.',
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // Validate optional keywordTrigger type
    if (
      payload.content.keywordTrigger !== undefined &&
      payload.content.keywordTrigger !== null &&
      typeof payload.content.keywordTrigger !== 'string'
    ) {
      return await this.failJobPermanently(
        job,
        payload,
        'INVALID_PAYLOAD',
        'Action execution rejected: queued keywordTrigger is present but not a string.',
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // Validate structuredContent representation
    if (
      typeof payload.content.structuredContent !== 'object' ||
      payload.content.structuredContent === null ||
      Array.isArray(payload.content.structuredContent)
    ) {
      return await this.failJobPermanently(
        job,
        payload,
        'INVALID_PAYLOAD',
        'Action execution rejected: queued structuredContent is missing or malformed (must be a non-null, non-array object).',
        attemptNumber,
        correlationId,
        startTime
      );
    }

    if (
      typeof approvalPayload['structuredContent'] !== 'object' ||
      approvalPayload['structuredContent'] === null ||
      Array.isArray(approvalPayload['structuredContent'])
    ) {
      return await this.failJobPermanently(
        job,
        payload,
        'INVALID_PAYLOAD',
        'Action execution rejected: approval structuredContent is missing or malformed (must be a non-null, non-array object).',
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // Strict equivalence between queued contentId/version and approved contentId/version
    if (payload.contentId !== approvedContentId || payload.contentVersion !== approvedContentVersion) {
      return await this.failJobPermanently(
        job,
        payload,
        'APPROVAL_TAMPERED',
        `Content mismatch: queued payload (id="${payload.contentId}", v=${payload.contentVersion}) does not match approval snapshot (id="${approvedContentId}", v=${approvedContentVersion}).`,
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // 3.6. Canonical Content Tamper Verification
    const recomputedOutboxHash = computeCanonicalApprovalHash({
      contentId: payload.contentId,
      version: payload.contentVersion,
      title: payload.content.title,
      hookText: payload.content.hookText,
      primaryBody: payload.content.primaryBody,
      caption: payload.content.caption,
      callToActionText: payload.content.callToActionText,
      keywordTrigger: payload.content.keywordTrigger || undefined,
      structuredContent: payload.content.structuredContent,
    });

    if (recomputedOutboxHash !== approval.payloadHash) {
      return await this.failJobPermanently(
        job,
        payload,
        'APPROVAL_TAMPERED',
        'Cryptographic tamper verification failed: queued content does not match recorded approval payloadHash.',
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // Stage 3: Atomic Pre-Dispatch Inscription & Multi-Table Authorization Cutoff (T3)
    const dispatchState = {
      attempt: attemptNumber,
      initiatedAt: new Date().toISOString(),
      correlationId,
    };

    const inscribeResult = await this.outboxRepo.inscribeDispatchState({
      jobId: job.id,
      claimToken: job.claimToken,
      expectedClaimEpoch: job.claimEpoch!,
      workerId: this.workerId,
      ownerInstanceId: job.ownerInstanceId,
      processInstanceId: this.processLeaseManager?.instanceId ?? 'unconfigured',
      dispatchState,
      expectedApprovalId: payload.approvalId,
      expectedDraftId: payload.contentId,
      expectedVersion: payload.contentVersion,
      expectedPayloadHash: recomputedOutboxHash,
    });

    if (!inscribeResult.success) {
      payload.lease = null;
      const refusalMsg = `PRE_DISPATCH_AUTHORIZATION_FAILED: Inscription refused (${inscribeResult.refusalReason}). Execution aborted before adapter dispatch.`;
      const cat =
        inscribeResult.refusalReason === 'APPROVAL_REVOKED_OR_EXPIRED'
          ? 'APPROVAL_REVOKED'
          : inscribeResult.refusalReason === 'LEASE_MISMATCH_OR_EXPIRED'
          ? 'LEASE_EXPIRED'
          : inscribeResult.refusalReason === 'HASH_MISMATCH'
          ? 'APPROVAL_TAMPERED'
          : 'AUTHORIZATION_REFUSED';
      return await this.failJobPermanently(job, payload, cat, refusalMsg, attemptNumber, correlationId, startTime);
    }

    payload.dispatchState = dispatchState;

    // Stage 3.5: Pre-Adapter In-Memory Fencing Guard
    if (this.isStoppingFlag || (this.processLeaseManager && this.processLeaseManager.isFenced)) {
      payload.lease = null;
      const fencedErr = `PROCESS_FENCED: Process lease lost or worker stopped after inscription (isStopping=${this.isStoppingFlag}, isFenced=${this.processLeaseManager?.isFenced}). Adapter dispatch cancelled.`;
      return await this.failJobPermanently(job, payload, 'PROCESS_FENCED', fencedErr, attemptNumber, correlationId, startTime);
    }

    const abortController = new AbortController();
    if (this.processLeaseManager) {
      this.processLeaseManager.registerAbortController(job.id, abortController);
    }

    const context: ExecutionContext = {
      actionId: payload.actionId,
      idempotencyKey: payload.idempotencyKey,
      correlationId,
      channel,
      actionType: payload.actionType,
      content: payload.content,
      attemptNumber,
      maxAttempts: this.maxAttempts,
      abortSignal: abortController.signal,
    };

    let adapterResult;
    try {
      adapterResult = await adapter.execute(context);
    } catch (err: any) {
      adapterResult = {
        success: false,
        isRetryable: false,
        errorCategory: 'UNKNOWN_ERROR' as const,
        errorMessage: err.message || 'Unhandled adapter execution error.',
      };
    } finally {
      if (this.processLeaseManager) {
        this.processLeaseManager.unregisterAbortController(job.id);
      }
    }

    const durationMs = Date.now() - startTime;
    const rawErrorMessage = adapterResult.errorMessage || '';
    const sanitizedErrorMessage = sanitizeLogOutput(rawErrorMessage);

    // 3. Handle Execution Outcome
    if (adapterResult.success) {
      const externalReferenceId = adapterResult.externalReferenceId;
      if (!externalReferenceId) {
        const errMessage = 'INVALID_PUBLICATION_RECEIPT: Missing externalReferenceId on successful execution.';
        await this.outboxRepo.markDeadLetter(job.id, {
          errorLog: errMessage,
          claimToken: job.claimToken,
          expectedClaimEpoch: job.claimEpoch!,
          workerId: this.workerId,
          ownerInstanceId: job.ownerInstanceId,
        });

        return {
          actionId: payload.actionId,
          idempotencyKey: payload.idempotencyKey,
          status: 'DEAD_LETTER',
          success: false,
          isRetryable: false,
          errorCategory: 'INVALID_PUBLICATION_RECEIPT',
          errorMessage: errMessage,
          executedAt: new Date().toISOString(),
          correlationId,
          durationMs,
          attemptNumber,
          safeMetadata: adapterResult.safeMetadata || {},
        };
      }

      const executedAt = adapterResult.executedAt || new Date().toISOString();

      // Check if approval was revoked post-inscription
      if (this.approvalRepo) {
        try {
          const appr = await this.approvalRepo.getById(payload.approvalId);
          if (appr && appr.status !== 'APPROVED') {
            payload.safeMetadata = {
              ...(payload.safeMetadata || {}),
              revokedPostInscription: true,
            };
          }
        } catch {}
      }

      payload.safeMetadata = {
        ...(payload.safeMetadata || {}),
        externalReferenceId,
        executedAt,
      };

      let schedules: CreateTelemetryObservationScheduleInput[] = [];
      if (this.observationRepo) {
        const execTimeMs = new Date(executedAt).getTime();
        schedules = [
          {
            cycleId: payload.cycleId ?? null,
            actionId: payload.actionId,
            outboxEventId: job.id,
            channel: payload.channel,
            checkpointWindow: '24H',
            windowStart: executedAt,
            windowEnd: new Date(execTimeMs + 24 * 3600 * 1000).toISOString(),
            dueAt: new Date(execTimeMs + 24 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
          },
          {
            cycleId: payload.cycleId ?? null,
            actionId: payload.actionId,
            outboxEventId: job.id,
            channel: payload.channel,
            checkpointWindow: '48H',
            windowStart: executedAt,
            windowEnd: new Date(execTimeMs + 48 * 3600 * 1000).toISOString(),
            dueAt: new Date(execTimeMs + 48 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
          },
          {
            cycleId: payload.cycleId ?? null,
            actionId: payload.actionId,
            outboxEventId: job.id,
            channel: payload.channel,
            checkpointWindow: '7D',
            windowStart: executedAt,
            windowEnd: new Date(execTimeMs + 7 * 24 * 3600 * 1000).toISOString(),
            dueAt: new Date(execTimeMs + 7 * 24 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
          },
        ];

        if (this.allowImmediateDevWindow && process.env['NODE_ENV'] !== 'production') {
          schedules.unshift({
            cycleId: payload.cycleId ?? null,
            actionId: payload.actionId,
            outboxEventId: job.id,
            channel: payload.channel,
            checkpointWindow: 'IMMEDIATE_DEV',
            windowStart: executedAt,
            windowEnd: executedAt,
            dueAt: executedAt,
          });
        }
      }

      try {
        await this.outboxRepo.markSent(job.id, {
          claimToken: job.claimToken,
          expectedClaimEpoch: job.claimEpoch!,
          workerId: this.workerId,
          ownerInstanceId: job.ownerInstanceId,
          externalReferenceId,
          safeMetadata: sanitizeMetadata(adapterResult.safeMetadata, job.claimToken) || {},
        });

        if (this.observationRepo && schedules.length > 0) {
          await this.observationRepo.scheduleCheckpoints(schedules);
        }
      } catch (err: unknown) {
        if (err instanceof OutboxLateSuccessSupersededError) {
          this.logger?.warn?.(
            {
              jobId: job.id,
              orphanedReceiptId: err.orphanedReceiptId,
              externalReferenceId: err.externalReferenceId,
              claimEpoch: err.claimEpoch,
            },
            `Outbox event "${job.id}" claim was superseded before completion. Late success receipt preserved in orphaned receipts.`
          );

          return {
            actionId: payload.actionId,
            idempotencyKey: payload.idempotencyKey,
            status: 'SUPERSEDED_ORPHAN',
            success: false,
            isRetryable: false,
            errorCategory: 'LATE_SUCCESS_SUPERSEDED',
            errorMessage: sanitizeLogOutput(err.message, job.claimToken),
            externalReferenceId: err.externalReferenceId,
            executedAt,
            correlationId,
            durationMs: Date.now() - startTime,
            attemptNumber,
            safeMetadata: {
              ...sanitizeMetadata(adapterResult.safeMetadata, job.claimToken),
              orphanedReceiptId: err.orphanedReceiptId,
              claimEpoch: err.claimEpoch,
            },
          };
        }

        // Operational Alert: External dispatch succeeded, but local database persistence failed.
        // Complete Log-Injection Protection: Normalize CR/LF characters in both error message and
        // externalReferenceId to prevent CWE-117 log forging. Never log the raw err object or stack.
        if (externalReferenceId) {
          const rawErrorMsg = (err as Error)?.message || String(err);
          const sanitizedErrorMsg = sanitizeLogOutput(rawErrorMsg, job.claimToken).replace(/[\r\n]+/g, ' ');
          const sanitizedExternalRef = sanitizeLogOutput(String(externalReferenceId), job.claimToken).replace(/[\r\n]+/g, ' ');
          this.logger?.error?.(
            {
              jobId: job.id,
              externalReferenceId: sanitizedExternalRef,
              actionId: payload.actionId,
              correlationId,
              error: sanitizedErrorMsg,
            },
            `CRITICAL_DELIVERY_RECEIPT_PERSISTENCE_FAILED: External dispatch succeeded with reference "${sanitizedExternalRef}", but database persistence failed. Event will quarantine upon lease expiry for manual inspection.`
          );
        }

        throw err;
      }

      return {
        actionId: payload.actionId,
        idempotencyKey: payload.idempotencyKey,
        status: 'COMPLETED',
        success: true,
        isRetryable: false,
        externalReferenceId,
        executedAt,
        correlationId,
        durationMs,
        attemptNumber,
        safeMetadata: sanitizeMetadata(payload.safeMetadata, job.claimToken) || {},
      };
    }

    // Post-Dispatch Failure Handling:
    // If the adapter explicitly returned a retryable result and retry count has not exceeded maxAttempts:
    const isRetryable = Boolean(adapterResult.isRetryable && attemptNumber < this.maxAttempts);
    if (isRetryable) {
      return await this.rescheduleRetryableError(
        job,
        payload,
        adapterResult.errorCategory || 'UNKNOWN_ERROR',
        sanitizedErrorMessage,
        attemptNumber,
        correlationId,
        startTime
      );
    }

    // Permanent or Exhausted Failure:
    return await this.failJobPermanently(
      job,
      payload,
      adapterResult.errorCategory || 'UNKNOWN_ERROR',
      sanitizedErrorMessage,
      attemptNumber,
      correlationId,
      startTime
    );
  }

  private async persistTerminalFailure(
    jobId: string,
    _payload: ExecutableActionPayload,
    errorLog: string,
    job?: InstaFlowOutboxEvent
  ): Promise<void> {
    if (job?.claimToken && job?.claimEpoch !== undefined) {
      await this.outboxRepo.markDeadLetter(jobId, {
        errorLog,
        claimToken: job.claimToken,
        expectedClaimEpoch: job.claimEpoch,
        workerId: this.workerId,
        ownerInstanceId: job.ownerInstanceId,
      });
    } else {
      await this.outboxRepo.markDeadLetter(jobId, errorLog);
    }
  }

  private async persistRetrySchedule(
    jobId: string,
    _payload: ExecutableActionPayload,
    nextAttemptAt: string,
    job?: InstaFlowOutboxEvent
  ): Promise<void> {
    if (job?.claimToken && job?.claimEpoch !== undefined) {
      await this.outboxRepo.rescheduleRetry(jobId, {
        nextAttemptAt,
        claimToken: job.claimToken,
        expectedClaimEpoch: job.claimEpoch,
        workerId: this.workerId,
        ownerInstanceId: job.ownerInstanceId,
      });
    } else {
      await this.outboxRepo.rescheduleRetry(jobId, nextAttemptAt);
    }
  }

  private async failJobPermanently(
    job: InstaFlowOutboxEvent,
    payload: ExecutableActionPayload,
    errorCategory: string,
    rawErrorMessage: string,
    attemptNumber: number,
    correlationId: string,
    startTime: number
  ): Promise<NormalizedExecutionResult> {
    const sanitizedErrorMessage = sanitizeLogOutput(rawErrorMessage, job.claimToken);
    const durationMs = Date.now() - startTime;

    await this.persistTerminalFailure(job.id, payload, sanitizedErrorMessage, job);

    return {
      actionId: payload.actionId,
      idempotencyKey: payload.idempotencyKey,
      status: 'DEAD_LETTER',
      success: false,
      isRetryable: false,
      errorCategory,
      errorMessage: sanitizedErrorMessage,
      executedAt: new Date().toISOString(),
      correlationId,
      durationMs,
      attemptNumber,
      safeMetadata: {},
    };
  }

  private async rescheduleRetryableError(
    job: InstaFlowOutboxEvent,
    payload: ExecutableActionPayload,
    errorCategory: string,
    rawErrorMessage: string,
    attemptNumber: number,
    correlationId: string,
    startTime: number
  ): Promise<NormalizedExecutionResult> {
    const sanitizedErrorMessage = sanitizeLogOutput(rawErrorMessage, job.claimToken);
    const durationMs = Date.now() - startTime;
    const delaySeconds = Math.min(3600, 5 * Math.pow(2, attemptNumber - 1));
    const nextAttemptAt = new Date(Date.now() + delaySeconds * 1000).toISOString();

    await this.persistRetrySchedule(job.id, payload, nextAttemptAt, job);

    return {
      actionId: payload.actionId,
      idempotencyKey: payload.idempotencyKey,
      status: 'RETRY_SCHEDULED',
      success: false,
      isRetryable: true,
      errorCategory,
      errorMessage: sanitizedErrorMessage,
      executedAt: new Date().toISOString(),
      correlationId,
      durationMs,
      attemptNumber,
      safeMetadata: {},
    };
  }

  /**
   * Gracefully drains in-flight job executions up to a bounded timeout.
   * Halts new claims immediately. If timeout expires, leaves in-flight promises running and does NOT forge status.
   */
  public async drain(timeoutMs?: number): Promise<WorkerDrainResult> {
    this.isRunningFlag = false;
    this.isStoppingFlag = true;

    const effectiveTimeout = timeoutMs ?? this.shutdownTimeoutMs;
    const initialCount = this.activeJobs.size;

    if (initialCount === 0) {
      return {
        drained: true,
        completedCount: 0,
        timedOutCount: 0,
        activeJobIds: [],
      };
    }

    const allSettledPromise = Promise.allSettled(Array.from(this.activeJobs.values()));
    let timerHandle: NodeJS.Timeout | null = null;

    const timeoutPromise = new Promise<'TIMEOUT'>((resolve) => {
      timerHandle = setTimeout(() => resolve('TIMEOUT'), Math.max(50, effectiveTimeout));
    });

    try {
      const outcome = await Promise.race([
        allSettledPromise.then(() => 'DRAINED' as const),
        timeoutPromise,
      ]);

      if (outcome === 'DRAINED') {
        const settledResults = await allSettledPromise;
        for (const res of settledResults) {
          if (res.status === 'rejected') {
            this.logger?.error?.({ err: res.reason }, 'In-flight execution settled with error during drain');
          }
        }

        return {
          drained: true,
          completedCount: initialCount,
          timedOutCount: 0,
          activeJobIds: [],
        };
      }

      // TIMEOUT occurred:
      // In-flight promises continue running; do NOT forge completion status or close DB.
      const remainingJobIds = Array.from(this.activeJobs.keys());
      this.logger?.warn?.(
        {
          timeoutMs: effectiveTimeout,
          pendingJobCount: remainingJobIds.length,
          activeJobIds: remainingJobIds,
        },
        'ExecutionWorker drain timed out with active jobs still in flight'
      );

      return {
        drained: false,
        completedCount: initialCount - remainingJobIds.length,
        timedOutCount: remainingJobIds.length,
        activeJobIds: remainingJobIds,
      };
    } finally {
      if (timerHandle) {
        clearTimeout(timerHandle);
      }
    }
  }

  /**
   * Gracefully stops the worker, clearing isRunningFlag and draining active executions.
   */
  public async stop(timeoutMs?: number): Promise<WorkerDrainResult> {
    this.markStopped();
    return this.drain(timeoutMs);
  }


  /**
   * Idempotently reconciles missing telemetry observation schedules for an already-SENT outbox event.
   * Discovers valid publication metadata without re-publishing to external adapters.
   */
  public async reconcileMissingSchedules(
    outboxEventId: string
  ): Promise<TelemetryObservationSchedule[]> {
    if (!this.observationRepo) {
      return [];
    }

    const event = await this.outboxRepo.getById(outboxEventId);
    if (!event) {
      throw new Error(`Cannot reconcile schedules: outbox event "${outboxEventId}" not found.`);
    }

    if (event.status !== 'SENT') {
      return [];
    }

    const payload = event.payload as unknown as ExecutableActionPayload;
    const safeMetadata = payload?.safeMetadata;
    const externalReferenceId = safeMetadata?.externalReferenceId || (payload as any)?.externalReferenceId;
    const executedAt = safeMetadata?.executedAt || (payload as any)?.executedAt;

    if (!externalReferenceId || !executedAt) {
      throw new Error(
        `Cannot reconcile schedules for SENT event "${outboxEventId}": missing verified publication receipt (executedAt or externalReferenceId).`
      );
    }

    const actionId = payload.actionId;
    const existing = await this.observationRepo.listSchedulesForAction(actionId);
    if (existing.length > 0) {
      return existing;
    }

    const execTimeMs = new Date(executedAt).getTime();
    const schedules: CreateTelemetryObservationScheduleInput[] = [
      {
        cycleId: payload.cycleId ?? null,
        actionId,
        outboxEventId: event.id,
        channel: payload.channel,
        checkpointWindow: '24H',
        windowStart: executedAt,
        windowEnd: new Date(execTimeMs + 24 * 3600 * 1000).toISOString(),
        dueAt: new Date(execTimeMs + 24 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
      },
      {
        cycleId: payload.cycleId ?? null,
        actionId,
        outboxEventId: event.id,
        channel: payload.channel,
        checkpointWindow: '48H',
        windowStart: executedAt,
        windowEnd: new Date(execTimeMs + 48 * 3600 * 1000).toISOString(),
        dueAt: new Date(execTimeMs + 48 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
      },
      {
        cycleId: payload.cycleId ?? null,
        actionId,
        outboxEventId: event.id,
        channel: payload.channel,
        checkpointWindow: '7D',
        windowStart: executedAt,
        windowEnd: new Date(execTimeMs + 7 * 24 * 3600 * 1000).toISOString(),
        dueAt: new Date(execTimeMs + 7 * 24 * 3600 * 1000 + 5 * 60 * 1000).toISOString(),
      },
    ];

    if (this.allowImmediateDevWindow && process.env['NODE_ENV'] !== 'production') {
      schedules.unshift({
        cycleId: payload.cycleId ?? null,
        actionId,
        outboxEventId: event.id,
        channel: payload.channel,
        checkpointWindow: 'IMMEDIATE_DEV',
        windowStart: executedAt,
        windowEnd: executedAt,
        dueAt: executedAt,
      });
    }

    await this.observationRepo.scheduleCheckpoints(schedules);
    return this.observationRepo.listSchedulesForAction(actionId);
  }
}
