import { z } from 'zod';
export { z };

/**
 * Common primitive schemas and envelopes
 */

export const IdSchema = z.string().min(1, 'ID cannot be empty');

export const IsoDateTimeSchema = z
  .string()
  .datetime({ message: 'Invalid ISO 8601 datetime format' });

const CANONICAL_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Validates canonical 24-char UTC ISO-8601 timestamps (YYYY-MM-DDTHH:mm:ss.sssZ)
 * including real calendar/time validity (e.g., rejects 2026-02-30 or month 13).
 */
export function isCanonicalUtcTimestamp(value: string): boolean {
  if (typeof value !== 'string' || !CANONICAL_UTC_REGEX.test(value)) {
    return false;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    return false;
  }
  return new Date(ms).toISOString() === value;
}

export const UtcIsoTimestampSchema = z
  .string()
  .refine(isCanonicalUtcTimestamp, {
    message: 'Timestamp must be canonical UTC ISO-8601 (YYYY-MM-DDTHH:mm:ss.sssZ) with valid calendar date/time',
  });

export const NormalizedScoreSchema = z
  .number()
  .min(0, 'Score cannot be less than 0')
  .max(1, 'Score cannot be greater than 1');

export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const PaginationMetaSchema = z.object({
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  totalItems: z.number().int().min(0),
  totalPages: z.number().int().min(0),
  hasNextPage: z.boolean(),
  hasPrevPage: z.boolean(),
});

export function createPaginatedResponseSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    pagination: PaginationMetaSchema,
  });
}

export function createApiResponseSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    success: z.boolean(),
    data: dataSchema.optional(),
    error: z
      .object({
        code: z.string(),
        message: z.string(),
        details: z.record(z.unknown()).optional(),
      })
      .optional(),
    timestamp: IsoDateTimeSchema,
  });
}

export type Id = z.infer<typeof IdSchema>;
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;
export type NormalizedScore = z.infer<typeof NormalizedScoreSchema>;
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;
export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;
