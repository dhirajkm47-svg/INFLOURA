import crypto from 'node:crypto';
import type { InstaFlowOutboxEvent } from '@infloura/schemas';
import { computeCanonicalApprovalHash } from '../approval/hasher.js';
import type { IApprovalRepository } from '../approval/repository.interface.js';
import type { IExecutionOutboxRepository } from './repository.interface.js';
import { computeDeterministicIdempotencyKey } from './hasher.js';
import type {
  EnqueueActionInput,
  EnqueueActionResult,
  ExecutableActionPayload,
} from './types.js';
import {
  AgentSelfApprovalExecutionError,
  ApprovalTamperError,
  UnapprovedActionError,
} from './errors.js';
import type { RenderedMediaAsset } from '@infloura/schemas';
import { verifyPhysicalMediaAsset } from '../media-generation/verification.js';

export function isOutboxIdempotencyConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const isConstraintCode = e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.code === 'SQLITE_CONSTRAINT';
  const msg = typeof e.message === 'string' ? e.message : '';
  const mentionsKey =
    msg.includes('instaflow_outbox_events.idempotency_key') ||
    msg.includes('outbox_idempotency_key_uniq_idx');

  return isConstraintCode && mentionsKey;
}

export class ExecutionGateway {
  constructor(
    private readonly approvalRepo: IApprovalRepository,
    private readonly outboxRepo: IExecutionOutboxRepository,
    private readonly mediaVerifier: (asset: RenderedMediaAsset) => Promise<{ isValid: boolean; error?: string }> = verifyPhysicalMediaAsset
  ) {}

