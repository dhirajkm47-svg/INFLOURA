import crypto from 'node:crypto';
import type {
  AudioIntelligenceReportV1,
  MultimodalAssetAnalysisResultV1,
  RevisionPatchOperation,
  ScenePlanV1,
  SubtitleAndAudioSyncReportV1,
  VideoQualityEvaluationReportV1,
  VideoRevisionProposalRecord,
} from '@infloura/schemas';
import {
  AssetIntelligenceService,
} from '../intelligence/asset-intelligence.js';
import { analyzeContentForPlanning } from '../intelligence/content-intelligence.js';
import { ControlledRevisionEngine } from './controlled-revision-engine.js';

export type EvidenceProvenance =
  | 'ACTUAL_VISUAL_EVIDENCE'
  | 'MEASURED_AUDIO_EVIDENCE'
  | 'MEASURED_TIMELINE_METADATA'
  | 'HEURISTIC'
  | 'UNAVAILABLE';

export interface EvidenceGroundedRecommendation {
  id: string;
  targetSceneId: string;
  category:
    | 'VISUAL_NARRATIVE_ALIGNMENT'
    | 'PACING_AND_TRANSITION'
    | 'SHOT_DIVERSITY_BROLL'
    | 'SUBTITLE_AUDIO_SYNC';
  evidenceProvenance: EvidenceProvenance;
  confidence: number;
  citedEvidenceRefs: string[];
  explanation: string;
  proposedOperation?: RevisionPatchOperation | undefined;
}

export interface EvidenceGroundedEditingBundle {
  projectId: string;
  workspaceId: string;
  visualEvidenceAvailable: boolean;
  acousticEvidenceAvailable: boolean;
  recommendations: EvidenceGroundedRecommendation[];
  unavailableEvidenceNotes: string[];
  validatedRevisionProposal?: VideoRevisionProposalRecord | undefined;
}

export interface EvidenceGroundedDirectorOptions {
  assetIntel: AssetIntelligenceService;
  revisionEngine?: ControlledRevisionEngine | undefined;
}

/**
 * M7.4 Evidence-Grounded AI-Directed Editing Advisor.
 * Synthesizes Content Intelligence, Asset Intelligence, Quality Evaluation, M7.2 Visual Frame Analysis,
 * and M7.3 Audio/Subtitle Sync into explainable, provenance-labeled recommendations and candidate revisions.
 * Strictly forbids claiming visual/audio observation when evidence is absent, and never edits approved EDLs directly.
 */
export class EvidenceGroundedDirector {
  private readonly assetIntel: AssetIntelligenceService;
  private readonly revisionEngine?: ControlledRevisionEngine | undefined;

  constructor(options: EvidenceGroundedDirectorOptions) {
    this.assetIntel = options.assetIntel;
    this.revisionEngine = options.revisionEngine;
  }

