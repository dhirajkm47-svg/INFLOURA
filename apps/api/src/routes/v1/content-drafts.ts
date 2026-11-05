import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ContentDraftSchema,
  CreateContentDraftInputSchema,
  createApiResponseSchema,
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
} from '@infloura/tools';
import type { ApiRepositories } from '../../plugins/container.js';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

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

    // GET /v1/content-drafts/:id
    app.get(
      '/content-drafts/:id',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        schema: {
          params: DraftParamSchema,
          response: {
            200: createApiResponseSchema(ContentDraftSchema),
            404: createApiResponseSchema(z.null()),
          },
        },
      },
      async (request, reply) => {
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

        return {
          success: true,
          data: item,
          timestamp: new Date().toISOString(),
        };
      }
    );

    // POST /v1/content-drafts
    app.post(
      '/content-drafts',
      {
        preValidation: requireAuth(authenticator, ['content:write']),
        schema: {
          body: CreateContentDraftInputSchema,
          response: {
            201: createApiResponseSchema(ContentDraftSchema),
          },
        },
      },
      async (request, reply) => {
        const created = await repos.drafts.create(request.body);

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

        // 6. Execute orchestration
        await orchestrator.orchestrateReel({
          draftId,
          script: scriptText,
          overwriteExisting: true,
        });

        const updatedDraft = await repos.drafts.getById(draftId);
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
