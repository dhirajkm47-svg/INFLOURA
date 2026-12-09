import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import {
  SqliteMediaAssetRepository,
  SqliteVideoProjectRepository,
  SqliteVideoEdlRepository,
  SqliteVideoRenderOutputRepository,
  SqliteVideoAiPlanningJobRepository,
  SqliteVideoScenePlanRepository,
  SqliteVideoScenePlanReviewRepository,
  SqliteVideoQualityEvaluationRepository,
  SqliteVideoRevisionProposalRepository,
  SqliteVideoIntelligentWorkflowRepository,
  type DatabaseInstance,
} from '@infloura/database';
import {
  createMediaObjectStoreFromConfig,
  type MediaStorageFactoryR2Input,
  type MediaStorageProviderKind,
} from './storage/storage-provider-factory.js';
import type { IReconcilableMediaObjectStore } from './storage/streaming-object-store.interface.js';
import { ActiveUploadWriterRegistry } from './ingestion/active-upload-writer-registry.js';
import { UploadIngestionCoordinator } from './ingestion/upload-ingestion-coordinator.js';
import { MediaValidationRunner } from './validation/media-validation-runner.js';
import { MediaAssetReconciler } from './ingestion/media-asset-reconciler.js';
import { FfmpegBinaryResolver } from './ffmpeg/binary-resolver.js';
import { AiVideoProviderRegistry } from './intelligence/ai-provider-registry.js';
import { VideoProjectRenderService } from './renderer/video-project-render-service.js';
import { VideoEditingRenderProcessor } from './worker/video-editing-render-processor.js';
import { createScenePlannerProvider } from './planner/scene-planner-provider.js';
import { AiScenePlanningEngine } from './planner/ai-scene-planning-engine.js';
import { IntelligentEditingOrchestrator } from './orchestrator/intelligent-editing-orchestrator.js';
import {
  DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS,
  RENDER_FREE_STAGING_VALIDATION_LIMITS,
  type SourceMediaValidationLimits,
} from './validation/limits.js';

export interface MediaRuntimeCoreOptions {
  dbInstance: DatabaseInstance;
  managedMediaDir?: string | undefined;
  limitsProfile?: 'default' | 'render_free' | undefined;
  ffmpegPath?: string | undefined;
  ffprobePath?: string | undefined;
  storageProvider?: MediaStorageProviderKind | undefined;
  r2?: MediaStorageFactoryR2Input | undefined;
}

export interface MediaRuntimeCore {
  managedMediaDir: string;
  storageProvider: MediaStorageProviderKind;
  limitsProfile: 'default' | 'render_free';
  limits: SourceMediaValidationLimits;
  binaryResolver: FfmpegBinaryResolver;
  aiProviderRegistry: AiVideoProviderRegistry;
  store: IReconcilableMediaObjectStore;
  writerRegistry: ActiveUploadWriterRegistry;
  assetRepo: SqliteMediaAssetRepository;
  projectRepo: SqliteVideoProjectRepository;
  edlRepo: SqliteVideoEdlRepository;
  outputRepo: SqliteVideoRenderOutputRepository;
  aiPlanningJobRepo: SqliteVideoAiPlanningJobRepository;
  scenePlanRepo: SqliteVideoScenePlanRepository;
  scenePlanReviewRepo: SqliteVideoScenePlanReviewRepository;
  qualityEvalRepo: SqliteVideoQualityEvaluationRepository;
  revisionProposalRepo: SqliteVideoRevisionProposalRepository;
  intelligentWorkflowRepo: SqliteVideoIntelligentWorkflowRepository;
  coordinator: UploadIngestionCoordinator;
  validationRunner: MediaValidationRunner;
  reconciler: MediaAssetReconciler;
  renderService: VideoProjectRenderService;
  renderProcessor: VideoEditingRenderProcessor;
  aiScenePlanningEngine: AiScenePlanningEngine;
  intelligentOrchestrator: IntelligentEditingOrchestrator;
}

/**
 * Shared provider-neutral media runtime factory reused by both `apps/api` and `apps/worker`
 * so storage configuration, workspace media directories, FFmpeg resolution, and validation limits never diverge.
 */
