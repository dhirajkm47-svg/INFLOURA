import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ApprovalRequestSchema,
  ApprovalAuditEntrySchema,
  ReviewFeedbackCategorySchema,
  computeCanonicalApprovalHash,
  createApiResponseSchema,
  type RenderedMediaAsset,
} from '@infloura/schemas';
import type { IApprovalRepository } from '@infloura/database';
import { verifyPhysicalMediaAsset, type ApplicationContext } from '@infloura/tools';
import type { ApiRepositories } from '../../plugins/container.js';
import {
  requireAuth,
  ForbiddenWorkspaceAccessError,
  type IAuthenticator,
  type IWorkspaceAuthorizationService,
} from '../../security/index.js';

const ApprovalParamSchema = z.object({
  id: z.string().min(1),
});

const ListApprovalsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'REVISION_REQUESTED', 'EXPIRED', 'CANCELLED']).optional(),
});

const ApproveRequestBodySchema = z.object({
  expectedPayloadHash: z.string().min(1),
  feedback: z.string().optional(),
});

const RejectRequestBodySchema = z.object({
  expectedPayloadHash: z.string().min(1),
  feedback: z.string().optional(),
  feedbackCategory: ReviewFeedbackCategorySchema.optional(),
});

const RequestRevisionBodySchema = z.object({
  expectedPayloadHash: z.string().min(1),
  feedback: z.string().min(1, 'Feedback is required when requesting revision'),
  feedbackCategory: ReviewFeedbackCategorySchema.optional(),
});

export interface ApprovalRoutesOptions {
  workspaceAuthService?: IWorkspaceAuthorizationService | undefined;
}

function recomputeCanonicalHashFromPayload(
  draftId: string,
  payload: Record<string, unknown>
): string {
  const version = typeof payload['version'] === 'number' ? payload['version'] : 1;
  return computeCanonicalApprovalHash({
    contentId: (typeof payload['contentId'] === 'string' && payload['contentId']) || draftId,
    version,
    title: typeof payload['title'] === 'string' ? payload['title'] : '',
    hookText: typeof payload['hookText'] === 'string' ? payload['hookText'] : '',
    primaryBody: typeof payload['primaryBody'] === 'string' ? payload['primaryBody'] : '',
    caption: typeof payload['caption'] === 'string' ? payload['caption'] : '',
    callToActionText:
      typeof payload['callToActionText'] === 'string' ? payload['callToActionText'] : '',
    keywordTrigger:
      typeof payload['keywordTrigger'] === 'string' && payload['keywordTrigger'].length > 0
        ? payload['keywordTrigger']
        : undefined,
    structuredContent: payload['structuredContent'],
  });
}

async function expireRequestWithAudit(
  repos: ApiRepositories,
  existing: { id: string; payloadHash: string },
  attemptedDecision: 'APPROVED' | 'REJECTED' | 'REVISION_REQUESTED',
  reviewerSubject: string
): Promise<void> {
  await repos.approvals.executeTransaction(async (txRepo: IApprovalRepository) => {
    const expired = await txRepo.compareAndSetStatus(
      existing.id,
      'PENDING',
      existing.payloadHash,
      'EXPIRED'
    );
    if (!expired) {
      return;
    }
    await txRepo.appendAuditEntry({
      approvalId: existing.id,
      previousStatus: 'PENDING',
      newStatus: 'EXPIRED',
      actor: 'SYSTEM',
      metadata: {
        reason: 'Approval request expired before decision was made',
        attemptedDecision,
        reviewerId: reviewerSubject,
        decidedAt: new Date().toISOString(),
      },
    });
  });
}

