/**
 * INFLOURA — Step 5D Phase 4 Refresh Lease Fencing & Ambiguous RTR Recovery Manager
 */

import type { ICredentialVaultRepository } from '@infloura/database';
import type { OAuthCredentialRecord, SocialPlatform } from '@infloura/schemas';
import { Aes256GcmVault, buildCanonicalAad } from '../crypto/aes-gcm-vault.js';
import {
  OAuthClientConfigurationError,
  OAuthClientValidationError,
  OAuthMockForbiddenInProductionError,
  OAuthProviderAuthError,
  OAuthProviderRateLimitError,
  OAuthProviderUnavailableError,
  OAuthTokenGrantInvalidError,
  sanitizeOAuthErrorText,
} from '../oauth/errors.js';
import type { IOAuthPlatformClient, OAuthTokenResult } from '../oauth/platform-client.interface.js';
import {
  DEFAULT_SOCIAL_REFRESH_LEASE_DURATION_MS,
  type CredentialRefreshLeaseManagerOptions,
  type CredentialRefreshOutcome,
  type SocialLifecycleLogger,
} from './types.js';

export class CredentialRefreshLeaseManager {
  private readonly credentialVaultRepo: ICredentialVaultRepository;
  private readonly vaultProvider: () => Aes256GcmVault;
  private readonly platformClientResolver: (provider: SocialPlatform) => IOAuthPlatformClient;
  private readonly refreshLeaseDurationMs: number;
  private readonly logger?: SocialLifecycleLogger | undefined;

  constructor(options: CredentialRefreshLeaseManagerOptions) {
    if (
      options.refreshLeaseDurationMs !== undefined &&
      (!Number.isInteger(options.refreshLeaseDurationMs) || options.refreshLeaseDurationMs < 50)
    ) {
      throw new Error('refreshLeaseDurationMs must be an integer >= 50ms.');
    }
    this.credentialVaultRepo = options.credentialVaultRepo;
    this.vaultProvider = options.vaultProvider;
    this.platformClientResolver = options.platformClientResolver;
    this.refreshLeaseDurationMs =
      options.refreshLeaseDurationMs ?? DEFAULT_SOCIAL_REFRESH_LEASE_DURATION_MS;
    this.logger = options.logger;
  }

