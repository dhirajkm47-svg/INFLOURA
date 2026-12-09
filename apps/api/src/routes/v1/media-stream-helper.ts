import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  MediaStorageRangeError,
  parseHttpByteRangeHeader,
  type IStreamingMediaObjectStore,
} from '@infloura/tools';

function sanitizeDownloadFilename(rawName: string): string {
  const base = path.basename(rawName || 'media.bin');
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  return clean.length > 0 ? clean.slice(0, 120) : 'media.bin';
}

export async function streamStoredObjectReply(params: {
  request: FastifyRequest;
  reply: FastifyReply;
  store: IStreamingMediaObjectStore;
  objectKey: string;
  contentType: string;
  filename: string;
  download?: boolean | undefined;
  missingCode: string;
  missingMessage: string;
}) {
  const parsedRange = parseHttpByteRangeHeader(params.request.headers.range);
  if (parsedRange === 'INVALID') {
    return params.reply
      .status(416)
      .send({
        success: false,
        error: { code: 'INVALID_BYTE_RANGE', message: 'Malformed HTTP Range header.' },
        timestamp: new Date().toISOString(),
      });
  }

  let streamRes;
  try {
    streamRes = await params.store.getStream({
      objectKey: params.objectKey,
      ...(parsedRange ? { range: parsedRange } : {}),
    });
  } catch (err: unknown) {
    if (err instanceof MediaStorageRangeError) {
      return params.reply.status(416).send({
        success: false,
        error: { code: 'BYTE_RANGE_NOT_SATISFIABLE', message: err.message },
        timestamp: new Date().toISOString(),
      });
    }
    throw err;
  }

  if (!streamRes) {
    return params.reply.status(404).send({
      success: false,
      error: { code: params.missingCode, message: params.missingMessage },
      timestamp: new Date().toISOString(),
    });
  }

  const safeFilename = sanitizeDownloadFilename(params.filename);
  const dispMode = params.download ? 'attachment' : 'inline';

  params.reply.header('Content-Type', params.contentType);
  params.reply.header('Accept-Ranges', 'bytes');
  params.reply.header('X-Content-Type-Options', 'nosniff');
  params.reply.header('Content-Disposition', `${dispMode}; filename="${safeFilename}"`);
  params.reply.header('Cache-Control', 'private, max-age=3600');

  if (streamRes.rangeApplied) {
    params.reply.header('Content-Length', String(streamRes.sizeBytes));
    params.reply.header(
      'Content-Range',
      `bytes ${streamRes.startOffset}-${streamRes.endOffset}/${streamRes.totalSizeBytes}`
    );
    return params.reply.status(206).send(streamRes.stream);
  }

  params.reply.header('Content-Length', String(streamRes.totalSizeBytes));
  return params.reply.status(200).send(streamRes.stream);
}
