import { buildAuthHeaders, request, ApiClientError } from './client.js';

const API_BASE_URL = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '/v1';

export type AiVideoProviderKind = 'SCENE_PLANNER' | 'VISION' | 'STT';

export interface MediaCapabilitiesDto {
  isAvailable: boolean;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  source: string | null;
  ffmpegVersion: string | null;
  ffprobeVersion: string | null;
  codecs: { libx264: boolean; aac: boolean };
  filters: {
    ass: boolean;
    subtitles: boolean;
    xfade: boolean;
    acrossfade: boolean;
    ebur128: boolean;
    silencedetect: boolean;
    blackdetect: boolean;
    freezedetect: boolean;
  };
  diagnosticHint: string | null;
}

export interface AiProviderStatusDto {
  providerKind: AiVideoProviderKind;
  providerName: string;
  enabled: boolean;
  configured: boolean;
  connectionStatus: 'DISABLED' | 'CONFIGURED_UNVERIFIED' | 'CONNECTED' | 'CONNECTION_FAILED';
  endpointHost: string | null;
  model: string | null;
  enforceHttps: boolean;
  capabilities: {
    supportsImages: boolean;
    supportsVideoFrames: boolean;
    supportsAudioTranscription: boolean;
    supportsStructuredScenePlan: boolean;
    textTransportOnly: boolean;
  };
  lastCheckedAt: string | null;
  lastLatencyMs: number | null;
  lastDiagnostic: string | null;
}