  public async refreshCredential(
    credentialId: string,
    workspaceId: string,
    abortSignal?: AbortSignal
  ): Promise<CredentialRefreshOutcome> {
    if (abortSignal?.aborted) {
      return {
        outcome: 'STALE_WORKER_FENCED',
        credentialId,
        detail: 'Aborted before lease acquisition.',
      };
    }

    const lease = await this.credentialVaultRepo.acquireRefreshLease({
      credentialId,
      workspaceId,
      leaseDurationMs: this.refreshLeaseDurationMs,
    });

    if (!lease.acquired) {
      return {
        outcome: 'LEASE_NOT_ACQUIRED',
        credentialId,
        reason: lease.reason,
      };
    }

    const { credential, provider, leaseToken, leaseEpoch, version } = lease;
    const leaseRef = {
      credentialId: credential.id,
      workspaceId: credential.workspaceId,
      heldLeaseToken: leaseToken,
      expectedLeaseEpoch: leaseEpoch,
      expectedVersion: version,
    };

    const knownSecrets: Array<string | undefined | null> = [];
    let refreshTokenBuf: Buffer | null = null;
    let vault: Aes256GcmVault;

    try {
      // Pre-dispatch abort check (P4-AUD2-01) cleanly prior to decrypt/HTTP dispatch
      if (abortSignal?.aborted) {
        await this.credentialVaultRepo.releaseRefreshLeaseToActive(leaseRef);
        return {
          outcome: 'RELEASED_PRE_DISPATCH_ERROR',
          credentialId,
          reasonCode: 'ABORTED_BEFORE_DISPATCH',
        };
      }

      vault = this.vaultProvider();

      if (
        !credential.encryptedRefreshToken ||
        !credential.refreshTokenIv ||
        !credential.refreshTokenTag
      ) {
        await this.credentialVaultRepo.releaseRefreshLeaseToActive(leaseRef);
        return {
          outcome: 'LEASE_NOT_ACQUIRED',
          credentialId,
          reason: 'NO_REFRESH_TOKEN',
        };
      }

      const oldAad = buildCanonicalAad({
        id: credential.id,
        provider,
        workspaceId: credential.workspaceId,
        keyVersion: credential.keyVersion,
      });

      refreshTokenBuf = vault.decrypt(
        {
          ciphertext: credential.encryptedRefreshToken,
          iv: credential.refreshTokenIv,
          tag: credential.refreshTokenTag,
          keyVersion: credential.keyVersion,
        },
        oldAad
      );

      const refreshTokenPlain = refreshTokenBuf.toString('utf8');
      knownSecrets.push(refreshTokenPlain);

      const platformClient = this.platformClientResolver(provider);

      // Final pre-dispatch signal guard (P4-AUD2-01)
      if (abortSignal?.aborted) {
        await this.credentialVaultRepo.releaseRefreshLeaseToActive(leaseRef);
        return {
          outcome: 'RELEASED_PRE_DISPATCH_ERROR',
          credentialId,
          reasonCode: 'ABORTED_BEFORE_DISPATCH',
        };
      }

      // External provider HTTP executes strictly outside any SQLite transaction
      let tokenResult: OAuthTokenResult;
      try {
        tokenResult = await platformClient.refreshAccessToken(refreshTokenPlain, abortSignal);
        knownSecrets.push(tokenResult.accessToken, tokenResult.refreshToken);
      } catch (err: unknown) {
        return await this.handleProviderRefreshError({
          err,
          credential,
          provider,
          leaseRef,
          knownSecrets,
        });
      }

      // Provider HTTP succeeded: encrypt & persist via atomic fenced CAS
      const targetKeyVersion = vault.primaryKeyVersion;
      const newAad = buildCanonicalAad({
        id: credential.id,
        provider,
        workspaceId: credential.workspaceId,
        keyVersion: targetKeyVersion,
      });

      const encAccess = vault.encrypt(tokenResult.accessToken, newAad, targetKeyVersion);

      let encRefreshCipher: string | null = null;
      let encRefreshIv: string | null = null;
      let encRefreshTag: string | null = null;

      if (typeof tokenResult.refreshToken === 'string' && tokenResult.refreshToken.trim().length > 0) {
        const encRefresh = vault.encrypt(tokenResult.refreshToken.trim(), newAad, targetKeyVersion);
        encRefreshCipher = encRefresh.ciphertext;
        encRefreshIv = encRefresh.iv;
        encRefreshTag = encRefresh.tag;
      } else if (credential.keyVersion !== targetKeyVersion) {
        // Key version rotated while Google omitted replacement refreshToken: re-encrypt preserved buffer under targetKeyVersion AAD
        const reEncryptedRefresh = vault.encrypt(refreshTokenBuf, newAad, targetKeyVersion);
        encRefreshCipher = reEncryptedRefresh.ciphertext;
        encRefreshIv = reEncryptedRefresh.iv;
        encRefreshTag = reEncryptedRefresh.tag;
      }

      const commitResult = await this.credentialVaultRepo.commitRefreshedTokens({
        ...leaseRef,
        keyVersion: targetKeyVersion,
        encryptedAccessToken: encAccess.ciphertext,
        accessTokenIv: encAccess.iv,
        accessTokenTag: encAccess.tag,
        encryptedRefreshToken: encRefreshCipher,
        refreshTokenIv: encRefreshIv,
        refreshTokenTag: encRefreshTag,
        tokenExpiresAt: tokenResult.tokenExpiresAt,
      });

      if (commitResult.committed) {
        this.logger?.info?.(
          {
            event: 'SOCIAL_CREDENTIAL_REFRESHED',
            credentialId: credential.id,
            workspaceId: credential.workspaceId,
            provider,
            version: commitResult.credential.version,
          },
          'Social OAuth credential refreshed successfully'
        );
        return {
          outcome: 'REFRESHED',
          credentialId: credential.id,
          version: commitResult.credential.version,
          tokenExpiresAt: commitResult.credential.tokenExpiresAt,
        };
      }

      // Zero-row CAS after provider success: strictly distinguish unclaimed expiry vs successor/reconnect/revocation
      if (commitResult.reason === 'LEASE_EXPIRED_UNCLAIMED') {
        const qRes = await this.credentialVaultRepo.markRefreshDesyncQuarantine({
          ...leaseRef,
          quarantineReason: 'REFRESH_DESYNC_CONFLICT',
        });
        if (qRes.transitioned) {
          this.logger?.warn?.(
            {
              event: 'SOCIAL_CREDENTIAL_REFRESH_DESYNC_QUARANTINE',
              credentialId: credential.id,
              workspaceId: credential.workspaceId,
              provider,
              reason: 'LEASE_EXPIRED_UNCLAIMED',
            },
            'Provider refresh succeeded after lease expiry; credential transitioned to REFRESH_DESYNC_QUARANTINE'
          );
          return {
            outcome: 'QUARANTINED_LOCAL_CAS',
            credentialId: credential.id,
            quarantineReason: 'REFRESH_DESYNC_CONFLICT',
          };
        }
      }

      this.logger?.warn?.(
        {
          event:
            commitResult.reason === 'STALE_WORKER_SUPERSEDED_BY_SUCCESSOR'
              ? 'REFRESH_STALE_WORKER_FENCED'
              : 'REFRESH_SUPERSEDED',
          credentialId: credential.id,
          workspaceId: credential.workspaceId,
          provider,
          reason: commitResult.reason,
        },
        'Refresh commit fenced after lease/state change; exiting without modifying successor'
      );

      return {
        outcome:
          commitResult.reason === 'STALE_WORKER_SUPERSEDED_BY_SUCCESSOR'
            ? 'STALE_WORKER_FENCED'
            : 'SUPERSEDED',
        credentialId: credential.id,
        detail: commitResult.reason,
      };
    } catch (unexpectedErr: unknown) {
      const scrubbed = sanitizeOAuthErrorText(
        unexpectedErr instanceof Error ? unexpectedErr.message : String(unexpectedErr),
        knownSecrets
      );
      if (
        unexpectedErr instanceof OAuthClientConfigurationError ||
        unexpectedErr instanceof OAuthMockForbiddenInProductionError
      ) {
        await this.credentialVaultRepo.releaseRefreshLeaseToActive(leaseRef).catch(() => undefined);
        this.logger?.error?.(
          {
            event: 'SOCIAL_REFRESH_CONFIGURATION_ERROR',
            credentialId: credential.id,
            workspaceId: credential.workspaceId,
            provider,
            detail: scrubbed,
          },
          'Social OAuth client or vault configuration blocked refresh pre-dispatch'
        );
        return {
          outcome: 'RELEASED_PRE_DISPATCH_ERROR',
          credentialId: credential.id,
          reasonCode: 'OAUTH_CLIENT_MISCONFIGURED',
        };
      }

      // Unexpected pre-HTTP fault (e.g. vault decryption failure) quarantines safely or logs cleanly
      await this.credentialVaultRepo
        .markRefreshDesyncQuarantine({
          ...leaseRef,
          quarantineReason: 'REFRESH_AMBIGUOUS_FAILURE',
        })
        .catch(() => undefined);
      this.logger?.error?.(
        {
          event: 'SOCIAL_REFRESH_UNEXPECTED_ERROR',
          credentialId: credential.id,
          workspaceId: credential.workspaceId,
          provider,
          detail: scrubbed,
        },
        'Unexpected error during refresh lifecycle; credential quarantined fail-closed'
      );
      return {
        outcome: 'QUARANTINED_AMBIGUOUS_FAILURE',
        credentialId: credential.id,
        quarantineReason: 'REFRESH_AMBIGUOUS_FAILURE',
      };
    } finally {
      if (refreshTokenBuf) {
        refreshTokenBuf.fill(0);
      }
      knownSecrets.length = 0;
    }
  }

