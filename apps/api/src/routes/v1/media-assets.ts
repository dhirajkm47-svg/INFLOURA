import type { Readable } from 'node:stream';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  InitiateMediaAssetUploadInputSchema,
  LinkProjectAssetInputSchema,
  MediaAssetStatusSchema,
  type MediaAsset,
  type PublicMediaAssetDto,
} from '@infloura/schemas';
import {
  SqliteMediaAssetRepository,
  SqliteVideoProjectRepository,
  MissingWorkspaceQuotaError,
  WorkspaceStorageQuotaExceededError,
  WorkspaceConcurrentUploadsExceededError,
  MediaAssetNotFoundError,
  MediaAssetIdempotencyConflictError,
  MediaAssetStateConflictError,
  UploadAttemptFencedError,
  MediaAssetDeletionBlockedError,
  VideoProjectNotFoundError,
  type DatabaseInstance,
  type IMediaAssetRepository,
  type IVideoProjectRepository,
} from '@infloura/database';
import {
  UploadIngestionCoordinator,
  MediaAssetReconciler,
  MediaValidationRunner,
  ActiveUploadWriterRegistry,
  LocalFilesystemMediaObjectStore,
  DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS,
  MediaStorageSecurityError,
  MediaStorageStructureError,
  MediaUploadSizeExceededError,
  MediaUploadSizeMismatchError,
  MediaUploadAbortedError,
  MediaObjectAlreadyExistsError,
  SourceMediaSignatureError,
  SourceMediaPolicyViolationError,
  type IReconcilableMediaObjectStore,
} from '@infloura/tools';
import {
  requireAuth,
  requireWorkspaceMembership,
  type IAuthenticator,
  type IWorkspaceAuthorizationService,
  type WorkspaceRole,
} from '../../security/index.js';
import { computeCanonicalRequestHash } from './video-projects.js';
import { streamStoredObjectReply } from './media-stream-helper.js';

const IDEMPOTENCY_KEY_REGEX = /^[a-zA-Z0-9._-]{8,128}$/;

const AssetIdParamSchema = z.object({
  assetId: z.string().min(1).max(190),
});

const ProjectIdParamSchema = z.object({
  projectId: z.string().min(1).max(190),
});

export function toPublicMediaAssetDto(asset: MediaAsset): PublicMediaAssetDto {
  return {
    id: asset.id,
    workspaceId: asset.workspaceId,
    status: asset.status,
    storageState: asset.storageState,
    mediaKind: asset.mediaKind,
    originalFilename: asset.originalFilename,
    declaredMimeType: asset.declaredMimeType,
    detectedMimeType: asset.detectedMimeType ?? null,
    sha256Hex: asset.sha256Hex ?? null,
    expectedSizeBytes: asset.expectedSizeBytes,
    actualSizeBytes: asset.actualSizeBytes ?? null,
    uploadExpiresAt: asset.uploadExpiresAt,
    validationAttempts: asset.validationAttempts,
    metadataJson: asset.metadataJson ?? null,
    rejectionReason: asset.rejectionReason ?? null,
    objectDeletedAt: asset.objectDeletedAt ?? null,
    createdBy: asset.createdBy,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  };
}

export interface MediaAssetRoutesOptions {
  workspaceAuthService?: IWorkspaceAuthorizationService | undefined;
  dbInstance?: DatabaseInstance | undefined;
  assetRepo?: IMediaAssetRepository | undefined;
  projectRepo?: IVideoProjectRepository | undefined;
  store?: IReconcilableMediaObjectStore | undefined;
  writerRegistry?: ActiveUploadWriterRegistry | undefined;
  coordinator?: UploadIngestionCoordinator | undefined;
  reconciler?: MediaAssetReconciler | undefined;
  validationRunner?: MediaValidationRunner | undefined;
  managedMediaDir?: string | undefined;
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string
) {
  return reply.status(statusCode).send({
    success: false,
    error: { code, message },
    timestamp: new Date().toISOString(),
  });
}

