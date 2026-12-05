/**
 * INFLOURA — Social OAuth Fastify Routes
 * Canonical Authorize & Callback Handlers with Universal Anti-Leakage Headers
 */

import crypto from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  createDatabaseClient,
  initializeSchema,
  type DatabaseInstance,
  SqliteSocialAccountRepository,
  SqliteCredentialVaultRepository,
  mapSafeDatabaseErrorCode,
  mapSafeErrorClassification,
  ConcurrentMutationConflictError,
} from '@infloura/database';
import {
  Aes256GcmVault,
  buildCanonicalAad,
  OAuthStateService,
  PkceService,
  OAuthBrowserBindingMismatchError,
  OAuthStateAlreadyConsumedError,
  OAuthStateExpiredError,
  OAuthStateNotFoundError,
  OAuthStateContextMismatchError,
  OAuthStateReplayOrMismatchError,
  InvalidOAuthStateError,
  OAuthStateVerificationFailedError,
  createOAuthPlatformClient,
  loadOAuthProviderConfig,
  MockOAuthClient,
  normalizeOAuthErrorForRoute,
  OAuthClientValidationError,
  OAuthMockForbiddenInProductionError,
  OAuthRevocationInProgressError,
  YouTubeChannelNotFoundError,
  type IOAuthPlatformClient,
  type OAuthProviderConfig,
} from '@infloura/tools';
import {
  DisconnectSocialAccountBodySchema,
  RearmRevocationRetryBodySchema,
  SocialAccountStatusSchema,
  SocialPlatformSchema,
  type SocialPlatform,
} from '@infloura/schemas';
import type { ApplicationContext } from '@infloura/tools';
import { requireAuth, type IAuthenticator } from '../../security/index.js';

export interface SocialRoutesOptions {
  dbInstance?: DatabaseInstance | undefined;
  vault?: Aes256GcmVault | undefined;
  stateService?: OAuthStateService | undefined;
  socialAccountRepo?: SqliteSocialAccountRepository | undefined;
  credentialVaultRepo?: SqliteCredentialVaultRepository | undefined;
  redirectAllowlist?: string[] | undefined;
  platformNodeEnv?: string | undefined;
  platformClient?: IOAuthPlatformClient | undefined;
  platformClients?: Partial<Record<SocialPlatform, IOAuthPlatformClient>> | undefined;
  platformClientFactory?: ((provider: SocialPlatform) => IOAuthPlatformClient) | undefined;
  platformClientConfig?: Partial<OAuthProviderConfig> | undefined;
  platformFetchImpl?: typeof fetch | undefined;
  mockProvider?: {
    exchangeCode?: (params: { code: string; verifier: string; provider: string; redirectUri: string }) => Promise<{
      accessToken: string;
      refreshToken?: string | undefined;
      tokenExpiresAt: string;
    }>;
    resolveIdentity?: (params: { accessToken: string; provider: string }) => Promise<{
      providerAccountId: string;
      displayName: string;
      itemsCount?: number | undefined;
    }>;
  } | undefined;
}

const ProviderParamSchema = z.object({
  provider: z.enum(['YOUTUBE', 'LINKEDIN']),
});

const AuthorizeQuerySchema = z.object({
  workspaceId: z.string().min(1),
  redirectUri: z.string().url().optional(),
  socialAccountId: z.string().min(1).optional(),
});

const AccountsListQuerySchema = z.object({
  workspaceId: z.string().min(1),
  provider: SocialPlatformSchema.optional(),
  status: SocialAccountStatusSchema.optional(),
});

const AccountIdParamSchema = z.object({
  accountId: z.string().min(1),
});

const WorkspaceScopedQuerySchema = z.object({
  workspaceId: z.string().min(1),
});

const CallbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

const DEFAULT_REDIRECT_ALLOWLIST = [
  'http://localhost:3000/callback',
  'http://localhost:3000/v1/social/callback',
  'http://localhost:5173/callback',
  'http://localhost:5173/v1/social/callback',
  'http://127.0.0.1:3000/callback',
  'http://127.0.0.1:5173/callback',
  'https://infloura-staging.onrender.com/callback',
  'https://infloura-staging.onrender.com/v1/social/callback',
];

function applySecurityHeaders(reply: FastifyReply): void {
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
  reply.header('Pragma', 'no-cache');
  reply.header('Referrer-Policy', 'no-referrer');
}

function parseCookie(cookieHeader: string | undefined, cookieName: string): string | undefined {
  if (!cookieHeader) return undefined;
  const cookies = cookieHeader.split(';');
  for (const c of cookies) {
    const [name, ...valParts] = c.trim().split('=');
    if (name === cookieName) {
      return valParts.join('=');
    }
  }
  return undefined;
}

