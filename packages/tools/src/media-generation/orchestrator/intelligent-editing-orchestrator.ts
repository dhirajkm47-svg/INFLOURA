import crypto from 'node:crypto';
import type {
  IVideoAiPlanningJobRepository,
  IMediaAssetRepository,
  IVideoEdlRepository,
  IVideoIntelligentWorkflowRepository,
  IVideoProjectRepository,
  IVideoQualityEvaluationRepository,
  IVideoRenderOutputRepository,
  IVideoRevisionProposalRepository,
  IVideoScenePlanRepository,
} from '@infloura/database';
import type { VideoIntelligentWorkflow } from '@infloura/schemas';
import type { IStreamingMediaObjectStore } from '../storage/streaming-object-store.interface.js';
import { analyzeContentForPlanning } from '../intelligence/content-intelligence.js';
import { AssetIntelligenceService } from '../intelligence/asset-intelligence.js';
import { AiScenePlanningEngine } from '../planner/ai-scene-planning-engine.js';
import { ScenePlanToEdlConverter } from '../planner/scene-plan-to-edl-converter.js';
import { VideoQualityEvaluator } from '../evaluation/video-quality-evaluator.js';
import { ControlledRevisionEngine } from '../evaluation/controlled-revision-engine.js';
import type { IAiScenePlannerProvider } from '../planner/scene-planner.interface.js';

export class IntelligentOrchestratorError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable = false
  ) {
    super(message);
    this.name = 'IntelligentOrchestratorError';
  }
}

export interface IntelligentEditingOrchestratorOptions {
  workflowRepo: IVideoIntelligentWorkflowRepository;
  projectRepo: IVideoProjectRepository;
  assetRepo: IMediaAssetRepository;
  aiPlanningJobRepo: IVideoAiPlanningJobRepository;
  scenePlanRepo: IVideoScenePlanRepository;
  edlRepo: IVideoEdlRepository;
  outputRepo?: IVideoRenderOutputRepository | undefined;
  qualityEvalRepo: IVideoQualityEvaluationRepository;
  revisionRepo: IVideoRevisionProposalRepository;
  store: IStreamingMediaObjectStore;
  provider: IAiScenePlannerProvider;
}

/**
 * M6.12 Intelligent Editing Orchestrator.
 * Executes stages 1-9 deterministically with per-stage durable checkpoints, lease fencing,
 * idempotency keys, and recovery support, always pausing at AWAITING_HUMAN_REVIEW.
 */
export class IntelligentEditingOrchestrator {
  private readonly workflowRepo: IVideoIntelligentWorkflowRepository;
  private readonly projectRepo: IVideoProjectRepository;
  private readonly assetRepo: IMediaAssetRepository;
  private readonly aiPlanningJobRepo: IVideoAiPlanningJobRepository;
  private readonly scenePlanRepo: IVideoScenePlanRepository;
  private readonly edlRepo: IVideoEdlRepository;
  private readonly outputRepo?: IVideoRenderOutputRepository | undefined;
  private readonly qualityEvalRepo: IVideoQualityEvaluationRepository;
  private readonly revisionRepo: IVideoRevisionProposalRepository;
  private readonly store: IStreamingMediaObjectStore;
  private readonly provider: IAiScenePlannerProvider;

  constructor(options: IntelligentEditingOrchestratorOptions) {
    this.workflowRepo = options.workflowRepo;
    this.projectRepo = options.projectRepo;
    this.assetRepo = options.assetRepo;
    this.aiPlanningJobRepo = options.aiPlanningJobRepo;
    this.scenePlanRepo = options.scenePlanRepo;
    this.edlRepo = options.edlRepo;
    this.outputRepo = options.outputRepo;
    this.qualityEvalRepo = options.qualityEvalRepo;
    this.revisionRepo = options.revisionRepo;
    this.store = options.store;
    this.provider = options.provider;
  }