function mapMediaAssetDomainError(reply: FastifyReply, err: unknown) {
  if (err instanceof MediaAssetNotFoundError) {
    return sendError(reply, 404, 'MEDIA_ASSET_NOT_FOUND', err.message);
  }
  if (err instanceof VideoProjectNotFoundError) {
    return sendError(reply, 404, 'VIDEO_PROJECT_NOT_FOUND', err.message);
  }
  if (err instanceof MissingWorkspaceQuotaError) {
    return sendError(reply, 422, 'MISSING_WORKSPACE_QUOTA', err.message);
  }
  if (err instanceof WorkspaceStorageQuotaExceededError) {
    return sendError(reply, 422, 'WORKSPACE_STORAGE_QUOTA_EXCEEDED', err.message);
  }
  if (err instanceof WorkspaceConcurrentUploadsExceededError) {
    return sendError(reply, 429, 'WORKSPACE_CONCURRENT_UPLOADS_EXCEEDED', err.message);
  }
  if (err instanceof MediaAssetIdempotencyConflictError) {
    return sendError(reply, 409, 'IDEMPOTENCY_KEY_CONFLICT', err.message);
  }
  if (err instanceof MediaAssetStateConflictError) {
    return sendError(reply, 409, 'MEDIA_ASSET_STATE_CONFLICT', err.message);
  }
  if (err instanceof UploadAttemptFencedError) {
    return sendError(reply, 409, 'UPLOAD_ATTEMPT_FENCED', err.message);
  }
  if (err instanceof MediaAssetDeletionBlockedError) {
    return sendError(reply, 409, 'MEDIA_ASSET_DELETION_BLOCKED', err.message);
  }
  if (err instanceof MediaObjectAlreadyExistsError) {
    return sendError(reply, 409, 'MEDIA_OBJECT_ALREADY_EXISTS', err.message);
  }
  if (err instanceof MediaUploadSizeExceededError) {
    return sendError(reply, 413, 'UPLOAD_SIZE_EXCEEDED', err.message);
  }
  if (err instanceof MediaUploadSizeMismatchError) {
    return sendError(reply, 422, 'UPLOAD_SIZE_MISMATCH', err.message);
  }
  if (err instanceof SourceMediaSignatureError) {
    return sendError(reply, 422, 'INVALID_MEDIA_SIGNATURE', err.message);
  }
  if (err instanceof SourceMediaPolicyViolationError) {
    return sendError(reply, 422, 'MEDIA_POLICY_VIOLATION', err.message);
  }
  if (err instanceof MediaUploadAbortedError) {
    return sendError(reply, 408, 'UPLOAD_ABORTED', err.message);
  }
  if (err instanceof MediaStorageSecurityError || err instanceof MediaStorageStructureError) {
    return sendError(reply, 400, 'INVALID_MEDIA_STORAGE_REQUEST', err.message);
  }
  throw err;
}

