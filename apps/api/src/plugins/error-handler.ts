import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import {
  CycleNotFoundError,
  StageNotFoundError,
  InvalidCycleStateTransitionError,
  CycleLockedError,
  CorruptedStageCheckpointError,
  UnsupportedExecutionModeError,
} from '@infloura/tools';
import {
  InvalidMetricValueError,
  LearningWithoutEvidenceError,
  IncomparableBaselineError,
  MissingProvenanceError,
} from '@infloura/tools';
import {
  InstaFlowUnavailableError,
  InstaFlowTimeoutError,
  InstaFlowRateLimitedError,
  InstaFlowAuthError,
  InstaFlowForbiddenError,
  InstaFlowResponseValidationError,
} from '@infloura/tools';

export function errorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply
) {
  const timestamp = new Date().toISOString();

  // 1. Handle Zod validation errors (400)
  if (error instanceof ZodError) {
    request.log.warn({ issues: error.issues }, 'Zod schema validation failed');
    return reply.status(400).send({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request payload failed schema validation',
        details: { issues: error.issues },
      },
      timestamp,
    });
  }

  // 1b. Handle Unsupported Execution Mode rejections (400)
  if (error instanceof UnsupportedExecutionModeError) {
    request.log.warn({ err: error }, 'Unsupported execution mode requested');
    return reply.status(400).send({
      success: false,
      error: {
        code: 'UNSUPPORTED_EXECUTION_MODE',
        message: error.message,
      },
      timestamp,
    });
  }

  // 2. Handle Fastify schema validation errors (400)
  const fastifyErr = error as FastifyError;
  if (fastifyErr.validation) {
    request.log.warn({ validation: fastifyErr.validation }, 'Fastify schema validation failed');
    return reply.status(400).send({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: error.message,
        details: { validation: fastifyErr.validation },
      },
      timestamp,
    });
  }

  // 3. Handle Domain Not Found errors (404)
  if (error instanceof CycleNotFoundError || error instanceof StageNotFoundError) {
    request.log.warn({ err: error }, 'Resource not found');
    return reply.status(404).send({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: error.message,
      },
      timestamp,
    });
  }

  // 4. Handle State Transition & Concurrency Lock Conflicts (409)
  if (
    error instanceof InvalidCycleStateTransitionError ||
    error instanceof CycleLockedError
  ) {
    request.log.warn({ err: error }, 'State transition or lock conflict');
    return reply.status(409).send({
      success: false,
      error: {
        code: 'CONFLICT',
        message: error.message,
      },
      timestamp,
    });
  }

  // 5. Handle Semantic Domain & Quality Rejections (422)
  if (
    error instanceof LearningWithoutEvidenceError ||
    error instanceof InvalidMetricValueError ||
    error instanceof IncomparableBaselineError ||
    error instanceof MissingProvenanceError ||
    error instanceof CorruptedStageCheckpointError
  ) {
    request.log.warn({ err: error }, 'Unprocessable domain entity');
    return reply.status(422).send({
      success: false,
      error: {
        code: 'UNPROCESSABLE_ENTITY',
        message: error.message,
      },
      timestamp,
    });
  }

  // 6. Handle External Rate Limiting (429)
  if (error instanceof InstaFlowRateLimitedError) {
    request.log.warn({ err: error }, 'Upstream rate limit exceeded');
    if (error.retryAfterSeconds) {
      reply.header('Retry-After', String(error.retryAfterSeconds));
    }
    return reply.status(429).send({
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: error.message,
      },
      timestamp,
    });
  }

  // 7. Handle External Dependency Failures (502 / 503)
  if (
    error instanceof InstaFlowUnavailableError ||
    error instanceof InstaFlowTimeoutError
  ) {
    request.log.warn({ err: error }, 'Upstream dependency unavailable');
    return reply.status(503).send({
      success: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: error.message,
      },
      timestamp,
    });
  }

  if (
    error instanceof InstaFlowAuthError ||
    error instanceof InstaFlowForbiddenError ||
    error instanceof InstaFlowResponseValidationError
  ) {
    request.log.error({ err: error }, 'Upstream dependency bad gateway');
    return reply.status(502).send({
      success: false,
      error: {
        code: 'BAD_GATEWAY',
        message: error.message,
      },
      timestamp,
    });
  }

  // 8. Handle explicit Fastify / HTTP client errors (4xx)
  const statusCode = fastifyErr.statusCode || 500;
  if (statusCode >= 400 && statusCode < 500) {
    request.log.warn({ err: error }, 'Client error occurred');
    return reply.status(statusCode).send({
      success: false,
      error: {
        code: fastifyErr.code || 'CLIENT_ERROR',
        message: error.message,
      },
      timestamp,
    });
  }

  // 9. Handle unexpected internal server errors (500)
  request.log.error({ err: error }, 'Unhandled internal server error');

  return reply.status(500).send({
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred',
    },
    timestamp,
  });
}