export async function createMediaRuntimeCore(
  options: MediaRuntimeCoreOptions
): Promise<MediaRuntimeCore> {
  const rawDir =
    options.managedMediaDir ||
    process.env['INFLOURA_MANAGED_MEDIA_DIR'] ||
    './.infloura/assets/reels';
  const managedMediaDir = path.resolve(rawDir);

  await fs.mkdir(managedMediaDir, { recursive: true });
  await fs.access(managedMediaDir, constants.R_OK | constants.W_OK);

  const limitsProfile = options.limitsProfile ?? 'default';
  const limits =
    limitsProfile === 'render_free'
      ? RENDER_FREE_STAGING_VALIDATION_LIMITS
      : DEFAULT_SOURCE_MEDIA_VALIDATION_LIMITS;

  const binaryResolver = new FfmpegBinaryResolver({
    ...(options.ffmpegPath ? { ffmpegPath: options.ffmpegPath } : {}),
    ...(options.ffprobePath ? { ffprobePath: options.ffprobePath } : {}),
  });
  const aiProviderRegistry = new AiVideoProviderRegistry();

  const resolvedStore = createMediaObjectStoreFromConfig({
    provider: options.storageProvider,
    localRootDir: managedMediaDir,
    r2: {
      ...options.r2,
      scratchRootDir:
        options.r2?.scratchRootDir ?? path.join(managedMediaDir, '.tmp', 'r2_scratch'),
    },
  });
  const storageProvider = resolvedStore.provider;
  const store = resolvedStore.store;
  const writerRegistry = new ActiveUploadWriterRegistry();

  const assetRepo = new SqliteMediaAssetRepository(options.dbInstance);
  const projectRepo = new SqliteVideoProjectRepository(options.dbInstance);
  const edlRepo = new SqliteVideoEdlRepository(options.dbInstance);
  const outputRepo = new SqliteVideoRenderOutputRepository(options.dbInstance);
  const aiPlanningJobRepo = new SqliteVideoAiPlanningJobRepository(options.dbInstance);
  const scenePlanRepo = new SqliteVideoScenePlanRepository(options.dbInstance);
  const scenePlanReviewRepo = new SqliteVideoScenePlanReviewRepository(options.dbInstance);
  const qualityEvalRepo = new SqliteVideoQualityEvaluationRepository(options.dbInstance);
  const revisionProposalRepo = new SqliteVideoRevisionProposalRepository(options.dbInstance);
  const intelligentWorkflowRepo = new SqliteVideoIntelligentWorkflowRepository(options.dbInstance);

  const coordinator = new UploadIngestionCoordinator({
    assetRepo,
    store,
    writerRegistry,
    limits,
  });

  const validationRunner = new MediaValidationRunner({
    assetRepo,
    store,
    limits,
    binaryResolver,
    ffprobePath: options.ffprobePath,
  });

  const reconciler = new MediaAssetReconciler({
    assetRepo,
    outputRepo,
    store,
    writerRegistry,
    validationRunner,
  });

  const renderService = new VideoProjectRenderService({
    edlRepo,
    outputRepo,
    assetRepo,
    store,
    binaryResolver,
    ffmpegThreads: limitsProfile === 'render_free' ? 1 : 2,
    tempBaseDir: path.join(managedMediaDir, '.tmp', 'render_work'),
  });

  const renderProcessor = new VideoEditingRenderProcessor({
    renderService,
  });

  const scenePlannerProvider = createScenePlannerProvider();
  const aiScenePlanningEngine = new AiScenePlanningEngine({
    projectRepo,
    assetRepo,
    scenePlanRepo,
    provider: scenePlannerProvider,
    store,
  });

  const intelligentOrchestrator = new IntelligentEditingOrchestrator({
    workflowRepo: intelligentWorkflowRepo,
    projectRepo,
    assetRepo,
    aiPlanningJobRepo,
    scenePlanRepo,
    edlRepo,
    outputRepo,
    qualityEvalRepo,
    revisionRepo: revisionProposalRepo,
    store,
    provider: scenePlannerProvider,
  });

  return {
    managedMediaDir,
    storageProvider,
    limitsProfile,
    limits,
    binaryResolver,
    aiProviderRegistry,
    store,
    writerRegistry,
    assetRepo,
    projectRepo,
    edlRepo,
    outputRepo,
    aiPlanningJobRepo,
    scenePlanRepo,
    scenePlanReviewRepo,
    qualityEvalRepo,
    revisionProposalRepo,
    intelligentWorkflowRepo,
    coordinator,
    validationRunner,
    reconciler,
    renderService,
    renderProcessor,
    aiScenePlanningEngine,
    intelligentOrchestrator,
  };
}
