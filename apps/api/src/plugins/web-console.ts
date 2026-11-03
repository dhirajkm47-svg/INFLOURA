import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface WebConsolePluginOptions {
  webStaticDir?: string | false | undefined;
}

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

export function isAllowedStaticExtension(sanitizedSubpath: string, ext: string): boolean {
  const lowerExt = ext.toLowerCase();
  if (['.map', '.ts', '.tsx', '.d.ts', '.env', '.db', '.sqlite', '.log', '.tsbuildinfo'].includes(lowerExt)) {
    return false;
  }
  if (lowerExt === '.json') {
    const base = path.basename(sanitizedSubpath).toLowerCase();
    return (
      base === 'manifest.json' ||
      base === 'site.webmanifest' ||
      (sanitizedSubpath.startsWith('assets/') && /-[a-zA-Z0-9_\-]+\.json$/.test(base))
    );
  }
  return lowerExt in MIME_TYPES;
}

export function hasRecognizedExtension(subpath: string): boolean {
  const ext = path.extname(subpath).toLowerCase();
  if (!ext) return false;
  return /^\.[a-zA-Z0-9_-]+$/.test(ext);
}

export function resolveDefaultStaticDir(): string {
  if (process.env.INFLOURA_WEB_STATIC_DIR) {
    return path.resolve(process.env.INFLOURA_WEB_STATIC_DIR);
  }
  const cwdCandidate = path.resolve(process.cwd(), 'apps/web/dist/client');
  if (fsSync.existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  // Support running from dist/ or src/ relative to monorepo root
  const relativeCandidate = path.resolve(__dirname, '../../../web/dist/client');
  if (fsSync.existsSync(relativeCandidate)) {
    return relativeCandidate;
  }
  return cwdCandidate;
}

export interface ValidatedStaticPath {
  resolvedPath: string;
  realPath: string;
  stat: fsSync.Stats;
  ext: string;
}

export async function validateStaticPath(
  staticRoot: string,
  subpath: string,
  precomputedCanonicalRoot?: string
): Promise<ValidatedStaticPath> {
  // Reject null bytes, parent traversal, or backslashes
  if (subpath.includes('\0') || subpath.includes('..') || subpath.includes('\\')) {
    const err = new Error('Unsafe path characters or traversal detected.');
    (err as any).code = 'PATH_TRAVERSAL_DETECTED';
    throw err;
  }

  const normalizedRoot = path.resolve(staticRoot);
  const normalizedRootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;

  const sanitized = subpath.replace(/^[/\\]+/, '');
  const resolvedPath = path.resolve(normalizedRoot, sanitized);

  if (!resolvedPath.startsWith(normalizedRootWithSep)) {
    const err = new Error('Path escapes static root boundary.');
    (err as any).code = 'PATH_TRAVERSAL_DETECTED';
    throw err;
  }

  const stat = await fs.lstat(resolvedPath);
  if (stat.isDirectory()) {
    const err = new Error('Directory access forbidden.');
    (err as any).code = 'IS_DIRECTORY';
    throw err;
  }
  if (!stat.isFile() && !stat.isSymbolicLink()) {
    const err = new Error('Not a regular file.');
    (err as any).code = 'NOT_A_FILE';
    throw err;
  }

  const canonicalRoot = precomputedCanonicalRoot
    ? path.resolve(precomputedCanonicalRoot)
    : await fs.realpath(normalizedRoot);

  const canonicalRootWithSep = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : canonicalRoot + path.sep;

  const realPath = await fs.realpath(resolvedPath);
  if (!realPath.startsWith(canonicalRootWithSep)) {
    const err = new Error('Symlink target escapes static root boundary.');
    (err as any).code = 'SYMLINK_ESCAPE';
    throw err;
  }

  const ext = path.extname(realPath).toLowerCase();
  if (!isAllowedStaticExtension(sanitized, ext)) {
    const err = new Error('File extension is not permitted.');
    (err as any).code = 'DISALLOWED_EXTENSION';
    throw err;
  }

  return { resolvedPath, realPath, stat, ext };
}

function setSecurityHeaders(reply: FastifyReply): void {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'SAMEORIGIN');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
}

