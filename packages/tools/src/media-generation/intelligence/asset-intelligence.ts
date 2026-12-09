import {
  EDL_PROFILE_DEFAULTS,
  type ContentSegmentAnalysis,
  type EdlProfile,
  type MediaAsset,
} from '@infloura/schemas';
import type { IMediaAssetRepository } from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import type { ScenePlanningCatalogAsset } from '../planner/scene-planner.interface.js';

export interface AssetEligibilityResult {
  eligible: boolean;
  reasons: string[];
}

export interface ScoredAssetCandidate {
  assetId: string;
  mediaKind: MediaAsset['mediaKind'];
  originalFilename: string;
  score: number;
  scoreBreakdown: {
    mediaKindScore: number;
    durationScore: number;
    aspectRatioScore: number;
    keywordRelevanceScore: number;
    duplicatePenalty: number;
  };
  matchingBasis: 'VERIFIED_METADATA_ONLY';
  durationMs?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
  fps?: number | undefined;
  hasAudioStream: boolean;
}

export interface AssetRecommendationForSegment {
  segmentIndex: number;
  selectedAssetId: string | null;
  candidates: ScoredAssetCandidate[];
  rejectedAssetCount: number;
  matchingBasis: 'VERIFIED_METADATA_ONLY';
}

export interface WorkspaceAssetIntelligenceResult {
  projectId: string;
  workspaceId: string;
  profile: EdlProfile;
  matchingBasis: 'VERIFIED_METADATA_ONLY';
  verifiedCatalog: ScenePlanningCatalogAsset[];
  eligibleAssets: MediaAsset[];
  ineligibleAssets: Array<{ assetId: string; reasons: string[] }>;
  segmentMatches: AssetRecommendationForSegment[];
  recommendedBackgroundAudioAssetId: string | null;
}

function tokenizeKeywords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
}

/**
 * Hard eligibility gate: strictly separates workspace/project ownership, lifecycle integrity,
 * and physical object availability from relevance scoring.
 */
export async function checkAssetEligibility(params: {
  asset: MediaAsset;
  expectedWorkspaceId: string;
  isLinkedToProject: boolean;
  requireProjectLink?: boolean | undefined;
  store?: IStreamingMediaObjectStore | undefined;
}): Promise<AssetEligibilityResult> {
  const reasons: string[] = [];
  const { asset } = params;

  if (asset.workspaceId !== params.expectedWorkspaceId) {
    reasons.push('CROSS_WORKSPACE_FORBIDDEN');
  }
  if (asset.status !== 'VALIDATED') {
    reasons.push(`INVALID_STATUS:${asset.status}`);
  }
  if (asset.storageState !== 'COMMITTED') {
    reasons.push(`INVALID_STORAGE_STATE:${asset.storageState}`);
  }
  if (asset.objectDeletedAt) {
    reasons.push('OBJECT_DELETED');
  }
  if (!asset.storageKey || !asset.sha256Hex) {
    reasons.push('MISSING_STORAGE_IDENTITY');
  }
  if ((params.requireProjectLink ?? true) && !params.isLinkedToProject) {
    reasons.push('NOT_LINKED_TO_PROJECT');
  }

  if (reasons.length === 0 && params.store && asset.storageKey) {
    try {
      const exists = await params.store.exists(asset.storageKey);
      if (!exists) {
        reasons.push('PHYSICAL_OBJECT_MISSING');
      }
    } catch {
      reasons.push('PHYSICAL_OBJECT_CHECK_FAILED');
    }
  }

  return {
    eligible: reasons.length === 0,
    reasons,
  };
}

