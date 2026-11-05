import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ApplicationContext } from '@infloura/tools';
import type { ApiRepositories } from '../../plugins/container.js';
import {
  requireAuth,
  attachCorrelationId,
  hasAllScopes,
  type IAuthenticator,
  MediaTicketService,
  type IMediaTicketService,
  sanitizeLogUrl,
} from '../../security/index.js';

const MediaParamSchema = z.object({
  filename: z.string().min(1),
});

const MediaQuerySchema = z.object({
  ticket: z.string().optional(),
});

const VALID_MEDIA_FILENAME_PATTERN = /^ast_reel_[a-zA-Z0-9_\-\.]+\.mp4$/;

export interface MediaRoutesOptions {
  ticketService?: IMediaTicketService | undefined;
  managedMediaDir?: string | undefined;
}

export const mediaRoutes = (
  contextOrRepos: ApplicationContext | ApiRepositories,
  authenticator: IAuthenticator,
  customTicketServiceOrOptions?: IMediaTicketService | MediaRoutesOptions,
  legacyManagedMediaDir?: string
): FastifyPluginAsync => {
  const repos: ApiRepositories =
    'repositories' in contextOrRepos ? (contextOrRepos as ApplicationContext).repositories : contextOrRepos;

  let ticketService: IMediaTicketService;
  let resolvedManagedMediaDir: string | undefined;

  if (
    customTicketServiceOrOptions &&
    typeof (customTicketServiceOrOptions as any).createTicket === 'function'
  ) {
    ticketService = customTicketServiceOrOptions as IMediaTicketService;
    resolvedManagedMediaDir = legacyManagedMediaDir;
  } else {
    const opts = customTicketServiceOrOptions as MediaRoutesOptions | undefined;
    ticketService = opts?.ticketService || new MediaTicketService();
    resolvedManagedMediaDir = opts?.managedMediaDir || legacyManagedMediaDir;
  }

  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    const handler = async (
      request: any,
      reply: any,
      isHead: boolean
    ) => {
      const filename = request.params.filename;

      // 1. Filename validation & Path-traversal defense
      if (
        !VALID_MEDIA_FILENAME_PATTERN.test(filename) ||
        filename.includes('..') ||
        filename.includes('/') ||
        filename.includes('\\') ||
        filename.includes('\0')
      ) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'INVALID_FILENAME',
            message: `Invalid or unsafe media filename: "${filename}". Filename must match "${VALID_MEDIA_FILENAME_PATTERN.source}" and contain no path separators or traversal sequences.`,
          },
          timestamp: new Date().toISOString(),
        });
      }

      // 2. Strict directory containment
      const managedDir = path.resolve(
        resolvedManagedMediaDir || process.env.INFLOURA_MANAGED_MEDIA_DIR || './.infloura/assets/reels'
      );
      const resolvedPath = path.resolve(managedDir, filename);

      if (!resolvedPath.startsWith(managedDir + path.sep)) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'PATH_TRAVERSAL_DETECTED',
            message: 'Path traversal attempt detected. Media assets must remain strictly within the managed directory.',
          },
          timestamp: new Date().toISOString(),
        });
      }

      // 3. Physical file existence & metadata
      let stat: fsSync.Stats;
      try {
        stat = await fs.stat(resolvedPath);
        if (!stat.isFile()) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: `Media file "${filename}" is not a regular file.`,
            },
            timestamp: new Date().toISOString(),
          });
        }
      } catch (err: any) {
        if (err.code === 'ENOENT') {
          const isReferenced = await repos.drafts.isMediaFilenameReferenced(filename);
          if (isReferenced) {
            return reply.status(404).send({
              success: false,
              error: {
                code: 'MEDIA_EXPIRED_EPHEMERAL',
                message:
                  'The requested media asset has expired due to ephemeral container lifecycle reset. The draft record remains intact; trigger a re-render to regenerate the reel.',
              },
              timestamp: new Date().toISOString(),
            });
          }
          return reply.status(404).send({
            success: false,
            error: {
              code: 'UNREFERENCED_ASSET',
              message: `Media asset "${filename}" was not found on disk and is not referenced by any active draft.`,
            },
            timestamp: new Date().toISOString(),
          });
        }
        return reply.status(500).send({
          success: false,
          error: {
            code: 'FILESYSTEM_ERROR',
            message: `Failed to inspect media file: ${err.message || String(err)}`,
          },
          timestamp: new Date().toISOString(),
        });
      }

      // 4. Asset ownership / reference check
      // Reject requests for files on disk that are not referenced by any active draft in the database
      // Step 55.2: Indexed exact reference lookup without full-table memory scanning
      const isReferenced = await repos.drafts.isMediaFilenameReferenced(filename);

      if (!isReferenced) {
        return reply.status(404).send({
          success: false,
          error: {
            code: 'UNREFERENCED_ASSET',
            message: `Media asset "${filename}" is not referenced by any active draft.`,
          },
          timestamp: new Date().toISOString(),
        });
      }

      // 5. HTTP Range Request Semantics
      const totalSize = stat.size;
      reply.header('Accept-Ranges', 'bytes');
      reply.header('Cache-Control', 'private, no-cache');
      reply.header('X-Content-Type-Options', 'nosniff');

      if (isHead) {
        reply.header('Content-Type', 'video/mp4');
        reply.header('Content-Length', totalSize);
        return reply.status(200).send();
      }

      const rangeHeader = request.headers.range as string | undefined;

      // Case A: Full stream request (no Range header)
      if (!rangeHeader) {
        reply.header('Content-Type', 'video/mp4');
        reply.header('Content-Length', totalSize);
        reply.status(200);
        const stream = fsSync.createReadStream(resolvedPath);
        request.raw.on('close', () => {
          if (!stream.destroyed) stream.destroy();
        });
        return reply.send(stream);
      }

      // Case B: Range request parsing
      // RFC 9110 / RFC 7233 Section 4.4: If representation is 0 bytes, any Range request is unsatisfiable
      if (totalSize === 0) {
        reply.header('Content-Range', 'bytes */0');
        return reply.status(416).send({
          success: false,
          error: {
            code: 'RANGE_NOT_SATISFIABLE',
            message: 'Range request cannot be satisfied because the media file is zero bytes (empty representation).',
          },
          timestamp: new Date().toISOString(),
        });
      }

      const trimmedRange = rangeHeader.trim();
      if (!trimmedRange.startsWith('bytes=')) {
        reply.header('Content-Range', `bytes */${totalSize}`);
        return reply.status(416).send({
          success: false,
          error: {
            code: 'MALFORMED_RANGE',
            message: 'Range header must specify bytes unit (e.g. "bytes=0-1048575").',
          },
          timestamp: new Date().toISOString(),
        });
      }

      const rangeSpec = trimmedRange.slice(6).trim();

      if (rangeSpec.includes(',')) {
        reply.header('Content-Range', `bytes */${totalSize}`);
        return reply.status(416).send({
          success: false,
          error: {
            code: 'MULTIPLE_RANGES_UNSUPPORTED',
            message: 'Multiple byte ranges are not supported for single-stream video playback.',
          },
          timestamp: new Date().toISOString(),
        });
      }

      let start: number;
      let end: number;

      if (rangeSpec.startsWith('-')) {
        // Suffix range: bytes=-500 (last 500 bytes)
        const suffixLength = parseInt(rangeSpec.slice(1), 10);
        if (isNaN(suffixLength) || suffixLength <= 0) {
          reply.header('Content-Range', `bytes */${totalSize}`);
          return reply.status(416).send({
            success: false,
            error: {
              code: 'INVALID_SUFFIX_RANGE',
              message: `Invalid suffix range: "${rangeSpec}".`,
            },
            timestamp: new Date().toISOString(),
          });
        }
        start = Math.max(0, totalSize - suffixLength);
        end = totalSize - 1;
      } else {
        const parts = rangeSpec.split('-');
        if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined) {
          reply.header('Content-Range', `bytes */${totalSize}`);
          return reply.status(416).send({
            success: false,
            error: {
              code: 'MALFORMED_RANGE',
              message: `Malformed byte range syntax: "${rangeSpec}".`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        const rawStart = parts[0];
        const rawEnd = parts[1];

        start = parseInt(rawStart, 10);
        if (isNaN(start) || start < 0 || start >= totalSize) {
          reply.header('Content-Range', `bytes */${totalSize}`);
          return reply.status(416).send({
            success: false,
            error: {
              code: 'RANGE_NOT_SATISFIABLE',
              message: `Range start ${start} is outside file boundaries (size: ${totalSize}).`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        if (rawEnd.trim() === '') {
          // Open-ended range: bytes=100-
          end = totalSize - 1;
        } else {
          end = parseInt(rawEnd, 10);
          if (isNaN(end) || end < start) {
            reply.header('Content-Range', `bytes */${totalSize}`);
            return reply.status(416).send({
              success: false,
              error: {
                code: 'RANGE_NOT_SATISFIABLE',
                message: `Range end ${end} must be greater than or equal to start ${start}.`,
              },
              timestamp: new Date().toISOString(),
            });
          }
          if (end >= totalSize) {
            end = totalSize - 1;
          }
        }
      }

      const chunkLength = end - start + 1;
      reply.status(206);
      reply.header('Content-Type', 'video/mp4');
      reply.header('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      reply.header('Content-Length', chunkLength);

      const stream = fsSync.createReadStream(resolvedPath, { start, end });
      request.raw.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.on('error', (err: any) => {
        if (!reply.raw.headersSent) {
          if (err.code === 'ENOENT') {
            void reply.status(404).send({
              success: false,
              error: {
                code: 'MEDIA_EXPIRED_EPHEMERAL',
                message: 'The requested media asset has expired due to ephemeral container lifecycle reset.',
              },
              timestamp: new Date().toISOString(),
            });
            return;
          }
        }
        if (!stream.destroyed) {
          stream.destroy();
        }
      });

      return reply.send(stream);
    };

    // POST /v1/media/reels/:filename/ticket
    // Issues an ephemeral, cryptographically signed streaming ticket for native video player playback
    app.post(
      '/media/reels/:filename/ticket',
      {
        preValidation: requireAuth(authenticator, ['content:read']),
        schema: {
          params: MediaParamSchema,
        },
      },
      async (request: any, reply: any) => {
        const filename = request.params.filename;

        // 1. Filename syntax validation
        if (
          !VALID_MEDIA_FILENAME_PATTERN.test(filename) ||
          filename.includes('..') ||
          filename.includes('/') ||
          filename.includes('\\') ||
          filename.includes('\0')
        ) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'INVALID_FILENAME',
              message: `Invalid or unsafe media filename: "${filename}". Filename must match "${VALID_MEDIA_FILENAME_PATTERN.source}" and contain no path separators or traversal sequences.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 2. Strict directory containment
        const managedDir = path.resolve(
          resolvedManagedMediaDir || process.env.INFLOURA_MANAGED_MEDIA_DIR || './.infloura/assets/reels'
        );
        const resolvedPath = path.resolve(managedDir, filename);

        if (!resolvedPath.startsWith(managedDir + path.sep)) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'PATH_TRAVERSAL_DETECTED',
              message: 'Path traversal attempt detected. Media assets must remain strictly within the managed directory.',
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 3. Physical file existence
        try {
          const stat = await fs.stat(resolvedPath);
          if (!stat.isFile()) {
            return reply.status(404).send({
              success: false,
              error: {
                code: 'NOT_FOUND',
                message: `Media file "${filename}" is not a regular file.`,
              },
              timestamp: new Date().toISOString(),
            });
          }
        } catch (err: any) {
          if (err.code === 'ENOENT') {
            return reply.status(404).send({
              success: false,
              error: {
                code: 'NOT_FOUND',
                message: `Media file "${filename}" was not found on disk.`,
              },
              timestamp: new Date().toISOString(),
            });
          }
          return reply.status(500).send({
            success: false,
            error: {
              code: 'FILESYSTEM_ERROR',
              message: `Failed to inspect media file: ${err.message || String(err)}`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 4. Asset ownership / reference check
        const isReferenced = await repos.drafts.isMediaFilenameReferenced(filename);
        if (!isReferenced) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'UNREFERENCED_ASSET',
              message: `Media asset "${filename}" is not referenced by any active draft.`,
            },
            timestamp: new Date().toISOString(),
          });
        }

        // 5. Issue ephemeral media streaming ticket
        const subject = request.identity?.subject || 'operator_local';
        const ticket = ticketService.createTicket(filename, subject);
        const expiresAt = new Date(Date.now() + ticketService.defaultTtlSeconds * 1000).toISOString();

        return reply.status(200).send({
          success: true,
          data: {
            ticket,
            streamUrl: `/v1/media/reels/${filename}?ticket=${encodeURIComponent(ticket)}`,
            expiresAt,
            expiresInSeconds: ticketService.defaultTtlSeconds,
          },
          timestamp: new Date().toISOString(),
        });
      }
    );

    // GET and HEAD /v1/media/reels/:filename
    app.route({
      method: ['GET', 'HEAD'],
      url: '/media/reels/:filename',
      exposeHeadRoute: false,
      preValidation: async (request: any, reply: any) => {
        attachCorrelationId(request);
        reply.header('X-Content-Type-Options', 'nosniff');
        const timestamp = new Date().toISOString();
        const filename = request.params?.filename;

        // Check if ticket is presented in query parameter or header
        const ticketParam =
          (request.query as any)?.ticket || (request.headers['x-media-ticket'] as string);

        if (ticketParam) {
          const verification = ticketService.verifyTicket(ticketParam, filename);
          if (!verification.valid) {
            request.log.warn(
              {
                correlationId: request.correlationId,
                filename,
                reason: verification.reason,
                securityEvent: 'MEDIA_TICKET_REJECTED',
              },
              'Media streaming request rejected with invalid or expired ticket'
            );

            const isExpired = verification.reason === 'TICKET_EXPIRED';
            const isFuture = verification.reason === 'FUTURE_TICKET';
            return reply.status(401).send({
              success: false,
              error: {
                code: isExpired ? 'TICKET_EXPIRED' : 'TICKET_INVALID',
                message: isExpired
                  ? 'Media streaming ticket has expired. Please request a fresh ticket.'
                  : isFuture
                    ? 'Media streaming ticket issue timestamp is invalid (future-dated).'
                    : 'Invalid media streaming ticket.',
              },
              timestamp,
            });
          }

          request.identity = {
            subject: verification.payload!.sub,
            authMethod: 'MEDIA_TICKET',
            scopes: ['content:read'],
            metadata: { ticketFilename: verification.payload!.fn },
          };
          return;
        }

        // If no ticket, fall back to standard header authentication
        const identity = await authenticator.authenticate(request);
        if (!identity) {
          request.log.warn(
            {
              correlationId: request.correlationId,
              method: request.method,
              url: sanitizeLogUrl(request.url),
              securityEvent: 'AUTH_FAILURE',
            },
            'Unauthenticated media streaming request rejected'
          );

          return reply.status(401).send({
            success: false,
            error: {
              code: 'UNAUTHORIZED',
              message:
                'Authentication is required to access this resource. Provide credentials or an ephemeral streaming ticket.',
            },
            timestamp,
          });
        }

        if (!hasAllScopes(identity, ['content:read'])) {
          request.log.warn(
            {
              correlationId: request.correlationId,
              subject: identity.subject,
              authMethod: identity.authMethod,
              requiredScopes: ['content:read'],
              userScopes: identity.scopes,
              securityEvent: 'AUTHZ_DENIED',
            },
            'Media streaming forbidden: insufficient scopes'
          );

          return reply.status(403).send({
            success: false,
            error: {
              code: 'FORBIDDEN',
              message: 'You do not have the required permissions to access this resource',
            },
            timestamp,
          });
        }

        request.identity = identity;
      },
      schema: {
        params: MediaParamSchema,
        querystring: MediaQuerySchema,
      },
      handler: async (request, reply) => {
        const isHead = request.method === 'HEAD';
        return handler(request, reply, isHead);
      },
    });
  };
};