export interface VideoProjectDto {
  id: string;
  workspaceId: string;
  title: string;
  description?: string | null;
  status: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface MediaAssetDto {
  id: string;
  workspaceId: string;
  status: string;
  storageState: string;
  mediaKind: 'VIDEO' | 'AUDIO' | 'IMAGE';
  originalFilename: string;
  declaredMimeType: string;
  detectedMimeType?: string | null;
  sha256Hex?: string | null;
  expectedSizeBytes: number;
  actualSizeBytes?: number | null;
  rejectionReason?: string | null;
  metadataJson?: {
    durationMs?: number | null;
    width?: number | null;
    height?: number | null;
    fps?: number | null;
    videoCodec?: string | null;
    audioCodec?: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceQuotaDto {
  workspaceId: string;
  maxTotalBytes: number;
  reservedBytes: number;
  usedBytes: number;
  maxConcurrentUploads: number;
  activeUploadSlots: number;
}

export interface ProjectLinkedAssetDto {
  videoProjectId: string;
  assetId: string;
  workspaceId: string;
  role: string;
  sortOrder: number;
  createdAt: string;
  asset: MediaAssetDto;
}

export interface EdlClipDto {
  id: string;
  assetId: string;
  sourceInFrame: number;
  sourceOutFrame: number;
  sourceFpsNum: number;
  sourceFpsDen: number;
  timelineStartFrame: number;
  timelineEndFrame: number;
  scaleMode: 'COVER_CENTER' | 'CONTAIN_PAD';
  transitionIn: { type: 'NONE' | 'CROSSFADE'; durationFrames: number };
  clipVolume: number;
}

export interface EdlAudioTrackDto {
  id: string;
  trackKind: 'VOICEOVER' | 'BACKGROUND_MUSIC' | 'SFX';
  assetId: string;
  sourceInFrame: number;
  sourceOutFrame: number;
  sourceFpsNum: number;
  sourceFpsDen: number;
  timelineStartFrame: number;
  timelineEndFrame: number;
  gain: number;
  fadeInFrames: number;
  fadeOutFrames: number;
  ducking?: { enabled: boolean; duckGain: number };
}

export interface EdlSubtitleCueDto {
  id: string;
  startFrame: number;
  endFrame: number;
  text: string;
}

export interface VideoEdlDto {
  schemaVersion: '1.0';
  projectId: string;
  workspaceId: string;
  edlRevision: number;
  profile: 'REEL_9_16' | 'SHORT_9_16' | 'LINKEDIN_4_5' | 'YOUTUBE_16_9';
  canvas: { width: number; height: number; fpsNum: number; fpsDen: number; sar: '1:1' };
  safeZone: { topMarginPx: number; bottomMarginPx: number; leftMarginPx: number; rightMarginPx: number };
  videoClips: EdlClipDto[];
  audioTracks: EdlAudioTrackDto[];
  subtitles: {
    enabled: boolean;
    source?: { kind: 'INLINE_CUES'; cues: EdlSubtitleCueDto[] } | { kind: 'ASSET'; assetId: string };
  };
}

export interface VideoEdlRecordDto {
  id: string;
  videoProjectId: string;
  workspaceId: string;
  revision: number;
  isCurrent: boolean;
  edlJson: VideoEdlDto;
  edlHash: string;
  createdBy: string;
  createdAt: string;
}

export interface VideoEditingJobDto {
  id: string;
  videoProjectId: string;
  workspaceId: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  lastErrorCode?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VideoRenderOutputDto {
  id: string;
  videoProjectId: string;
  videoEditingJobId: string;
  workspaceId: string;
  edlRevision: number;
  status: string;
  fileSizeBytes?: number | null;
  sha256Hex?: string | null;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  createdAt: string;
}

export interface VideoScenePlanDto {
  id: string;
  videoProjectId: string;
  workspaceId: string;
  planRevision: number;
  status: string;
  promptVersion: string;
  acceptedEdlRevision?: number | null;
  scenePlanJson: {
    profile: string;
    fpsNum: number;
    fpsDen: number;
    targetDurationMs: number;
    narrativeSummary: string;
    scenes: Array<{
      sceneId: string;
      orderIndex: number;
      narrativePurpose: string;
      objective: string;
      startFrame: number;
      endFrame: number;
      scriptSegment: string;
      visualIntent: string;
      shotType: string;
      suggestedAssetId?: string | null;
      subtitleOverlayText?: string;
      transitionToNext: { type: 'NONE' | 'CROSSFADE'; durationFrames: number };
      confidence: number;
    }>;
  };
  createdAt: string;
}

export interface QualityEvaluationDto {
  id: string;
  videoProjectId: string;
  workspaceId: string;
  targetKind: 'SCENE_PLAN' | 'EDL' | 'RENDER_OUTPUT';
  targetId: string;
  reportRevision: number;
  overallScore: number;
  reportJson: {
    overallScore: number;
    targetKind: string;
    edlRevision?: number | null;
    renderOutputId?: string | null;
    dimensionScores: Record<
      string,
      { score: number | null; evidenceBasis: string; summary: string }
    >;
    findings: Array<{
      id: string;
      dimension: string;
      severity: string;
      confidence: number;
      evidenceBasis: string;
      explanation: string;
      evidenceRefs: string[];
      recommendedAction: string;
      suggestedOperation: string;
    }>;
    unavailableSignals: Array<{ dimension: string; signalName: string; reason: string }>;
    measuredFactsSummary: {
      sceneCount: number;
      edlVideoClipCount: number;
      edlAudioTrackCount: number;
      linkedValidatedAssetCount: number;
      renderOutputVerified: boolean;
      subtitleCueCount: number;
    };
    evaluatedAt: string;
  };
  createdAt: string;
}

export interface RevisionProposalDto {
  id: string;
  videoProjectId: string;
  workspaceId: string;
  evaluationId: string;
  status: string;
  cycleKey: string;
  attemptNumber: number;
  maxAttemptsPerCycle: number;
  version: number;
  beforeAfterDiffJson: Array<{
    sceneId: string;
    field: string;
    beforeValue: unknown;
    afterValue: unknown;
    sourceFindingId: string;
    rationale: string;
  }>;
  approvedEdlRevision?: number | null;
  createdAt: string;
}

export interface IntelligentWorkflowDto {
  id: string;
  videoProjectId: string;
  workspaceId: string;
  status: string;
  scenePlanId?: string | null;
  qualityEvaluationId?: string | null;
  approvedEdlRevision?: number | null;
  renderJobId?: string | null;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

function makeKey(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`.slice(0, 120);
}

function wsHeaders(workspaceId: string, idemPrefix?: string): Record<string, string> {
  const h: Record<string, string> = { 'x-workspace-id': workspaceId || 'default' };
  if (idemPrefix) {
    h['Idempotency-Key'] = makeKey(idemPrefix);
  }
  return h;
}

export const videoStudioApi = {
  getMediaCapabilities(workspaceId: string): Promise<MediaCapabilitiesDto> {
    return request<MediaCapabilitiesDto>('/video-projects/media-capabilities', {
      headers: wsHeaders(workspaceId),
    });
  },

  getAiProvidersStatus(workspaceId: string): Promise<AiProviderStatusDto[]> {
    return request<AiProviderStatusDto[]>('/video-projects/ai-providers/status', {
      headers: wsHeaders(workspaceId),
    });
  },

  configureAiProvider(
    workspaceId: string,
    payload: {
      providerKind: AiVideoProviderKind;
      enabled: boolean;
      baseUrl?: string;
      apiKey?: string;
      model?: string;
      enforceHttps?: boolean;
    }
  ): Promise<AiProviderStatusDto> {
    return request<AiProviderStatusDto>('/video-projects/ai-providers/configure', {
      method: 'POST',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify(payload),
    });
  },

  testAiProviderConnection(
    workspaceId: string,
    payload: {
      providerKind: AiVideoProviderKind;
      baseUrl?: string;
      apiKey?: string;
      model?: string;
      enforceHttps?: boolean;
      timeoutMs?: number;
    }
  ): Promise<AiProviderStatusDto> {
    return request<AiProviderStatusDto>('/video-projects/ai-providers/test', {
      method: 'POST',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify(payload),
    });
  },

  listWorkspaceAssets(
    workspaceId: string
  ): Promise<{ assets: MediaAssetDto[]; quota: WorkspaceQuotaDto | null }> {
    return request<{ assets: MediaAssetDto[]; quota: WorkspaceQuotaDto | null }>('/media-assets', {
      headers: wsHeaders(workspaceId),
    });
  },

  async uploadMediaAsset(params: {
    workspaceId: string;
    file: File;
    mediaKind: 'VIDEO' | 'AUDIO' | 'IMAGE';
  }): Promise<MediaAssetDto> {
    const initRes = await request<{
      asset: MediaAssetDto;
      quota: WorkspaceQuotaDto | null;
      idempotentReplay: boolean;
    }>('/media-assets/uploads', {
      method: 'POST',
      headers: wsHeaders(params.workspaceId, 'ui_up'),
      body: JSON.stringify({
        mediaKind: params.mediaKind,
        originalFilename: params.file.name || 'upload.bin',
        declaredMimeType:
          params.file.type ||
          (params.mediaKind === 'VIDEO'
            ? 'video/mp4'
            : params.mediaKind === 'AUDIO'
              ? 'audio/mpeg'
              : 'image/png'),
        expectedSizeBytes: params.file.size,
      }),
    });

    const authHeaders = buildAuthHeaders({
      'x-workspace-id': params.workspaceId || 'default',
      'Content-Type': 'application/octet-stream',
    });

    const putResp = await fetch(
      `${API_BASE_URL}/media-assets/uploads/${encodeURIComponent(initRes.asset.id)}/content`,
      {
        method: 'PUT',
        headers: authHeaders,
        body: params.file,
      }
    );

    const putJson = await putResp.json().catch(() => null);
    if (!putResp.ok || putJson?.success === false) {
      throw new ApiClientError(
        putResp.status,
        putJson?.error?.code || 'UPLOAD_FAILED',
        putJson?.error?.message || `Upload PUT failed with HTTP ${putResp.status}`
      );
    }
    return putJson.data as MediaAssetDto;
  },

  deleteMediaAsset(workspaceId: string, assetId: string): Promise<{ asset: MediaAssetDto }> {
    return request<{ asset: MediaAssetDto }>(`/media-assets/${encodeURIComponent(assetId)}`, {
      method: 'DELETE',
      headers: wsHeaders(workspaceId),
    });
  },

  listProjects(workspaceId: string): Promise<VideoProjectDto[]> {
    return request<VideoProjectDto[]>('/video-projects', {
      headers: wsHeaders(workspaceId),
    });
  },

  createProject(
    workspaceId: string,
    payload: { title: string; description?: string }
  ): Promise<VideoProjectDto> {
    return request<VideoProjectDto>('/video-projects', {
      method: 'POST',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify(payload),
    });
  },

  transitionProjectToReady(
    workspaceId: string,
    projectId: string,
    expectedVersion: number
  ): Promise<VideoProjectDto> {
    return request<VideoProjectDto>(`/video-projects/${encodeURIComponent(projectId)}/ready`, {
      method: 'POST',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify({ expectedVersion }),
    });
  },

  listProjectAssets(workspaceId: string, projectId: string): Promise<ProjectLinkedAssetDto[]> {
    return request<ProjectLinkedAssetDto[]>(
      `/video-projects/${encodeURIComponent(projectId)}/assets`,
      { headers: wsHeaders(workspaceId) }
    );
  },

  linkAssetToProject(
    workspaceId: string,
    projectId: string,
    payload: { assetId: string; role: 'SOURCE' | 'BROLL' | 'VOICEOVER' | 'MUSIC' | 'SUBTITLE' }
  ): Promise<unknown> {
    return request<unknown>(`/video-projects/${encodeURIComponent(projectId)}/assets`, {
      method: 'POST',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify(payload),
    });
  },

  getProjectEdl(workspaceId: string, projectId: string): Promise<VideoEdlRecordDto> {
    return request<VideoEdlRecordDto>(`/video-projects/${encodeURIComponent(projectId)}/edl`, {
      headers: wsHeaders(workspaceId),
    });
  },

  saveProjectEdl(
    workspaceId: string,
    projectId: string,
    payload: { edl: VideoEdlDto; expectedRevision?: number }
  ): Promise<VideoEdlRecordDto> {
    return request<VideoEdlRecordDto>(`/video-projects/${encodeURIComponent(projectId)}/edl`, {
      method: 'PUT',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify(payload),
    });
  },

  listJobs(workspaceId: string, projectId: string): Promise<VideoEditingJobDto[]> {
    return request<VideoEditingJobDto[]>(
      `/video-projects/${encodeURIComponent(projectId)}/jobs`,
      { headers: wsHeaders(workspaceId) }
    );
  },

  enqueueRender(workspaceId: string, projectId: string): Promise<VideoEditingJobDto> {
    return request<VideoEditingJobDto>(`/video-projects/${encodeURIComponent(projectId)}/render`, {
      method: 'POST',
      headers: wsHeaders(workspaceId, 'ui_rnd'),
      body: JSON.stringify({}),
    });
  },

  cancelJob(workspaceId: string, jobId: string): Promise<VideoEditingJobDto> {
    return request<VideoEditingJobDto>(`/video-editing-jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify({}),
    });
  },

  retryJob(workspaceId: string, jobId: string): Promise<VideoEditingJobDto> {
    return request<VideoEditingJobDto>(`/video-editing-jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
      headers: wsHeaders(workspaceId),
      body: JSON.stringify({}),
    });
  },

  listRenders(workspaceId: string, projectId: string): Promise<VideoRenderOutputDto[]> {
    return request<VideoRenderOutputDto[]>(
      `/video-projects/${encodeURIComponent(projectId)}/renders`,
      { headers: wsHeaders(workspaceId) }
    );
  },

  evaluateRenderOutput(
    workspaceId: string,
    projectId: string,
    renderId: string,
    proposeControlledRevision: boolean
  ): Promise<{
    evaluation: QualityEvaluationDto;
    revisionProposal: RevisionProposalDto | null;
  }> {
    return request<{ evaluation: QualityEvaluationDto; revisionProposal: RevisionProposalDto | null }>(
      `/video-projects/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(renderId)}/evaluate`,
      {
        method: 'POST',
        headers: wsHeaders(workspaceId, 'ui_posteval'),
        body: JSON.stringify({ proposeControlledRevision }),
      }
    );
  },

  listScenePlans(workspaceId: string, projectId: string): Promise<VideoScenePlanDto[]> {
    return request<VideoScenePlanDto[]>(
      `/video-projects/${encodeURIComponent(projectId)}/ai-plans`,
      { headers: wsHeaders(workspaceId) }
    );
  },

  enqueueScenePlanGeneration(
    workspaceId: string,
    projectId: string,
    payload: { profile: string; targetDurationMs: number; brief: string; script?: string }
  ): Promise<unknown> {
    return request<unknown>(`/video-projects/${encodeURIComponent(projectId)}/ai-plans/generate`, {
      method: 'POST',
      headers: wsHeaders(workspaceId, 'ui_plan'),
      body: JSON.stringify(payload),
    });
  },

  acceptScenePlan(workspaceId: string, projectId: string, planId: string): Promise<unknown> {
    return request<unknown>(
      `/video-projects/${encodeURIComponent(projectId)}/ai-plans/${encodeURIComponent(planId)}/accept`,
      { method: 'POST', headers: wsHeaders(workspaceId), body: JSON.stringify({}) }
    );
  },

  approveEdlFromPlan(
    workspaceId: string,
    projectId: string,
    planId: string
  ): Promise<unknown> {
    return request<unknown>(
      `/video-projects/${encodeURIComponent(projectId)}/ai-plans/${encodeURIComponent(planId)}/approve-edl`,
      {
        method: 'POST',
        headers: wsHeaders(workspaceId, 'ui_appedl'),
        body: JSON.stringify({}),
      }
    );
  },

  listEvaluations(workspaceId: string, projectId: string): Promise<QualityEvaluationDto[]> {
    return request<QualityEvaluationDto[]>(
      `/video-projects/${encodeURIComponent(projectId)}/quality-evaluations`,
      { headers: wsHeaders(workspaceId) }
    );
  },

  evaluateQuality(
    workspaceId: string,
    projectId: string,
    payload: { brief?: string; script?: string }
  ): Promise<QualityEvaluationDto> {
    return request<QualityEvaluationDto>(
      `/video-projects/${encodeURIComponent(projectId)}/quality-evaluations`,
      {
        method: 'POST',
        headers: wsHeaders(workspaceId, 'ui_qeval'),
        body: JSON.stringify(payload),
      }
    );
  },

  listRevisionProposals(workspaceId: string, projectId: string): Promise<RevisionProposalDto[]> {
    return request<RevisionProposalDto[]>(
      `/video-projects/${encodeURIComponent(projectId)}/revision-proposals`,
      { headers: wsHeaders(workspaceId) }
    );
  },

  approveRevisionProposal(
    workspaceId: string,
    projectId: string,
    proposalId: string,
    expectedVersion: number
  ): Promise<unknown> {
    return request<unknown>(
      `/video-projects/${encodeURIComponent(projectId)}/revision-proposals/${encodeURIComponent(proposalId)}/approve`,
      {
        method: 'POST',
        headers: wsHeaders(workspaceId),
        body: JSON.stringify({ expectedVersion }),
      }
    );
  },

  rejectRevisionProposal(
    workspaceId: string,
    projectId: string,
    proposalId: string,
    expectedVersion: number
  ): Promise<unknown> {
    return request<unknown>(
      `/video-projects/${encodeURIComponent(projectId)}/revision-proposals/${encodeURIComponent(proposalId)}/reject`,
      {
        method: 'POST',
        headers: wsHeaders(workspaceId),
        body: JSON.stringify({ expectedVersion }),
      }
    );
  },

  listWorkflows(workspaceId: string, projectId: string): Promise<IntelligentWorkflowDto[]> {
    return request<IntelligentWorkflowDto[]>(
      `/video-projects/${encodeURIComponent(projectId)}/intelligent-workflows`,
      { headers: wsHeaders(workspaceId) }
    );
  },

  startWorkflow(
    workspaceId: string,
    projectId: string,
    payload: { profile: string; targetDurationMs: number; brief: string; script?: string }
  ): Promise<IntelligentWorkflowDto> {
    return request<IntelligentWorkflowDto>(
      `/video-projects/${encodeURIComponent(projectId)}/intelligent-workflows`,
      {
        method: 'POST',
        headers: wsHeaders(workspaceId, 'ui_wf'),
        body: JSON.stringify({ brief: payload, autoProposeRevisions: true }),
      }
    );
  },

  async fetchAuthenticatedObjectUrl(
    workspaceId: string,
    relativeApiPath: string
  ): Promise<string> {
    const normalized = relativeApiPath.startsWith('/') ? relativeApiPath : `/${relativeApiPath}`;
    const resp = await fetch(`${API_BASE_URL}${normalized}`, {
      headers: buildAuthHeaders({ 'x-workspace-id': workspaceId || 'default' }),
    });
    if (!resp.ok) {
      throw new ApiClientError(
        resp.status,
        'MEDIA_FETCH_FAILED',
        `Unable to stream media object (HTTP ${resp.status}).`
      );
    }
    const blob = await resp.blob();
    return URL.createObjectURL(blob);
  },
};