export function scoreVisualAssetForSegment(params: {
  asset: MediaAsset;
  segment: ContentSegmentAnalysis;
  profile: EdlProfile;
  alreadyUsedCount: number;
}): ScoredAssetCandidate | null {
  const { asset, segment, profile } = params;

  // Visual slots never accept pure AUDIO assets
  if (asset.mediaKind !== 'VIDEO' && asset.mediaKind !== 'IMAGE') {
    return null;
  }

  // Hard duration guard for VIDEO assets: reject if video is shorter than scene duration
  const verifiedDurationMs = asset.metadataJson?.durationMs;
  if (
    asset.mediaKind === 'VIDEO' &&
    verifiedDurationMs !== undefined &&
    verifiedDurationMs < segment.estimatedDurationMs
  ) {
    return null;
  }

  // 1. Media kind score
  let mediaKindScore = 15;
  if (asset.mediaKind === 'VIDEO' && segment.suggestedShotType !== 'TITLE_CARD') {
    mediaKindScore = 30;
  } else if (asset.mediaKind === 'IMAGE' && segment.suggestedShotType === 'TITLE_CARD') {
    mediaKindScore = 30;
  } else if (asset.mediaKind === 'VIDEO') {
    mediaKindScore = 25;
  }

  // 2. Duration suitability score (0..25)
  let durationScore = 15;
  if (asset.mediaKind === 'VIDEO' && verifiedDurationMs !== undefined) {
    const ratio = verifiedDurationMs / Math.max(1, segment.estimatedDurationMs);
    if (ratio >= 1 && ratio <= 3) durationScore = 25;
    else if (ratio > 3) durationScore = 20;
  } else if (asset.mediaKind === 'IMAGE') {
    durationScore = 20; // images can loop cleanly for any duration
  }

  // 3. Aspect ratio compatibility score (0..25)
  const targetCanvas = EDL_PROFILE_DEFAULTS[profile];
  const targetRatio = targetCanvas.width / targetCanvas.height;
  let aspectRatioScore = 10;
  const w = asset.metadataJson?.width;
  const h = asset.metadataJson?.height;
  if (w && h && h > 0) {
    const assetRatio = w / h;
    const diff = Math.abs(assetRatio - targetRatio) / targetRatio;
    if (diff <= 0.05) aspectRatioScore = 25;
    else if (diff <= 0.25) aspectRatioScore = 20;
    else if (diff <= 0.6) aspectRatioScore = 12;
    else aspectRatioScore = 5;
  }

  // 4. Metadata keyword relevance score (0..20)
  const sceneTokens = new Set([
    ...tokenizeKeywords(segment.originalText),
    ...tokenizeKeywords(segment.objective),
    segment.section.toLowerCase(),
  ]);
  const assetTokens = tokenizeKeywords(asset.originalFilename);
  let matched = 0;
  for (const tok of assetTokens) {
    if (sceneTokens.has(tok)) matched++;
  }
  const keywordRelevanceScore = Math.min(20, matched * 10);

  // 5. Duplicate penalty (prefers variety across scenes without banning reuse when catalog is small)
  const duplicatePenalty = params.alreadyUsedCount > 0 ? Math.min(20, params.alreadyUsedCount * 15) : 0;

  const score = Math.max(
    0,
    mediaKindScore + durationScore + aspectRatioScore + keywordRelevanceScore - duplicatePenalty
  );

  return {
    assetId: asset.id,
    mediaKind: asset.mediaKind,
    originalFilename: asset.originalFilename,
    score,
    scoreBreakdown: {
      mediaKindScore,
      durationScore,
      aspectRatioScore,
      keywordRelevanceScore,
      duplicatePenalty,
    },
    matchingBasis: 'VERIFIED_METADATA_ONLY',
    durationMs: verifiedDurationMs,
    width: w,
    height: h,
    fps: asset.metadataJson?.fps,
    hasAudioStream: Boolean(asset.metadataJson?.audioCodec),
  };
}

export class AssetIntelligenceService {
  private readonly assetRepo: IMediaAssetRepository;
  private readonly store?: IStreamingMediaObjectStore | undefined;

  constructor(options: {
    assetRepo: IMediaAssetRepository;
    store?: IStreamingMediaObjectStore | undefined;
  }) {
    this.assetRepo = options.assetRepo;
    this.store = options.store;
  }

