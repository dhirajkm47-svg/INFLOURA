import crypto from 'node:crypto';
import {
  ScenePlanV1Schema,
  type CreateRevisionProposalInput,
  type MediaAsset,
  type RevisionBeforeAfterDiffEntry,
  type RevisionPatchOperation,
  type ScenePlanV1,
  type SceneProposalV1,
  type VideoQualityEvaluationRecord,
  type VideoRevisionProposalRecord,
  type VideoScenePlanRecord,
} from '@infloura/schemas';
import type {
  IMediaAssetRepository,
  IVideoEdlRepository,
  IVideoQualityEvaluationRepository,
  IVideoRevisionProposalRepository,
  IVideoScenePlanRepository,
} from '@infloura/database';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import {
  ScenePlanToEdlConversionError,
  ScenePlanToEdlConverter,
} from '../planner/scene-plan-to-edl-converter.js';
import { EdlCompilationError } from '../compiler/edl-compiler.js';

export class ControlledRevisionInputError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'EVALUATION_NOT_FOUND'
      | 'BASE_SCENE_PLAN_NOT_FOUND'
      | 'INVALID_SOURCE_FINDING'
      | 'INVALID_OPERATION_TARGET'
      | 'ASSET_NOT_ELIGIBLE'
  ) {
    super(message);
    this.name = 'ControlledRevisionInputError';
  }
}

export interface ControlledRevisionEngineOptions {
  evalRepo: IVideoQualityEvaluationRepository;
  scenePlanRepo: IVideoScenePlanRepository;
  edlRepo: IVideoEdlRepository;
  assetRepo: IMediaAssetRepository;
  revisionRepo: IVideoRevisionProposalRepository;
  store?: IStreamingMediaObjectStore | undefined;
}

/**
 * M6.9 Controlled Revision & Improvement Engine.
 * Converts verified M6.8 findings into bounded ScenePlan patches, produces before/after diffs,
 * compiles candidate EDLs via M6.6/M5 without mutating any approved EDL, and tracks bounded cycles.
 */
export class ControlledRevisionEngine {
  private readonly evalRepo: IVideoQualityEvaluationRepository;
  private readonly scenePlanRepo: IVideoScenePlanRepository;
  private readonly edlRepo: IVideoEdlRepository;
  private readonly assetRepo: IMediaAssetRepository;
  private readonly revisionRepo: IVideoRevisionProposalRepository;
  private readonly store?: IStreamingMediaObjectStore | undefined;

  constructor(options: ControlledRevisionEngineOptions) {
    this.evalRepo = options.evalRepo;
    this.scenePlanRepo = options.scenePlanRepo;
    this.edlRepo = options.edlRepo;
    this.assetRepo = options.assetRepo;
    this.revisionRepo = options.revisionRepo;
    this.store = options.store;
  }

