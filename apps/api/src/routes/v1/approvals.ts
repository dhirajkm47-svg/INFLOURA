import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ApprovalRequestSchema,
  ApprovalAuditEntrySchema,
  ReviewFeedbackCategorySchema,
  createApiResponseSchema,
  type RenderedMediaAsset,
} from '@infloura/schemas';
import type { IApprovalRepository } from '@infloura/database';
import { verifyPhysicalMediaAsset } from '@infloura/tools';
import type { ApiRepositories } from '../../plugins/container.js';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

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

export const approvalRoutes = (
  repos: ApiRepositories,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // GET /v1/approvals
    app.get(
      '/approvals',
      {
        preValidation: requireAuth(authenticator, ['approvals:read']),
        schema: {
          querystring: ListApprovalsQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(ApprovalRequestSchema)),
          },
        },
      },
      async (request) => {
        const items = await repos.approvals.list({
          status: request.query.status,
          limit: request.query.limit,
          offset: request.query.offset,
        });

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
        schema: {
          params: ApprovalParamSchema,
          response: {
            200: createApiResponseSchema(ApprovalRequestSchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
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
        schema: {
          params: ApprovalParamSchema,
          response: {
            200: createApiResponseSchema(z.array(ApprovalAuditEntrySchema)),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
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

        if (existing.expiresAt && new Date(existing.expiresAt).getTime() < Date.now()) {
          await repos.approvals.updateStatus(existing.id, 'EXPIRED');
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

        // Resume any associated Marketing Cycle from WAITING_FOR_APPROVAL to RUNNING (Stage 8 EXECUTION)
        if (repos.cycles) {
          try {
            const waitingCycles = await repos.cycles.listCycles({ state: 'WAITING_FOR_APPROVAL' });
            for (const c of waitingCycles) {
              if (c.approvalRequestIds && c.approvalRequestIds.includes(existing.id)) {
                if (repos.cycles.maintenanceUpdateCycleStateUnfenced) {
                  await repos.cycles.maintenanceUpdateCycleStateUnfenced(c.id, 'RUNNING', {
                    currentStage: 'EXECUTION',
                  });
                }
                await repos.cycles.recordEvent({
                  cycleId: c.id,
                  stageType: 'HUMAN_APPROVAL',
                  eventType: 'STAGE_COMPLETED',
                  correlationId: c.correlationId,
                  actorType: 'HUMAN_OPERATOR',
                  actorId: identity.subject,
                  payload: { approvalId: existing.id, action: 'APPROVED' },
                });
              }
            }
          } catch {
            // Non-blocking cycle update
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

    // POST /v1/approvals/:id/request-revision
    app.post(
      '/approvals/:id/request-revision',
      {
        preValidation: requireAuth(authenticator, ['approvals:write']),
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