export const mediaAssetRoutes = (
  authenticator: IAuthenticator,
  options: MediaAssetRoutesOptions = {}
): FastifyPluginAsync => {
  const assetRepo =
    options.assetRepo ??
    (options.dbInstance ? new SqliteMediaAssetRepository(options.dbInstance) : undefined);
  const projectRepo =
    options.projectRepo ??
    (options.dbInstance ? new SqliteVideoProjectRepository(options.dbInstance) : undefined);

  const store =
    options.store ??
    (options.managedMediaDir
      ? new LocalFilesystemMediaObjectStore({ rootDir: options.managedMediaDir })
      : undefined);

  const writerRegistry = options.writerRegistry ?? new ActiveUploadWriterRegistry();

  const coordinator =
    options.coordinator ??
    (assetRepo && store
      ? new UploadIngestionCoordinator({
          assetRepo,
          store,
          writerRegistry,
        })
      : undefined);

  const reconciler =
    options.reconciler ??
    (assetRepo && store
      ? new MediaAssetReconciler({
          assetRepo,
          store,
          writerRegistry,
        })
      : undefined);

  const validationRunner =
    options.validationRunner ??
    (assetRepo && store
      ? new MediaValidationRunner({
          assetRepo,
          store,
        })
      : undefined);

  const requireWorkspaceGuard = (minimumRole: WorkspaceRole) => {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      if (!options.workspaceAuthService || !assetRepo) {
        sendError(
          reply,
          503,
          'WORKSPACE_AUTHORIZATION_UNAVAILABLE',
          'Media asset authorization or persistence service is not configured.'
        );
        return;
      }
      const guard = requireWorkspaceMembership(options.workspaceAuthService, minimumRole);
      await guard(request, reply);
    };
  };

  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 0. GET /v1/media-assets — Workspace-scoped media library listing + storage quota summary
    app.get(
      '/media-assets',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          querystring: z.object({ status: MediaAssetStatusSchema.optional() }),
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const [assets, quota] = await Promise.all([
          assetRepo!.listByWorkspace(ws.workspaceId, request.query.status),
          assetRepo!.getWorkspaceQuota(ws.workspaceId),
        ]);

        return reply.status(200).send({
          success: true,
          data: {
            assets: assets.map(toPublicMediaAssetDto),
            quota: quota ?? null,
          },
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 1. POST /v1/media-assets/uploads — Initiate upload & reserve quota
    app.post(
      '/media-assets/uploads',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          body: InitiateMediaAssetUploadInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const rawKey = request.headers['idempotency-key'];
        if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey.trim())) {
          return sendError(
            reply,
            400,
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key header is required and must match /^[a-zA-Z0-9._-]{8,128}$/.'
          );
        }

        const idempotencyKey = rawKey.trim();
        const requestHash = computeCanonicalRequestHash(request.body);

        try {
          const result = await assetRepo!.initiateUpload({
            workspaceId: ws.workspaceId,
            mediaKind: request.body.mediaKind,
            originalFilename: request.body.originalFilename,
            declaredMimeType: request.body.declaredMimeType,
            expectedSizeBytes: request.body.expectedSizeBytes,
            idempotencyKey,
            requestHash,
            createdBy: ws.principalSubject,
          });

          return reply.status(result.idempotentReplay ? 200 : 201).send({
            success: true,
            data: {
              asset: toPublicMediaAssetDto(result.asset),
              quota: result.quota,
              idempotentReplay: result.idempotentReplay,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapMediaAssetDomainError(reply, err);
        }
      }
    );

    // 2. PUT /v1/media-assets/uploads/:assetId/content — Scoped raw streaming upload
    await app.register(async (uploadScope) => {
      // Scoped to this upload route only: pass raw Readable stream through without buffering
      uploadScope.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
        done(null, payload);
      });

      const scopedApp = uploadScope.withTypeProvider<ZodTypeProvider>();
      scopedApp.put(
        '/media-assets/uploads/:assetId/content',
        {
          bodyLimit: DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS.maxVideoBytes + 65_536,
          preValidation: requireAuth(authenticator, ['content:write']),
          preHandler: requireWorkspaceGuard('OPERATOR'),
          schema: {
            params: AssetIdParamSchema,
          },
        },
        async (request, reply) => {
          const ws = request.workspaceContext;
          if (!ws) {
            return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
          }
          if (!coordinator) {
            return sendError(
              reply,
              503,
              'MEDIA_STORAGE_UNAVAILABLE',
              'Media storage coordinator is not configured.'
            );
          }

          const contentType = request.headers['content-type'];
          if (
            typeof contentType !== 'string' ||
            !contentType.toLowerCase().startsWith('application/octet-stream')
          ) {
            return sendError(
              reply,
              415,
              'UNSUPPORTED_MEDIA_TYPE',
              'Content-Type must be application/octet-stream for binary media upload.'
            );
          }

          const stream = request.body as Readable | undefined;
          if (!stream || typeof stream.pipe !== 'function') {
            return sendError(
              reply,
              400,
              'INVALID_UPLOAD_STREAM',
              'Expected raw binary Readable stream for upload content.'
            );
          }

          const abortController = new AbortController();
          const onRawClose = () => {
            if (!request.raw.complete && !abortController.signal.aborted) {
              abortController.abort(new Error('Client disconnected during upload.'));
            }
          };
          request.raw.on('close', onRawClose);

          try {
            let asset = await coordinator.executeUploadPut({
              assetId: request.params.assetId,
              workspaceId: ws.workspaceId,
              stream,
              actorSubject: ws.principalSubject,
              signal: abortController.signal,
            });

            if (asset.status === 'VALIDATION_PENDING' && validationRunner) {
              const validated = await validationRunner.validatePendingAsset(
                asset.id,
                ws.workspaceId,
                ws.principalSubject,
                abortController.signal
              );
              if (validated) {
                asset = validated;
              }
              if (asset.status === 'REJECTED' && reconciler) {
                await reconciler.reconcilePendingPurges(10);
                const latest = await assetRepo!.getByIdInWorkspace(asset.id, ws.workspaceId);
                if (latest) {
                  asset = latest;
                }
              }
            }

            return reply.status(200).send({
              success: true,
              data: toPublicMediaAssetDto(asset),
              timestamp: new Date().toISOString(),
            });
          } catch (err: unknown) {
            return mapMediaAssetDomainError(reply, err);
          } finally {
            request.raw.off('close', onRawClose);
          }
        }
      );
    });

    // 3. GET /v1/media-assets/:assetId — Workspace-scoped retrieval
    app.get(
      '/media-assets/:assetId',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: AssetIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        const asset = await assetRepo!.getByIdInWorkspace(request.params.assetId, ws.workspaceId);
        if (!asset) {
          return sendError(
            reply,
            404,
            'MEDIA_ASSET_NOT_FOUND',
            `Media asset "${request.params.assetId}" not found in workspace "${ws.workspaceId}".`
          );
        }

        return reply.status(200).send({
          success: true,
          data: toPublicMediaAssetDto(asset),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 3b. GET /v1/media-assets/:assetId/content — Range-enabled streaming for validated media assets
    app.get(
      '/media-assets/:assetId/content',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: AssetIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }
        if (!store) {
          return sendError(reply, 503, 'MEDIA_STORAGE_UNAVAILABLE', 'Media object storage is not configured.');
        }

        const asset = await assetRepo!.getByIdInWorkspace(request.params.assetId, ws.workspaceId);
        if (!asset) {
          return sendError(
            reply,
            404,
            'MEDIA_ASSET_NOT_FOUND',
            `Media asset "${request.params.assetId}" not found in workspace "${ws.workspaceId}".`
          );
        }
        if (asset.status !== 'VALIDATED' || asset.storageState !== 'COMMITTED' || !asset.storageKey) {
          return sendError(
            reply,
            409,
            'MEDIA_ASSET_NOT_READY',
            `Media asset "${request.params.assetId}" is not in VALIDATED+COMMITTED state.`
          );
        }

        const q = request.query as { download?: string | undefined };
        return streamStoredObjectReply({
          request,
          reply,
          store,
          objectKey: asset.storageKey,
          contentType: asset.detectedMimeType ?? asset.declaredMimeType ?? 'application/octet-stream',
          filename: asset.originalFilename,
          download: q?.download === '1' || q?.download === 'true',
          missingCode: 'MEDIA_ASSET_OBJECT_MISSING',
          missingMessage: 'Committed media asset object is missing from storage.',
        });
      }
    );

    // 4. DELETE /v1/media-assets/:assetId — Idempotent deletion & verified purge
    app.delete(
      '/media-assets/:assetId',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: AssetIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const result = await assetRepo!.requestDeleteAsset(
            request.params.assetId,
            ws.workspaceId,
            ws.principalSubject
          );

          let finalAsset = result.asset;
          if (result.purgeRequired && reconciler) {
            await reconciler.reconcilePendingPurges(10);
            const refreshed = await assetRepo!.getByIdInWorkspace(request.params.assetId, ws.workspaceId);
            if (refreshed) {
              finalAsset = refreshed;
            }
          }

          return reply.status(200).send({
            success: true,
            data: {
              asset: toPublicMediaAssetDto(finalAsset),
              alreadyDeleted: result.alreadyDeleted,
            },
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapMediaAssetDomainError(reply, err);
        }
      }
    );

    // 5. GET /v1/video-projects/:projectId/assets — Workspace-scoped project asset listing
    app.get(
      '/video-projects/:projectId/assets',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        preHandler: requireWorkspaceGuard('VIEWER'),
        schema: {
          params: ProjectIdParamSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        if (projectRepo) {
          const project = await projectRepo.getByIdInWorkspace(request.params.projectId, ws.workspaceId);
          if (!project) {
            return sendError(
              reply,
              404,
              'VIDEO_PROJECT_NOT_FOUND',
              `Video project "${request.params.projectId}" not found in workspace "${ws.workspaceId}".`
            );
          }
        }

        const items = await assetRepo!.listAssetsByProject(request.params.projectId, ws.workspaceId);
        return reply.status(200).send({
          success: true,
          data: items.map((item) => ({
            videoProjectId: item.videoProjectId,
            assetId: item.assetId,
            workspaceId: item.workspaceId,
            role: item.role,
            sortOrder: item.sortOrder,
            createdAt: item.createdAt,
            asset: toPublicMediaAssetDto(item.asset),
          })),
          timestamp: new Date().toISOString(),
        });
      }
    );

    // 6. POST /v1/video-projects/:projectId/assets — Link validated asset to project
    app.post(
      '/video-projects/:projectId/assets',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        preHandler: requireWorkspaceGuard('OPERATOR'),
        schema: {
          params: ProjectIdParamSchema,
          body: LinkProjectAssetInputSchema,
        },
      },
      async (request, reply) => {
        const ws = request.workspaceContext;
        if (!ws) {
          return sendError(reply, 403, 'MISSING_WORKSPACE_CONTEXT', 'Verified workspace context is required.');
        }

        try {
          const linked = await assetRepo!.linkAssetToProject({
            videoProjectId: request.params.projectId,
            assetId: request.body.assetId,
            workspaceId: ws.workspaceId,
            role: request.body.role,
            sortOrder: request.body.sortOrder,
          });

          return reply.status(201).send({
            success: true,
            data: linked,
            timestamp: new Date().toISOString(),
          });
        } catch (err: unknown) {
          return mapMediaAssetDomainError(reply, err);
        }
      }
    );
  };
};