  public async generateEvidenceGroundedPlan(params: {
    projectId: string;
    workspaceId: string;
    scenePlan: ScenePlanV1;
    qualityEvaluationId?: string | undefined;
    qualityReport: VideoQualityEvaluationReportV1;
    visualAnalyses?: MultimodalAssetAnalysisResultV1[] | undefined;
    audioAnalyses?: AudioIntelligenceReportV1[] | undefined;
    subtitleSyncReport?: SubtitleAndAudioSyncReportV1 | undefined;
    briefText?: string | undefined;
    scriptText?: string | undefined;
    createCandidateRevisionProposal?: boolean | undefined;
    actorSubject?: string | undefined;
  }): Promise<EvidenceGroundedEditingBundle> {
    const content = await analyzeContentForPlanning({
      profile: params.scenePlan.profile,
      targetDurationMs: params.scenePlan.targetDurationMs,
      brief: params.briefText || params.scenePlan.narrativeSummary,
      script: params.scriptText || params.scenePlan.scenes.map((s) => s.scriptSegment).join(' '),
      maxAttempts: 1,
    });

    const assetCatalogRes = await this.assetIntel.matchAssetsForProject({
      projectId: params.projectId,
      workspaceId: params.workspaceId,
      profile: params.scenePlan.profile,
      segments: content.segments,
    });
    const eligibleVisualIds = assetCatalogRes.verifiedCatalog
      .filter((a) => a.mediaKind === 'VIDEO' || a.mediaKind === 'IMAGE')
      .map((a) => a.assetId);

    const visualByAsset = new Map<string, MultimodalAssetAnalysisResultV1>();
    for (const v of params.visualAnalyses ?? []) {
      visualByAsset.set(v.assetId, v);
    }

    const audioByAsset = new Map<string, AudioIntelligenceReportV1>();
    for (const a of params.audioAnalyses ?? []) {
      audioByAsset.set(a.assetId, a);
    }

    const visualEvidenceAvailable = Array.from(visualByAsset.values()).some(
      (v) => v.resultStatus === 'ACTUAL_VISUAL_ANALYSIS' && v.submittedImageEvidenceToProvider
    );
    const acousticEvidenceAvailable = Array.from(audioByAsset.values()).some(
      (a) => a.loudnessOrigin === 'MEASURED' || a.silenceDetectionOrigin === 'MEASURED'
    );

    const unavailableEvidenceNotes: string[] = [];
    if (!visualEvidenceAvailable) {
      unavailableEvidenceNotes.push(
        'Actual multimodal visual frame interpretations unavailable; visual recommendations rely on metadata & structure only.'
      );
    }
    if (!acousticEvidenceAvailable) {
      unavailableEvidenceNotes.push(
        'Measured FFmpeg acoustic LUFS/silence evidence unavailable; audio recommendations rely on EDL gain/timing metadata.'
      );
    }

    const recommendations: EvidenceGroundedRecommendation[] = [];
    const findings = params.qualityReport.findings;

    // 1. Check scene visual relevance using ACTUAL_VISUAL_ANALYSIS when submitted, else metadata honestly
    for (let i = 0; i < params.scenePlan.scenes.length; i++) {
      const sc = params.scenePlan.scenes[i]!;
      const vis = sc.suggestedAssetId ? visualByAsset.get(sc.suggestedAssetId) : undefined;
      if (vis && vis.resultStatus === 'ACTUAL_VISUAL_ANALYSIS' && vis.visualObservations.length > 0) {
        const refHashes = vis.frameSamples.map((f) => `frame:${f.assetId}@${f.timestampMs}ms:${f.sha256Hex.slice(0, 8)}`);
        const subjects = vis.visualObservations.flatMap((o) => o.detectedSubjects).slice(0, 6);
        recommendations.push({
          id: `egr_${crypto.randomUUID().slice(0, 10)}`,
          targetSceneId: sc.sceneId,
          category: 'VISUAL_NARRATIVE_ALIGNMENT',
          evidenceProvenance: 'ACTUAL_VISUAL_EVIDENCE',
          confidence: vis.visualObservations[0]!.confidence,
          citedEvidenceRefs: refHashes,
          explanation: `Observed frame subjects [${subjects.join(', ')}] at verified frame samples aligned against scene "${sc.narrativePurpose}".`,
        });
      } else {
        recommendations.push({
          id: `egr_${crypto.randomUUID().slice(0, 10)}`,
          targetSceneId: sc.sceneId,
          category: 'VISUAL_NARRATIVE_ALIGNMENT',
          evidenceProvenance: vis?.resultStatus === 'FRAME_EXTRACTED' ? 'MEASURED_TIMELINE_METADATA' : 'UNAVAILABLE',
          confidence: 0.5,
          citedEvidenceRefs: sc.suggestedAssetId ? [`asset_metadata:${sc.suggestedAssetId}`] : [`scene:${sc.sceneId}`],
          explanation: `Visual alignment for scene "${sc.sceneId}" could not be visually verified (no submitted multimodal vision observations; metadata only).`,
        });
      }
    }

    // 2. Map Quality Findings -> Concrete, Bounded, Evidence-Cited Operations
    const candidateOps: RevisionPatchOperation[] = [];
    for (const f of findings) {
      const targetScene =
        (f.targetSceneId ? params.scenePlan.scenes.find((s) => s.sceneId === f.targetSceneId) : undefined) ??
        params.scenePlan.scenes[0];
      if (!targetScene) continue;

      if (f.dimension === 'ASSET_RELEVANCE_AND_REUSE' && f.suggestedOperation === 'REPLACE_ASSET') {
        const alt = eligibleVisualIds.find((id) => id !== targetScene.suggestedAssetId);
        if (alt) {
          const op: RevisionPatchOperation = {
            operationType: 'REPLACE_ASSET',
            sourceFindingId: f.id,
            rationale: `${f.explanation} Replacing with alternate validated asset ${alt}.`,
            targetSceneId: targetScene.sceneId,
            replacementAssetId: alt,
          };
          candidateOps.push(op);
          recommendations.push({
            id: `egr_${crypto.randomUUID().slice(0, 10)}`,
            targetSceneId: targetScene.sceneId,
            category: 'SHOT_DIVERSITY_BROLL',
            evidenceProvenance: 'MEASURED_TIMELINE_METADATA',
            confidence: f.confidence,
            citedEvidenceRefs: [...f.evidenceRefs, `catalog_candidate:${alt}`],
            explanation: op.rationale,
            proposedOperation: op,
          });
        }
      } else if (f.dimension === 'SUBTITLE_QUALITY' && f.suggestedOperation === 'CORRECT_SUBTITLE') {
        const condensed = (targetScene.subtitleOverlayText ?? targetScene.scriptSegment)
          .split(/\s+/)
          .slice(0, 7)
          .join(' ');
        const op: RevisionPatchOperation = {
          operationType: 'CORRECT_SUBTITLE',
          sourceFindingId: f.id,
          rationale: `${f.explanation} Condensing cue to <= 7 words.`,
          targetSceneId: targetScene.sceneId,
          newSubtitleText: condensed || 'Short caption',
        };
        candidateOps.push(op);
        recommendations.push({
          id: `egr_${crypto.randomUUID().slice(0, 10)}`,
          targetSceneId: targetScene.sceneId,
          category: 'SUBTITLE_AUDIO_SYNC',
          evidenceProvenance: 'MEASURED_TIMELINE_METADATA',
          confidence: f.confidence,
          citedEvidenceRefs: f.evidenceRefs,
          explanation: op.rationale,
          proposedOperation: op,
        });
      } else if (f.suggestedOperation === 'ADJUST_TRANSITION') {
        const op: RevisionPatchOperation = {
          operationType: 'ADJUST_TRANSITION',
          sourceFindingId: f.id,
          rationale: `${f.explanation} Normalizing transition to clean 15-frame CROSSFADE.`,
          targetSceneId: targetScene.sceneId,
          newTransition: { type: 'CROSSFADE', durationFrames: 15 },
        };
        candidateOps.push(op);
        recommendations.push({
          id: `egr_${crypto.randomUUID().slice(0, 10)}`,
          targetSceneId: targetScene.sceneId,
          category: 'PACING_AND_TRANSITION',
          evidenceProvenance: 'MEASURED_TIMELINE_METADATA',
          confidence: f.confidence,
          citedEvidenceRefs: f.evidenceRefs,
          explanation: op.rationale,
          proposedOperation: op,
        });
      }
    }

    // 3. Cite M7.3 Audio & Subtitle sync evidence
    if (params.subtitleSyncReport && params.subtitleSyncReport.issues.length > 0 && params.scenePlan.scenes[0]) {
      for (const issue of params.subtitleSyncReport.issues.slice(0, 5)) {
        recommendations.push({
          id: `egr_${crypto.randomUUID().slice(0, 10)}`,
          targetSceneId: issue.sceneId ?? params.scenePlan.scenes[0].sceneId,
          category: 'SUBTITLE_AUDIO_SYNC',
          evidenceProvenance: issue.origin === 'MEASURED' ? 'MEASURED_TIMELINE_METADATA' : 'HEURISTIC',
          confidence: issue.origin === 'MEASURED' ? 0.92 : 0.7,
          citedEvidenceRefs: [
            issue.cueId ? `cue:${issue.cueId}` : undefined,
            issue.trackId ? `track:${issue.trackId}` : undefined,
            `sync_issue:${issue.issueCode}`,
          ].filter((x): x is string => Boolean(x)),
          explanation: issue.explanation,
        });
      }
    }

    if (acousticEvidenceAvailable) {
      for (const a of audioByAsset.values()) {
        if (a.clippingDetected) {
          recommendations.push({
            id: `egr_${crypto.randomUUID().slice(0, 10)}`,
            targetSceneId: params.scenePlan.scenes[0]?.sceneId ?? 'scene_0',
            category: 'SUBTITLE_AUDIO_SYNC',
            evidenceProvenance: 'MEASURED_AUDIO_EVIDENCE',
            confidence: 0.96,
            citedEvidenceRefs: [`audio:${a.assetId}`, `truePeakDbtp:${a.truePeakDbtp}`],
            explanation: `Measured peak ${a.truePeakDbtp} dBFS on asset "${a.assetId}" indicates audio clipping risk; reduce clip gain.`,
          });
        }
      }
    }

    let validatedRevisionProposal: VideoRevisionProposalRecord | undefined;
    if (
      params.createCandidateRevisionProposal &&
      this.revisionEngine &&
      params.qualityEvaluationId &&
      candidateOps.length > 0
    ) {
      const uniqueOps = candidateOps.slice(0, 5);
      const res = await this.revisionEngine.proposeRevision({
        projectId: params.projectId,
        workspaceId: params.workspaceId,
        input: {
          evaluationId: params.qualityEvaluationId,
          cycleKey: `m74_director_${crypto.randomUUID().slice(0, 8)}`,
          maxAttemptsPerCycle: 5,
          operations: uniqueOps,
          notes: 'M7.4 Evidence-Grounded AI-Directed Candidate Proposal',
        },
        idempotencyKey: `idem_m74_${crypto.randomUUID().slice(0, 12)}`,
        requestHash: crypto.createHash('sha256').update(JSON.stringify(uniqueOps)).digest('hex'),
        actorSubject: params.actorSubject ?? 'evidence_grounded_director',
      });
      validatedRevisionProposal = res.proposal;
    }

    return {
      projectId: params.projectId,
      workspaceId: params.workspaceId,
      visualEvidenceAvailable,
      acousticEvidenceAvailable,
      recommendations,
      unavailableEvidenceNotes,
      validatedRevisionProposal,
    };
  }
}
