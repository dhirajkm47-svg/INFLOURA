import React, { useState, useEffect, useCallback } from 'react';
import {
  Film,
  Plus,
  RefreshCw,
  CheckCircle2,
  FolderKanban,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import {
  videoStudioApi,
  type AiProviderStatusDto,
  type MediaAssetDto,
  type MediaCapabilitiesDto,
  type ProjectLinkedAssetDto,
  type QualityEvaluationDto,
  type RevisionProposalDto,
  type VideoEditingJobDto,
  type VideoEdlRecordDto,
  type VideoProjectDto,
  type VideoRenderOutputDto,
  type VideoScenePlanDto,
  type WorkspaceQuotaDto,
} from '../api/video-studio.js';
import { CapabilityTelemetryBar } from '../components/video-studio/CapabilityTelemetryBar.js';
import { MediaLibraryPanel } from '../components/video-studio/MediaLibraryPanel.js';
import { TimelineEdlWorkbench } from '../components/video-studio/TimelineEdlWorkbench.js';
import { RenderOutputAndEvaluationPanel } from '../components/video-studio/RenderOutputAndEvaluationPanel.js';
import { Badge, getStatusBadgeVariant } from '../components/common/Badge.js';
import { Button } from '../components/common/Button.js';
import { StatusStateBanner } from '../components/hud/StatusStateBanner.js';

type StudioSubTab = 'timeline' | 'media' | 'renders';

export interface VideoStudioPageProps {
  readonly isReadOnly?: boolean | undefined;
}

export const VideoStudioPage: React.FC<VideoStudioPageProps> = ({ isReadOnly = false }) => {
  const [workspaceId, setWorkspaceId] = useState('default');
  const [subTab, setSubTab] = useState<StudioSubTab>('timeline');

  const [capabilities, setCapabilities] = useState<MediaCapabilitiesDto | null>(null);
  const [providers, setProviders] = useState<AiProviderStatusDto[]>([]);
  const [assets, setAssets] = useState<MediaAssetDto[]>([]);
  const [quota, setQuota] = useState<WorkspaceQuotaDto | null>(null);
  const [projects, setProjects] = useState<VideoProjectDto[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  const [projectAssets, setProjectAssets] = useState<ProjectLinkedAssetDto[]>([]);
  const [edlRecord, setEdlRecord] = useState<VideoEdlRecordDto | null>(null);
  const [scenePlans, setScenePlans] = useState<VideoScenePlanDto[]>([]);
  const [jobs, setJobs] = useState<VideoEditingJobDto[]>([]);
  const [renders, setRenders] = useState<VideoRenderOutputDto[]>([]);
  const [evaluations, setEvaluations] = useState<QualityEvaluationDto[]>([]);
  const [revisions, setRevisions] = useState<RevisionProposalDto[]>([]);

  const [newTitle, setNewTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadWorkspaceData = useCallback(async () => {
    if (isReadOnly) {
      setCapabilities(null);
      setProviders([]);
      setAssets([]);
      setQuota(null);
      setProjects([]);
      setSelectedProjectId(null);
      setErrorMsg(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [capsRes, provRes, libRes, projRes] = await Promise.all([
        videoStudioApi.getMediaCapabilities(workspaceId).catch(() => null),
        videoStudioApi.getAiProvidersStatus(workspaceId).catch(() => []),
        videoStudioApi.listWorkspaceAssets(workspaceId).catch(() => ({ assets: [], quota: null })),
        videoStudioApi.listProjects(workspaceId).catch(() => []),
      ]);
      setCapabilities(capsRes);
      setProviders(provRes);
      setAssets(libRes.assets);
      setQuota(libRes.quota);
      setProjects(projRes);
      setErrorMsg(null);

      setSelectedProjectId((prev) => {
        if (prev && projRes.some((p) => p.id === prev)) return prev;
        return projRes[0]?.id ?? null;
      });
    } catch (e: unknown) {
      setErrorMsg((e as Error)?.message || 'Failed to load Video Studio telemetry.');
    } finally {
      setLoading(false);
    }
  }, [workspaceId, isReadOnly]);

  const loadSelectedProjectDetails = useCallback(async () => {
    if (isReadOnly || !selectedProjectId) {
      setProjectAssets([]);
      setEdlRecord(null);
      setScenePlans([]);
      setJobs([]);
      setRenders([]);
      setEvaluations([]);
      setRevisions([]);
      return;
    }

    try {
      const [pa, edl, plans, jobList, renderList, evalList, revList] = await Promise.all([
        videoStudioApi.listProjectAssets(workspaceId, selectedProjectId).catch(() => []),
        videoStudioApi.getProjectEdl(workspaceId, selectedProjectId).catch(() => null),
        videoStudioApi.listScenePlans(workspaceId, selectedProjectId).catch(() => []),
        videoStudioApi.listJobs(workspaceId, selectedProjectId).catch(() => []),
        videoStudioApi.listRenders(workspaceId, selectedProjectId).catch(() => []),
        videoStudioApi.listEvaluations(workspaceId, selectedProjectId).catch(() => []),
        videoStudioApi.listRevisionProposals(workspaceId, selectedProjectId).catch(() => []),
      ]);
      setProjectAssets(pa);
      setEdlRecord(edl);
      setScenePlans(plans);
      setJobs(jobList);
      setRenders(renderList);
      setEvaluations(evalList);
      setRevisions(revList);
    } catch (e: unknown) {
      setErrorMsg((e as Error)?.message || 'Failed to load project workspace.');
    }
  }, [workspaceId, selectedProjectId, isReadOnly]);

  const refreshAll = useCallback(async () => {
    if (isReadOnly) return;
    await loadWorkspaceData();
    await loadSelectedProjectDetails();
  }, [loadWorkspaceData, loadSelectedProjectDetails, isReadOnly]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    loadSelectedProjectDetails();
  }, [loadSelectedProjectDetails]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnly) {
      setErrorMsg('Read-Only Demo Mode: operator authentication required to create video projects.');
      return;
    }
    if (!newTitle.trim()) return;
    try {
      const created = await videoStudioApi.createProject(workspaceId, { title: newTitle.trim() });
      setNewTitle('');
      setSelectedProjectId(created.id);
      await loadWorkspaceData();
    } catch (err: unknown) {
      setErrorMsg((err as Error)?.message || 'Failed to create video project.');
    }
  };

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;

  return (
    <div className="jarvis-grid-bg rounded-2xl p-4 sm:p-6 border border-cyan-900/30 space-y-5 font-mono text-xs">
      {/* Studio HUD Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-100 flex flex-wrap items-center gap-2.5 tracking-wide">
            <span className="p-1.5 rounded-lg bg-cyan-950/80 border border-cyan-500/40 text-cyan-400">
              <Film className="w-5 h-5" />
            </span>
            <span>AI Video Editing Studio V1</span>
            <Badge variant="cyan" size="sm">
              HUMAN-GATED DETERMINISTIC ENGINE
            </Badge>
          </h2>
          <p className="text-slate-400 text-[11px] mt-1">
            Scene Planning • Deterministic EDL • Post-Render Evaluation • Zero Auto-Render / Zero Auto-Publish
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1">
            <span className="text-slate-500">WORKSPACE:</span>
            <input
              type="text"
              value={workspaceId}
              disabled={isReadOnly}
              aria-label="Workspace ID"
              onChange={(e) => setWorkspaceId(e.target.value.trim() || 'default')}
              className="bg-transparent text-cyan-300 w-24 focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={isReadOnly}
            title={isReadOnly ? 'Operator authentication required to sync workspace media' : undefined}
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-cyan-400' : ''}`} />}
            onClick={refreshAll}
          >
            Sync Workspace
          </Button>
        </div>
      </div>

      {isReadOnly && (
        <StatusStateBanner
          variant="info"
          title="Read-Only Demo Access Active"
          message="Workspace Video Studio projects, media asset uploads, EDL editing, and render triggers require an authenticated Operator API key with workspace membership."
        />
      )}

      {/* Capabilities + AI Providers Matrix (Truthful statuses, zero fake LIVE badges) */}
      {!isReadOnly && (
        <CapabilityTelemetryBar
          workspaceId={workspaceId}
          capabilities={capabilities}
          providers={providers}
          onRefresh={loadWorkspaceData}
        />
      )}

      {errorMsg && (
        <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Project Overview & Creation Bar */}
      <div className="jarvis-hud-panel rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-cyan-300 font-semibold">
            <FolderKanban className="w-4 h-4 text-cyan-400" />
            <span>Active Project:</span>
          </div>
          <select
            value={selectedProjectId ?? ''}
            onChange={(e) => setSelectedProjectId(e.target.value || null)}
            className="bg-slate-950 border border-slate-700 rounded px-3 py-1.5 text-slate-100 min-w-[220px]"
          >
            {projects.length === 0 && <option value="">No video projects yet</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.status})
              </option>
            ))}
          </select>

          {selectedProject && (
            <div className="flex items-center gap-2">
              <Badge variant={getStatusBadgeVariant(selectedProject.status)} size="sm">
                {selectedProject.status}
              </Badge>
              {selectedProject.status === 'DRAFT' && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isReadOnly}
                  leftIcon={<CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                  onClick={async () => {
                    if (isReadOnly) return;
                    await videoStudioApi.transitionProjectToReady(
                      workspaceId,
                      selectedProject.id,
                      selectedProject.version
                    );
                    await refreshAll();
                  }}
                >
                  Mark READY
                </Button>
              )}
            </div>
          )}
        </div>

        <form onSubmit={handleCreateProject} className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <input
            type="text"
            value={newTitle}
            disabled={isReadOnly}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder={isReadOnly ? 'Sign in as Operator to create...' : 'New video project title...'}
            aria-label="New video project title"
            className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 flex-1 min-w-[160px] sm:w-52 disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={isReadOnly}
            title={isReadOnly ? 'Operator authentication required to create projects' : undefined}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
          >
            Create Project
          </Button>
        </form>
      </div>

      {/* Workspace Sub-Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'timeline', label: 'Scene Plan, Timeline & EDL' },
              { id: 'media', label: `Media Library & Quotas (${assets.length})` },
              { id: 'renders', label: `Render, Output, Quality & Approvals (${renders.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                subTab === tab.id
                  ? 'bg-cyan-950/90 text-cyan-300 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
          <span>Approval updates EDL only; renders require explicit operator trigger</span>
        </div>
      </div>

      {/* Workspace Active Panel */}
      {subTab === 'media' && (
        isReadOnly ? (
          <div className="jarvis-hud-panel rounded-xl p-8 text-center text-slate-400">
            Workspace Media Library &amp; Quotas require Operator sign-in in Read-Only Demo Mode.
          </div>
        ) : (
          <MediaLibraryPanel
            workspaceId={workspaceId}
            projectId={selectedProjectId}
            assets={assets}
            projectAssets={projectAssets}
            quota={quota}
            onRefresh={refreshAll}
          />
        )
      )}

      {subTab === 'timeline' && (
        selectedProject ? (
          <TimelineEdlWorkbench
            workspaceId={workspaceId}
            projectId={selectedProject.id}
            edlRecord={edlRecord}
            scenePlans={scenePlans}
            projectAssets={projectAssets}
            onRefresh={refreshAll}
          />
        ) : (
          <div className="jarvis-hud-panel rounded-xl p-8 text-center text-slate-400">
            Create or select a video project above to inspect scene plans and edit timeline clips.
          </div>
        )
      )}

      {subTab === 'renders' && (
        selectedProject ? (
          <RenderOutputAndEvaluationPanel
            workspaceId={workspaceId}
            project={selectedProject}
            jobs={jobs}
            renders={renders}
            evaluations={evaluations}
            revisions={revisions}
            onRefresh={refreshAll}
          />
        ) : (
          <div className="jarvis-hud-panel rounded-xl p-8 text-center text-slate-400">
            Create or select a video project above to authorize renders, preview MP4 outputs, or review evaluations.
          </div>
        )
      )}
    </div>
  );
};
