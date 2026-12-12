import crypto from 'node:crypto';
import type {
  OAuthPlatform,
  IOAuthCredentialRepository,
  OAuthVaultCredentialRow,
} from '@infloura/database';
import {
  VaultCipher,
  buildVaultTokenAad,
  zeroBuffer,
  type EncryptedTokenBundle,
} from '../crypto/index.js';
import type { IOAuthProviderClient } from './provider-client.interface.js';
import { OAuthVaultYouTubeClient } from './providers/youtube-oauth-client.js';
import { OAuthVaultLinkedInClient } from './providers/linkedin-oauth-client.js';
import { InstagramOAuthClient } from './providers/instagram-oauth-client.js';

export const REFRESH_WINDOW_THRESHOLDS_MS: Record<OAuthPlatform, number> = {
  YOUTUBE: 15 * 60 * 1000, // 15 minutes
  LINKEDIN: 15 * 24 * 60 * 60 * 1000, // 15 days
  INSTAGRAM_BUSINESS: 15 * 24 * 60 * 60 * 1000, // 15 days
  INSTAGRAM_FACEBOOK_LEGACY: 15 * 24 * 60 * 60 * 1000, // 15 days
};

export function isCredentialDueForRefresh(
  credential: Pick<OAuthVaultCredentialRow, 'platform' | 'expiresAt'>,
  now = new Date().toISOString()
): boolean {
  const thresholdMs = REFRESH_WINDOW_THRESHOLDS_MS[credential.platform] ?? (15 * 60 * 1000);
  const nowMs = new Date(now).getTime();
  const expiresAtMs = new Date(credential.expiresAt).getTime();
  return expiresAtMs - nowMs <= thresholdMs;
}

export function getClientCredentials(
  platform: OAuthPlatform,
  customCredentials?: Partial<Record<OAuthPlatform, { clientId: string; clientSecret: string }>>
): { clientId: string; clientSecret: string } {
  if (customCredentials?.[platform]) {
    return customCredentials[platform]!;
  }
  switch (platform) {
    case 'YOUTUBE':
      return {
        clientId: process.env.YOUTUBE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || 'test_youtube_client_id',
        clientSecret: process.env.YOUTUBE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || 'test_youtube_client_secret',
      };
    case 'LINKEDIN':
      return {
        clientId: process.env.LINKEDIN_CLIENT_ID || 'test_linkedin_client_id',
        clientSecret: process.env.LINKEDIN_CLIENT_SECRET || 'test_linkedin_client_secret',
      };
    case 'INSTAGRAM_BUSINESS':
    case 'INSTAGRAM_FACEBOOK_LEGACY':
      return {
        clientId: process.env.INSTAGRAM_CLIENT_ID || process.env.META_CLIENT_ID || 'test_instagram_client_id',
        clientSecret: process.env.INSTAGRAM_CLIENT_SECRET || process.env.META_CLIENT_SECRET || 'test_instagram_client_secret',
      };
  }
}

export interface OAuthLifecycleServiceOptions {
  credentialRepo: IOAuthCredentialRepository;
  vaultCipher: VaultCipher;
  customClients?: Partial<Record<OAuthPlatform, IOAuthProviderClient>>;
  clientCredentials?: Partial<Record<OAuthPlatform, { clientId: string; clientSecret: string }>>;
  workerId?: string;
  leaseDurationMs?: number;
  clock?: () => string;
}

export interface CheckAndRefreshResult {
  refreshed: boolean;
  reason?: string;
  credential?: OAuthVaultCredentialRow;
}

export class OAuthLifecycleService {
  private readonly credentialRepo: IOAuthCredentialRepository;
  private readonly vaultCipher: VaultCipher;
  private readonly clients: Map<OAuthPlatform, IOAuthProviderClient>;
  private readonly clientCredentials?: Partial<Record<OAuthPlatform, { clientId: string; clientSecret: string }>> | undefined;
  private readonly workerId: string;
  private readonly leaseDurationMs: number;
  private readonly clock: () => string;

  constructor(options: OAuthLifecycleServiceOptions) {
    this.credentialRepo = options.credentialRepo;
    this.vaultCipher = options.vaultCipher;
    this.clientCredentials = options.clientCredentials;
    this.workerId = options.workerId || `refresh_worker_${crypto.randomUUID()}`;
    this.leaseDurationMs = options.leaseDurationMs || 60_000;
    this.clock = options.clock ?? (() => new Date().toISOString());

    this.clients = new Map();
    this.clients.set('YOUTUBE', options.customClients?.['YOUTUBE'] || new OAuthVaultYouTubeClient());
    this.clients.set('LINKEDIN', options.customClients?.['LINKEDIN'] || new OAuthVaultLinkedInClient());
    this.clients.set(
      'INSTAGRAM_BUSINESS',
      options.customClients?.['INSTAGRAM_BUSINESS'] || new InstagramOAuthClient()
    );
    this.clients.set(
      'INSTAGRAM_FACEBOOK_LEGACY',
      options.customClients?.['INSTAGRAM_FACEBOOK_LEGACY'] || new InstagramOAuthClient()
    );
  }

