import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ApprovalAuditEntrySchema,
  ApprovalRequestSchema,
  ContentDraftSchema,
  ContentFormatSchema,
  ContentPlatformSchema,
  ContentStatusSchema,
  CreateContentDraftInputSchema,
  computeCanonicalApprovalHash,
  createApiResponseSchema,
  type ContentDraft,
} from '@infloura/schemas';
import {
  ReelMediaOrchestrator,
  MockTextToSpeechProvider,
  WindowsSapiTextToSpeechProvider,
  FfmpegVideoRenderer,
  FfmpegBinaryResolver,
  createSyntheticMp4Buffer,
  type IReelMediaOrchestrator,
  type ITextToSpeechProvider,
  type IVideoRenderer,
  type IFfmpegBinaryResolver,
  DraftMediaMutex,
  defaultProcessDraftMediaMutex,
  validateDraftCopySafety,
} from '@infloura/tools';
import type { IApprovalRepository } from '@infloura/database';
import type { ApiRepositories } from '../../plugins/container.js';
import {
  requireAuth,
  requireWorkspaceMembership,
  ForbiddenWorkspaceAccessError,
  type IAuthenticator,
  type IWorkspaceAuthorizationService,
} from '../../security/index.js';

const DraftParamSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(190)
    .regex(
      /^[a-zA-Z0-9_\-]+$/,
      'Draft ID must contain only ASCII alphanumeric, hyphen, or underscore characters and be at most 190 characters'
    ),
});