export const approvalRoutes = (
  contextOrRepos: ApplicationContext | ApiRepositories,
  authenticator: IAuthenticator,
  options?: ApprovalRoutesOptions
): FastifyPluginAsync => {
  const repos: ApiRepositories =
    'repositories' in contextOrRepos ? contextOrRepos.repositories : contextOrRepos;
  const orchestrator =
    'orchestrator' in contextOrRepos ? contextOrRepos.orchestrator : undefined;

  const verifyOptionalWorkspace = async (
    request: any,
    reply: any,
    requiredRole: 'VIEWER' | 'OPERATOR' | 'OWNER'
  ): Promise<boolean> => {
    const rawWsHeader = request.headers['x-workspace-id'];
    if (rawWsHeader === undefined) {
      return true;
    }
    if (!options?.workspaceAuthService) {
      reply.status(403).send({
        success: false,
        error: {
          code: 'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
          message: 'Workspace authorization service is not configured; workspace-scoped access rejected.',
        },
        timestamp: new Date().toISOString(),
      });
      return false;
    }
    if (typeof rawWsHeader !== 'string' || rawWsHeader.trim().length === 0) {
      reply.status(400).send({
        success: false,
        error: {
          code: 'INVALID_WORKSPACE_HEADER',
          message: 'x-workspace-id header must be a single non-empty workspace identifier.',
        },
        timestamp: new Date().toISOString(),
      });
      return false;
    }
    const wsId = rawWsHeader.trim();
    try {
      const membership = await options.workspaceAuthService.assertWorkspaceAccess(
        request.identity!,
        wsId,
        requiredRole
      );
      request.workspaceContext = {
        workspaceId: membership.workspaceId,
        principalSubject: request.identity!.subject,
        role: membership.role,
      };
      return true;
    } catch (err: unknown) {
      if (err instanceof ForbiddenWorkspaceAccessError) {
        reply.status(403).send({
          success: false,
          error: {
            code: 'FORBIDDEN_WORKSPACE_ACCESS',
            message: err.message,
          },
          timestamp: new Date().toISOString(),
        });
        return false;
      }
      throw err;
    }
  };

  const assertApprovalWorkspaceAccess = async (
    draftId: string,
    callerWs: string | null,
    reply: any,
    approvalId: string
  ): Promise<{ allowed: true; linkedDraft: Awaited<ReturnType<typeof repos.drafts.getById>> } | { allowed: false }> => {
    const linkedDraft = await repos.drafts.getById(draftId);
    const draftWs = linkedDraft?.workspaceId ?? null;
    if (draftWs !== callerWs) {
      reply.status(403).send({
        success: false,
        error: {
          code: 'FORBIDDEN_WORKSPACE_ACCESS',
          message: `Approval request '${approvalId}' does not belong to authorized workspace scope.`,
        },
        timestamp: new Date().toISOString(),
      });
      return { allowed: false };
    }
    return { allowed: true, linkedDraft };
  };

  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // GET /v1/approvals
    app.get(
      '/approvals',
      {
        preValidation: requireAuth(authenticator, ['approvals:read']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'VIEWER');
        },
        schema: {
          querystring: ListApprovalsQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(ApprovalRequestSchema)),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const callerWs = request.workspaceContext?.workspaceId ?? null;
        let items = await repos.approvals.list({
          status: request.query.status,
          limit: request.query.limit,
          offset: request.query.offset,
          workspaceId: callerWs,
        });

        // Defense-in-depth for non-SQLite mock repositories without SQL join support
        if (repos.drafts && items.length > 0) {
          const filtered = [];
          for (const item of items) {
            const draft = await repos.drafts.getById(item.draftId);
            if ((draft?.workspaceId ?? null) === callerWs) {
              filtered.push(item);
            }
          }
          items = filtered;
        }

        return {
          success: true,
          data: items,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // GET /v1/approvals/:id
    app.get(
      '/approvals/:id',
      {
        preValidation: requireAuth(authenticator, ['approvals:read']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'VIEWER');
        },
        schema: {
          params: ApprovalParamSchema,
          response: {
            200: createApiResponseSchema(ApprovalRequestSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const item = await repos.approvals.getById(request.params.id);

        if (!item) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Approval request with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const callerWs = request.workspaceContext?.workspaceId ?? null;
        const access = await assertApprovalWorkspaceAccess(item.draftId, callerWs, reply, item.id);
        if (!access.allowed) return;

        return {
          success: true,
          data: item,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // GET /v1/approvals/:id/audit
    app.get(
      '/approvals/:id/audit',
      {
        preValidation: requireAuth(authenticator, ['approvals:read']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'VIEWER');
        },
        schema: {
          params: ApprovalParamSchema,
          response: {
            200: createApiResponseSchema(z.array(ApprovalAuditEntrySchema)),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const approval = await repos.approvals.getById(request.params.id);

        if (!approval) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Approval request with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const callerWs = request.workspaceContext?.workspaceId ?? null;
        const access = await assertApprovalWorkspaceAccess(
          approval.draftId,
          callerWs,
          reply,
          approval.id
        );
        if (!access.allowed) return;

        const history = await repos.approvals.getAuditHistory(request.params.id);

        return {
          success: true,
          data: history,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // POST /v1/approvals/:id/approve
    app.post(
      '/approvals/:id/approve',
      {
        preValidation: requireAuth(authenticator, ['approvals:write']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'OPERATOR');
        },
        schema: {
          params: ApprovalParamSchema,
          body: ApproveRequestBodySchema,
          response: {
            200: createApiResponseSchema(ApprovalRequestSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const identity = request.identity!;
        const isAgent =
          identity.subject.toLowerCase().startsWith('agent:') || identity.metadata?.['actorType'] === 'AGENT';

        if (isAgent) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_AGENT_SELF_APPROVAL',
              message: 'Autonomous agents are strictly prohibited from self-approving content.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        const existing = await repos.approvals.getById(request.params.id);
        if (!existing) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Approval request with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const linkedDraft = await repos.drafts.getById(existing.draftId);
        if (linkedDraft) {
          const draftWs = linkedDraft.workspaceId ?? null;
          const callerWs = request.workspaceContext?.workspaceId ?? null;
          if (draftWs !== callerWs) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'FORBIDDEN_WORKSPACE_ACCESS',
                message: `Approval request '${existing.id}' does not belong to authorized workspace scope.`,
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        if (existing.status !== 'PENDING') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'INVALID_STATUS',
              message: `Cannot approve request in "${existing.status}" status (expected PENDING)`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (linkedDraft && (linkedDraft.status === 'REJECTED' || linkedDraft.status === 'CANCELLED' || linkedDraft.status === 'PUBLISHED')) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'INVALID_DRAFT_STATUS',
              message: `Cannot approve request whose draft is in "${linkedDraft.status}" status.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (existing.expiresAt && new Date(existing.expiresAt).getTime() < Date.now()) {
          await expireRequestWithAudit(repos, existing, 'APPROVED', identity.subject);
          return reply.status(400).send({
            success: false,
            error: {
              code: 'EXPIRED',
              message: `Approval request has expired and cannot be approved`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (request.body.expectedPayloadHash !== existing.payloadHash) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'HASH_MISMATCH',
              message: 'Expected payload hash does not match current request hash',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (linkedDraft && linkedDraft.payloadHash && linkedDraft.payloadHash !== existing.payloadHash) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'STALE_PAYLOAD_HASH',
              message: 'Approval payloadHash is stale relative to the persisted content draft.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (existing.payload?.['primaryBody'] !== undefined || existing.payload?.['contentId'] !== undefined) {
          const recomputedApproveHash = recomputeCanonicalHashFromPayload(
            existing.draftId,
            (existing.payload || {}) as Record<string, unknown>
          );
          if (recomputedApproveHash !== existing.payloadHash) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'HASH_MISMATCH',
                message: 'Stored approval payload failed cryptographic tamper verification against payloadHash',
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        if (linkedDraft) {
          const hasCanonicalPayload =
            !linkedDraft.mediaAsset &&
            /^[0-9a-f]{64}$/i.test(existing.payloadHash) &&
            existing.payload?.['contentId'] === linkedDraft.id &&
            typeof existing.payload?.['primaryBody'] === 'string';

          if (hasCanonicalPayload) {
            const rawVer = existing.payload?.['version'];
            const version =
              typeof rawVer === 'number' && Number.isInteger(rawVer) && rawVer > 0 ? rawVer : 1;
            const keywordTrigger =
              typeof existing.payload?.['keywordTrigger'] === 'string'
                ? (existing.payload['keywordTrigger'] as string)
                : undefined;

            const recomputedHash = computeCanonicalApprovalHash({
              contentId: linkedDraft.id,
              version,
              title: linkedDraft.title ?? '',
              hookText: linkedDraft.hook.hookText,
              primaryBody: linkedDraft.body,
              caption: linkedDraft.caption ?? '',
              callToActionText: linkedDraft.callToAction ?? '',
              keywordTrigger,
              structuredContent: linkedDraft.structuredContent ?? {},
            });

            if (recomputedHash !== existing.payloadHash) {
              return reply.status(409).send({
                success: false,
                error: {
                  code: 'STALE_PAYLOAD_HASH',
                  message: 'Approval hash does not match current canonical digest of persisted draft.',
                },
                timestamp: new Date().toISOString(),
              });
            }
          }
        }

        const mediaAsset = (existing.payload?.['mediaAsset'] || (existing.payload?.['structuredContent'] as any)?.mediaAsset) as
          | RenderedMediaAsset
          | undefined;
        if (mediaAsset) {
          try {
            const verifResult = await verifyPhysicalMediaAsset(mediaAsset);
            if (!verifResult.isValid) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'MEDIA_INTEGRITY_COMPROMISED',
                  message: verifResult.error || 'Attached media asset fails physical integrity verification',
                },
                timestamp: new Date().toISOString(),
              });
            }
          } catch (err: any) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'MEDIA_INTEGRITY_COMPROMISED',
                message: `Media verification failed closed: ${err.message || String(err)}`,
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        const now = new Date().toISOString();
        const updated = await repos.approvals.executeTransaction(async (txRepo: IApprovalRepository) => {
          const res = await txRepo.compareAndSetStatus(
            existing.id,
            'PENDING',
            existing.payloadHash,
            'APPROVED',
            {
              reviewerFeedback: request.body.feedback || null,
              approvedBy: identity.subject,
              approvedAt: now,
            }
          );

          if (!res) return null;

          await txRepo.appendAuditEntry({
            approvalId: existing.id,
            previousStatus: 'PENDING',
            newStatus: 'APPROVED',
            actor: 'HUMAN_OPERATOR',
            metadata: {
              reviewerId: identity.subject,
              feedback: request.body.feedback || null,
              payloadHash: existing.payloadHash,
              decidedAt: now,
            },
          });

          if (linkedDraft) {
            await repos.drafts.updateStatus(linkedDraft.id, 'APPROVED');
          } else if (repos.drafts && typeof repos.drafts.updateStatus === 'function') {
            await repos.drafts.updateStatus(existing.draftId, 'APPROVED');
          }

          return res;
        });

        if (!updated) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'CONFLICT',
              message: 'Concurrent update conflict: request was already decided',
            },
            timestamp: new Date().toISOString(),
          });
        }

        // Aggregate campaign approval decisions and safely resume only when all required approvals pass
        if (repos.cycles) {
          const waitingCycles = await repos.cycles.listCycles({ state: 'WAITING_FOR_APPROVAL' });
          for (const c of waitingCycles) {
            if (!c.approvalRequestIds || !c.approvalRequestIds.includes(existing.id)) continue;

            const allApprovals = repos.approvals.getByIds
              ? await repos.approvals.getByIds(c.approvalRequestIds)
              : (await Promise.all(c.approvalRequestIds.map((id) => repos.approvals.getById(id)))).filter(
                  (a): a is NonNullable<typeof a> => a !== null
                );

            const total = c.approvalRequestIds.length;
            const approvedCount = allApprovals.filter((a) => a.status === 'APPROVED').length;
            const rejectedCount = allApprovals.filter((a) => a.status === 'REJECTED').length;
            const pendingCount = allApprovals.filter(
              (a) => a.status === 'PENDING' || a.status === 'REVISION_REQUESTED'
            ).length;

            await repos.cycles.recordEvent({
              cycleId: c.id,
              stageType: 'HUMAN_APPROVAL',
              eventType: 'APPROVAL_DECISION_RECEIVED',
              correlationId: c.correlationId,
              actorType: 'HUMAN_OPERATOR',
              actorId: identity.subject,
              payload: {
                approvalId: existing.id,
                action: 'APPROVED',
                approvedCount,
                rejectedCount,
                pendingCount,
                totalApprovals: total,
              },
            });

            if (rejectedCount > 0) {
              if (pendingCount === 0 && repos.cycles.compareAndSetCycleState) {
                const paused = await repos.cycles.compareAndSetCycleState(
                  c.id,
                  'WAITING_FOR_APPROVAL',
                  'PAUSED',
                  { pausedAt: new Date().toISOString() }
                );
                if (paused) {
                  await repos.cycles.recordEvent({
                    cycleId: c.id,
                    stageType: 'HUMAN_APPROVAL',
                    eventType: 'CYCLE_PAUSED',
                    correlationId: c.correlationId,
                    actorType: 'HUMAN_OPERATOR',
                    actorId: identity.subject,
                    payload: {
                      reason: 'Campaign paused: one or more required drafts were rejected',
                      approvedCount,
                      rejectedCount,
                    },
                  });
                }
              }
              continue;
            }

            if (pendingCount === 0 && approvedCount === total && allApprovals.length === total) {
              if (repos.cycles.getStageByType && repos.cycles.maintenanceUpdateStageUnfenced) {
                const humanStage = await repos.cycles.getStageByType(c.id, 'HUMAN_APPROVAL');
                if (humanStage && humanStage.status !== 'COMPLETED') {
                  await repos.cycles.maintenanceUpdateStageUnfenced(humanStage.id, {
                    status: 'COMPLETED',
                    completedAt: now,
                    outputReferences: {
                      ...(humanStage.outputReferences || {}),
                      approvalRequestIds: c.approvalRequestIds,
                      approvedBy: identity.subject,
                    },
                  });
                }
              }
            }

            if (pendingCount > 0 || approvedCount < total || allApprovals.length < total) {
              continue;
            }

            const isDryRunCampaign = c.metadata?.['executionMode'] === 'DRY_RUN_EXPORT';

            if (orchestrator && isDryRunCampaign) {
              const claimed = repos.cycles.compareAndSetCycleState
                ? await repos.cycles.compareAndSetCycleState(
                    c.id,
                    'WAITING_FOR_APPROVAL',
                    'RUNNING',
                    { currentStage: 'HUMAN_APPROVAL' }
                  )
                : repos.cycles.maintenanceUpdateCycleStateUnfenced
                ? await repos.cycles.maintenanceUpdateCycleStateUnfenced(c.id, 'RUNNING', {
                    currentStage: 'HUMAN_APPROVAL',
                  })
                : await repos.cycles.updateCycleState(
                    c.id,
                    'RUNNING',
                    { currentStage: 'HUMAN_APPROVAL' },
                    {
                      expectedPriorState: 'WAITING_FOR_APPROVAL',
                      instanceId: 'api_approvals_route',
                      processEpoch: 1,
                      expectedLockEpoch: 1,
                      daemonRole: 'API_SERVER',
                    }
                  );

              if (claimed) {
                await repos.cycles.recordEvent({
                  cycleId: c.id,
                  stageType: 'HUMAN_APPROVAL',
                  eventType: 'STAGE_COMPLETED',
                  correlationId: c.correlationId,
                  actorType: 'HUMAN_OPERATOR',
                  actorId: identity.subject,
                  payload: {
                    approvalId: existing.id,
                    action: 'APPROVED',
                    approvedCount,
                    totalApprovals: total,
                  },
                });
                await orchestrator.resumeCycle({
                  cycleId: c.id,
                  actorType: 'HUMAN_OPERATOR',
                  actorId: identity.subject,
                  reason: 'All campaign drafts approved; completing dry-run workflow',
                });
              }
            } else {
              const claimed = repos.cycles.compareAndSetCycleState
                ? await repos.cycles.compareAndSetCycleState(
                    c.id,
                    'WAITING_FOR_APPROVAL',
                    'RUNNING',
                    { currentStage: 'EXECUTION' }
                  )
                : repos.cycles.maintenanceUpdateCycleStateUnfenced
                ? await repos.cycles.maintenanceUpdateCycleStateUnfenced(c.id, 'RUNNING', {
                    currentStage: 'EXECUTION',
                  })
                : await repos.cycles.updateCycleState(
                    c.id,
                    'RUNNING',
                    { currentStage: 'EXECUTION' },
                    {
                      expectedPriorState: 'WAITING_FOR_APPROVAL',
                      instanceId: 'api_approvals_route',
                      processEpoch: 1,
                      expectedLockEpoch: 1,
                      daemonRole: 'API_SERVER',
                    }
                  );

              if (claimed) {
                await repos.cycles.recordEvent({
                  cycleId: c.id,
                  stageType: 'HUMAN_APPROVAL',
                  eventType: 'STAGE_COMPLETED',
                  correlationId: c.correlationId,
                  actorType: 'HUMAN_OPERATOR',
                  actorId: identity.subject,
                  payload: {
                    approvalId: existing.id,
                    action: 'APPROVED',
                    approvedCount,
                    totalApprovals: total,
                  },
                });
              }
            }
          }
        }

        return {
          success: true,
          data: updated,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // POST /v1/approvals/:id/reject
    app.post(
      '/approvals/:id/reject',
      {
        preValidation: requireAuth(authenticator, ['approvals:write']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'OPERATOR');
        },
        schema: {
          params: ApprovalParamSchema,
          body: RejectRequestBodySchema,
          response: {
            200: createApiResponseSchema(ApprovalRequestSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const identity = request.identity!;
        const isAgent =
          identity.subject.toLowerCase().startsWith('agent:') || identity.metadata?.['actorType'] === 'AGENT';

        if (isAgent) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_AGENT_SELF_APPROVAL',
              message: 'Autonomous agents cannot decide approval requests.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        const existing = await repos.approvals.getById(request.params.id);
        if (!existing) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Approval request with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const linkedDraft = await repos.drafts.getById(existing.draftId);
        if (linkedDraft) {
          const draftWs = linkedDraft.workspaceId ?? null;
          const callerWs = request.workspaceContext?.workspaceId ?? null;
          if (draftWs !== callerWs) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'FORBIDDEN_WORKSPACE_ACCESS',
                message: `Approval request '${existing.id}' does not belong to authorized workspace scope.`,
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        if (existing.status !== 'PENDING') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'INVALID_STATUS',
              message: `Cannot reject request in "${existing.status}" status (expected PENDING)`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (existing.expiresAt && new Date(existing.expiresAt).getTime() < Date.now()) {
          await expireRequestWithAudit(repos, existing, 'REJECTED', identity.subject);
          return reply.status(400).send({
            success: false,
            error: {
              code: 'EXPIRED',
              message: 'Approval request has expired and cannot be rejected',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (request.body.expectedPayloadHash !== existing.payloadHash) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'HASH_MISMATCH',
              message: 'Expected payload hash does not match current request hash',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (linkedDraft && linkedDraft.payloadHash && linkedDraft.payloadHash !== existing.payloadHash) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'STALE_PAYLOAD_HASH',
              message: 'Approval payloadHash is stale relative to the persisted content draft.',
            },
            timestamp: new Date().toISOString(),
          });
        }
        if (existing.payload?.['primaryBody'] !== undefined || existing.payload?.['contentId'] !== undefined) {
          const recomputedRejectHash = recomputeCanonicalHashFromPayload(
            existing.draftId,
            (existing.payload || {}) as Record<string, unknown>
          );
          if (recomputedRejectHash !== existing.payloadHash) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'HASH_MISMATCH',
                message: 'Stored approval payload failed cryptographic tamper verification against payloadHash',
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        const now = new Date().toISOString();
        const updated = await repos.approvals.executeTransaction(async (txRepo: IApprovalRepository) => {
          const res = await txRepo.compareAndSetStatus(
            existing.id,
            'PENDING',
            existing.payloadHash,
            'REJECTED',
            {
              reviewerFeedback: request.body.feedback || null,
              approvedBy: identity.subject,
            }
          );

          if (!res) return null;

          await txRepo.appendAuditEntry({
            approvalId: existing.id,
            previousStatus: 'PENDING',
            newStatus: 'REJECTED',
            actor: 'HUMAN_OPERATOR',
            metadata: {
              reviewerId: identity.subject,
              feedback: request.body.feedback || null,
              feedbackCategory: request.body.feedbackCategory || 'GENERAL',
              payloadHash: existing.payloadHash,
              decidedAt: now,
            },
          });

          if (linkedDraft) {
            await repos.drafts.updateStatus(linkedDraft.id, 'REJECTED');
          } else if (repos.drafts && typeof repos.drafts.updateStatus === 'function') {
            await repos.drafts.updateStatus(existing.draftId, 'REJECTED');
          }

          return res;
        });

        if (!updated) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'CONFLICT',
              message: 'Concurrent update conflict: request was already decided',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (repos.cycles) {
          const waitingCycles = await repos.cycles.listCycles({ state: 'WAITING_FOR_APPROVAL' });
          for (const c of waitingCycles) {
            if (!c.approvalRequestIds || !c.approvalRequestIds.includes(existing.id)) continue;

            const allApprovals = repos.approvals.getByIds
              ? await repos.approvals.getByIds(c.approvalRequestIds)
              : (await Promise.all(c.approvalRequestIds.map((id) => repos.approvals.getById(id)))).filter(
                  (a): a is NonNullable<typeof a> => a !== null
                );

            const total = c.approvalRequestIds.length;
            const approvedCount = allApprovals.filter((a) => a.status === 'APPROVED').length;
            const rejectedCount = allApprovals.filter((a) => a.status === 'REJECTED').length;
            const pendingCount = allApprovals.filter(
              (a) => a.status === 'PENDING' || a.status === 'REVISION_REQUESTED'
            ).length;

            await repos.cycles.recordEvent({
              cycleId: c.id,
              stageType: 'HUMAN_APPROVAL',
              eventType: 'APPROVAL_DECISION_RECEIVED',
              correlationId: c.correlationId,
              actorType: 'HUMAN_OPERATOR',
              actorId: identity.subject,
              payload: {
                approvalId: existing.id,
                action: 'REJECTED',
                approvedCount,
                rejectedCount,
                pendingCount,
                totalApprovals: total,
              },
            });

            if (pendingCount === 0) {
              const paused = repos.cycles.compareAndSetCycleState
                ? await repos.cycles.compareAndSetCycleState(
                    c.id,
                    'WAITING_FOR_APPROVAL',
                    'PAUSED',
                    { pausedAt: now }
                  )
                : repos.cycles.maintenanceUpdateCycleStateUnfenced
                ? await repos.cycles.maintenanceUpdateCycleStateUnfenced(c.id, 'PAUSED', {
                    pausedAt: now,
                  })
                : await repos.cycles.updateCycleState(
                    c.id,
                    'PAUSED',
                    { pausedAt: now },
                    {
                      expectedPriorState: 'WAITING_FOR_APPROVAL',
                      instanceId: 'api_approvals_route',
                      processEpoch: 1,
                      expectedLockEpoch: 1,
                      daemonRole: 'API_SERVER',
                    }
                  );

              if (paused) {
                await repos.cycles.recordEvent({
                  cycleId: c.id,
                  stageType: 'HUMAN_APPROVAL',
                  eventType: 'CYCLE_PAUSED',
                  correlationId: c.correlationId,
                  actorType: 'HUMAN_OPERATOR',
                  actorId: identity.subject,
                  payload: {
                    reason: 'Campaign paused: rejected draft requires edit and re-approval',
                    approvedCount,
                    rejectedCount,
                  },
                });
              }
            }
          }
        }

        return {
          success: true,
          data: updated,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // POST /v1/approvals/:id/request-revision
    app.post(
      '/approvals/:id/request-revision',
      {
        preValidation: requireAuth(authenticator, ['approvals:write']),
        preHandler: async (request, reply) => {
          await verifyOptionalWorkspace(request, reply, 'OPERATOR');
        },
        schema: {
          params: ApprovalParamSchema,
          body: RequestRevisionBodySchema,
          response: {
            200: createApiResponseSchema(ApprovalRequestSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const identity = request.identity!;
        const isAgent =
          identity.subject.toLowerCase().startsWith('agent:') || identity.metadata?.['actorType'] === 'AGENT';

        if (isAgent) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_AGENT_SELF_APPROVAL',
              message: 'Autonomous agents cannot decide approval requests.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        const existing = await repos.approvals.getById(request.params.id);
        if (!existing) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Approval request with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const callerWs = request.workspaceContext?.workspaceId ?? null;
        const access = await assertApprovalWorkspaceAccess(
          existing.draftId,
          callerWs,
          reply,
          existing.id
        );
        if (!access.allowed) return;
        const linkedDraft = access.linkedDraft;

        if (existing.status !== 'PENDING') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'INVALID_STATUS',
              message: `Cannot request revision for request in "${existing.status}" status (expected PENDING)`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (existing.expiresAt && new Date(existing.expiresAt).getTime() < Date.now()) {
          await expireRequestWithAudit(repos, existing, 'REVISION_REQUESTED', identity.subject);
          return reply.status(400).send({
            success: false,
            error: {
              code: 'EXPIRED',
              message: 'Approval request has expired and cannot request revision',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (request.body.expectedPayloadHash !== existing.payloadHash) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'HASH_MISMATCH',
              message: 'Expected payload hash does not match current request hash',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (linkedDraft && linkedDraft.payloadHash && linkedDraft.payloadHash !== existing.payloadHash) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'STALE_PAYLOAD_HASH',
              message: 'Approval payloadHash is stale relative to the persisted content draft.',
            },
            timestamp: new Date().toISOString(),
          });
        }
        if (existing.payload?.['primaryBody'] !== undefined || existing.payload?.['contentId'] !== undefined) {
          const recomputedRevisionHash = recomputeCanonicalHashFromPayload(
            existing.draftId,
            (existing.payload || {}) as Record<string, unknown>
          );
          if (recomputedRevisionHash !== existing.payloadHash) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'HASH_MISMATCH',
                message: 'Stored approval payload failed cryptographic tamper verification against payloadHash',
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        const now = new Date().toISOString();
        const updated = await repos.approvals.executeTransaction(async (txRepo: IApprovalRepository) => {
          const res = await txRepo.compareAndSetStatus(
            existing.id,
            'PENDING',
            existing.payloadHash,
            'REVISION_REQUESTED',
            {
              reviewerFeedback: request.body.feedback,
              approvedBy: identity.subject,
            }
          );

          if (!res) return null;

          await txRepo.appendAuditEntry({
            approvalId: existing.id,
            previousStatus: 'PENDING',
            newStatus: 'REVISION_REQUESTED',
            actor: 'HUMAN_OPERATOR',
            metadata: {
              reviewerId: identity.subject,
              feedback: request.body.feedback,
              feedbackCategory: request.body.feedbackCategory || 'GENERAL',
              payloadHash: existing.payloadHash,
              decidedAt: now,
            },
          });

          if (repos.drafts && typeof repos.drafts.updateStatus === 'function') {
            await repos.drafts.updateStatus(existing.draftId, 'DRAFT');
          }

          return res;
        });

        if (!updated) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'CONFLICT',
              message: 'Concurrent update conflict: request was already decided',
            },
            timestamp: new Date().toISOString(),
          });
        }

        return {
          success: true,
          data: updated,
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
