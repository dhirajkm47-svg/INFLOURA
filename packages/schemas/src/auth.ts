import { z } from 'zod';

/**
 * Authentication and Operator Identity Schemas
 */
export const OperatorRoleSchema = z.enum([
  'ADMIN',
  'OPERATOR',
  'READONLY',
  'DEV_OPERATOR',
  'UNKNOWN',
]);

export const OperatorIdentitySchema = z.object({
  subject: z.string(),
  role: OperatorRoleSchema,
  scopes: z.array(z.string()),
  hasOperatorAccess: z.boolean(),
});

export type OperatorRole = z.infer<typeof OperatorRoleSchema>;
export type OperatorIdentity = z.infer<typeof OperatorIdentitySchema>;