  /**
   * Authoritatively validates human approval and enqueues an executable action into the durable outbox.
   * Enforces atomic idempotency by returning the existing action if already enqueued.
   */
  public async enqueueAction(input: EnqueueActionInput): Promise<EnqueueActionResult> {
    // 1. Authoritatively load approval record from database
    const approval = await this.approvalRepo.getById(input.approvalId);
    if (!approval) {
      throw new UnapprovedActionError(
        `Approval request with ID "${input.approvalId}" was not found.`
      );
    }

    // 2. Strict status check: must be APPROVED
    if (approval.status !== 'APPROVED') {
      throw new UnapprovedActionError(
        `Cannot execute action: approval status is "${approval.status}" (expected "APPROVED").`
      );
    }

    // 3. Strict actor check: must be an authenticated human operator, never an automated agent
    if (!approval.approvedBy || approval.approvedBy.toLowerCase().startsWith('agent:')) {
      throw new AgentSelfApprovalExecutionError();
    }

    // 4. Content version & ID binding
    const approvalPayload = approval.payload as Record<string, unknown>;
    const approvedContentId = (approvalPayload['contentId'] as string) || approval.draftId;
    const approvedContentVersion =
      typeof approvalPayload['version'] === 'number' ? approvalPayload['version'] : 1;

    if (input.contentId !== approvedContentId || input.contentVersion !== approvedContentVersion) {
      throw new ApprovalTamperError(
        `Requested execution content (id="${input.contentId}", v=${input.contentVersion}) does not match approved record (id="${approvedContentId}", v=${approvedContentVersion}).`
      );
    }

    // 5. Recompute canonical approval hash from authoritative snapshot
    const recomputedHash = computeCanonicalApprovalHash({
      contentId: approvedContentId,
      version: approvedContentVersion,
      title: (approvalPayload['title'] as string) || '',
      hookText: (approvalPayload['hookText'] as string) || '',
      primaryBody: (approvalPayload['primaryBody'] as string) || '',
      caption: (approvalPayload['caption'] as string) || '',
      callToActionText: (approvalPayload['callToActionText'] as string) || '',
      keywordTrigger: (approvalPayload['keywordTrigger'] as string | undefined) || undefined,
      structuredContent: approvalPayload['structuredContent'],
    });

    if (recomputedHash !== approval.payloadHash) {
      throw new ApprovalTamperError(
        'Authoritative content payload failed cryptographic tamper verification against recorded approval payloadHash.'
      );
    }

    // 5.5. Physical media integrity verification gate before outbox enqueue (Step 54.5)
    // Fail closed if the approved draft contains a media asset that is missing or altered on disk.
    const mediaAsset = (approvalPayload['mediaAsset'] || (approvalPayload['structuredContent'] as any)?.mediaAsset) as
      | RenderedMediaAsset
      | undefined;
    if (mediaAsset) {
      try {
        const verifResult = await this.mediaVerifier(mediaAsset);
        if (!verifResult.isValid) {
          throw new ApprovalTamperError(
            `Execution rejected: attached media asset fails physical integrity verification (${verifResult.error || 'tampered, corrupted, or missing on disk'}).`
          );
        }
      } catch (err: any) {
        if (err instanceof ApprovalTamperError) {
          throw err;
        }
        throw new ApprovalTamperError(
          `Execution rejected: media physical verification failed closed (${err.message || String(err)}).`
        );
      }
    }

    // 6. Generate deterministic idempotency key
    const idempotencyKey = computeDeterministicIdempotencyKey({
      approvalId: input.approvalId,
      contentVersion: input.contentVersion,
      actionType: input.actionType,
      channel: input.channel,
    });

    const correlationId = input.correlationId || `corr_${crypto.randomUUID()}`;

    // 7. Atomic Idempotency Check & Enqueue
    // Fast-path: O(1) indexed lookup for already-enqueued action scoped to EXECUTE_MARKETING_ACTION
    const existingMatch = await this.outboxRepo.getByIdempotencyKey(idempotencyKey, 'EXECUTE_MARKETING_ACTION');
    if (existingMatch) {
      return {
        actionId: existingMatch.id,
        idempotencyKey,
        enqueued: false,
        isDuplicate: true,
        status: existingMatch.status,
        event: existingMatch,
      };
    }

    // 8. Construct safe, immutable action payload
    const actionId = `act_${crypto.randomUUID()}`;
    const actionPayload: ExecutableActionPayload = {
      cycleId: input.cycleId,
      actionId,
      approvalId: input.approvalId,
      contentId: input.contentId,
      contentVersion: input.contentVersion,
      actionType: input.actionType,
      channel: input.channel,
      idempotencyKey,
      correlationId,
      content: {
        title: (approvalPayload['title'] as string) || '',
        hookText: (approvalPayload['hookText'] as string) || '',
        primaryBody: (approvalPayload['primaryBody'] as string) || '',
        caption: (approvalPayload['caption'] as string) || '',
        callToActionText: (approvalPayload['callToActionText'] as string) || '',
        keywordTrigger: (approvalPayload['keywordTrigger'] as string | undefined) || undefined,
        hashtags: Array.isArray(approvalPayload['hashtags']) ? approvalPayload['hashtags'] : [],
        structuredContent: approvalPayload['structuredContent'],
      },
      lease: null,
    };

    try {
      const newEvent = await this.outboxRepo.enqueue(
        {
          id: actionId,
          eventType: 'EXECUTE_MARKETING_ACTION',
          idempotencyKey,
          payload: actionPayload as unknown as Record<string, unknown>,
          status: 'PENDING',
          retryCount: 0,
          maxRetries: 5,
        },
        input.workerFencing,
        input.testHooks
      );

      return {
        actionId,
        idempotencyKey,
        enqueued: true,
        isDuplicate: false,
        status: 'PENDING',
        event: newEvent,
      };
    } catch (err: unknown) {
      // Precise conflict resolution: ONLY absorb if specific to idempotency_key UNIQUE constraint
      if (isOutboxIdempotencyConflict(err)) {
        const winningMatch = await this.outboxRepo.getByIdempotencyKey(idempotencyKey, 'EXECUTE_MARKETING_ACTION');
        if (winningMatch) {
          return {
            actionId: winningMatch.id,
            idempotencyKey,
            enqueued: false,
            isDuplicate: true,
            status: winningMatch.status,
            event: winningMatch,
          };
        }
      }
      // If error was not an idempotency conflict, or if no winning record was found: propagate
      throw err;
    }
  }