  public async proposeRevision(params: {
    projectId: string;
    workspaceId: string;
    input: CreateRevisionProposalInput;
    idempotencyKey?: string | undefined;
    requestHash: string;
    actorSubject: string;
  }): Promise<{ proposal: VideoRevisionProposalRecord; idempotentReplay: boolean }> {
    const evalRec: VideoQualityEvaluationRecord | null = await this.evalRepo.getByIdInWorkspace(
      params.input.evaluationId,
      params.workspaceId
    );
    if (!evalRec || evalRec.videoProjectId !== params.projectId) {
      throw new ControlledRevisionInputError(
        `Quality evaluation "${params.input.evaluationId}" not found for project "${params.projectId}".`,
        'EVALUATION_NOT_FOUND'
      );
    }

    const basePlan: VideoScenePlanRecord | null = params.input.baseScenePlanId
      ? await this.scenePlanRepo.getByIdInWorkspace(params.input.baseScenePlanId, params.workspaceId)
      : await this.scenePlanRepo.getLatestByProject(params.projectId, params.workspaceId);
    if (!basePlan || basePlan.videoProjectId !== params.projectId) {
      throw new ControlledRevisionInputError(
        'Base ScenePlan not found for controlled revision.',
        'BASE_SCENE_PLAN_NOT_FOUND'
      );
    }

    const linkedAssets = await this.assetRepo.listAssetsByProject(params.projectId, params.workspaceId);
    const eligibleVisualAssets: MediaAsset[] = [];
    const eligibleById = new Map<string, MediaAsset>();
    for (const item of linkedAssets) {
      if (
        item.asset.status === 'VALIDATED' &&
        item.asset.storageState === 'COMMITTED' &&
        !item.asset.objectDeletedAt
      ) {
        eligibleById.set(item.asset.id, item.asset);
        if (item.asset.mediaKind === 'VIDEO' || item.asset.mediaKind === 'IMAGE') {
          eligibleVisualAssets.push(item.asset);
        }
      }
    }

    const findingMap = new Map(evalRec.reportJson.findings.map((f) => [f.id, f]));
    const originalPlan = basePlan.scenePlanJson;
    let operations: RevisionPatchOperation[] = params.input.operations ?? [];

    // Derive bounded operations automatically from findings if caller omitted explicit patches
    if (operations.length === 0) {
      const derived: RevisionPatchOperation[] = [];
      for (const finding of evalRec.reportJson.findings) {
        const targetScene =
          (finding.targetSceneId
            ? originalPlan.scenes.find((s) => s.sceneId === finding.targetSceneId)
            : undefined) ?? originalPlan.scenes[0];
        if (!targetScene) continue;

        if (finding.suggestedOperation === 'ADJUST_TRANSITION') {
          derived.push({
            operationType: 'ADJUST_TRANSITION',
            sourceFindingId: finding.id,
            rationale: finding.recommendedAction,
            targetSceneId: targetScene.sceneId,
            newTransition: { type: 'CROSSFADE', durationFrames: 15 },
          });
        } else if (finding.suggestedOperation === 'CORRECT_SUBTITLE') {
          const shortened = (targetScene.subtitleOverlayText ?? targetScene.scriptSegment)
            .split(/\s+/)
            .slice(0, 8)
            .join(' ');
          derived.push({
            operationType: 'CORRECT_SUBTITLE',
            sourceFindingId: finding.id,
            rationale: finding.recommendedAction,
            targetSceneId: targetScene.sceneId,
            newSubtitleText: shortened || 'Updated caption',
          });
        } else if (finding.suggestedOperation === 'REPLACE_ASSET') {
          const alt = eligibleVisualAssets.find((a) => a.id !== targetScene.suggestedAssetId) ??
            eligibleVisualAssets[0];
          if (alt) {
            derived.push({
              operationType: 'REPLACE_ASSET',
              sourceFindingId: finding.id,
              rationale: finding.recommendedAction,
              targetSceneId: targetScene.sceneId,
              replacementAssetId: alt.id,
            });
          }
        }
        if (derived.length >= 5) break;
      }
      operations = derived;
    }

    // Validate finding traceability & asset ownership before building patch
    const nextScenes: SceneProposalV1[] = originalPlan.scenes.map((s) => ({
      ...s,
      transitionToNext: { ...s.transitionToNext },
    }));
    const diff: RevisionBeforeAfterDiffEntry[] = [];

    for (const op of operations) {
      if (!findingMap.has(op.sourceFindingId)) {
        throw new ControlledRevisionInputError(
          `Operation references unknown finding "${op.sourceFindingId}" not in evaluation "${evalRec.id}".`,
          'INVALID_SOURCE_FINDING'
        );
      }
      const targetIdx = nextScenes.findIndex((s) => s.sceneId === op.targetSceneId);
      if (targetIdx < 0) {
        throw new ControlledRevisionInputError(
          `Operation targets unknown scene "${op.targetSceneId}".`,
          'INVALID_OPERATION_TARGET'
        );
      }
      const scene = nextScenes[targetIdx]!;

      if (op.operationType === 'REPLACE_ASSET') {
        if (!op.replacementAssetId || !eligibleById.has(op.replacementAssetId)) {
          throw new ControlledRevisionInputError(
            `Replacement asset "${op.replacementAssetId ?? ''}" is not linked, VALIDATED, and COMMITTED in workspace "${params.workspaceId}".`,
            'ASSET_NOT_ELIGIBLE'
          );
        }
        diff.push({
          sceneId: scene.sceneId,
          field: 'suggestedAssetId',
          beforeValue: scene.suggestedAssetId ?? null,
          afterValue: op.replacementAssetId,
          sourceFindingId: op.sourceFindingId,
          rationale: op.rationale,
        });
        scene.suggestedAssetId = op.replacementAssetId;
      } else if (op.operationType === 'CORRECT_SUBTITLE') {
        diff.push({
          sceneId: scene.sceneId,
          field: 'subtitleOverlayText',
          beforeValue: scene.subtitleOverlayText ?? null,
          afterValue: op.newSubtitleText ?? '',
          sourceFindingId: op.sourceFindingId,
          rationale: op.rationale,
        });
        scene.subtitleOverlayText = op.newSubtitleText ?? '';
      } else if (op.operationType === 'ADJUST_TRANSITION' && op.newTransition) {
        diff.push({
          sceneId: scene.sceneId,
          field: 'transitionToNext',
          beforeValue: scene.transitionToNext,
          afterValue: op.newTransition,
          sourceFindingId: op.sourceFindingId,
          rationale: op.rationale,
        });
        scene.transitionToNext = op.newTransition;
      } else if (op.operationType === 'ADJUST_TIMING') {
        if (op.newStartFrame !== undefined) {
          diff.push({
            sceneId: scene.sceneId,
            field: 'startFrame',
            beforeValue: scene.startFrame,
            afterValue: op.newStartFrame,
            sourceFindingId: op.sourceFindingId,
            rationale: op.rationale,
          });
          scene.startFrame = op.newStartFrame;
        }
        if (op.newEndFrame !== undefined) {
          diff.push({
            sceneId: scene.sceneId,
            field: 'endFrame',
            beforeValue: scene.endFrame,
            afterValue: op.newEndFrame,
            sourceFindingId: op.sourceFindingId,
            rationale: op.rationale,
          });
          scene.endFrame = op.newEndFrame;
        }
      } else if (op.operationType === 'REORDER_SCENE' && op.newOrderIndex !== undefined) {
        diff.push({
          sceneId: scene.sceneId,
          field: 'orderIndex',
          beforeValue: scene.orderIndex,
          afterValue: op.newOrderIndex,
          sourceFindingId: op.sourceFindingId,
          rationale: op.rationale,
        });
        scene.orderIndex = op.newOrderIndex;
      }
    }

    // Reorder scenes by orderIndex and re-pack contiguous frames if scenes moved
    if (operations.some((o) => o.operationType === 'REORDER_SCENE')) {
      nextScenes.sort((a, b) => a.orderIndex - b.orderIndex);
      let cursor = 0;
      for (let i = 0; i < nextScenes.length; i++) {
        const sc = nextScenes[i]!;
        const dur = Math.max(1, sc.endFrame - sc.startFrame);
        sc.orderIndex = i;
        sc.startFrame = cursor;
        sc.endFrame = cursor + dur;
        cursor = sc.endFrame;
        if (i === nextScenes.length - 1) {
          sc.transitionToNext = { type: 'NONE', durationFrames: 0 };
        }
      }
    }

    // Ensure last scene does not keep transitionToNext
    if (nextScenes.length > 0) {
      const last = nextScenes[nextScenes.length - 1]!;
      if (last.transitionToNext.type !== 'NONE') {
        last.transitionToNext = { type: 'NONE', durationFrames: 0 };
      }
    }

    const currentEdl = await this.edlRepo.getCurrentRevision(params.projectId, params.workspaceId);
    const baseEdlRevision = currentEdl?.revision ?? 0;
    const nextEdlRev = baseEdlRevision + 1;

    const candidatePlanRaw: ScenePlanV1 = {
      ...originalPlan,
      planRevision: originalPlan.planRevision + 1,
      scenes: nextScenes,
    };

    const schemaCheck = ScenePlanV1Schema.safeParse(candidatePlanRaw);
    let status: 'VALIDATED' | 'VALIDATION_FAILED' = 'VALIDATION_FAILED';
    let candidateEdlJson: Record<string, unknown> | null = null;
    let candidateEdlHash: string | null = null;
    let validationErrors: string[] | null = null;

    if (!schemaCheck.success) {
      validationErrors = schemaCheck.error.issues.map(
        (iss) => `${iss.path.join('.') || 'scenePlan'}: ${iss.message}`
      );
    } else if (!this.store) {
      // Fallback dry validation without store? Require store for full compiler check; if store omitted fail safely
      validationErrors = ['StreamingMediaObjectStore is required for full EDL compilation validation.'];
    } else {
      const converter = new ScenePlanToEdlConverter({
        assetRepo: this.assetRepo,
        store: this.store,
      });
      try {
        const converted = await converter.convertToCandidateEdl({
          scenePlan: schemaCheck.data,
          projectId: params.projectId,
          workspaceId: params.workspaceId,
          targetEdlRevision: nextEdlRev,
        });
        status = 'VALIDATED';
        candidateEdlJson = converted.candidateEdl as unknown as Record<string, unknown>;
        candidateEdlHash = converted.canonicalEdlHash;
      } catch (err: unknown) {
        if (err instanceof ScenePlanToEdlConversionError || err instanceof EdlCompilationError) {
          validationErrors = [`${err.code}: ${err.message}`];
        } else {
          validationErrors = [err instanceof Error ? err.message : 'EDL conversion failed'];
        }
      }
    }

    const cycleKey = params.input.cycleKey || `eval_${evalRec.id}`;
    return this.revisionRepo.saveProposal({
      videoProjectId: params.projectId,
      workspaceId: params.workspaceId,
      evaluationId: evalRec.id,
      baseScenePlanId: basePlan.id,
      baseScenePlanRevision: basePlan.planRevision,
      baseEdlRevision,
      cycleKey,
      maxAttemptsPerCycle: params.input.maxAttemptsPerCycle ?? 5,
      idempotencyKey: params.idempotencyKey,
      requestHash: params.requestHash,
      status,
      operations,
      beforeAfterDiff: diff,
      proposedScenePlan: schemaCheck.success ? schemaCheck.data : candidatePlanRaw,
      candidateEdlJson,
      candidateEdlHash,
      validationErrors,
      notes: params.input.notes,
      createdBy: params.actorSubject,
    });
  }