export const webConsolePlugin: FastifyPluginAsync<WebConsolePluginOptions> = async (
  fastify,
  options
) => {
  if (options.webStaticDir === false) {
    // Explicitly disabled
    return;
  }

  const staticDir = options.webStaticDir ? path.resolve(options.webStaticDir) : resolveDefaultStaticDir();
  const indexPath = path.join(staticDir, 'index.html');

  const isBuilt = fsSync.existsSync(staticDir) && fsSync.existsSync(indexPath);

  if (!isBuilt) {
    fastify.log.warn(
      { path: staticDir },
      '[INFLOURA Web Console] Static web directory not found or index.html missing. Web console serving disabled.'
    );

    const missingBundleHandler = async (_req: FastifyRequest, reply: FastifyReply) => {
      setSecurityHeaders(reply);
      return reply.status(404).send({
        success: false,
        error: {
          code: 'WEB_CONSOLE_NOT_BUILT',
          message: 'Web console production bundle is not built or available. Run \'pnpm build\' to compile frontend assets.',
        },
        timestamp: new Date().toISOString(),
      });
    };

    fastify.get('/ui', missingBundleHandler);
    fastify.get('/ui/', missingBundleHandler);
    fastify.get('/ui/*', missingBundleHandler);
    return;
  }

  const canonicalStaticDir = fsSync.realpathSync(staticDir);

  const serveIndexHtml = async (reply: FastifyReply): Promise<void> => {
    setSecurityHeaders(reply);
    reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    reply.type('text/html; charset=utf-8');
    return reply.send(fsSync.createReadStream(indexPath));
  };

  // 1. Root redirect: GET / -> /ui/
  fastify.get('/', async (_req, reply) => {
    return reply.redirect('/ui/', 302);
  });

  // 2. Trailing-slash redirect: GET /ui -> /ui/
  fastify.get('/ui', async (_req, reply) => {
    return reply.redirect('/ui/', 302);
  });

  // 3. UI Index Entry: GET /ui/
  fastify.get('/ui/', async (_req, reply) => {
    return serveIndexHtml(reply);
  });

  // 4. Wildcard Static Assets & SPA Fallback: GET /ui/*
  fastify.get('/ui/*', async (req: FastifyRequest<{ Params: { '*': string } }>, reply) => {
    const rawSubpath = req.params['*'] || '';

    // Check for root index
    if (!rawSubpath || rawSubpath === 'index.html') {
      return serveIndexHtml(reply);
    }

    let decodedSubpath: string;
    try {
      decodedSubpath = decodeURIComponent(rawSubpath);
    } catch {
      setSecurityHeaders(reply);
      return reply.status(400).send({
        success: false,
        error: {
          code: 'INVALID_PATH',
          message: 'Malformed URL encoding in static asset path.',
        },
        timestamp: new Date().toISOString(),
      });
    }

    const sanitized = decodedSubpath.replace(/^[/\\]+/, '');

    let validated: ValidatedStaticPath;
    try {
      validated = await validateStaticPath(staticDir, decodedSubpath, canonicalStaticDir);
    } catch (err: any) {
      setSecurityHeaders(reply);

      if (err.code === 'PATH_TRAVERSAL_DETECTED') {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'PATH_TRAVERSAL_DETECTED',
            message: 'Path traversal or unsafe characters detected in static asset path.',
          },
          timestamp: new Date().toISOString(),
        });
      }

      if (err.code === 'ENOENT') {
        // If the path has a file extension or resides under assets/, strictly return 404 (NEVER index.html!)
        if (hasRecognizedExtension(sanitized) || sanitized.startsWith('assets/')) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'NOT_FOUND',
              message: 'Static asset not found.',
            },
            timestamp: new Date().toISOString(),
          });
        }
        // Eligible client-side SPA deep link: serve index.html with 200
        return serveIndexHtml(reply);
      }

      if (err.code === 'IS_DIRECTORY') {
        return reply.status(404).send({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Directory access is forbidden.',
          },
          timestamp: new Date().toISOString(),
        });
      }

      if (err.code === 'SYMLINK_ESCAPE' || err.code === 'DISALLOWED_EXTENSION' || err.code === 'NOT_A_FILE') {
        return reply.status(404).send({
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Static asset not found or access denied.',
          },
          timestamp: new Date().toISOString(),
        });
      }

      return reply.status(500).send({
        success: false,
        error: {
          code: 'FILESYSTEM_ERROR',
          message: 'Error inspecting static asset.',
        },
        timestamp: new Date().toISOString(),
      });
    }

    // Set response headers
    setSecurityHeaders(reply);

    // Caching header
    if (sanitized.startsWith('assets/') && /-[a-zA-Z0-9_\-]+\.[a-zA-Z0-9]+$/.test(path.basename(validated.realPath))) {
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      reply.header('Cache-Control', 'no-cache');
    }

    const contentType = MIME_TYPES[validated.ext] || 'application/octet-stream';
    reply.type(contentType);

    return reply.send(fsSync.createReadStream(validated.realPath));
  });
};
