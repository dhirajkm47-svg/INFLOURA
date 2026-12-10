import type {
  ApprovalAuditEntry,
  ApprovalRequest,
} from '@infloura/schemas';
import type { IApprovalRepository } from './repository.interface.js';
import type {
  ApprovalCallerIdentity,
  ApprovalDecisionInput,
  ApprovalQueueItem,
  CreateApprovalFromContentInput,
  IApprovalService,
} from './types.js';
import { computeCanonicalApprovalHash } from './hasher.js';
import {
  AgentSelfApprovalError,
  ApprovalConflictError,
  ApprovalExpiredError,
  ApprovalHashMismatchError,
  ApprovalNotFoundError,
  ContentNotReadyForApprovalError,
  InvalidApprovalStateError,
  MediaAssetNotFoundError,
  MediaIntegrityCompromisedError,
  UnauthorizedApprovalError,
} from './errors.js';
import type { RenderedMediaAsset } from '@infloura/schemas';
import { assertWorkerFencingValid } from '@infloura/database';
import { verifyPhysicalMediaAsset } from '../media-generation/verification.js';

export class ApprovalService implements IApprovalService {
  constructor(
    private readonly approvalRepo: IApprovalRepository,
    private readonly mediaVerifier: (asset: RenderedMediaAsset) => Promise<{ isValid: boolean; error?: string }> = verifyPhysicalMediaAsset
  ) {}

  /**
   * Creates a new approval request for content that has completed Step 13 generation and validation.
   */
  public async createApprovalRequest(
    input: CreateApprovalFromContentInput
  ): Promise<ApprovalRequest> {
    const { content, actionType = 'PUBLISH_SOCIAL_POST', expiresAt } = input;

    // 1. Verify content status is in NEEDS_REVIEW
    if (content.status !== 'NEEDS_REVIEW') {
      throw new ContentNotReadyForApprovalError(
        `Cannot create approval request for content in "${content.status}" state. Only "NEEDS_REVIEW" content can enter the approval queue.`
      );
    }

    // 2. Verify Step 13 quality report safety gates
    if (
      !content.qualityReport.claimSafetyPassed ||
      !content.qualityReport.productFactsVerified
    ) {
      throw new ContentNotReadyForApprovalError(
        `Cannot create approval request for content failing safety checks (claimSafetyPassed=${content.qualityReport.claimSafetyPassed}, productFactsVerified=${content.qualityReport.productFactsVerified}).`
      );
    }

    // 3. Compute deterministic canonical hash
    const payloadHash = computeCanonicalApprovalHash({
      contentId: content.id,
      version: content.version,
      title: content.title,
      hookText: content.hookText,
      primaryBody: content.primaryBody,
      caption: content.caption,
      callToActionText: content.callToActionText,
      keywordTrigger: content.keywordTrigger,
      structuredContent: content.structuredContent,
    });

    const payload: Record<string, unknown> = {
      contentId: content.id,
      strategyId: content.strategyId,
      opportunityId: content.opportunityId,
      trendId: content.trendId,
      contentType: content.contentType,
      channel: content.channel,
      format: content.format,
      version: content.version,
      title: content.title,
      hookText: content.hookText,
      primaryBody: content.primaryBody,
      caption: content.caption,
      callToActionText: content.callToActionText,
      keywordTrigger: content.keywordTrigger,
      hashtags: content.hashtags,
      visualSuggestions: content.visualSuggestions,
      structuredContent: content.structuredContent,
      qualityReport: content.qualityReport,
      warnings: content.warnings,
      generationMetadata: content.generationMetadata,
    };

    return this.approvalRepo.executeTransaction(async (repo) => {
      const created = await repo.create({
        draftId: content.id,
        actionType,
        payload,
        payloadHash,
        status: 'PENDING',
        reviewerFeedback: null,
        approvedBy: null,
        approvedAt: null,
        expiresAt: expiresAt || null,
      });

      await repo.appendAuditEntry({
        approvalId: created.id,
        previousStatus: 'NONE',
        newStatus: 'PENDING',
        actor: 'SYSTEM',
        metadata: {
          action: 'CREATED',
          contentId: content.id,
          contentVersion: content.version,
          payloadHash,
        },
      });

      return created;
    });
  }