  /**
   * Authoritatively replays a DEAD_LETTER action after verifying human operator authorization,
   * approval validity, non-expiration, human reviewer identity, and cryptographic tamper resistance.
   */
  public async replayDeadLetterAction(input: {
    outboxEventId: string;
    operatorIdentity: { subject: string; actorType: 'HUMAN_OPERATOR' | 'AGENT' | 'SYSTEM'; scopes: string[] };
    resetRetryCount?: boolean;
  }): Promise<InstaFlowOutboxEvent> {
    // 1. Authorize scope and actor
    const hasScope =
      input.operatorIdentity.scopes.includes('*') ||
      input.operatorIdentity.scopes.includes('outbox:write') ||
      input.operatorIdentity.scopes.includes('approvals:write');
    if (!hasScope) {
      throw new UnapprovedActionError('Missing required scope "outbox:write" to replay dead-letter actions.');
    }
    if (
      input.operatorIdentity.actorType === 'AGENT' ||
      input.operatorIdentity.subject.toLowerCase().startsWith('agent:')
    ) {
      throw new AgentSelfApprovalExecutionError('Agent cannot self-replay dead-letter actions without human operator authority.');
    }

    // 2. Fetch outbox event
    const event = await this.outboxRepo.getById(input.outboxEventId);
    if (!event) {
      throw new UnapprovedActionError(`Outbox event with ID "${input.outboxEventId}" was not found.`);
    }
    if (event.status !== 'DEAD_LETTER') {
      throw new UnapprovedActionError(`Cannot replay event "${event.id}": status is "${event.status}" (expected "DEAD_LETTER").`);
    }

    const payload = event.payload as unknown as ExecutableActionPayload;

    // 3. Revalidate approval authoritatively
    const approval = await this.approvalRepo.getById(payload.approvalId);
    if (!approval) {
      throw new UnapprovedActionError(`Associated approval request "${payload.approvalId}" was not found.`);
    }
    if (approval.status !== 'APPROVED') {
      throw new UnapprovedActionError(`Cannot replay action: approval status is "${approval.status}" (expected "APPROVED").`);
    }
    if (!approval.approvedBy || approval.approvedBy.toLowerCase().startsWith('agent:')) {
      throw new AgentSelfApprovalExecutionError();
    }
    if (approval.expiresAt && new Date(approval.expiresAt).getTime() < Date.now()) {
      throw new UnapprovedActionError(`Cannot replay action: approval request "${approval.id}" has expired.`);
    }

    // 4. Revalidate cryptographic hash and content binding
    const approvalPayload = approval.payload as Record<string, unknown>;
    const approvedContentId = (approvalPayload['contentId'] as string) || approval.draftId;
    const approvedContentVersion =
      typeof approvalPayload['version'] === 'number' ? approvalPayload['version'] : 1;

    if (payload.contentId !== approvedContentId || payload.contentVersion !== approvedContentVersion) {
      throw new ApprovalTamperError(
        `Dead-letter action content (id="${payload.contentId}", v=${payload.contentVersion}) does not match approved record.`
      );
    }

    const recomputedHash = computeCanonicalApprovalHash({
      contentId: approvedContentId,
      version: approvedContentVersion,
      title: (approvalPayload['title'] as string) || '',
      hookText: (approvalPayload['hookText'] as string) || '',
      primaryBody: (approvalPayload['primaryBody'] as string) || '',
      caption: (approvalPayload['caption'] as string) || '',
      callToActionText: (approvalPayload['callToActionText'] as string) || '',
      keywordTrigger: (approvalPayload['keywordTrigger'] as string | undefined) || undefined,
      structuredContent: approvalPayload['structuredContent'],
    });

    if (recomputedHash !== approval.payloadHash) {
      throw new ApprovalTamperError('Dead-letter action payload failed cryptographic tamper verification against approval hash.');
    }

    const replayMediaAsset = (approvalPayload['mediaAsset'] || (approvalPayload['structuredContent'] as any)?.mediaAsset) as
      | RenderedMediaAsset
      | undefined;
    if (replayMediaAsset) {
      try {
        const verifResult = await this.mediaVerifier(replayMediaAsset);
        if (!verifResult.isValid) {
          throw new ApprovalTamperError(
            `Dead-letter replay rejected: attached media asset fails physical integrity verification (${verifResult.error || 'tampered, corrupted, or missing on disk'}).`
          );
        }
      } catch (err: any) {
        if (err instanceof ApprovalTamperError) {
          throw err;
        }
        throw new ApprovalTamperError(
          `Dead-letter replay rejected: media physical verification failed closed (${err.message || String(err)}).`
        );
      }
    }

    // 5. Reset lease and transition status back to PENDING for execution worker
    payload.lease = null;
    const now = new Date().toISOString();

    const updatedPayload = {
      ...payload,
      replayHistory: [
        ...((payload as any).replayHistory || []),
        {
          replayedBy: input.operatorIdentity.subject,
          replayedAt: now,
          previousErrorLog: event.errorLog,
          previousRetryCount: event.retryCount,
        },
      ],
    };

    let updatedEvent: InstaFlowOutboxEvent | null = null;
    if ('updateEvent' in this.outboxRepo && typeof (this.outboxRepo as any).updateEvent === 'function') {
      updatedEvent = await (this.outboxRepo as any).updateEvent(event.id, {
        status: 'PENDING',
        retryCount: input.resetRetryCount !== false ? 0 : event.retryCount,
        nextAttemptAt: null,
        errorLog: null,
        payload: updatedPayload,
      });
    } else {
      await this.outboxRepo.rescheduleRetry(event.id, now);
      updatedEvent = await this.outboxRepo.getById(event.id);
    }

    return updatedEvent || event;
  }
}