function clearCookieHeader(isProduction: boolean, hasHostPrefix: boolean): string {
  if (isProduction || hasHostPrefix) {
    return '__Host-infloura_oauth_bind=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
  }
  return 'infloura_oauth_bind=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}

export const socialRoutes = (
  contextOrRepos: ApplicationContext | any,
  authenticator: IAuthenticator,
  options?: SocialRoutesOptions
): FastifyPluginAsync => {
  return async (fastify) => {
    const isProduction = process.env.NODE_ENV === 'production';

    // 1. Resolve or instantiate Database
    const suppliedDbInstance: DatabaseInstance | undefined =
      options?.dbInstance ||
      (contextOrRepos && 'dbInstance' in contextOrRepos && contextOrRepos.dbInstance) ||
      undefined;
    let dbInstance: DatabaseInstance;
    if (suppliedDbInstance) {
      dbInstance = suppliedDbInstance;
    } else {
      dbInstance = createDatabaseClient();
      initializeSchema(dbInstance);
    }

    const socialAccountRepo = options?.socialAccountRepo ?? new SqliteSocialAccountRepository(dbInstance);
    const credentialVaultRepo =
      options?.credentialVaultRepo ?? new SqliteCredentialVaultRepository(dbInstance);

    // 2. Resolve or instantiate Cryptographic Vault & State Service
    let vault = options?.vault;
    if (!vault) {
      const primaryKey =
        process.env.INFLOURA_CREDENTIAL_VAULT_KEY ||
        process.env.INFLOURA_ENCRYPTION_KEY ||
        (!isProduction ? crypto.randomBytes(32) : undefined);

      vault = new Aes256GcmVault({
        primaryKey,
        keyVersion: 1,
        nodeEnv: process.env.NODE_ENV,
      });
    }

    let stateService = options?.stateService;
    if (!stateService) {
      const stateSecret =
        process.env.INFLOURA_OAUTH_STATE_SECRET ||
        (!isProduction ? crypto.randomBytes(32) : undefined);

      stateService = new OAuthStateService({
        sqlite: dbInstance.sqlite,
        stateSecret,
        stateKeyId: process.env.INFLOURA_OAUTH_STATE_KEY_ID || 'k1',
        previousStateSecret: process.env.INFLOURA_OAUTH_STATE_SECRET_PREVIOUS,
        previousStateKeyId: process.env.INFLOURA_OAUTH_STATE_PREVIOUS_KEY_ID,
        vault,
        vaultKey: process.env.INFLOURA_CREDENTIAL_VAULT_KEY,
        ttlSeconds: 600,
        nodeEnv: process.env.NODE_ENV,
      });
    }

    const redirectAllowlist = options?.redirectAllowlist ||
      (process.env.INFLOURA_OAUTH_REDIRECT_ALLOWLIST
        ? process.env.INFLOURA_OAUTH_REDIRECT_ALLOWLIST.split(',').map((s) => s.trim())
        : DEFAULT_REDIRECT_ALLOWLIST);

    const resolvePlatformClient = (provider: SocialPlatform): IOAuthPlatformClient => {
      const envConfig = loadOAuthProviderConfig(process.env);
      const mergedConfig: OAuthProviderConfig = {
        ...envConfig,
        ...(options?.platformClientConfig ?? {}),
        nodeEnv:
          options?.platformClientConfig?.nodeEnv ??
          options?.platformNodeEnv ??
          envConfig.nodeEnv,
      };
      const effectiveIsProduction =
        mergedConfig.nodeEnv === 'production' || process.env.NODE_ENV === 'production';

      let client: IOAuthPlatformClient;

      if (options?.platformClient) {
        client = options.platformClient;
      } else if (options?.platformClients?.[provider]) {
        client = options.platformClients[provider]!;
      } else if (options?.platformClientFactory) {
        client = options.platformClientFactory(provider);
      } else if (options?.mockProvider) {
        if (effectiveIsProduction && !mergedConfig.allowMockOAuthInProd) {
          throw new OAuthMockForbiddenInProductionError(provider, 'resolvePlatformClient');
        }
        const mockProvider = options.mockProvider;
        client = new MockOAuthClient({
          provider,
          hooks: {
            ...(mockProvider.exchangeCode
              ? {
                  exchangeAuthorizationCode: async (input) => {
                    const res = await mockProvider.exchangeCode!({
                      code: input.code,
                      verifier: input.codeVerifier ?? '',
                      provider,
                      redirectUri: input.redirectUri,
                    });
                    return {
                      accessToken: res.accessToken,
                      refreshToken: res.refreshToken,
                      tokenExpiresAt: res.tokenExpiresAt,
                    };
                  },
                }
              : {}),
            ...(mockProvider.resolveIdentity
              ? {
                  resolveIdentity: async (accessToken) => {
                    const res = await mockProvider.resolveIdentity!({
                      accessToken,
                      provider,
                    });
                    if (provider === 'YOUTUBE' && res.itemsCount === 0) {
                      throw new YouTubeChannelNotFoundError();
                    }
                    return {
                      providerAccountId: res.providerAccountId,
                      displayName: res.displayName,
                      channelCount: res.itemsCount,
                    };
                  },
                }
              : {}),
          },
        });
      } else {
        client = createOAuthPlatformClient(provider, {
          config: mergedConfig,
          fetchImpl: options?.platformFetchImpl,
        });
      }

      if (client.provider !== provider) {
        throw new OAuthClientValidationError(
          provider,
          'resolvePlatformClient',
          `Injected OAuth client provider "${client.provider}" does not match route provider "${provider}".`
        );
      }

      if (effectiveIsProduction && client.isMock && !mergedConfig.allowMockOAuthInProd) {
        throw new OAuthMockForbiddenInProductionError(provider, 'resolvePlatformClient');
      }

      return client;
    };

    const sendPlatformConfigurationError = (
      reply: FastifyReply,
      request: FastifyRequest,
      provider: SocialPlatform,
      err: unknown
    ) => {
      const normalized = normalizeOAuthErrorForRoute(err, provider, 'configuration');
      request.log.error(
        {
          correlationId: request.correlationId,
          provider,
          errorCode: normalized.logErrorCode,
          errorClass: mapSafeErrorClassification(err),
        },
        'OAuth platform client is not safely configured'
      );
      applySecurityHeaders(reply);
      return reply.status(normalized.httpStatus).send({
        success: false,
        error: {
          code: normalized.code,
          message:
            normalized.code === 'OAUTH_MOCK_FORBIDDEN_IN_PROD'
              ? `Mock OAuth provider is forbidden in production mode for ${provider}.`
              : `OAuth provider ${provider} is not configured for the active environment.`,
        },
        correlationId: request.correlationId,
      });
    };

    // 3. Fastify Lifecycle Hooks for Guaranteed Security Headers (NB-010)
    fastify.addHook('onSend', async (_request, reply, payload) => {
      applySecurityHeaders(reply);
      return payload;
    });

    fastify.setErrorHandler((error: any, request, reply) => {
      applySecurityHeaders(reply);

      // Distinguish client validation errors from internal errors
      if (error && typeof error === 'object' && 'validation' in error && error.validation) {
        return reply.status(400).send({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request query or parameters.',
            details: error.validation,
          },
          correlationId: request.correlationId,
        });
      }

      request.log.error(
        {
          correlationId: request.correlationId,
          errorClass: mapSafeErrorClassification(error),
          errorCode: mapSafeDatabaseErrorCode(error),
        },
        'Unhandled exception in social routes'
      );

      return reply.status(500).send({
        success: false,
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected internal error occurred.',
        },
        correlationId: request.correlationId,
      });
    });

    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // =========================================================================
    // 1. GET /social/:provider/authorize
    // =========================================================================
    app.get(
      '/social/:provider/authorize',
      {
        preValidation: requireAuth(authenticator, ['social:write']),
        schema: {
          params: ProviderParamSchema,
          querystring: AuthorizeQuerySchema,
        },
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { provider } = request.params as { provider: 'YOUTUBE' | 'LINKEDIN' };
        const { workspaceId, redirectUri, socialAccountId } = request.query as {
          workspaceId: string;
          redirectUri?: string | undefined;
          socialAccountId?: string | undefined;
        };

        if (socialAccountId) {
          const existingCred = await credentialVaultRepo.getBySocialAccountId(
            socialAccountId,
            workspaceId
          );
          if (existingCred && existingCred.status === 'PENDING_REVOCATION') {
            const pendingErr = new OAuthRevocationInProgressError(provider, socialAccountId);
            applySecurityHeaders(reply);
            return reply.status(409).send({
              success: false,
              error: {
                code: 'OAUTH_REVOCATION_IN_PROGRESS',
                message: pendingErr.message,
              },
              correlationId: request.correlationId,
            });
          }
        }

        // 1. Validate redirect URI if provided
        const effectiveRedirectUri: string = redirectUri || redirectAllowlist[0] || 'http://localhost:3000/callback';
        if (redirectUri && !redirectAllowlist.includes(redirectUri)) {
          applySecurityHeaders(reply);
          return reply.status(400).send({
            success: false,
            error: {
              code: 'UNAPPROVED_REDIRECT_URI',
              message: `Supplied redirectUri "${redirectUri}" is not on the approved allowlist.`,
            },
            correlationId: request.correlationId,
          });
        }

        // 2. Resolve platform client fail-closed BEFORE minting PKCE/OAuth state
        let platformClient: IOAuthPlatformClient;
        try {
          platformClient = resolvePlatformClient(provider);
        } catch (err: unknown) {
          return sendPlatformConfigurationError(reply, request, provider, err);
        }

        // 3. Generate PKCE pair
        const pkce = PkceService.generatePair();

        // 4. Create state and browser binding
        const operatorId = request.identity?.subject || 'usr_operator';
        const stateResult = await stateService.createState({
          userId: operatorId,
          workspaceId,
          provider,
          redirectUri: effectiveRedirectUri,
          pkceVerifier: pkce.verifier,
        });

        // 5. Set Cookie: RFC 6265bis __Host- cookie in production, or standard cookie in dev
        const cookieName = isProduction ? '__Host-infloura_oauth_bind' : 'infloura_oauth_bind';
        const cookieAttributes = isProduction
          ? `${cookieName}=${stateResult.browserBindingSecret}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`
          : `${cookieName}=${stateResult.browserBindingSecret}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`;

        reply.header('Set-Cookie', cookieAttributes);
        applySecurityHeaders(reply);

        // 6. Delegate provider-specific authorization URL construction to platform client
        const authorizationUrl = platformClient.buildAuthorizationUrl({
          redirectUri: effectiveRedirectUri,
          state: stateResult.stateToken,
          codeChallenge: pkce.challenge,
          codeChallengeMethod: 'S256',
        });

        return reply.status(200).send({
          success: true,
          authorizationUrl,
          state: stateResult.stateToken,
          provider,
          workspaceId,
          expiresAt: stateResult.expiresAt,
        });
      }
    );

    // =========================================================================
    // 2. GET /social/:provider/callback
    // =========================================================================
    app.get(
      '/social/:provider/callback',
      {
        schema: {
          params: ProviderParamSchema,
          querystring: CallbackQuerySchema,
        },
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        applySecurityHeaders(reply);

        const { provider } = request.params as { provider: 'YOUTUBE' | 'LINKEDIN' };
        const query = request.query as {
          code?: string;
          state?: string;
          error?: string;
          error_description?: string;
        };

        const cookieHeader = request.headers.cookie;
        const hasHostCookie = Boolean(cookieHeader && cookieHeader.includes('__Host-infloura_oauth_bind'));
        const clearCookie = clearCookieHeader(isProduction, hasHostCookie);
        reply.header('Set-Cookie', clearCookie);

        // 1. Check for provider-returned error
        if (query.error) {
          request.log.warn(
            {
              correlationId: request.correlationId,
              provider,
              error: query.error,
              errorDescription: query.error_description,
            },
            'OAuth provider returned authorization error'
          );

          return reply.status(query.error === 'access_denied' ? 403 : 502).send({
            success: false,
            error: {
              code: query.error === 'access_denied' ? 'PROVIDER_ACCESS_DENIED' : 'PROVIDER_ERROR',
              message: query.error_description || `OAuth provider rejected authorization: ${query.error}`,
            },
            correlationId: request.correlationId,
          });
        }

        // 2. Validate mandatory parameters
        if (!query.code || !query.state) {
          return reply.status(400).send({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Missing mandatory OAuth code or state parameter in callback request.',
            },
            correlationId: request.correlationId,
          });
        }

        // 3. Extract browser binding secret from cookie
        const browserBindingSecret =
          parseCookie(cookieHeader, '__Host-infloura_oauth_bind') ||
          parseCookie(cookieHeader, 'infloura_oauth_bind');

        if (!browserBindingSecret) {
          return reply.status(403).send({
            success: false,
            error: {
              code: 'OAUTH_BROWSER_BINDING_MISSING',
              message: 'Browser binding cookie is missing from the callback request.',
            },
            correlationId: request.correlationId,
          });
        }

        // 3b. Resolve platform client fail-closed BEFORE consumeState() so broken config never burns OAuth state
        let platformClient: IOAuthPlatformClient;
        try {
          platformClient = resolvePlatformClient(provider);
        } catch (err: unknown) {
          return sendPlatformConfigurationError(reply, request, provider, err);
        }

        // 4. Consume state atomically via multi-column CAS
        let statePayload: any;
        let decryptedPkceVerifier: string;
        try {
          const consumeResult = await stateService.consumeState({
            stateToken: query.state,
            browserBindingSecret,
            provider,
          });
          statePayload = consumeResult.payload;
          decryptedPkceVerifier = consumeResult.decryptedPkceVerifier;
        } catch (err: unknown) {
          if (err instanceof OAuthBrowserBindingMismatchError) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'OAUTH_BROWSER_BINDING_MISMATCH',
                message: 'Browser binding verification failed: session mismatch or multi-tab collision.',
              },
              correlationId: request.correlationId,
            });
          }
          if (err instanceof OAuthStateAlreadyConsumedError || err instanceof OAuthStateReplayOrMismatchError) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'OAUTH_STATE_REPLAY_OR_EXPIRED',
                message: 'OAuth state has already been consumed or replayed.',
              },
              correlationId: request.correlationId,
            });
          }
          if (err instanceof OAuthStateExpiredError) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'OAUTH_STATE_EXPIRED',
                message: 'OAuth state token has expired.',
              },
              correlationId: request.correlationId,
            });
          }
          if (err instanceof OAuthStateContextMismatchError) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'OAUTH_STATE_CONTEXT_MISMATCH',
                message: 'OAuth state context mismatch against persisted authorization context.',
              },
              correlationId: request.correlationId,
            });
          }
          if (err instanceof InvalidOAuthStateError || err instanceof OAuthStateVerificationFailedError) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'OAUTH_STATE_INVALID_OR_TAMPERED',
                message: 'OAuth state token is invalid, tampered with, or used an obsolete key.',
              },
              correlationId: request.correlationId,
            });
          }
          if (err instanceof OAuthStateNotFoundError) {
            return reply.status(403).send({
              success: false,
              error: {
                code: 'OAUTH_STATE_NOT_FOUND',
                message: 'OAuth state not found.',
              },
              correlationId: request.correlationId,
            });
          }

          request.log.error(
            { correlationId: request.correlationId, errorClass: mapSafeErrorClassification(err) },
            'Unexpected state consumption error'
          );
          return reply.status(500).send({
            success: false,
            error: {
              code: 'OAUTH_STATE_CONSUMPTION_FAILED',
              message: 'Failed to process OAuth state.',
            },
            correlationId: request.correlationId,
          });
        }

        // 5. Server-to-Server Token Exchange (Outside DB Transaction)
        let tokenData: {
          accessToken: string;
          refreshToken?: string | undefined;
          tokenExpiresAt: string;
        };

        try {
          tokenData = await platformClient.exchangeAuthorizationCode({
            code: query.code,
            redirectUri: statePayload.redirectUri,
            codeVerifier: decryptedPkceVerifier,
          });
        } catch (err: unknown) {
          const normalized = normalizeOAuthErrorForRoute(err, provider, 'token_exchange');
          request.log.error(
            {
              correlationId: request.correlationId,
              provider,
              errorClass: mapSafeErrorClassification(err),
              errorCode: normalized.logErrorCode,
            },
            'Provider token exchange failed'
          );
          return reply.status(502).send({
            success: false,
            error: {
              code: normalized.code,
              message: 'Failed to exchange authorization code with external provider.',
            },
            correlationId: request.correlationId,
          });
        }

        // 6. Provider Identity Resolution (Outside DB Transaction)
        let identity: {
          providerAccountId: string;
          displayName: string;
        };

        try {
          const resolvedIdentity = await platformClient.resolveIdentity(tokenData.accessToken);

          // NB-013: Log structured warning if multiple channels exist
          if (
            provider === 'YOUTUBE' &&
            resolvedIdentity.channelCount !== undefined &&
            resolvedIdentity.channelCount > 1
          ) {
            request.log.warn(
              {
                event: 'YOUTUBE_MULTIPLE_CHANNELS_DETECTED',
                count: resolvedIdentity.channelCount,
                selectedChannelId: resolvedIdentity.providerAccountId,
              },
              'Multiple YouTube channels detected; selected first channel'
            );
          }

          identity = {
            providerAccountId: resolvedIdentity.providerAccountId,
            displayName: resolvedIdentity.displayName,
          };
        } catch (err: unknown) {
          const normalized = normalizeOAuthErrorForRoute(err, provider, 'identity_resolution');
          if (normalized.httpStatus === 422 && normalized.code === 'YOUTUBE_CHANNEL_NOT_FOUND') {
            return reply.status(422).send({
              success: false,
              error: {
                code: 'YOUTUBE_CHANNEL_NOT_FOUND',
                message:
                  'The authorized Google account does not have an active YouTube channel. Please create a YouTube channel on this account and try again.',
              },
              correlationId: request.correlationId,
            });
          }

          request.log.error(
            {
              correlationId: request.correlationId,
              provider,
              errorClass: mapSafeErrorClassification(err),
              errorCode: normalized.logErrorCode,
            },
            'Provider identity resolution failed'
          );
          return reply.status(502).send({
            success: false,
            error: {
              code: normalized.code,
              message: 'Failed to resolve social account identity from provider.',
            },
            correlationId: request.correlationId,
          });
        }

        // 7. Atomic Local Persistence Transaction (Inside SQLite write transaction)
        try {
          const workspaceId = statePayload.workspaceId;
          const credId = `crd_${crypto.randomUUID()}`;

          // Encrypt tokens with Canonical AAD
          const credAad = buildCanonicalAad({
            id: credId,
            provider,
            workspaceId,
            keyVersion: vault.primaryKeyVersion,
          });

          const encAccess = vault.encrypt(tokenData.accessToken, credAad);
          const encRefresh = tokenData.refreshToken
            ? vault.encrypt(tokenData.refreshToken, credAad)
            : undefined;

          // Atomic execution with BEGIN IMMEDIATE
          const persistTx = dbInstance.sqlite.transaction(() => {
            // Step 1: Check existing account in workspace
            const existingRow = dbInstance.sqlite
              .prepare('SELECT id, status FROM social_accounts WHERE provider = ? AND provider_account_id = ? AND workspace_id = ?')
              .get(provider, identity.providerAccountId, workspaceId) as { id: string; status: string } | undefined;

            let targetAccountId: string;

            if (existingRow) {
              targetAccountId = existingRow.id;

              // Step 2: Locate existing active credential record
              const existingCred = dbInstance.sqlite
                .prepare(
                  'SELECT id, version, status FROM oauth_credentials WHERE social_account_id = ? AND workspace_id = ?'
                )
                .get(targetAccountId, workspaceId) as
                | { id: string; version: number; status: string }
                | undefined;

              if (existingCred) {
                if (existingCred.status === 'PENDING_REVOCATION') {
                  throw new OAuthRevocationInProgressError(provider, targetAccountId);
                }

                const currentVersion = existingCred.version;

                // Step 3: Inscribe durable supersession audit record
                const nowIso = new Date().toISOString();
                const reconId = `rcn_${crypto.randomUUID()}`;
                const detailsJson = JSON.stringify({
                  reason: 'Social account reconnected by operator via OAuth callback',
                  supersededCredentialId: existingCred.id,
                  supersededVersion: currentVersion,
                  initiatingUserId: statePayload.userId,
                  timestamp: nowIso,
                });

                dbInstance.sqlite.prepare(`
                  INSERT INTO credential_revocation_reconciliations (
                    id, credential_id, workspace_id, target_version, actual_version,
                    outcome, actor_type, actor_id, details, reconciled_at
                  ) VALUES (?, ?, ?, ?, ?, 'REVOCATION_SUPERSEDED_BY_RECONNECT', 'HUMAN', ?, ?, ?)
                `).run(
                  reconId,
                  existingCred.id,
                  workspaceId,
                  currentVersion,
                  currentVersion,
                  statePayload.userId,
                  detailsJson,
                  nowIso
                );

                // Step 4: Optimistic Version-CAS deletion
                const deleteStmt = dbInstance.sqlite.prepare(
                  'DELETE FROM oauth_credentials WHERE id = ? AND workspace_id = ? AND version = ?'
                );
                const deleteInfo = deleteStmt.run(existingCred.id, workspaceId, currentVersion);

                if (deleteInfo.changes === 0) {
                  throw new ConcurrentMutationConflictError(
                    `Concurrent credential modification detected for credential ${existingCred.id}. Expected version ${currentVersion}.`
                  );
                }
              }

              // Step 5: Insert new active credential with version 1
              const nowIso = new Date().toISOString();
              dbInstance.sqlite.prepare(`
                INSERT INTO oauth_credentials (
                  id, social_account_id, workspace_id, key_version,
                  encrypted_access_token, access_token_iv, access_token_tag,
                  encrypted_refresh_token, refresh_token_iv, refresh_token_tag,
                  token_expires_at, status, version, lease_token, lease_epoch, lease_expires_at,
                  created_at, updated_at, revoked_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 1, null, 0, null, ?, ?, null)
              `).run(
                credId,
                targetAccountId,
                workspaceId,
                encAccess.keyVersion,
                encAccess.ciphertext,
                encAccess.iv,
                encAccess.tag,
                encRefresh ? encRefresh.ciphertext : null,
                encRefresh ? encRefresh.iv : null,
                encRefresh ? encRefresh.tag : null,
                tokenData.tokenExpiresAt,
                nowIso,
                nowIso
              );

              // Step 6: Update social account status if needed
              if (existingRow.status !== 'ACTIVE') {
                dbInstance.sqlite.prepare(
                  'UPDATE social_accounts SET status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
                ).run('ACTIVE', nowIso, targetAccountId, workspaceId);
              }
            } else {
              // Initial account creation path
              targetAccountId = `soc_${crypto.randomUUID()}`;
              const nowIso = new Date().toISOString();

              dbInstance.sqlite.prepare(`
                INSERT INTO social_accounts (
                  id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
              `).run(
                targetAccountId,
                workspaceId,
                provider,
                identity.providerAccountId,
                identity.displayName,
                nowIso,
                nowIso
              );

              dbInstance.sqlite.prepare(`
                INSERT INTO oauth_credentials (
                  id, social_account_id, workspace_id, key_version,
                  encrypted_access_token, access_token_iv, access_token_tag,
                  encrypted_refresh_token, refresh_token_iv, refresh_token_tag,
                  token_expires_at, status, version, lease_token, lease_epoch, lease_expires_at,
                  created_at, updated_at, revoked_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 1, null, 0, null, ?, ?, null)
              `).run(
                credId,
                targetAccountId,
                workspaceId,
                encAccess.keyVersion,
                encAccess.ciphertext,
                encAccess.iv,
                encAccess.tag,
                encRefresh ? encRefresh.ciphertext : null,
                encRefresh ? encRefresh.iv : null,
                encRefresh ? encRefresh.tag : null,
                tokenData.tokenExpiresAt,
                nowIso,
                nowIso
              );
            }

            return targetAccountId;
          });

          // Run transaction with immediate locking
          const savedAccountId = persistTx.immediate();

          // Structured operational log
          request.log.info(
            {
              event: 'SOCIAL_ACCOUNT_CONNECTED',
              provider,
              workspaceId,
              providerAccountId: identity.providerAccountId,
              actorId: statePayload.userId,
              correlationId: request.correlationId,
            },
            'Social account successfully linked'
          );

          return reply.status(200).send({
            success: true,
            accountId: savedAccountId,
            provider,
            displayName: identity.displayName,
            status: 'ACTIVE',
          });
        } catch (err: unknown) {
          if (err instanceof OAuthRevocationInProgressError) {
            request.log.warn(
              {
                correlationId: request.correlationId,
                provider,
                workspaceId: statePayload?.workspaceId,
                socialAccountId: err.socialAccountId,
                event: 'OAUTH_REVOCATION_IN_PROGRESS',
              },
              'Blocked social reconnect while credential revocation is pending'
            );

            applySecurityHeaders(reply);
            return reply.status(409).send({
              success: false,
              error: {
                code: 'OAUTH_REVOCATION_IN_PROGRESS',
                message: err.message,
              },
              correlationId: request.correlationId,
            });
          }

          request.log.error(
            {
              correlationId: request.correlationId,
              provider,
              workspaceId: statePayload?.workspaceId,
              event: 'OAUTH_LOCAL_PERSISTENCE_FAILED',
              errorClass: mapSafeErrorClassification(err),
              errorCode: mapSafeDatabaseErrorCode(err),
            },
            'OAuth provider exchange succeeded but local database persistence failed'
          );

          return reply.status(500).send({
            success: false,
            error: {
              code: 'OAUTH_LOCAL_PERSISTENCE_FAILED',
              message:
                'Social account authorization succeeded at provider, but saving credentials locally failed. Please re-initiate authorization.',
            },
            correlationId: request.correlationId,
          });
        }
      }
    );

    // =========================================================================
    // 3. GET /social/accounts (Workspace Account Summaries)
    // =========================================================================
    app.get(
      '/social/accounts',
      {
        preValidation: requireAuth(authenticator, ['social:read']),
        schema: {
          querystring: AccountsListQuerySchema,
        },
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { workspaceId, provider, status } = request.query as z.infer<
          typeof AccountsListQuerySchema
        >;
        const accounts = await credentialVaultRepo.listAccountSummariesByWorkspace(workspaceId, {
          provider,
          status,
        });
        applySecurityHeaders(reply);
        return reply.status(200).send({
          success: true,
          accounts,
          correlationId: request.correlationId,
        });
      }
    );

    // =========================================================================
    // 4. POST /social/accounts/:accountId/disconnect
    // =========================================================================
    app.post(
      '/social/accounts/:accountId/disconnect',
      {
        preValidation: requireAuth(authenticator, ['social:write']),
        schema: {
          params: AccountIdParamSchema,
          body: DisconnectSocialAccountBodySchema,
        },
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { accountId } = request.params as z.infer<typeof AccountIdParamSchema>;
        const { workspaceId } = request.body as z.infer<typeof DisconnectSocialAccountBodySchema>;
        const actorId = request.identity?.subject || 'usr_operator';

        const result = await credentialVaultRepo.initiateRevocation({
          accountId,
          workspaceId,
          actorId,
        });

        applySecurityHeaders(reply);

        if (result.state === 'ACCOUNT_NOT_FOUND') {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'SOCIAL_ACCOUNT_NOT_FOUND',
              message: 'Social account not found in the specified workspace.',
            },
            correlationId: request.correlationId,
          });
        }

        const providerRevocationSupported = result.provider !== 'LINKEDIN';

        if (result.state === 'NO_CREDENTIAL') {
          return reply.status(200).send({
            success: true,
            state: result.state,
            credentialId: null,
            provider: result.provider,
            providerRevocationSupported,
            remoteRevoked: false,
            ...(providerRevocationSupported ? {} : { tokenRemainsActiveUntilExpiry: true }),
            correlationId: request.correlationId,
          });
        }

        if (result.state === 'ALREADY_REVOKED') {
          const reconciliations = await credentialVaultRepo.listRevocationReconciliations(
            workspaceId,
            result.credentialId
          );
          const latestRecon = reconciliations[0];
          const remoteRevoked =
            typeof latestRecon?.details?.remoteRevoked === 'boolean'
              ? latestRecon.details.remoteRevoked
              : providerRevocationSupported;

          return reply.status(200).send({
            success: true,
            state: result.state,
            credentialId: result.credentialId,
            provider: result.provider,
            providerRevocationSupported,
            remoteRevoked,
            ...(providerRevocationSupported ? {} : { tokenRemainsActiveUntilExpiry: true }),
            correlationId: request.correlationId,
          });
        }

        request.log.info(
          {
            event: 'SOCIAL_ACCOUNT_DISCONNECT_PENDING_REVOCATION',
            accountId,
            credentialId: result.credentialId,
            provider: result.provider,
            workspaceId,
            actorId,
            state: result.state,
            correlationId: request.correlationId,
          },
          'Social account marked disconnected and credential queued for durable revocation'
        );

        return reply.status(202).send({
          success: true,
          state: result.state,
          credentialId: result.credentialId,
          provider: result.provider,
          providerRevocationSupported,
          remoteRevoked: false,
          ...(providerRevocationSupported ? {} : { tokenRemainsActiveUntilExpiry: true }),
          correlationId: request.correlationId,
        });
      }
    );

    // =========================================================================
    // 5. POST /social/accounts/:accountId/revocation-retry
    // =========================================================================
    app.post(
      '/social/accounts/:accountId/revocation-retry',
      {
        preValidation: requireAuth(authenticator, ['social:write', 'worker:manage']),
        schema: {
          params: AccountIdParamSchema,
          body: RearmRevocationRetryBodySchema,
        },
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { accountId } = request.params as z.infer<typeof AccountIdParamSchema>;
        const { workspaceId } = request.body as z.infer<typeof RearmRevocationRetryBodySchema>;

        const result = await credentialVaultRepo.rearmRevocationRetry({
          accountId,
          workspaceId,
        });

        applySecurityHeaders(reply);

        if (!result.rearmed) {
          if (result.reason === 'ACCOUNT_NOT_FOUND') {
            return reply.status(404).send({
              success: false,
              error: {
                code: 'SOCIAL_ACCOUNT_NOT_FOUND',
                message: 'Social account not found in the specified workspace.',
              },
              correlationId: request.correlationId,
            });
          }

          if (result.reason === 'CREDENTIAL_NOT_FOUND') {
            return reply.status(404).send({
              success: false,
              error: {
                code: 'SOCIAL_CREDENTIAL_NOT_FOUND',
                message: 'No credential record exists for this social account.',
              },
              correlationId: request.correlationId,
            });
          }

          return reply.status(409).send({
            success: false,
            error: {
              code: 'OAUTH_CREDENTIAL_NOT_PENDING_REVOCATION',
              message: 'Only credentials in PENDING_REVOCATION state can be re-armed for remote revocation retry.',
            },
            correlationId: request.correlationId,
          });
        }

        request.log.info(
          {
            event: 'SOCIAL_CREDENTIAL_REVOCATION_REARMED',
            accountId,
            credentialId: result.credentialId,
            provider: result.provider,
            workspaceId,
            actorId: request.identity?.subject || 'usr_operator',
            version: result.version,
            correlationId: request.correlationId,
          },
          'Re-armed credential for automated remote revocation retries'
        );

        return reply.status(202).send({
          success: true,
          state: 'PENDING_REVOCATION',
          credentialId: result.credentialId,
          provider: result.provider,
          version: result.version,
          correlationId: request.correlationId,
        });
      }
    );

    // =========================================================================
    // 6. GET /social/accounts/:accountId/reconciliations
    // =========================================================================
    app.get(
      '/social/accounts/:accountId/reconciliations',
      {
        preValidation: requireAuth(authenticator, ['social:read', 'worker:read']),
        schema: {
          params: AccountIdParamSchema,
          querystring: WorkspaceScopedQuerySchema,
        },
      },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { accountId } = request.params as z.infer<typeof AccountIdParamSchema>;
        const { workspaceId } = request.query as z.infer<typeof WorkspaceScopedQuerySchema>;

        const account = await socialAccountRepo.getById(accountId, workspaceId);
        applySecurityHeaders(reply);

        if (!account) {
          return reply.status(404).send({
            success: false,
            error: {
              code: 'SOCIAL_ACCOUNT_NOT_FOUND',
              message: 'Social account not found in the specified workspace.',
            },
            correlationId: request.correlationId,
          });
        }

        const credential = await credentialVaultRepo.getBySocialAccountId(accountId, workspaceId);
        const reconciliations = credential
          ? await credentialVaultRepo.listRevocationReconciliations(workspaceId, credential.id)
          : [];

        return reply.status(200).send({
          success: true,
          accountId: account.id,
          credentialId: credential?.id ?? null,
          reconciliations,
          correlationId: request.correlationId,
        });
      }
    );
  };
};
