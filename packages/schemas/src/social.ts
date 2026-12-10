import { z } from 'zod';

export const SocialPlatformSchema = z.enum(['YOUTUBE', 'LINKEDIN']);
export type SocialPlatform = z.infer<typeof SocialPlatformSchema>;

export const SocialAccountStatusSchema = z.enum(['ACTIVE', 'DISCONNECTED', 'SUSPENDED']);
export type SocialAccountStatus = z.infer<typeof SocialAccountStatusSchema>;

export const CredentialStatusSchema = z.enum([
  'ACTIVE',
  'REFRESHING',
  'PENDING_REVOCATION',
  'REVOKED',
  'EXPIRED',
  'REFRESH_DESYNC_QUARANTINE',
]);
export type CredentialStatus = z.infer<typeof CredentialStatusSchema>;

export const RevocationOutcomeSchema = z.enum([
  'REVOCATION_COMPLETED',
  'REVOCATION_SUPERSEDED_BY_RECONNECT',
  'REVOCATION_ALREADY_REVOKED',
  'REVOCATION_PROVIDER_ERROR_QUARANTINED',
]);
export type RevocationOutcome = z.infer<typeof RevocationOutcomeSchema>;

export const AuditActorTypeSchema = z.enum(['HUMAN', 'SYSTEM']);
export type AuditActorType = z.infer<typeof AuditActorTypeSchema>;

export const QuarantineReasonCodeSchema = z.enum([
  'OAUTH_INVALID_GRANT_REAUTH_REQUIRED',
  'REFRESH_DESYNC_CONFLICT',
  'REFRESH_AMBIGUOUS_FAILURE',
  'REVOCATION_RETRY_EXHAUSTED',
  'OAUTH_CLIENT_MISCONFIGURED',
]);
export type QuarantineReasonCode = z.infer<typeof QuarantineReasonCodeSchema>;

export const SocialAccountSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  provider: SocialPlatformSchema,
  providerAccountId: z.string().min(1),
  displayName: z.string().min(1),
  status: SocialAccountStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SocialAccount = z.infer<typeof SocialAccountSchema>;

export const CreateSocialAccountInputSchema = z.object({
  id: z.string().optional(),
  workspaceId: z.string().min(1),
  provider: SocialPlatformSchema,
  providerAccountId: z.string().min(1),
  displayName: z.string().min(1),
  status: SocialAccountStatusSchema.optional().default('ACTIVE'),
});
export type CreateSocialAccountInput = z.input<typeof CreateSocialAccountInputSchema>;

export const UpdateSocialAccountInputSchema = z.object({
  displayName: z.string().min(1).optional(),
  status: SocialAccountStatusSchema.optional(),
});
export type UpdateSocialAccountInput = z.infer<typeof UpdateSocialAccountInputSchema>;

export const OAuthCredentialRecordSchema = z.object({
  id: z.string().min(1),
  socialAccountId: z.string().min(1),
  workspaceId: z.string().min(1),
  keyVersion: z.number().int().positive(),
  encryptedAccessToken: z.string().min(1),
  accessTokenIv: z.string().min(1),
  accessTokenTag: z.string().min(1),
  encryptedRefreshToken: z.string().nullable().optional(),
  refreshTokenIv: z.string().nullable().optional(),
  refreshTokenTag: z.string().nullable().optional(),
  tokenExpiresAt: z.string().datetime(),
  status: CredentialStatusSchema,
  version: z.number().int().positive(),
  leaseToken: z.string().nullable().optional(),
  leaseEpoch: z.number().int().nonnegative(),
  leaseExpiresAt: z.string().datetime().nullable().optional(),
  revocationAttempts: z.number().int().nonnegative().optional(),
  revocationNextAttemptAt: z.string().datetime().nullable().optional(),
  revocationRequestedAt: z.string().datetime().nullable().optional(),
  revocationRequestedBy: z.string().nullable().optional(),
  quarantinedAt: z.string().datetime().nullable().optional(),
  quarantineReason: QuarantineReasonCodeSchema.nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable().optional(),
});
export type OAuthCredentialRecord = z.infer<typeof OAuthCredentialRecordSchema>;

export const InsertCredentialInputSchema = z.object({
  id: z.string().optional(),
  socialAccountId: z.string().min(1),
  workspaceId: z.string().min(1),
  keyVersion: z.number().int().positive().optional().default(1),
  encryptedAccessToken: z.string().min(1),
  accessTokenIv: z.string().min(1),
  accessTokenTag: z.string().min(1),
  encryptedRefreshToken: z.string().nullable().optional(),
  refreshTokenIv: z.string().nullable().optional(),
  refreshTokenTag: z.string().nullable().optional(),
  tokenExpiresAt: z.string().datetime(),
  status: CredentialStatusSchema.optional().default('ACTIVE'),
});
export type InsertCredentialInput = z.input<typeof InsertCredentialInputSchema>;

export const OAuthStateRecordSchema = z.object({
  id: z.string().min(1),
  nonce: z.string().min(1),
  provider: SocialPlatformSchema,
  workspaceId: z.string().min(1),
  encryptedPkceVerifier: z.string().min(1),
  pkceVerifierIv: z.string().min(1),
  pkceVerifierTag: z.string().min(1),
  redirectUri: z.string().url(),
  isConsumed: z.number().int().min(0).max(1),
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type OAuthStateRecord = z.infer<typeof OAuthStateRecordSchema>;

export const RevocationReconciliationRecordSchema = z.object({
  id: z.string().min(1),
  credentialId: z.string().min(1),
  workspaceId: z.string().min(1),
  targetVersion: z.number().int().positive(),
  actualVersion: z.number().int().positive(),
  outcome: RevocationOutcomeSchema,
  actorType: AuditActorTypeSchema,
  actorId: z.string().min(1),
  details: z.record(z.string(), z.unknown()),
  reconciledAt: z.string().datetime(),
});
export type RevocationReconciliationRecord = z.infer<typeof RevocationReconciliationRecordSchema>;

export const InsertRevocationReconciliationInputSchema = RevocationReconciliationRecordSchema.omit({
  id: true,
  reconciledAt: true,
}).extend({
  id: z.string().optional(),
});
export type InsertRevocationReconciliationInput = z.infer<typeof InsertRevocationReconciliationInputSchema>;

export const SocialAccountSummarySchema = z.object({
  accountId: z.string().min(1),
  workspaceId: z.string().min(1),
  provider: SocialPlatformSchema,
  providerAccountId: z.string().min(1),
  displayName: z.string().min(1),
  accountStatus: SocialAccountStatusSchema,
  credentialId: z.string().min(1).nullable(),
  credentialStatus: CredentialStatusSchema.nullable(),
  tokenExpiresAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  requiresReauth: z.boolean(),
  revocationPending: z.boolean(),
  providerRevocationSupported: z.boolean(),
  remoteRevoked: z.boolean(),
  quarantineReasonCode: QuarantineReasonCodeSchema.nullable(),
  revocationAttempts: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SocialAccountSummary = z.infer<typeof SocialAccountSummarySchema>;

export const DisconnectSocialAccountBodySchema = z
  .object({
    workspaceId: z.string().min(1),
  })
  .strict();
export type DisconnectSocialAccountBody = z.infer<typeof DisconnectSocialAccountBodySchema>;

export const RearmRevocationRetryBodySchema = z
  .object({
    workspaceId: z.string().min(1),
  })
  .strict();
export type RearmRevocationRetryBody = z.infer<typeof RearmRevocationRetryBodySchema>;
