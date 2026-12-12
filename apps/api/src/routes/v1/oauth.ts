import crypto from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import type {
  OAuthPlatform,
  IOAuthCredentialRepository,
  IOAuthRevocationJobRepository,
} from '@infloura/database';
import {
  OAuthVaultService,
  VaultCipher,
  buildVaultTokenAad,
  buildRevocationJobTokenAad,
  zeroBuffer,
  OAuthVaultInvalidStateError,
  MissingOrInvalidTransactionCookieError,
  OAuthSecurityBreachError,
  OAuthProviderNormalizedError,
  OAuthProviderPayloadError,
  validateExactOAuthState,
} from '@infloura/tools';
import { OAuthFlowQuotaExceededError } from '@infloura/database';
import {
  requireAuth,
  requireWorkspaceMembership,
  type IAuthenticator,
  type IWorkspaceAuthorizationService,
} from '../../security/index.js';

export interface OAuthRoutesOptions {
  oauthVaultService: OAuthVaultService;
  workspaceAuthService: IWorkspaceAuthorizationService;
  authenticator: IAuthenticator;
  defaultRedirectUri?: string | undefined;
  clientCredentials?: Partial<Record<OAuthPlatform, { clientId: string; clientSecret: string }>> | undefined;
  credentialRepo?: IOAuthCredentialRepository | undefined;
  revocationJobRepo?: IOAuthRevocationJobRepository | undefined;
  vaultCipher?: VaultCipher | undefined;
  allowStep5dPlatformOverlap?: boolean | undefined;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const key = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

export function normalizePlatform(raw: string): OAuthPlatform | null {
  const clean = raw.trim().toLowerCase();
  switch (clean) {
    case 'youtube':
      return 'YOUTUBE';
    case 'linkedin':
      return 'LINKEDIN';
    case 'instagram':
    case 'instagram_business':
      return 'INSTAGRAM_BUSINESS';
    case 'instagram_facebook':
    case 'instagram_facebook_legacy':
      return 'INSTAGRAM_FACEBOOK_LEGACY';
    default:
      return null;
  }
}

export const oauthRoutes = (options: OAuthRoutesOptions): FastifyPluginAsync => {
  return async (fastify) => {
    // 1. GET /v1/oauth/authorize/:platform
    fastify.get(
      '/oauth/authorize/:platform',
      {
        preHandler: [
          requireAuth(options.authenticator),
          requireWorkspaceMembership(options.workspaceAuthService, 'ADMIN'),
        ],
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const params = request.params as Record<string, string>;
        const platform = normalizePlatform(params.platform || '');
        if (!platform) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'UNSUPPORTED_OAUTH_PLATFORM',
              message: `OAuth platform "${params.platform}" is not supported.`,
            },
          });
        }
        if (
          (platform === 'YOUTUBE' || platform === 'LINKEDIN') &&
          options.allowStep5dPlatformOverlap !== true
        ) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'PLATFORM_OWNED_BY_SOCIAL_VAULT',
              message: `OAuth platform "${platform}" is managed by /v1/social/*; duplicate M18B vault onboarding is disabled.`,
            },
          });
        }

        const workspaceContext = request.workspaceContext;
        if (!workspaceContext) {
          return reply.status(401).send({
            success: false,
            error: {
              code: 'UNAUTHORIZED_WORKSPACE',
              message: 'Valid workspace context required for OAuth initiation.',
            },
          });
        }

        const creds = options.clientCredentials?.[platform] || {
          clientId: process.env[`${platform}_CLIENT_ID`] || `mock_${platform.toLowerCase()}_client_id`,
          clientSecret: process.env[`${platform}_CLIENT_SECRET`] || `mock_${platform.toLowerCase()}_client_secret`,
        };

        const query = request.query as Record<string, string | undefined>;
        const redirectUri =
          query.redirect_uri ||
          options.defaultRedirectUri ||
          process.env.INFLOURA_OAUTH_REDIRECT_URI ||
          `http://localhost:3000/api/v1/oauth/callback/${platform.toLowerCase()}`;

        try {
          const res = options.oauthVaultService.initiateAuthorizationFlow({
            workspaceId: workspaceContext.workspaceId,
            principalSubject: workspaceContext.principalSubject,
            platform,
            redirectUri,
            clientId: creds.clientId,
          });

          // Set transaction-binding per-flow cookie with __Host- prefix rules
          reply.header(
            'Set-Cookie',
            `${res.cookieName}=${res.cookieValue}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`
          );

          return reply.status(200).send({
            success: true,
            data: {
              authorizationUrl: res.authorizationUrl,
              state: res.stateToken,
              flowKey: res.flowKey,
              platform,
            },
          });
        } catch (err: unknown) {
          if (err instanceof OAuthFlowQuotaExceededError) {
            return reply.status(429).send({
              success: false,
              error: {
                code: err.code,
                message: err.message, // Generic message, no tenant or user identifiers
              },
            });
          }
          throw err;
        }
      }
    );

    // 2. GET /v1/oauth/callback/:platform
    fastify.get(
      '/oauth/callback/:platform',
      async (request: FastifyRequest, reply: FastifyReply) => {
        const params = request.params as Record<string, string>;
        const platform = normalizePlatform(params.platform || '');
        if (!platform) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'UNSUPPORTED_OAUTH_PLATFORM',
              message: `OAuth platform "${params.platform}" is not supported.`,
            },
          });
        }
        if (
          (platform === 'YOUTUBE' || platform === 'LINKEDIN') &&
          options.allowStep5dPlatformOverlap !== true
        ) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'PLATFORM_OWNED_BY_SOCIAL_VAULT',
              message: `OAuth platform "${platform}" is managed by /v1/social/*; duplicate M18B vault onboarding is disabled.`,
            },
          });
        }

        const query = request.query as Record<string, unknown>;
        let flowCookieSuffix: string | null = null;

        try {
          // Pre-validation: Exact state format check (no .trim())
          const validatedState = validateExactOAuthState(query.state);
          flowCookieSuffix = crypto.createHash('sha256').update(validatedState).digest('hex');

          const incomingCookies = parseCookies(request.headers.cookie);
          const creds = options.clientCredentials?.[platform] || {
            clientId: process.env[`${platform}_CLIENT_ID`] || `mock_${platform.toLowerCase()}_client_id`,
            clientSecret: process.env[`${platform}_CLIENT_SECRET`] || `mock_${platform.toLowerCase()}_client_secret`,
          };

          const redirectUri =
            (query.redirect_uri as string | undefined) ||
            options.defaultRedirectUri ||
            process.env.INFLOURA_OAUTH_REDIRECT_URI ||
            `http://localhost:3000/api/v1/oauth/callback/${platform.toLowerCase()}`;

          const result = await options.oauthVaultService.processCallback({
            platform,
            rawQueryState: query.state,
            rawQueryCode: query.code,
            rawQueryError: query.error,
            rawQueryErrorDescription: query.error_description,
            incomingCookies,
            clientId: creds.clientId,
            clientSecret: creds.clientSecret,
            redirectUri,
          });

          // Clear per-flow cookie on completion
          reply.header('Set-Cookie', `${result.clearCookieName}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);

          return reply.status(200).send({
            success: true,
            data: {
              platform: result.credential!.platform,
              accountReference: result.credential!.accountReference,
              accountName: result.credential!.accountName,
              status: result.credential!.status,
            },
          });
        } catch (err: unknown) {
          // Clear flow cookie on terminal failures if flowKey is known
          if (flowCookieSuffix) {
            reply.header(
              'Set-Cookie',
              `__Host-infloura_oauth_${flowCookieSuffix}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`
            );
          }

          if (err instanceof OAuthVaultInvalidStateError) {
            return reply.status(400).send({
              success: false,
              error: {
                code: err.code,
                message: err.message,
              },
            });
          }

          if (err instanceof MissingOrInvalidTransactionCookieError) {
            return reply.status(401).send({
              success: false,
              error: {
                code: err.code,
                message: err.message,
              },
            });
          }

          if (err instanceof OAuthSecurityBreachError) {
            return reply.status(403).send({
              success: false,
              error: {
                code: err.code,
                message: err.message,
              },
            });
          }

          if (err instanceof OAuthProviderNormalizedError) {
            return reply.status(err.httpStatus).send({
              success: false,
              error: {
                code: err.normalizedCode,
                message: err.message,
                providerError: err.providerError,
                providerDescription: err.sanitizedDescription,
              },
            });
          }

          if (err instanceof OAuthProviderPayloadError) {
            return reply.status(502).send({
              success: false,
              error: {
                code: err.code,
                message: err.message,
              },
            });
          }

          const message = err instanceof Error ? err.message : 'Internal OAuth processing error.';
          return reply.status(500).send({
            success: false,
            error: {
              code: 'OAUTH_INTERNAL_ERROR',
              message,
            },
          });
        }
      }
    );

    // 3. POST /v1/oauth/disconnect/:platform/:accountReference
    fastify.post(
      '/oauth/disconnect/:platform/:accountReference',
      {
        preHandler: [
          requireAuth(options.authenticator),
          requireWorkspaceMembership(options.workspaceAuthService, 'ADMIN'),
        ],
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const params = request.params as Record<string, string>;
        const platform = normalizePlatform(params.platform || '');
        if (!platform) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'UNSUPPORTED_OAUTH_PLATFORM',
              message: `OAuth platform "${params.platform}" is not supported.`,
            },
          });
        }
        if (
          (platform === 'YOUTUBE' || platform === 'LINKEDIN') &&
          options.allowStep5dPlatformOverlap !== true
        ) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'PLATFORM_OWNED_BY_SOCIAL_VAULT',
              message: `OAuth platform "${platform}" is managed by /v1/social/*; duplicate M18B vault onboarding is disabled.`,
            },
          });
        }

        const workspaceContext = request.workspaceContext;
        if (!workspaceContext) {
          return reply.status(401).send({
            success: false,
            error: {
              code: 'UNAUTHORIZED_WORKSPACE',
              message: 'Valid workspace context required for OAuth disconnect.',
            },
          });
        }

        const credentialRepo = options.credentialRepo;
        if (!credentialRepo) {
          return reply.status(500).send({
            success: false,
            error: {
              code: 'OAUTH_CONFIGURATION_ERROR',
              message: 'Credential repository not configured.',
            },
          });
        }

        const accountReference = params.accountReference;
        if (!accountReference) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'INVALID_ACCOUNT_REFERENCE',
              message: 'Account reference parameter is required.',
            },
          });
        }

        const cred = await credentialRepo.findByAccount(workspaceContext.workspaceId, platform, accountReference);
        if (!cred || cred.status !== 'ACTIVE') {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'OAUTH_CREDENTIAL_NOT_FOUND',
              message: 'Active OAuth credential not found.',
            },
          });
        }

        // Check if remote revocation is supported (e.g. YouTube / Google)
        if (platform === 'YOUTUBE') {
          const revocationJobRepo = options.revocationJobRepo;
          const vaultCipher = options.vaultCipher;
          if (!revocationJobRepo || !vaultCipher) {
            return reply.status(500).send({
              success: false,
              error: {
                code: 'OAUTH_CONFIGURATION_ERROR',
                message: 'Revocation queue or cipher not configured for remote revocation.',
              },
            });
          }

          // Snapshot token to revoke (prefer refresh token)
          const tokenType = cred.encryptedRefreshToken ? 'REFRESH_TOKEN' : 'ACCESS_TOKEN';
          const tokenPurpose = tokenType === 'REFRESH_TOKEN' ? 'REFRESH_TOKEN' : 'ACCESS_TOKEN';

          const existingAad = buildVaultTokenAad({
            workspaceId: cred.workspaceId,
            platform: cred.platform,
            accountReference: cred.accountReference,
            credentialId: cred.id,
            tokenPurpose,
            keyVersion: cred.keyVersion,
          });

          const ciphertext = tokenType === 'REFRESH_TOKEN' ? cred.encryptedRefreshToken! : cred.encryptedAccessToken;
          const iv = tokenType === 'REFRESH_TOKEN' ? cred.refreshTokenIv! : cred.accessTokenIv;
          const authTag = tokenType === 'REFRESH_TOKEN' ? cred.refreshTokenAuthTag! : cred.accessTokenAuthTag;

          const decryptedBuf = vaultCipher.decrypt(
            { ciphertext, iv, authTag, keyVersion: cred.keyVersion },
            existingAad
          );

          const activeKeyVersion = vaultCipher.getDefaultKeyVersion();
          const jobAad = buildRevocationJobTokenAad({
            workspaceId: cred.workspaceId,
            platform: cred.platform,
            accountReference: cred.accountReference,
            credentialId: cred.id,
            tokenType,
            keyVersion: activeKeyVersion,
          });

          const jobBundle = vaultCipher.encrypt(decryptedBuf, jobAad, activeKeyVersion);
          zeroBuffer(decryptedBuf);

          // Transition credential to REVOCATION_PENDING with version fencing
          const pendingRes = await credentialRepo.markRevocationPending(
            workspaceContext.workspaceId,
            platform,
            accountReference,
            cred.credentialVersion
          );

          if (!pendingRes.success) {
            return reply.status(409).send({
              success: false,
              error: {
                code: 'OAUTH_DISCONNECT_CONFLICT',
                message: 'Credential version conflict or state changed concurrently.',
              },
            });
          }

          // Enqueue revocation job
          const job = await revocationJobRepo.enqueueJob({
            credentialId: cred.id,
            workspaceId: workspaceContext.workspaceId,
            platform,
            accountReference,
            expectedCredentialVersion: pendingRes.credential!.credentialVersion,
            encryptedTokenToRevoke: jobBundle.ciphertext,
            tokenIv: jobBundle.iv,
            tokenAuthTag: jobBundle.authTag,
            tokenKeyVersion: activeKeyVersion,
            tokenType,
          });

          return reply.status(200).send({
            success: true,
            data: {
              status: 'REVOCATION_PENDING',
              platform,
              accountReference,
              jobId: job.id,
              message: 'Revocation job queued for remote provider confirmation.',
            },
          });
        }

        // Platforms without remote revocation (LinkedIn, Instagram)
        const localRes = await credentialRepo.markDisconnectedLocal(
          workspaceContext.workspaceId,
          platform,
          accountReference,
          cred.credentialVersion
        );

        if (!localRes.success) {
          return reply.status(409).send({
            success: false,
            error: {
              code: 'OAUTH_DISCONNECT_CONFLICT',
              message: 'Credential version conflict or state changed concurrently.',
            },
          });
        }

        return reply.status(200).send({
          success: true,
          data: {
            status: 'DISCONNECTED_LOCAL',
            platform,
            accountReference,
            manualActionRequired: true,
            message: 'Credential removed locally. Manual deauthorization required in provider settings.',
          },
        });
      }
    );
  };
};