  private async handleProviderRefreshError(params: {
    err: unknown;
    credential: OAuthCredentialRecord;
    provider: SocialPlatform;
    leaseRef: {
      credentialId: string;
      workspaceId: string;
      heldLeaseToken: string;
      expectedLeaseEpoch: number;
      expectedVersion: number;
    };
    knownSecrets: Array<string | undefined | null>;
  }): Promise<CredentialRefreshOutcome> {
    const { err, credential, provider, leaseRef, knownSecrets } = params;
    const scrubbedMsg = sanitizeOAuthErrorText(
      err instanceof Error ? err.message : String(err),
      knownSecrets
    );

    // Class 1: Pre-dispatch validation/config errors or pre-dispatch aborts -> safe ACTIVE release
    if (
      err instanceof OAuthClientValidationError ||
      err instanceof OAuthClientConfigurationError ||
      err instanceof OAuthMockForbiddenInProductionError ||
      (err instanceof OAuthProviderUnavailableError &&
        err.code === 'OAUTH_PROVIDER_NETWORK_ERROR' &&
        err.message.includes('aborted prior to dispatch'))
    ) {
      const { released } = await this.credentialVaultRepo.releaseRefreshLeaseToActive(leaseRef);
      if (!released) {
        return {
          outcome: 'STALE_WORKER_FENCED',
          credentialId: credential.id,
          detail: 'RELEASE_FENCED',
        };
      }
      return {
        outcome: 'RELEASED_PRE_DISPATCH_ERROR',
        credentialId: credential.id,
        reasonCode: err instanceof OAuthClientConfigurationError ? 'OAUTH_CLIENT_MISCONFIGURED' : 'PRE_DISPATCH_VALIDATION',
      };
    }

    // Class 2a: Confirmed HTTP 429 rate-limit rejection -> safe ACTIVE release w/ cooldown
    if (err instanceof OAuthProviderRateLimitError) {
      const { released } = await this.credentialVaultRepo.releaseRefreshLeaseToActive(leaseRef);
      if (!released) {
        return {
          outcome: 'STALE_WORKER_FENCED',
          credentialId: credential.id,
          detail: 'RATE_LIMIT_RELEASE_FENCED',
        };
      }
      return {
        outcome: 'RELEASED_RATE_LIMITED',
        credentialId: credential.id,
        retryAfterSeconds: err.retryAfterSeconds,
      };
    }

    // Class 2b: Confirmed explicit upstream HTTP 503 pre-processing unavailable -> safe ACTIVE release
    if (
      err instanceof OAuthProviderUnavailableError &&
      err.code === 'OAUTH_PROVIDER_UNAVAILABLE' &&
      err.statusCode === 503
    ) {
      const { released } = await this.credentialVaultRepo.releaseRefreshLeaseToActive(leaseRef);
      if (!released) {
        return {
          outcome: 'STALE_WORKER_FENCED',
          credentialId: credential.id,
          detail: 'UPSTREAM_503_RELEASE_FENCED',
        };
      }
      return {
        outcome: 'RELEASED_UPSTREAM_503',
        credentialId: credential.id,
      };
    }

    // Class 2c: Confirmed permanent invalid_grant -> EXPIRED
    if (err instanceof OAuthTokenGrantInvalidError) {
      const { transitioned } = await this.credentialVaultRepo.markCredentialExpiredOnInvalidGrant(
        leaseRef
      );
      if (!transitioned) {
        return {
          outcome: 'STALE_WORKER_FENCED',
          credentialId: credential.id,
          detail: 'EXPIRED_TRANSITION_FENCED',
        };
      }
      this.logger?.warn?.(
        {
          event: 'SOCIAL_CREDENTIAL_EXPIRED_INVALID_GRANT',
          credentialId: credential.id,
          workspaceId: credential.workspaceId,
          provider,
        },
        'Refresh token permanently rejected (invalid_grant); credential marked EXPIRED'
      );
      return {
        outcome: 'EXPIRED_INVALID_GRANT',
        credentialId: credential.id,
      };
    }

    // Class 2d: Confirmed 401/403 client credential auth rejection -> quarantine for operator repair
    if (err instanceof OAuthProviderAuthError) {
      const { transitioned } = await this.credentialVaultRepo.markRefreshDesyncQuarantine({
        ...leaseRef,
        quarantineReason: 'OAUTH_CLIENT_MISCONFIGURED',
      });
      if (!transitioned) {
        return {
          outcome: 'STALE_WORKER_FENCED',
          credentialId: credential.id,
          detail: 'CLIENT_AUTH_QUARANTINE_FENCED',
        };
      }
      this.logger?.error?.(
        {
          event: 'SOCIAL_CREDENTIAL_CLIENT_AUTH_QUARANTINE',
          credentialId: credential.id,
          workspaceId: credential.workspaceId,
          provider,
          detail: scrubbedMsg,
        },
        'Provider rejected refresh client authentication; credential quarantined'
      );
      return {
        outcome: 'QUARANTINED_CLIENT_AUTH',
        credentialId: credential.id,
        quarantineReason: 'OAUTH_CLIENT_MISCONFIGURED',
      };
    }

    // Class 3 (and P4-AUD2-01 default fail-closed for HTTP 500/502/504, timeouts, network drops, HTTP 200 parse invalid):
    // Provider may have consumed rotating refresh token; fail closed to REFRESH_DESYNC_QUARANTINE without retrying old token.
    const { transitioned } = await this.credentialVaultRepo.markRefreshDesyncQuarantine({
      ...leaseRef,
      quarantineReason: 'REFRESH_AMBIGUOUS_FAILURE',
    });
    if (!transitioned) {
      this.logger?.warn?.(
        {
          event: 'REFRESH_STALE_WORKER_FENCED',
          credentialId: credential.id,
          workspaceId: credential.workspaceId,
          provider,
        },
        'Ambiguous refresh failure ignored because worker lease was already superseded'
      );
      return {
        outcome: 'STALE_WORKER_FENCED',
        credentialId: credential.id,
        detail: 'AMBIGUOUS_FAILURE_FENCED',
      };
    }

    this.logger?.warn?.(
      {
        event: 'SOCIAL_CREDENTIAL_AMBIGUOUS_REFRESH_QUARANTINE',
        credentialId: credential.id,
        workspaceId: credential.workspaceId,
        provider,
        detail: scrubbedMsg,
      },
      'Ambiguous post-dispatch refresh outcome failed closed into REFRESH_DESYNC_QUARANTINE'
    );
    return {
      outcome: 'QUARANTINED_AMBIGUOUS_FAILURE',
      credentialId: credential.id,
      quarantineReason: 'REFRESH_AMBIGUOUS_FAILURE',
    };
  }
}