  /**
   * Retrieves an approval request by its unique ID.
   */
  public async getApprovalRequest(approvalId: string): Promise<ApprovalRequest | null> {
    return this.approvalRepo.getById(approvalId);
  }

  /**
   * Lists active pending items in the approval queue.
   */
  public async listPendingQueue(options?: {
    limit?: number | undefined;
    offset?: number | undefined;
  }): Promise<ApprovalQueueItem[]> {
    const requests = await this.approvalRepo.list({
      status: 'PENDING',
      limit: options?.limit,
      offset: options?.offset,
    });

    return requests.map((req) => {
      const payload = req.payload as Record<string, unknown>;
      const qualityReport = (payload['qualityReport'] as Record<string, unknown>) || {};

      return {
        approvalId: req.id,
        draftId: req.draftId,
        contentId: (payload['contentId'] as string) || req.draftId,
        contentType: (payload['contentType'] as string) || 'UNKNOWN',
        channel: (payload['channel'] as string) || 'UNKNOWN',
        format: (payload['format'] as string) || 'UNKNOWN',
        version: typeof payload['version'] === 'number' ? payload['version'] : 1,
        title: (payload['title'] as string) || '',
        hookText: (payload['hookText'] as string) || '',
        primaryBody: (payload['primaryBody'] as string) || '',
        caption: (payload['caption'] as string) || '',
        callToActionText: (payload['callToActionText'] as string) || '',
        keywordTrigger: (payload['keywordTrigger'] as string | undefined) || undefined,
        structuredContent: payload['structuredContent'] || {},
        qualityScore: typeof qualityReport['overallScore'] === 'number' ? qualityReport['overallScore'] : 100,
        claimSafetyPassed: qualityReport['claimSafetyPassed'] !== false,
        productFactsVerified: qualityReport['productFactsVerified'] !== false,
        payloadHash: req.payloadHash,
        status: req.status,
        expiresAt: req.expiresAt,
        createdAt: req.createdAt,
      };
    });
  }