  public async retryProposal(params: {
    projectId: string;
    workspaceId: string;
    sourceProposalId: string;
    idempotencyKey?: string | undefined;
    requestHash: string;
    actorSubject: string;
  }): Promise<{ proposal: VideoRevisionProposalRecord; idempotentReplay: boolean }> {
    const prior = await this.revisionRepo.getByIdInWorkspace(
      params.sourceProposalId,
      params.workspaceId
    );
    if (!prior || prior.videoProjectId !== params.projectId) {
      throw new ControlledRevisionInputError(
        `Source revision proposal "${params.sourceProposalId}" not found.`,
        'EVALUATION_NOT_FOUND'
      );
    }

    return this.proposeRevision({
      projectId: params.projectId,
      workspaceId: params.workspaceId,
      input: {
        evaluationId: prior.evaluationId,
        baseScenePlanId: prior.baseScenePlanId,
        cycleKey: prior.cycleKey,
        maxAttemptsPerCycle: prior.maxAttemptsPerCycle,
        operations: prior.operationsJson,
        notes: `Retry of proposal ${prior.id} (attempt ${prior.attemptNumber})`,
      },
      idempotencyKey: params.idempotencyKey ?? `retry_${crypto.randomUUID()}`,
      requestHash: params.requestHash,
      actorSubject: params.actorSubject,
    });
  }
}