  /**
   * Builds a strictly verified catalog of project-linked workspace assets and ranks
   * eligible assets per narrative segment using verified metadata only.
   */
  public async matchAssetsForProject(params: {
    projectId: string;
    workspaceId: string;
    profile: EdlProfile;
    segments: ContentSegmentAnalysis[];
    explicitAssetIds?: string[] | undefined;
  }): Promise<WorkspaceAssetIntelligenceResult> {
    const linked = await this.assetRepo.listAssetsByProject(params.projectId, params.workspaceId);
    const linkedSet = new Set(linked.map((l) => l.assetId));

    // Also inspect any explicitly requested candidate IDs to cleanly reject unlinked/cross-WS IDs
    const allChecked = new Map<string, { asset: MediaAsset; linked: boolean }>();
    for (const item of linked) {
      allChecked.set(item.asset.id, { asset: item.asset, linked: true });
    }
    if (params.explicitAssetIds) {
      for (const reqId of params.explicitAssetIds) {
        if (!allChecked.has(reqId)) {
          const found = await this.assetRepo.getByIdInWorkspace(reqId, params.workspaceId);
          if (found) {
            allChecked.set(reqId, { asset: found, linked: linkedSet.has(reqId) });
          }
        }
      }
    }

    const eligibleAssets: MediaAsset[] = [];
    const ineligibleAssets: Array<{ assetId: string; reasons: string[] }> = [];

    for (const { asset, linked: isLinked } of allChecked.values()) {
      const check = await checkAssetEligibility({
        asset,
        expectedWorkspaceId: params.workspaceId,
        isLinkedToProject: isLinked,
        requireProjectLink: true,
        store: this.store,
      });
      if (check.eligible) {
        eligibleAssets.push(asset);
      } else {
        ineligibleAssets.push({ assetId: asset.id, reasons: check.reasons });
      }
    }

    // Track missing explicit IDs that don't exist in this workspace at all
    if (params.explicitAssetIds) {
      for (const reqId of params.explicitAssetIds) {
        if (!allChecked.has(reqId)) {
          ineligibleAssets.push({ assetId: reqId, reasons: ['NOT_FOUND_OR_CROSS_WORKSPACE'] });
        }
      }
    }

    const verifiedCatalog: ScenePlanningCatalogAsset[] = eligibleAssets
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((a) => ({
        assetId: a.id,
        mediaKind: a.mediaKind,
        originalFilename: a.originalFilename,
        durationMs: a.metadataJson?.durationMs,
        width: a.metadataJson?.width,
        height: a.metadataJson?.height,
        fps: a.metadataJson?.fps,
        hasAudioStream: Boolean(a.metadataJson?.audioCodec),
      }));

    const usageCounts = new Map<string, number>();
    const segmentMatches: AssetRecommendationForSegment[] = [];

    for (const seg of params.segments) {
      const candidates: ScoredAssetCandidate[] = [];
      for (const asset of eligibleAssets) {
        const scored = scoreVisualAssetForSegment({
          asset,
          segment: seg,
          profile: params.profile,
          alreadyUsedCount: usageCounts.get(asset.id) ?? 0,
        });
        if (scored) {
          candidates.push(scored);
        }
      }

      candidates.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.assetId.localeCompare(b.assetId);
      });

      const selectedAssetId = candidates[0]?.assetId ?? null;
      if (selectedAssetId) {
        usageCounts.set(selectedAssetId, (usageCounts.get(selectedAssetId) ?? 0) + 1);
      }

      segmentMatches.push({
        segmentIndex: seg.segmentIndex,
        selectedAssetId,
        candidates,
        rejectedAssetCount: ineligibleAssets.length,
        matchingBasis: 'VERIFIED_METADATA_ONLY',
      });
    }

    const audioCandidate = eligibleAssets
      .filter((a) => a.mediaKind === 'AUDIO' && Boolean(a.metadataJson?.audioCodec))
      .sort((a, b) => a.id.localeCompare(b.id))[0];

    return {
      projectId: params.projectId,
      workspaceId: params.workspaceId,
      profile: params.profile,
      matchingBasis: 'VERIFIED_METADATA_ONLY',
      verifiedCatalog,
      eligibleAssets,
      ineligibleAssets,
      segmentMatches,
      recommendedBackgroundAudioAssetId: audioCandidate?.id ?? null,
    };
  }
}