  /**
   * Submits a human decision (APPROVE, REJECT, or REVISION_REQUESTED).
   */
  public async submitDecision(
    input: ApprovalDecisionInput,
    identity: ApprovalCallerIdentity
  ): Promise<ApprovalRequest> {
    // 1. Authorize scope
    const hasWritePermission =
      identity.scopes.includes('*') || identity.scopes.includes('approvals:write');
    if (!hasWritePermission) {
      throw new UnauthorizedApprovalError(
        'Missing required scope "approvals:write" to submit approval decisions.'
      );
    }

    // 2. Block Agent Self-Approval
    if (
      identity.actorType === 'AGENT' ||
      identity.subject.toLowerCase().startsWith('agent:')
    ) {
      throw new AgentSelfApprovalError();
    }

    // 3. Retrieve request
    const request = await this.approvalRepo.getById(input.approvalId);
    if (!request) {
      throw new ApprovalNotFoundError(input.approvalId);
    }

    // 4. Validate current status
    if (request.status !== 'PENDING') {
      throw new InvalidApprovalStateError(
        `Approval request "${request.id}" cannot be decided because it is currently in "${request.status}" state (expected "PENDING").`
      );
    }

    // 5. Expiration check
    if (request.expiresAt && new Date(request.expiresAt).getTime() < Date.now()) {
      await this.approvalRepo.executeTransaction(async (repo) => {
        await repo.updateStatus(request.id, 'EXPIRED');
        await repo.appendAuditEntry({
          approvalId: request.id,
          previousStatus: 'PENDING',
          newStatus: 'EXPIRED',
          actor: 'SYSTEM',
          metadata: {
            reason: 'Approval request expired before decision was made',
            attemptedDecision: input.decision,
            attemptedReviewerId: input.reviewerId,
          },
        });
      });
      throw new ApprovalExpiredError(request.id);
    }

    // 6. Validate expected hash & tamper integrity
    if (input.expectedPayloadHash !== request.payloadHash) {
      throw new ApprovalHashMismatchError(
        `Provided expectedPayloadHash "${input.expectedPayloadHash}" does not match recorded request hash "${request.payloadHash}".`
      );
    }

    const payload = request.payload as Record<string, unknown>;
    const computedHash = computeCanonicalApprovalHash({
      contentId: (payload['contentId'] as string) || request.draftId,
      version: typeof payload['version'] === 'number' ? payload['version'] : 1,
      title: (payload['title'] as string) || '',
      hookText: (payload['hookText'] as string) || '',
      primaryBody: (payload['primaryBody'] as string) || '',
      caption: (payload['caption'] as string) || '',
      callToActionText: (payload['callToActionText'] as string) || '',
      keywordTrigger: (payload['keywordTrigger'] as string | undefined) || undefined,
      structuredContent: payload['structuredContent'],
    });

    if (computedHash !== request.payloadHash) {
      throw new ApprovalHashMismatchError(
        'Stored content payload fails tamper verification against payloadHash.'
      );
    }

    // 6.5. Physical Media Asset Integrity Verification Gate (Step 54.5)
    // If the approved draft contains a rendered media asset, verify physical existence and integrity on disk.
    if (input.decision === 'APPROVED') {
      const mediaAsset = (payload['mediaAsset'] || (payload['structuredContent'] as any)?.mediaAsset) as
        | RenderedMediaAsset
        | undefined;
      if (mediaAsset) {
        try {
          const verifResult = await this.mediaVerifier(mediaAsset);
          if (!verifResult.isValid) {
            const errStr = verifResult.error || '';
            if (errStr.includes('does not exist') || errStr.includes('ENOENT')) {
              throw new MediaAssetNotFoundError(
                errStr || `Attached media asset file "${mediaAsset.filePath}" does not exist on disk.`
              );
            }
            throw new MediaIntegrityCompromisedError(
              errStr || 'Attached media asset fails physical integrity verification (tampered, corrupted, or invalid container).'
            );
          }
        } catch (err: any) {
          if (err instanceof MediaAssetNotFoundError || err instanceof MediaIntegrityCompromisedError) {
            throw err;
          }
          throw new MediaIntegrityCompromisedError(
            `Physical media verification failed closed: ${err.message || String(err)}`
          );
        }
      }
    }

    // 7. Atomic Compare-And-Set inside Transaction
    const newStatus = input.decision;

    if (input.testHooks?.beforeTransactionEntry) {
      await input.testHooks.beforeTransactionEntry();
    }

    return this.approvalRepo.executeTransaction(async (repo) => {
      const now = new Date().toISOString();

      if (input.workerFencing) {
        const sqlite = (repo as any).sqlite || (this.approvalRepo as any).sqlite;
        if (sqlite) {
          assertWorkerFencingValid(sqlite, input.workerFencing, now);
        }
      }

      const updated = await repo.compareAndSetStatus(
        request.id,
        'PENDING',
        request.payloadHash,
        newStatus,
        {
          reviewerFeedback: input.feedback || null,
          approvedBy: identity.subject,
          approvedAt: newStatus === 'APPROVED' ? now : null,
        }
      );

      if (!updated) {
        throw new ApprovalConflictError(
          `Failed to commit decision: approval request "${request.id}" was already decided by another reviewer or state changed concurrently.`
        );
      }

      await repo.appendAuditEntry({
        approvalId: request.id,
        previousStatus: 'PENDING',
        newStatus,
        actor: 'HUMAN_OPERATOR',
        metadata: {
          reviewerId: input.reviewerId,
          subject: identity.subject,
          feedback: input.feedback || null,
          feedbackCategory: input.feedbackCategory || 'GENERAL',
          contentVersion: payload['version'],
          payloadHash: request.payloadHash,
          decidedAt: now,
        },
      });

      return updated;
    });
  }

  /**
   * Retrieves the immutable audit trail for an approval request.
   */
  public async getAuditHistory(approvalId: string): Promise<ApprovalAuditEntry[]> {
    return this.approvalRepo.getAuditHistory(approvalId);
  }
}