  public getProviderClient(platform: OAuthPlatform): IOAuthProviderClient {
    const client = this.clients.get(platform);
    if (!client) {
      throw new Error(`Unsupported OAuth platform: ${platform}`);
    }
    return client;
  }

  async checkAndRefreshCredential(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string,
    options?: { workerId?: string; force?: boolean }
  ): Promise<CheckAndRefreshResult> {
    const checkNow = this.clock();
    const workerId = options?.workerId || this.workerId;

    const existing = await this.credentialRepo.findByAccount(workspaceId, platform, accountReference);
    if (!existing) {
      return { refreshed: false, reason: 'CREDENTIAL_NOT_FOUND' };
    }

    if (existing.status !== 'ACTIVE') {
      return { refreshed: false, reason: `CREDENTIAL_NOT_ACTIVE_${existing.status}` };
    }

    if (!options?.force && !isCredentialDueForRefresh(existing, checkNow)) {
      return { refreshed: false, reason: 'NOT_DUE', credential: existing };
    }

    // Attempt to acquire optimistic refresh lease (fenced in SQLite via tx.immediate())
    const leaseRes = await this.credentialRepo.acquireRefreshLease(
      workspaceId,
      platform,
      accountReference,
      workerId,
      this.leaseDurationMs
    );

    if (!leaseRes.acquired || !leaseRes.credential) {
      return { refreshed: false, reason: 'LEASE_NOT_ACQUIRED' };
    }

    const leasedCredential = leaseRes.credential;

    // Decrypt required token outside of locks
    let plaintextRefreshToken: string | null = null;
    let plaintextAccessToken: string | null = null;

    try {
      if (platform === 'INSTAGRAM_BUSINESS' || platform === 'INSTAGRAM_FACEBOOK_LEGACY') {
        const accessAad = buildVaultTokenAad({
          workspaceId,
          platform,
          accountReference,
          credentialId: leasedCredential.id,
          tokenPurpose: 'ACCESS_TOKEN',
          keyVersion: leasedCredential.keyVersion,
        });

        const buf = this.vaultCipher.decrypt(
          {
            ciphertext: leasedCredential.encryptedAccessToken,
            iv: leasedCredential.accessTokenIv,
            authTag: leasedCredential.accessTokenAuthTag,
            keyVersion: leasedCredential.keyVersion,
          },
          accessAad
        );
        plaintextAccessToken = buf.toString('utf8');
        zeroBuffer(buf);
      } else {
        if (!leasedCredential.encryptedRefreshToken) {
          await this.credentialRepo.releaseRefreshLease(workspaceId, platform, accountReference, workerId);
          return { refreshed: false, reason: 'REQUIRES_INTERACTIVE_RENEWAL' };
        }

        const refreshAad = buildVaultTokenAad({
          workspaceId,
          platform,
          accountReference,
          credentialId: leasedCredential.id,
          tokenPurpose: 'REFRESH_TOKEN',
          keyVersion: leasedCredential.keyVersion,
        });

        const buf = this.vaultCipher.decrypt(
          {
            ciphertext: leasedCredential.encryptedRefreshToken,
            iv: leasedCredential.refreshTokenIv!,
            authTag: leasedCredential.refreshTokenAuthTag!,
            keyVersion: leasedCredential.keyVersion,
          },
          refreshAad
        );
        plaintextRefreshToken = buf.toString('utf8');
        zeroBuffer(buf);
      }

      // External HTTP Token Refresh
      const providerClient = this.getProviderClient(platform);
      const creds = getClientCredentials(platform, this.clientCredentials);

      const refreshResult = await providerClient.refreshTokens({
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        refreshToken: plaintextRefreshToken,
        accessToken: plaintextAccessToken,
      });

      // Prepare newly encrypted tokens under active key version using post-HTTP fresh timestamp
      const activeKeyVersion = this.vaultCipher.getDefaultKeyVersion();
      const postHttpNowMs = new Date(this.clock()).getTime();
      const newExpiresAt = new Date(postHttpNowMs + refreshResult.expiresInSeconds * 1000).toISOString();

      const newAccessAad = buildVaultTokenAad({
        workspaceId,
        platform,
        accountReference,
        credentialId: leasedCredential.id,
        tokenPurpose: 'ACCESS_TOKEN',
        keyVersion: activeKeyVersion,
      });
      const accessBundle = this.vaultCipher.encrypt(refreshResult.accessToken, newAccessAad, activeKeyVersion);

      let refreshBundle: EncryptedTokenBundle | null = null;
      let newRefreshTokenExpiresAt: string | null = null;

      if (refreshResult.refreshToken) {
        // Fresh rotated refresh token from provider
        const newRefreshAad = buildVaultTokenAad({
          workspaceId,
          platform,
          accountReference,
          credentialId: leasedCredential.id,
          tokenPurpose: 'REFRESH_TOKEN',
          keyVersion: activeKeyVersion,
        });
        refreshBundle = this.vaultCipher.encrypt(refreshResult.refreshToken, newRefreshAad, activeKeyVersion);
        newRefreshTokenExpiresAt = refreshResult.refreshTokenExpiresInSeconds
          ? new Date(postHttpNowMs + refreshResult.refreshTokenExpiresInSeconds * 1000).toISOString()
          : null;
      } else if (leasedCredential.encryptedRefreshToken) {
        // Preserve existing refresh token; re-encrypt under active key version if needed
        if (leasedCredential.keyVersion === activeKeyVersion) {
          refreshBundle = {
            ciphertext: leasedCredential.encryptedRefreshToken,
            iv: leasedCredential.refreshTokenIv!,
            authTag: leasedCredential.refreshTokenAuthTag!,
            keyVersion: leasedCredential.keyVersion,
          };
        } else if (plaintextRefreshToken) {
          const newRefreshAad = buildVaultTokenAad({
            workspaceId,
            platform,
            accountReference,
            credentialId: leasedCredential.id,
            tokenPurpose: 'REFRESH_TOKEN',
            keyVersion: activeKeyVersion,
          });
          refreshBundle = this.vaultCipher.encrypt(plaintextRefreshToken, newRefreshAad, activeKeyVersion);
        }
        newRefreshTokenExpiresAt = leasedCredential.refreshTokenExpiresAt ?? null;
      }

      // Atomic lease-fenced commit in SQLite (tx.immediate() evaluates lockAcquiredNow via repo clock)
      const committed = await this.credentialRepo.commitRefreshedTokens({
        workspaceId,
        platform,
        accountReference,
        expectedVersion: leasedCredential.credentialVersion,
        workerId,
        newEncryptedAccessToken: accessBundle.ciphertext,
        newAccessTokenIv: accessBundle.iv,
        newAccessTokenAuthTag: accessBundle.authTag,
        newEncryptedRefreshToken: refreshBundle?.ciphertext ?? null,
        newRefreshTokenIv: refreshBundle?.iv ?? null,
        newRefreshTokenAuthTag: refreshBundle?.authTag ?? null,
        newRefreshTokenExpiresAt,
        activeKeyVersion,
        newExpiresAt,
      });

      if (!committed) {
        return { refreshed: false, reason: 'COMMIT_FENCED_OR_LEASE_EXPIRED' };
      }

      const updated = await this.credentialRepo.findByAccount(workspaceId, platform, accountReference);
      return { refreshed: true, credential: updated! };
    } catch (err: any) {
      // Release lease on unexpected failure to avoid locking out future attempts
      await this.credentialRepo.releaseRefreshLease(workspaceId, platform, accountReference, workerId).catch(() => {});
      throw err;
    }
  }

