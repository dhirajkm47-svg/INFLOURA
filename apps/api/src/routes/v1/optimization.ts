import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  OptimizationProposalSchema,
  OptimizationPolicyVersionSchema,
  type OptimizationPolicyVersion,
  createApiResponseSchema,
} from '@infloura/schemas';
import type { ApplicationContext } from '@infloura/tools';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

const ProposalParamSchema = z.object({
  id: z.string().min(1),
});

const ListProposalsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED']).optional(),
});

const ApproveProposalBodySchema = z.object({
  feedback: z.string().optional(),
});

const RejectProposalBodySchema = z.object({
  feedback: z.string().min(1, 'Reason/feedback is required when rejecting a proposal'),
});

const ListPoliciesQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  channel: z.string().optional(),
  targetAudience: z.string().optional(),
});

export const optimizationRoutes = (
  context: ApplicationContext,
  authenticator: IAuthenticator
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. GET /v1/optimization/proposals - List optimization policy proposals
    app.get(
      '/optimization/proposals',
      {
        preValidation: requireAuth(authenticator, ['optimization:read']),
        schema: {
          querystring: ListProposalsQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(OptimizationProposalSchema)),
          },
        },
      },
      async (request) => {
        let proposals = await context.repositories.policies.listProposals(request.query.status as any);

        const offset = request.query.offset || 0;
        const limit = request.query.limit || proposals.length;
        const paged = proposals.slice(offset, offset + limit);

        return {
          success: true,
          data: paged,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 2. GET /v1/optimization/proposals/:id - Get specific proposal details
    app.get(
      '/optimization/proposals/:id',
      {
        preValidation: requireAuth(authenticator, ['optimization:read']),
        schema: {
          params: ProposalParamSchema,
          response: {
            200: createApiResponseSchema(OptimizationProposalSchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const proposal = await context.repositories.policies.getProposalById(request.params.id);

        if (!proposal) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Optimization proposal '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        return {
          success: true,
          data: proposal,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 3. POST /v1/optimization/proposals/:id/approve - Human operator approves proposal
    app.post(
      '/optimization/proposals/:id/approve',
      {
        preValidation: requireAuth(authenticator, ['optimization:write']),
        schema: {
          params: ProposalParamSchema,
          body: ApproveProposalBodySchema.optional(),
          response: {
            200: createApiResponseSchema(OptimizationProposalSchema),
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
              message: 'Autonomous agents are strictly forbidden from approving optimization policy proposals.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        let proposal = await context.repositories.policies.getProposalById(request.params.id);
        if (!proposal) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Optimization proposal '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (proposal.status === 'APPROVED') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'ALREADY_APPROVED',
              message: `Proposal '${proposal.id}' is already approved.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // Ensure proposal is submitted for human approval
        let approvalReqId = proposal.approvalRequestId;
        if (!approvalReqId) {
          const submission = await context.optimizationEngine.submitProposalForApproval(proposal.id);
          approvalReqId = submission.approvalRequestId;
        }

        // Execute Human Approval Decision via Approval Repository
        const approvalReq = await context.repositories.approvals.getById(approvalReqId);
        if (!approvalReq) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'APPROVAL_REQUEST_NOT_FOUND',
              message: `Approval request '${approvalReqId}' for proposal not found.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (approvalReq.status === 'PENDING') {
          await context.repositories.approvals.compareAndSetStatus(
            approvalReq.id,
            'PENDING',
            approvalReq.payloadHash,
            'APPROVED',
            {
              reviewerFeedback: request.body?.feedback || null,
              approvedBy: identity.subject,
              approvedAt: new Date().toISOString(),
            }
          );
        }

        // Activate approved proposal through engine
        await context.optimizationEngine.activateApprovedProposal({
          proposalId: proposal.id,
          approvalRequestId: approvalReq.id,
        });

        const updatedProposal = await context.repositories.policies.getProposalById(proposal.id);

        return {
          success: true,
          data: updatedProposal || proposal,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 4. POST /v1/optimization/proposals/:id/reject - Human operator rejects proposal
    app.post(
      '/optimization/proposals/:id/reject',
      {
        preValidation: requireAuth(authenticator, ['optimization:write']),
        schema: {
          params: ProposalParamSchema,
          body: RejectProposalBodySchema,
          response: {
            200: createApiResponseSchema(OptimizationProposalSchema),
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
              message: 'Autonomous agents cannot reject or decide optimization policy proposals.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        const proposal = await context.repositories.policies.getProposalById(request.params.id);
        if (!proposal) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Optimization proposal '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (proposal.status !== 'DRAFT' && proposal.status !== 'PENDING_APPROVAL') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'INVALID_STATUS',
              message: `Cannot reject proposal in status "${proposal.status}".`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (proposal.approvalRequestId) {
          const approvalReq = await context.repositories.approvals.getById(proposal.approvalRequestId);
          if (approvalReq && approvalReq.status === 'PENDING') {
            await context.repositories.approvals.compareAndSetStatus(
              approvalReq.id,
              'PENDING',
              approvalReq.payloadHash,
              'REJECTED',
              {
                reviewerFeedback: request.body.feedback,
                approvedBy: identity.subject,
              }
            );
          }
        }

        await context.repositories.policies.updateProposalStatus(proposal.id, 'REJECTED');
        proposal.status = 'REJECTED';

        return {
          success: true,
          data: proposal,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 5. GET /v1/optimization/policies - List active policy rules from registry
    app.get(
      '/optimization/policies',
      {
        preValidation: requireAuth(authenticator, ['optimization:read']),
        schema: {
          querystring: ListPoliciesQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(OptimizationPolicyVersionSchema)),
          },
        },
      },
      async (request) => {
        const policies = await context.repositories.policies.listPolicyVersions();

        let filtered = policies;
        if (request.query.channel) {
          filtered = filtered.filter((r: OptimizationPolicyVersion) => r.scope.channel === request.query.channel);
        }
        if (request.query.targetAudience) {
          filtered = filtered.filter((r: OptimizationPolicyVersion) => r.scope.targetAudience === request.query.targetAudience);
        }

        const offset = request.query.offset || 0;
        const limit = request.query.limit || filtered.length;
        const paged = filtered.slice(offset, offset + limit);

        return {
          success: true,
          data: paged,
          timestamp: new Date().toISOString(),
        };
      }
    );
  };
};