  public async executeLeasedWorkflow(
    initialWorkflow: VideoIntelligentWorkflow,
    options: {
      workerId: string;
      signal?: AbortSignal | undefined;
      isLeaseFenced?: (() => boolean) | undefined;
    }
  ): Promise<VideoIntelligentWorkflow> {
    let wf = initialWorkflow;
    const workerId = options.workerId;
    const leaseEpoch = initialWorkflow.leaseEpoch;

    const assertActive = () => {
      if (options.signal?.aborted || options.isLeaseFenced?.()) {
        throw new IntelligentOrchestratorError(
          'Workflow aborted or lease fenced during orchestration.',
          'LEASE_FENCED_OR_CANCELLED',
          false
        );
      }
    };

    // Stage 1 -> CONTENT_ANALYZED
    if (wf.status === 'BRIEF_VALIDATED') {
      assertActive();
      const content = await analyzeContentForPlanning(wf.inputJson.brief, { signal: options.signal });
      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'CONTENT_ANALYZED',
        details: { segmentCount: content.segments.length, language: content.detectedLanguage },
      });
    }

    // Stage 2 -> ASSETS_ANALYZED
    if (wf.status === 'CONTENT_ANALYZED') {
      assertActive();
      const content = await analyzeContentForPlanning(wf.inputJson.brief, { signal: options.signal });
      const assetIntel = new AssetIntelligenceService({ assetRepo: this.assetRepo, store: this.store });
      const intelRes = await assetIntel.matchAssetsForProject({
        projectId: wf.videoProjectId,
        workspaceId: wf.workspaceId,
        profile: wf.inputJson.brief.profile,
        segments: content.segments,
      });
      if (intelRes.eligibleAssets.length === 0) {
        throw new IntelligentOrchestratorError(
          'No eligible VALIDATED+COMMITTED assets linked to project.',
          'NO_ELIGIBLE_ASSETS',
          false
        );
      }
      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'ASSETS_ANALYZED',
        details: { eligibleAssetCount: intelRes.eligibleAssets.length },
      });
    }

    // Stage 3 -> PLANNING_QUEUED
    if (wf.status === 'ASSETS_ANALYZED') {
      assertActive();
      const planIdem = `wf_plan_${wf.id}_r${wf.retryGeneration}`;
      const { job } = await this.aiPlanningJobRepo.enqueueJob({
        videoProjectId: wf.videoProjectId,
        workspaceId: wf.workspaceId,
        idempotencyKey: planIdem,
        requestHash: crypto.createHash('sha256').update(planIdem).digest('hex'),
        brief: wf.inputJson.brief,
        promptVersion: 'scene-planner-v1.0',
        correlationId: wf.correlationId,
        actorSubject: workerId,
        maxAttempts: 2,
      });
      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'PLANNING_QUEUED',
        planningJobId: job.id,
      });
    }

    // Stage 4 -> PLANNING_COMPLETED
    if (wf.status === 'PLANNING_QUEUED') {
      assertActive();
      let planRecord =
        wf.scenePlanId
          ? await this.scenePlanRepo.getByIdInWorkspace(wf.scenePlanId, wf.workspaceId)
          : await this.scenePlanRepo.getLatestByProject(wf.videoProjectId, wf.workspaceId);

      if (!planRecord) {
        const job = wf.planningJobId
          ? (this.aiPlanningJobRepo.claimJobById
              ? await this.aiPlanningJobRepo.claimJobById(wf.planningJobId, workerId, 60_000)
              : null) ??
            (await this.aiPlanningJobRepo.getByIdInWorkspace(wf.planningJobId, wf.workspaceId))
          : null;
        if (!job) {
          throw new IntelligentOrchestratorError('Missing planning job for workflow.', 'PLANNING_JOB_MISSING', false);
        }
        const engine = new AiScenePlanningEngine({
          projectRepo: this.projectRepo,
          assetRepo: this.assetRepo,
          scenePlanRepo: this.scenePlanRepo,
          provider: this.provider,
          store: this.store,
          actorSubject: workerId,
        });
        const execRes = await engine.executePlanningJob(job, {
          signal: options.signal,
          isLeaseFenced: options.isLeaseFenced,
        });
        if (job.status === 'RUNNING') {
          await this.aiPlanningJobRepo.completeJob(job.id, workerId, job.leaseEpoch, {
            modelId: execRes.telemetry.modelId,
            providerName: execRes.telemetry.providerName,
            tokenUsage: execRes.telemetry.tokenUsage,
          });
        }
        planRecord = execRes.planRecord;
      }

      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'PLANNING_COMPLETED',
        scenePlanId: planRecord.id,
        scenePlanRevision: planRecord.planRevision,
      });
    }

    // Stage 5-6 -> CANDIDATE_EDL_VALIDATED
    if (wf.status === 'PLANNING_COMPLETED') {
      assertActive();
      const planRec = wf.scenePlanId
        ? await this.scenePlanRepo.getByIdInWorkspace(wf.scenePlanId, wf.workspaceId)
        : null;
      if (!planRec) {
        throw new IntelligentOrchestratorError('Missing ScenePlan at validation stage.', 'SCENE_PLAN_MISSING', false);
      }
      const converter = new ScenePlanToEdlConverter({ assetRepo: this.assetRepo, store: this.store });
      const currentEdl = await this.edlRepo.getCurrentRevision(wf.videoProjectId, wf.workspaceId);
      const converted = await converter.convertToCandidateEdl({
        scenePlan: planRec.scenePlanJson,
        projectId: wf.videoProjectId,
        workspaceId: wf.workspaceId,
        targetEdlRevision: (currentEdl?.revision ?? 0) + 1,
      });
      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'CANDIDATE_EDL_VALIDATED',
        details: { canonicalEdlHash: converted.canonicalEdlHash },
      });
    }

    // Stage 7 -> QUALITY_EVALUATED
    if (wf.status === 'CANDIDATE_EDL_VALIDATED') {
      assertActive();
      const evaluator = new VideoQualityEvaluator({
        projectRepo: this.projectRepo,
        assetRepo: this.assetRepo,
        scenePlanRepo: this.scenePlanRepo,
        edlRepo: this.edlRepo,
        outputRepo: this.outputRepo,
      });
      const report = await evaluator.evaluateProject({
        projectId: wf.videoProjectId,
        workspaceId: wf.workspaceId,
        targetKind: 'SCENE_PLAN',
        scenePlanId: wf.scenePlanId ?? undefined,
        brief: wf.inputJson.brief.brief,
        script: wf.inputJson.brief.script,
        correlationId: wf.correlationId,
      });
      const evalIdem = `wf_eval_${wf.id}_r${wf.retryGeneration}`;
      const savedEval = await this.qualityEvalRepo.saveEvaluation({
        videoProjectId: wf.videoProjectId,
        workspaceId: wf.workspaceId,
        idempotencyKey: evalIdem,
        requestHash: crypto.createHash('sha256').update(evalIdem).digest('hex'),
        targetKind: report.targetKind,
        targetId: report.targetId,
        report,
        createdBy: workerId,
      });
      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'QUALITY_EVALUATED',
        qualityEvaluationId: savedEval.record.id,
        details: { overallScore: report.overallScore, findingCount: report.findings.length },
      });
    }

    // Stage 8 -> REVISION_PROPOSED (optional bounded candidate revision; never auto-approved!)
    if (wf.status === 'QUALITY_EVALUATED') {
      assertActive();
      let proposalId: string | undefined = wf.revisionProposalId ?? undefined;
      if (wf.inputJson.autoProposeRevisions && wf.qualityEvaluationId && wf.scenePlanId) {
        const evalRec = await this.qualityEvalRepo.getByIdInWorkspace(wf.qualityEvaluationId, wf.workspaceId);
        const hasActionable = evalRec?.reportJson.findings.some((f) => f.suggestedOperation !== 'NONE');
        if (evalRec && hasActionable) {
          const revEngine = new ControlledRevisionEngine({
            evalRepo: this.qualityEvalRepo,
            scenePlanRepo: this.scenePlanRepo,
            edlRepo: this.edlRepo,
            assetRepo: this.assetRepo,
            revisionRepo: this.revisionRepo,
            store: this.store,
          });
          const revIdem = `wf_rev_${wf.id}_r${wf.retryGeneration}`;
          const proposed = await revEngine.proposeRevision({
            projectId: wf.videoProjectId,
            workspaceId: wf.workspaceId,
            input: {
              evaluationId: evalRec.id,
              baseScenePlanId: wf.scenePlanId,
              cycleKey: `wf_${wf.id}`,
              maxAttemptsPerCycle: 5,
            },
            idempotencyKey: revIdem,
            requestHash: crypto.createHash('sha256').update(revIdem).digest('hex'),
            actorSubject: workerId,
          });
          proposalId = proposed.proposal.id;
        }
      }

      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'REVISION_PROPOSED',
        revisionProposalId: proposalId,
      });
    }

    // Stage 9 -> AWAITING_HUMAN_REVIEW (releases worker lease; operator approval strictly required)
    if (wf.status === 'REVISION_PROPOSED') {
      assertActive();
      wf = await this.workflowRepo.checkpointStage({
        workflowId: wf.id,
        workerId,
        leaseEpoch,
        newStatus: 'AWAITING_HUMAN_REVIEW',
      });
    }

    return wf;
  }
}