  async getValidAccessToken(
    workspaceId: string,
    platform: OAuthPlatform,
    accountReference: string
  ): Promise<string> {
    const now = this.clock();
    let cred = await this.credentialRepo.findByAccount(workspaceId, platform, accountReference);
    if (!cred) {
      throw new Error(`Credential not found for ${platform}/${accountReference}`);
    }
    if (cred.status !== 'ACTIVE') {
      throw new Error(`Credential for ${platform}/${accountReference} is not ACTIVE (current status: ${cred.status})`);
    }

    if (isCredentialDueForRefresh(cred, now)) {
      const refreshRes = await this.checkAndRefreshCredential(workspaceId, platform, accountReference);
      if (refreshRes.refreshed && refreshRes.credential) {
        cred = refreshRes.credential;
      }
    }

    const accessAad = buildVaultTokenAad({
      workspaceId: cred.workspaceId,
      platform: cred.platform,
      accountReference: cred.accountReference,
      credentialId: cred.id,
      tokenPurpose: 'ACCESS_TOKEN',
      keyVersion: cred.keyVersion,
    });

    const decryptedBuf = this.vaultCipher.decrypt(
      {
        ciphertext: cred.encryptedAccessToken,
        iv: cred.accessTokenIv,
        authTag: cred.accessTokenAuthTag,
        keyVersion: cred.keyVersion,
      },
      accessAad
    );

    const token = decryptedBuf.toString('utf8');
    zeroBuffer(decryptedBuf);
    return token;
  }

  async refreshDueCredentials(options?: { workerId?: string }): Promise<number> {
    const now = this.clock();
    const nowMs = new Date(now).getTime();
    let refreshCount = 0;

    const platforms: OAuthPlatform[] = ['YOUTUBE', 'LINKEDIN', 'INSTAGRAM_BUSINESS'];

    for (const platform of platforms) {
      const thresholdMs = REFRESH_WINDOW_THRESHOLDS_MS[platform] ?? (15 * 60 * 1000);
      const refreshBefore = new Date(nowMs + thresholdMs).toISOString();

      const candidates = await this.credentialRepo.listCredentialsDueForRefresh(platform, refreshBefore);
      for (const cand of candidates) {
        try {
          const checkOptions: { workerId?: string } = {};
          if (options?.workerId !== undefined) {
            checkOptions.workerId = options.workerId;
          }
          const res = await this.checkAndRefreshCredential(
            cand.workspaceId,
            cand.platform,
            cand.accountReference,
            checkOptions
          );
          if (res.refreshed) {
            refreshCount++;
          }
        } catch {
          // Continue scanning next candidate on individual failure
        }
      }
    }

    return refreshCount;
  }
}