const DraftListQuerySchema = z.object({
  cycleId: z.string().min(1).max(190).optional(),
  strategyId: z.string().min(1).max(190).optional(),
  status: ContentStatusSchema.optional(),
  platform: ContentPlatformSchema.optional(),
  format: ContentFormatSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const PatchContentDraftBodySchema = z
  .object({
    title: z.string().trim().min(1).max(300).optional(),
    body: z.string().trim().min(1).max(20000).optional(),
    content: z.string().trim().min(1).max(20000).optional(),
    caption: z.string().trim().min(1).max(10000).optional(),
    hook: z
      .union([
        z.string().trim().min(1).max(2000),
        z.object({
          hookText: z.string().trim().min(1).max(2000),
          hookPattern: z.string().optional(),
          targetEmotion: z.string().optional(),
        }),
      ])
      .optional(),
    callToAction: z.string().trim().min(1).max(2000).optional(),
    hashtags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    visualSuggestions: z.array(z.string().trim().min(1).max(500)).max(30).optional(),
    structuredContent: z.record(z.unknown()).optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.title !== undefined ||
      val.body !== undefined ||
      val.content !== undefined ||
      val.caption !== undefined ||
      val.hook !== undefined ||
      val.callToAction !== undefined ||
      val.hashtags !== undefined ||
      val.visualSuggestions !== undefined ||
      val.structuredContent !== undefined,
    { message: 'At least one editable draft field must be supplied' }
  );

const PatchContentDraftResponseSchema = z.object({
  draft: ContentDraftSchema,
  updatedApprovals: z.array(ApprovalRequestSchema),
  createdApproval: ApprovalRequestSchema.nullable(),
  auditEntries: z.array(ApprovalAuditEntrySchema),
});

export type AcquireSlotResult =
  | { success: true }
  | { success: false; reason: 'RENDER_IN_PROGRESS' | 'RENDER_CAPACITY_EXCEEDED' };

export function parseEnvMaxConcurrentRenders(envVal?: string | undefined): number {
  if (!envVal) return 1;
  const num = Number(envVal);
  if (isNaN(num) || num < 1 || !Number.isInteger(num)) {
    return 1;
  }
  return num;
}

export class RenderConcurrencyLimiter {
  private activeDraftIds = new Set<string>();
  private readonly maxConcurrent: number;

  constructor(maxConcurrent?: number | undefined) {
    this.maxConcurrent =
      typeof maxConcurrent === 'number' && maxConcurrent > 0 && Number.isInteger(maxConcurrent)
        ? maxConcurrent
        : parseEnvMaxConcurrentRenders(process.env['INFLOURA_MAX_CONCURRENT_RENDERS']);
  }

  public getActiveDraftIds(): Set<string> {
    return new Set(this.activeDraftIds);
  }

  public getActiveCount(): number {
    return this.activeDraftIds.size;
  }

  public getMaxConcurrent(): number {
    return this.maxConcurrent;
  }

  public isDraftActive(draftId: string): boolean {
    return this.activeDraftIds.has(draftId);
  }

  public tryAcquire(draftId: string): AcquireSlotResult {
    // 1. Same-draft collision takes strict precedence -> RENDER_IN_PROGRESS (HTTP 409)
    if (this.activeDraftIds.has(draftId)) {
      return { success: false, reason: 'RENDER_IN_PROGRESS' };
    }

    // 2. Global process-wide capacity check -> RENDER_CAPACITY_EXCEEDED (HTTP 503)
    if (this.activeDraftIds.size >= this.maxConcurrent) {
      return { success: false, reason: 'RENDER_CAPACITY_EXCEEDED' };
    }

    // 3. Slot acquired atomically on the current event-loop turn
    this.activeDraftIds.add(draftId);
    return { success: true };
  }

  public release(draftId: string): boolean {
    return this.activeDraftIds.delete(draftId);
  }

  public clear(): void {
    this.activeDraftIds.clear();
  }
}

export const defaultProcessLimiter = new RenderConcurrencyLimiter();

export interface ContentDraftRoutesOptions {
  orchestrator?: IReelMediaOrchestrator | undefined;
  videoRenderer?: IVideoRenderer | undefined;
  ttsProvider?: ITextToSpeechProvider | undefined;
  binaryResolver?: IFfmpegBinaryResolver | undefined;
  managedMediaDir?: string | undefined;
  platform?: NodeJS.Platform | (() => NodeJS.Platform) | undefined;
  concurrencyLimiter?: RenderConcurrencyLimiter | undefined;
  draftMediaMutex?: DraftMediaMutex | undefined;
  workspaceAuthService?: IWorkspaceAuthorizationService | undefined;
}

export const contentDraftRoutes = (
  repos: ApiRepositories,
  authenticator: IAuthenticator,
  options?: ContentDraftRoutesOptions
): FastifyPluginAsync => {
  const limiter = options?.concurrencyLimiter ?? defaultProcessLimiter;
  const mutex = options?.draftMediaMutex ?? defaultProcessDraftMediaMutex;

  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // GET /v1/content-drafts (P2: filterable, paginated, workspace-isolated listing)
    app.get(
      '/content-drafts',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: async (request, reply) => {
          const rawWsHeader = request.headers['x-workspace-id'];
          if (rawWsHeader !== undefined) {
            if (!options?.workspaceAuthService) {
              return reply.status(403).send({
                success: false,
                error: {
                  code: 'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
                  message: 'Workspace authorization service is not configured; workspace-scoped draft listing rejected.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            if (typeof rawWsHeader !== 'string' || rawWsHeader.trim().length === 0) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'INVALID_WORKSPACE_HEADER',
                  message: 'x-workspace-id header must be a non-empty string.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            try {
              const membership = await options.workspaceAuthService.assertWorkspaceAccess(
                request.identity!,
                rawWsHeader.trim(),
                'VIEWER'
              );
              request.workspaceContext = {
                workspaceId: membership.workspaceId,
                principalSubject: request.identity!.subject,
                role: membership.role,
              };
            } catch (err: unknown) {
              const message =
                err instanceof ForbiddenWorkspaceAccessError
                  ? err.message
                  : 'Forbidden: Insufficient workspace access permissions.';
              return reply.status(403).send({
                success: false,
                error: {
                  code: 'FORBIDDEN_WORKSPACE_ACCESS',
                  message,
                },
                timestamp: new Date().toISOString(),
              });
            }
          }
        },
        schema: {
          querystring: DraftListQuerySchema,
          response: {
            200: createApiResponseSchema(z.array(ContentDraftSchema)),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const workspaceIdFilter = request.workspaceContext?.workspaceId ?? null;
        const items = await repos.drafts.list({
          cycleId: request.query.cycleId,
          strategyId: request.query.strategyId,
          status: request.query.status,
          platform: request.query.platform,
          format: request.query.format,
          limit: request.query.limit,
          offset: request.query.offset,
          workspaceId: workspaceIdFilter,
        });
        return {
          success: true,
          data: items,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // GET /v1/content-drafts/:id
    app.get(
      '/content-drafts/:id',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: async (request, reply) => {
          const rawWsHeader = request.headers['x-workspace-id'];
          if (rawWsHeader !== undefined) {
            if (!options?.workspaceAuthService) {
              return reply.status(403).send({
                success: false,
                error: {
                  code: 'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
                  message: 'Workspace authorization service is not configured; workspace-scoped draft access rejected.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            if (typeof rawWsHeader !== 'string' || rawWsHeader.trim().length === 0) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'INVALID_WORKSPACE_HEADER',
                  message: 'x-workspace-id header must be a non-empty string.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            try {
              const membership = await options.workspaceAuthService.assertWorkspaceAccess(
                request.identity!,
                rawWsHeader.trim(),
                'VIEWER'
              );
              request.workspaceContext = {
                workspaceId: membership.workspaceId,
                principalSubject: request.identity!.subject,
                role: membership.role,
              };
            } catch (err: unknown) {
              const message =
                err instanceof ForbiddenWorkspaceAccessError
                  ? err.message
                  : 'Forbidden: Insufficient workspace access permissions.';
              return reply.status(403).send({
                success: false,
                error: {
                  code: 'FORBIDDEN_WORKSPACE_ACCESS',
                  message,
                },
                timestamp: new Date().toISOString(),
              });
            }
          }
        },
        schema: {
          params: DraftParamSchema,
          response: {
            200: createApiResponseSchema(ContentDraftSchema),
            400: createApiResponseSchema(z.null()),
            403: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        if (reply.sent) return;
        const item = await repos.drafts.getById(request.params.id);

        if (!item) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Content draft with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const draftWs = item.workspaceId ?? null;
        const callerWs = request.workspaceContext?.workspaceId ?? null;
        if (draftWs !== callerWs) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_WORKSPACE_ACCESS',
              message: `Content draft '${item.id}' does not belong to authorized workspace scope.`,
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

    // PATCH /v1/content-drafts/:id
    app.patch(
      '/content-drafts/:id',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: async (request, reply) => {
          const rawWsHeader = request.headers['x-workspace-id'];
          if (rawWsHeader !== undefined) {
            if (!options?.workspaceAuthService) {
              return reply.status(403).send({
                success: false,
                error: {
                  code: 'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
                  message: 'Workspace authorization service is not configured; workspace-scoped draft edit rejected.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            if (typeof rawWsHeader !== 'string' || rawWsHeader.trim().length === 0) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'INVALID_WORKSPACE_HEADER',
                  message: 'x-workspace-id header must be a single non-empty workspace identifier.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            const wsId = rawWsHeader.trim();
            try {
              const membership = await options.workspaceAuthService.assertWorkspaceAccess(
                request.identity!,
                wsId,
                'OPERATOR'
              );
              request.workspaceContext = {
                workspaceId: membership.workspaceId,
                principalSubject: request.identity!.subject,
                role: membership.role,
              };
            } catch (err: unknown) {
              if (err instanceof ForbiddenWorkspaceAccessError) {
                return reply.status(403).send({
                  success: false,
                  error: {
                    code: 'FORBIDDEN_WORKSPACE_ACCESS',
                    message: err.message,
                  },
                  timestamp: new Date().toISOString(),
                });
              }
              throw err;
            }
          }
        },
        schema: {
          params: DraftParamSchema,
          body: PatchContentDraftBodySchema,
          response: {
            200: createApiResponseSchema(PatchContentDraftResponseSchema),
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
        const bodyInput = request.body;

        if (
          bodyInput.body !== undefined &&
          bodyInput.content !== undefined &&
          bodyInput.body !== bodyInput.content
        ) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Cannot provide conflicting values for both "body" and "content".',
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (bodyInput.structuredContent !== undefined) {
          const sc = bodyInput.structuredContent;
          const invalidShape =
            !sc ||
            typeof sc !== 'object' ||
            Array.isArray(sc) ||
            Object.keys(sc).length === 0 ||
            ('beats' in sc &&
              (!Array.isArray(sc['beats']) ||
                sc['beats'].length === 0 ||
                !sc['beats'].every((b) => b && typeof b === 'object' && !Array.isArray(b)))) ||
            ('slides' in sc &&
              (!Array.isArray(sc['slides']) ||
                sc['slides'].length === 0 ||
                !sc['slides'].every((s) => s && typeof s === 'object' && !Array.isArray(s)))) ||
            ('bulletTakeaways' in sc &&
              (!Array.isArray(sc['bulletTakeaways']) ||
                sc['bulletTakeaways'].length === 0 ||
                !sc['bulletTakeaways'].every((t) => typeof t === 'string' && t.trim().length > 0)));

          if (invalidShape) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'INVALID_STRUCTURED_CONTENT',
                message: 'structuredContent must be a valid non-empty object matching draft schema expectations.',
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        const existing = await repos.drafts.getById(request.params.id);
        if (!existing) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Content draft with id '${request.params.id}' not found`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const draftWs = existing.workspaceId ?? null;
        const callerWs = request.workspaceContext?.workspaceId ?? null;
        if (draftWs !== callerWs) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN_WORKSPACE_ACCESS',
              message: `Content draft '${existing.id}' does not belong to authorized workspace scope.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const resolvedBody = bodyInput.body ?? bodyInput.content;
        const resolvedHook =
          bodyInput.hook === undefined
            ? undefined
            : typeof bodyInput.hook === 'string'
              ? { ...existing.hook, hookText: bodyInput.hook }
              : bodyInput.hook;

        const updates: Partial<
          Pick<
            ContentDraft,
            'title' | 'body' | 'caption' | 'hook' | 'callToAction' | 'hashtags' | 'visualSuggestions' | 'structuredContent'
          >
        > = {};
        const editedFields: string[] = [];

        if (bodyInput.title !== undefined) {
          updates.title = bodyInput.title;
          editedFields.push('title');
        }
        if (resolvedBody !== undefined) {
          updates.body = resolvedBody;
          editedFields.push('body');
        }
        if (bodyInput.caption !== undefined) {
          updates.caption = bodyInput.caption;
          editedFields.push('caption');
        }
        if (resolvedHook !== undefined) {
          updates.hook = resolvedHook;
          editedFields.push('hook');
        }
        if (bodyInput.callToAction !== undefined) {
          updates.callToAction = bodyInput.callToAction;
          editedFields.push('callToAction');
        }
        if (bodyInput.hashtags !== undefined) {
          updates.hashtags = bodyInput.hashtags;
          editedFields.push('hashtags');
        }
        if (bodyInput.visualSuggestions !== undefined) {
          updates.visualSuggestions = bodyInput.visualSuggestions;
          editedFields.push('visualSuggestions');
        }
        if (bodyInput.structuredContent !== undefined) {
          updates.structuredContent = bodyInput.structuredContent;
          editedFields.push('structuredContent');
        }

        const combinedCopyText = [
          updates.title ?? existing.title ?? '',
          updates.hook?.hookText ?? existing.hook.hookText,
          updates.body ?? existing.body,
          updates.caption ?? existing.caption ?? '',
          updates.callToAction ?? existing.callToAction ?? '',
        ].join('\n');

        const safetyCheck = validateDraftCopySafety(combinedCopyText);
        if (!safetyCheck.isValid) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'CLAIM_SAFETY_VIOLATION',
              message: `Edited draft failed claim-safety validation: ${safetyCheck.warnings.join(' ')}`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (!repos.drafts.editDraftAndSyncApprovalsAtomically) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'UNSUPPORTED_REPOSITORY',
              message: 'Atomic draft editing is not supported by current content draft repository.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        try {
          const result = await repos.drafts.editDraftAndSyncApprovalsAtomically({
            draftId: existing.id,
            updates,
            editedFields,
            editorSubject: identity.subject,
            computeHash: (mergedDraft, latestApprovalPayload) => {
              const rawVer = latestApprovalPayload?.['version'];
              const version =
                typeof rawVer === 'number' && Number.isInteger(rawVer) && rawVer > 0 ? rawVer : 1;
              const keywordTrigger =
                typeof latestApprovalPayload?.['keywordTrigger'] === 'string'
                  ? (latestApprovalPayload['keywordTrigger'] as string)
                  : undefined;

              const canonicalTitle = mergedDraft.title ?? '';
              const canonicalHookText = mergedDraft.hook.hookText;
              const canonicalPrimaryBody = mergedDraft.body;
              const canonicalCaption = mergedDraft.caption ?? '';
              const canonicalCta = mergedDraft.callToAction ?? '';
              const canonicalStructured = mergedDraft.structuredContent ?? {};

              const newHash = computeCanonicalApprovalHash({
                contentId: mergedDraft.id,
                version,
                title: canonicalTitle,
                hookText: canonicalHookText,
                primaryBody: canonicalPrimaryBody,
                caption: canonicalCaption,
                callToActionText: canonicalCta,
                keywordTrigger,
                structuredContent: canonicalStructured,
              });

              return {
                newHash,
                buildApprovalPayload: (existingPayload) => ({
                  ...existingPayload,
                  contentId: mergedDraft.id,
                  version,
                  title: canonicalTitle,
                  hookText: canonicalHookText,
                  primaryBody: canonicalPrimaryBody,
                  caption: canonicalCaption,
                  callToActionText: canonicalCta,
                  ...(keywordTrigger !== undefined ? { keywordTrigger } : {}),
                  structuredContent: canonicalStructured,
                }),
              };
            },
          });

          if (!result) {
            return reply.status(404).send({
              success: false,
              error: {
                code: 'NOT_FOUND',
                message: `Content draft with id '${request.params.id}' not found`,
              },
              timestamp: new Date().toISOString(),
            });
          }

          return {
            success: true,
            data: result,
            timestamp: new Date().toISOString(),
          };
        } catch (err: unknown) {
          const errName = err instanceof Error ? err.name : '';
          const errMsg = err instanceof Error ? err.message : String(err);
          if (errName === 'ImmutableDraftError' || errName === 'DraftEditConflictError') {
            return reply.status(409).send({
              success: false,
              error: {
                code: errName === 'ImmutableDraftError' ? 'IMMUTABLE_DRAFT' : 'CONFLICT',
                message: errMsg,
              },
              timestamp: new Date().toISOString(),
            });
          }
          if (errName === 'CorruptedDraftStructuredContentError') {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'INVALID_STRUCTURED_CONTENT',
                message: errMsg,
              },
              timestamp: new Date().toISOString(),
            });
          }
          throw err;
        }
      }
    );

    // POST /v1/content-drafts
    app.post(
      '/content-drafts',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: async (request, reply) => {
          const rawWsHeader = request.headers['x-workspace-id'];
          if (rawWsHeader !== undefined) {
            if (!options?.workspaceAuthService) {
              return reply.status(403).send({
                success: false,
                error: {
                  code: 'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
                  message: 'Workspace authorization service is not configured; workspace-scoped draft creation rejected.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            if (typeof rawWsHeader !== 'string' || rawWsHeader.trim().length === 0) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'INVALID_WORKSPACE_HEADER',
                  message: 'x-workspace-id header must be a non-empty string.',
                },
                timestamp: new Date().toISOString(),
              });
            }
            const guard = requireWorkspaceMembership(options.workspaceAuthService, 'OPERATOR');
            await guard(request, reply);
          }
        },
        schema: {
          body: CreateContentDraftInputSchema,
          response: {
            201: createApiResponseSchema(ContentDraftSchema),
            400: createApiResponseSchema(z.null()),
            403: z.object({
              success: z.boolean(),
              error: z.union([z.string(), z.object({ code: z.string(), message: z.string() })]),
              timestamp: z.string(),
            }),
          },
        },
      },
      async (request, reply) => {
        const fullText = `${request.body.hook?.hookText || ''}\n${request.body.body || ''}\n${request.body.callToAction || ''}`;
        const safetyCheck = validateDraftCopySafety(fullText);
        if (!safetyCheck.isValid) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'CLAIM_SAFETY_VIOLATION',
              message: 'Draft contains prohibited superlative claims or unverified customer testimonials.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        // Workspace ID is derived strictly from verified workspaceContext; untrusted body workspaceId is omitted/ignored.
        const created = await repos.drafts.create({
          ...request.body,
          workspaceId: request.workspaceContext?.workspaceId ?? null,
        });

        return reply.status(201).send({
          success: true,
          data: created,
          timestamp: new Date().toISOString(),
        });
      }
    );

    // POST /v1/content-drafts/:id/render-reel (Step 54.5)
    app.post(
      '/content-drafts/:id/render-reel',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        schema: {
          params: DraftParamSchema,
          response: {
            200: createApiResponseSchema(ContentDraftSchema),
            400: createApiResponseSchema(z.null()),
            404: createApiResponseSchema(z.null()),
            409: createApiResponseSchema(z.null()),
            500: createApiResponseSchema(z.null()),
            503: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
        const draftId = request.params.id;

        // 1. Process-wide render concurrency control:
        // Same-draft collision (409) is strictly evaluated before capacity limit (503).
        const acquireResult = limiter.tryAcquire(draftId);
        if (!acquireResult.success) {
          if (acquireResult.reason === 'RENDER_IN_PROGRESS') {
            return reply.status(409).send({
              success: false,
              error: {
                code: 'RENDER_IN_PROGRESS',
                message: `A reel render is already in progress for draft "${draftId}". Please await completion before triggering a new render.`,
              },
              timestamp: new Date().toISOString(),
            });
          } else {
            return reply.status(503).send({
              success: false,
              error: {
                code: 'RENDER_CAPACITY_EXCEEDED',
                message: `Maximum concurrent render capacity (${limiter.getMaxConcurrent()}) reached. Please retry once active renders complete.`,
              },
              timestamp: new Date().toISOString(),
            });
          }
        }

        let slotAcquired = true;
        let releaseMutex: (() => void) | null = null;

        try {
          // 1b. Shared per-draft mutex acquisition with slot-leak protection
          try {
            releaseMutex = await mutex.acquire(draftId, 30_000);
          } catch (err: any) {
            limiter.release(draftId);
            slotAcquired = false;
            request.log.error({ err, draftId }, 'DraftMediaMutex acquisition failed');
            return reply.status(503).send({
              success: false,
              error: {
                code: 'RENDER_MUTEX_TIMEOUT',
                message: `Failed to acquire render lock for draft "${draftId}": ${err.message || String(err)}`,
              },
              timestamp: new Date().toISOString(),
            });
          }

          // 2. Fetch target draft
        const draft = await repos.drafts.getById(draftId);
        if (!draft) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Content draft with id '${draftId}' was not found.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 2b. Pre-render draft-status gating
        if (draft.status === 'PUBLISHED' || draft.status === 'EXECUTING') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'INVALID_DRAFT_STATUS',
              message: `Cannot render reel for draft "${draftId}" in "${draft.status}" state. Draft is immutable.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (draft.status === 'CANCELLED') {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'INVALID_DRAFT_STATUS',
              message: `Cannot render reel for cancelled draft "${draftId}".`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (draft.status === 'APPROVED') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'DRAFT_ALREADY_APPROVED',
              message: `Draft "${draftId}" is already approved. Request a revision or reject the approval before re-rendering.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const permittedStatuses: string[] = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];
        if (!permittedStatuses.includes(draft.status)) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'INVALID_DRAFT_STATUS',
              message: `Cannot render reel for draft "${draftId}" with status "${draft.status}".`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 3. Format validation: must be SHORT_VIDEO_SCRIPT
        if (draft.format !== 'SHORT_VIDEO_SCRIPT') {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'INVALID_DRAFT_FORMAT',
              message: `Draft format is "${draft.format}". Only "SHORT_VIDEO_SCRIPT" drafts can be rendered into video reels.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 4. Script validation: must contain spoken text
        const scriptText = (draft.body || '').trim() || (draft.hook?.hookText || '').trim();
        if (!scriptText) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'EMPTY_SCRIPT',
              message: 'Draft contains no valid script text in body or hook.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 5. Build or resolve orchestrator
        let orchestrator = options?.orchestrator;
        if (!orchestrator) {
          // Resolve offline-first TTS provider
          let ttsProvider = options?.ttsProvider;
          if (!ttsProvider) {
            const isMockRequested = process.env.INFLOURA_MOCK_MEDIA === 'true';
            if (isMockRequested) {
              ttsProvider = new MockTextToSpeechProvider();
            } else {
              const currentPlatform =
                typeof options?.platform === 'function'
                  ? options.platform()
                  : (options?.platform ?? process.platform);

              if (currentPlatform === 'win32') {
                ttsProvider = new WindowsSapiTextToSpeechProvider();
              } else {
                return reply.status(503).send({
                  success: false,
                  error: {
                    code: 'TTS_PROVIDER_UNAVAILABLE',
                    message:
                      'Offline text-to-speech provider is unavailable on this host platform. Speech synthesis requires Windows SAPI or an explicitly configured offline TTS provider.',
                  },
                  timestamp: new Date().toISOString(),
                });
              }
            }
          }

          let renderer = options?.videoRenderer;
          if (!renderer) {
            const isMockRequested = process.env.INFLOURA_MOCK_MEDIA === 'true';
            if (isMockRequested) {
              renderer = {
                rendererName: 'ffmpeg',
                isAvailable: true,
                isMock: false,
                render: async (renderInput) => {
                  const outPath =
                    renderInput.outputFilePath ||
                    path.resolve('./.infloura/assets/reels/mock_reel.mp4');
                  await fs.mkdir(path.dirname(outPath), { recursive: true });
                  const buf = createSyntheticMp4Buffer({
                    durationSeconds: (renderInput.durationMs || 3000) / 1000,
                    width: renderInput.canvas?.width || 1080,
                    height: renderInput.canvas?.height || 1920,
                  });
                  await fs.writeFile(outPath, buf);
                  const hash = crypto.createHash('sha256').update(buf).digest('hex');
                  return {
                    outputFilePath: outPath,
                    format: 'mp4',
                    durationMs: renderInput.durationMs || 3000,
                    fileSizeBytes: buf.length,
                    dimensions: {
                      width: renderInput.canvas?.width || 1080,
                      height: renderInput.canvas?.height || 1920,
                    },
                    fps: renderInput.canvas?.fps || 30,
                    codecs: { video: 'h264', audio: 'aac' },
                    renderedAt: new Date().toISOString(),
                    rendererName: 'ffmpeg',
                    isMock: false,
                    sha256Hash: hash,
                  };
                },
              };
            } else {
              const resolver = options?.binaryResolver ?? new FfmpegBinaryResolver();
              let binariesAvailable = false;
              try {
                const resolved = await resolver.resolveBinaries();
                binariesAvailable = Boolean(resolved?.ffmpegPath && resolved?.ffprobePath);
              } catch {
                binariesAvailable = false;
              }
              if (!binariesAvailable) {
                return reply.status(503).send({
                  success: false,
                  error: {
                    code: 'FFMPEG_UNAVAILABLE',
                    message:
                      'FFmpeg binary not found on host. Video rendering requires FFmpeg installed in system PATH or configured via FFMPEG_PATH.',
                  },
                  timestamp: new Date().toISOString(),
                });
              }
              renderer = new FfmpegVideoRenderer({ binaryResolver: resolver });
            }
          }

          const managedMediaDir = options?.managedMediaDir || process.env.INFLOURA_MANAGED_MEDIA_DIR;
          orchestrator = new ReelMediaOrchestrator({
            ttsProvider,
            videoRenderer: renderer,
            draftsRepo: repos.drafts,
            ...(managedMediaDir ? { managedMediaDir } : {}),
          });
        }

        // 5.5. Capture any active PENDING approval before render-reel invalidates it
        const priorPendingApprovals = repos.approvals
          ? await repos.approvals.list({ draftId, status: 'PENDING' })
          : [];
        const priorPendingApproval = priorPendingApprovals[0] ?? null;

        // 6. Execute orchestration
        await orchestrator.orchestrateReel({
          draftId,
          script: scriptText,
          overwriteExisting: true,
        });

        let updatedDraft = await repos.drafts.getById(draftId);
        if (!updatedDraft) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Content draft with id '${draftId}' was not found after render.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 7. Re-issue a PENDING successor approval bound to the newly rendered mediaAsset
        // so human review & waiting cycles can continue cleanly without stranding the draft.
        if (priorPendingApproval && updatedDraft.mediaAsset && repos.approvals) {
          const priorPayload = (priorPendingApproval.payload || {}) as Record<string, unknown>;
          const priorStructured =
            priorPayload['structuredContent'] &&
            typeof priorPayload['structuredContent'] === 'object' &&
            !Array.isArray(priorPayload['structuredContent'])
              ? (priorPayload['structuredContent'] as Record<string, unknown>)
              : {};
          const mergedStructured = {
            ...priorStructured,
            mediaAsset: updatedDraft.mediaAsset,
          };
          const contentId =
            typeof priorPayload['contentId'] === 'string' && priorPayload['contentId']
              ? priorPayload['contentId']
              : draftId;
          const version =
            typeof priorPayload['version'] === 'number' ? priorPayload['version'] : 1;
          const title =
            typeof priorPayload['title'] === 'string' && priorPayload['title']
              ? priorPayload['title']
              : updatedDraft.hook?.hookText || '';
          const hookText =
            typeof priorPayload['hookText'] === 'string' && priorPayload['hookText']
              ? priorPayload['hookText']
              : updatedDraft.hook?.hookText || '';
          const primaryBody =
            typeof priorPayload['primaryBody'] === 'string' && priorPayload['primaryBody']
              ? priorPayload['primaryBody']
              : updatedDraft.body || '';
          const caption =
            typeof priorPayload['caption'] === 'string' ? priorPayload['caption'] : '';
          const callToActionText =
            typeof priorPayload['callToActionText'] === 'string' && priorPayload['callToActionText']
              ? priorPayload['callToActionText']
              : updatedDraft.callToAction || '';
          const keywordTrigger =
            typeof priorPayload['keywordTrigger'] === 'string' && priorPayload['keywordTrigger'].length > 0
              ? priorPayload['keywordTrigger']
              : undefined;

          const canonicalHash = computeCanonicalApprovalHash({
            contentId,
            version,
            title,
            hookText,
            primaryBody,
            caption,
            callToActionText,
            keywordTrigger,
            structuredContent: mergedStructured,
          });

          const mergedPayload = {
            ...priorPayload,
            contentId,
            version,
            platform: updatedDraft.platform,
            channel: priorPayload['channel'] || updatedDraft.platform,
            format: updatedDraft.format,
            title,
            hookText,
            primaryBody,
            caption,
            callToActionText,
            ...(keywordTrigger ? { keywordTrigger } : {}),
            mediaAsset: updatedDraft.mediaAsset,
            structuredContent: mergedStructured,
          };

          const cycleSqlite = (repos.cycles as { sqlite?: { prepare: (sql: string) => any } } | undefined)?.sqlite;
          const waitingCycles = repos.cycles
            ? await repos.cycles.listCycles({ state: 'WAITING_FOR_APPROVAL' })
            : [];
          const affectedCycles = waitingCycles.filter(
            (c) => Array.isArray(c.approvalRequestIds) && c.approvalRequestIds.includes(priorPendingApproval.id)
          );

          const successor = await repos.approvals.executeTransaction(async (txRepo: IApprovalRepository) => {
            const created = await txRepo.create({
              draftId,
              actionType: priorPendingApproval.actionType,
              payload: mergedPayload,
              payloadHash: canonicalHash,
              status: 'PENDING',
            });

            await txRepo.appendAuditEntry({
              approvalId: created.id,
              previousStatus: 'NONE',
              newStatus: 'PENDING',
              actor: 'SYSTEM',
              metadata: {
                reason: 'Auto-recreated pending approval after Reel media render',
                supersededApprovalId: priorPendingApproval.id,
                mediaAssetId: updatedDraft!.mediaAsset!.assetId,
                payloadHash: canonicalHash,
              },
            });

            const syncedDraft = await repos.drafts.updateContent(draftId, {
              payloadHash: canonicalHash,
            });
            if (syncedDraft) {
              updatedDraft = syncedDraft;
            }

            if (cycleSqlite) {
              for (const c of affectedCycles) {
                const updatedApprovalIds = [
                  ...c.approvalRequestIds.filter((aid) => aid !== priorPendingApproval.id),
                  created.id,
                ];
                cycleSqlite
                  .prepare('UPDATE marketing_cycles SET approval_request_ids = ? WHERE id = ? AND state = ?')
                  .run(JSON.stringify(updatedApprovalIds), c.id, 'WAITING_FOR_APPROVAL');
              }
            }

            return created;
          });

          if (!cycleSqlite && repos.cycles?.maintenanceUpdateCycleStateUnfenced) {
            for (const c of affectedCycles) {
              const updatedApprovalIds = [
                ...c.approvalRequestIds.filter((aid) => aid !== priorPendingApproval.id),
                successor.id,
              ];
              await repos.cycles.maintenanceUpdateCycleStateUnfenced(c.id, 'WAITING_FOR_APPROVAL', {
                approvalRequestIds: updatedApprovalIds,
              });
            }
          }
        }

        return reply.status(200).send({
          success: true,
          data: updatedDraft,
          timestamp: new Date().toISOString(),
        });
      } catch (err: any) {
        request.log.error({ err, draftId }, 'Reel orchestration failed');
        if (err.code === 'CONCURRENCY_CONFLICT' || err.name === 'DraftConcurrencyConflictError') {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'RENDER_IN_PROGRESS',
              message: `A reel render is already in progress or conflicting for draft "${draftId}".`,
            },
            timestamp: new Date().toISOString(),
          });
        }
        return reply.status(500).send({
          success: false,
          error: {
            code: 'RENDER_FAILED',
            message: `Reel orchestration failed: ${err.message || String(err)}`,
          },
          timestamp: new Date().toISOString(),
        });
      } finally {
        try {
          releaseMutex?.();
        } finally {
          if (slotAcquired) {
            limiter.release(draftId);
          }
        }
      }
      }
    );
  };
};
