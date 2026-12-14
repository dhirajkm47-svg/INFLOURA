import React, { useState, useEffect } from 'react';
import {
  Play,
  Download,
  XCircle,
  RotateCcw,
  ShieldAlert,
  CheckCircle2,
  FileSearch,
  GitBranch,
} from 'lucide-react';
import {
  videoStudioApi,
  type QualityEvaluationDto,
  type RevisionProposalDto,
  type VideoEditingJobDto,
  type VideoProjectDto,
  type VideoRenderOutputDto,
} from '../../api/video-studio.js';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { Button } from '../common/Button.js';

interface RenderOutputAndEvaluationPanelProps {
  workspaceId: string;
  project: VideoProjectDto;
  jobs: VideoEditingJobDto[];
  renders: VideoRenderOutputDto[];
  evaluations: QualityEvaluationDto[];
  revisions: RevisionProposalDto[];
  onRefresh: () => Promise<void>;
}

export const RenderOutputAndEvaluationPanel: React.FC<RenderOutputAndEvaluationPanelProps> = ({
  workspaceId,
  project,
  jobs,
  renders,
  evaluations,
  revisions,
  onRefresh,
}) => {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [previewRender, setPreviewRender] = useState<{ id: string; url: string } | null>(null);

  useEffect(() => {
    return () => {
      if (previewRender) {
        URL.revokeObjectURL(previewRender.url);
      }
    };
  }, [previewRender]);

  const handleTransitionReadyAndRender = async () => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      if (project.status === 'DRAFT') {
        await videoStudioApi.transitionProjectToReady(workspaceId, project.id, project.version);
      }
      const job = await videoStudioApi.enqueueRender(workspaceId, project.id);
      setMsg(`Explicitly authorized render job ${job.id} (status: ${job.status}).`);
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Failed to enqueue render job.');
    } finally {
      setBusy(false);
    }
  };

  const handleJobAction = async (jobId: string, action: 'cancel' | 'retry') => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      if (action === 'cancel') {
        await videoStudioApi.cancelJob(workspaceId, jobId);
        setMsg(`Cancelled job ${jobId.slice(0, 12)}.`);
      } else {
        await videoStudioApi.retryJob(workspaceId, jobId);
        setMsg(`Re-queued job ${jobId.slice(0, 12)}.`);
      }
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || `Failed to ${action} job.`);
    } finally {
      setBusy(false);
    }
  };

  const handleStreamRender = async (render: VideoRenderOutputDto, download: boolean) => {
    setErr(null);
    try {
      const url = await videoStudioApi.fetchAuthenticatedObjectUrl(
        workspaceId,
        `/video-projects/${encodeURIComponent(project.id)}/renders/${encodeURIComponent(render.id)}/content${download ? '?download=true' : ''}`
      );
      if (download) {
        const a = document.createElement('a');
        a.href = url;
        a.download = `render-${render.id}.mp4`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } else {
        if (previewRender) URL.revokeObjectURL(previewRender.url);
        setPreviewRender({ id: render.id, url });
      }
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Unable to stream rendered MP4 output.');
    }
  };

  const handleRunQualityEval = async () => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const rep = await videoStudioApi.evaluateQuality(workspaceId, project.id, {});
      setMsg(`Saved Quality Evaluation Rev #${rep.reportRevision} (Score: ${rep.overallScore}/100).`);
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Quality evaluation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleEvaluateRender = async (renderId: string) => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await videoStudioApi.evaluateRenderOutput(workspaceId, project.id, renderId, true);
      setMsg(
        `Post-render evaluation saved (Score ${res.evaluation.overallScore}/100)${res.revisionProposal ? ` + candidate revision proposed (${res.revisionProposal.status}).` : '.'}`
      );
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Post-render evaluation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevisionDecision = async (prop: RevisionProposalDto, approve: boolean) => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      if (approve) {
        await videoStudioApi.approveRevisionProposal(workspaceId, project.id, prop.id, prop.version);
        setMsg(`Revision proposal ${prop.id.slice(0, 12)} approved cleanly (zero auto-render).`);
      } else {
        await videoStudioApi.rejectRevisionProposal(workspaceId, project.id, prop.id, prop.version);
        setMsg(`Revision proposal ${prop.id.slice(0, 12)} rejected.`);
      }
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Revision decision failed.');
    } finally {
      setBusy(false);
    }
  };

  const latestEval = evaluations[0] ?? null;

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* Explicit Authorization + Render Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="infloura-hud-panel rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-cyan-300 font-semibold uppercase tracking-wider">
              Render Queue & Explicit Authorization
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                leftIcon={<FileSearch className="w-3.5 h-3.5" />}
                onClick={handleRunQualityEval}
              >
                Run Quality Eval
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                leftIcon={<Play className="w-3.5 h-3.5" />}
                onClick={handleTransitionReadyAndRender}
              >
                Authorize Explicit Render
              </Button>
            </div>
          </div>

          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {jobs.length === 0 ? (
              <div className="text-slate-500 py-4 text-center border border-slate-800 rounded">
                No render jobs enqueued (rendering is disabled in public demo mode).
              </div>
            ) : (
              jobs.map((job) => (
                <div
                  key={job.id}
                  className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5 flex items-center justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-slate-200">{job.id.slice(0, 16)}</span>
                      <Badge variant={getStatusBadgeVariant(job.status)} size="sm">
                        {job.status}
                      </Badge>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Attempts: {job.attemptCount}/{job.maxAttempts}
                      {job.lastErrorCode ? ` • Error: ${job.lastErrorCode}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(job.status === 'QUEUED' || job.status === 'RETRY_WAIT') && (
                      <Button
                        size="sm"
                        variant="ghost"
                        leftIcon={<XCircle className="w-3.5 h-3.5 text-rose-400" />}
                        onClick={() => handleJobAction(job.id, 'cancel')}
                      >
                        Cancel
                      </Button>
                    )}
                    {job.status === 'FAILED' && (
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                        onClick={() => handleJobAction(job.id, 'retry')}
                      >
                        Retry
                      </Button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Rendered Outputs + Player */}
        <div className="infloura-hud-panel rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-cyan-300 font-semibold uppercase tracking-wider">
              Rendered MP4 Outputs ({renders.length})
            </span>
          </div>

          {previewRender && (
            <video
              controls
              src={previewRender.url}
              className="w-full max-h-56 rounded-lg border border-cyan-800/60 bg-black"
            />
          )}

          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {renders.length === 0 ? (
              <div className="text-slate-500 py-4 text-center border border-slate-800 rounded">
                No rendered outputs available yet.
              </div>
            ) : (
              renders.map((r) => (
                <div
                  key={r.id}
                  className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-slate-200">EDL Rev #{r.edlRevision}</span>
                      <Badge variant={getStatusBadgeVariant(r.status)} size="sm">
                        {r.status}
                      </Badge>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {r.width ?? '?'}x{r.height ?? '?'} • {r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}s` : '—'} • {r.videoCodec || '—'}/{r.audioCodec || '—'}
                    </div>
                  </div>
                  {r.status === 'COMMITTED' && (
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => handleStreamRender(r, false)}>
                        Preview
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<Download className="w-3 h-3" />}
                        onClick={() => handleStreamRender(r, true)}
                      >
                        MP4
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => handleEvaluateRender(r.id)}
                      >
                        Inspect Output
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Quality Evaluation & Evidence Matrix + Controlled Re-Edits */}
      <div className="infloura-hud-panel rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-cyan-300 font-semibold uppercase tracking-wider">
            Quality Evaluation & Evidence Disclosure
          </span>
          {latestEval && (
            <div className="flex items-center gap-2">
              <Badge variant="cyan" size="sm">
                TARGET: {latestEval.targetKind}
              </Badge>
              <Badge
                variant={latestEval.overallScore >= 75 ? 'emerald' : latestEval.overallScore >= 50 ? 'amber' : 'rose'}
                size="sm"
              >
                SCORE: {latestEval.overallScore}/100
              </Badge>
            </div>
          )}
        </div>

        {latestEval ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
              {Object.entries(latestEval.reportJson.dimensionScores).map(([dim, val]) => (
                <div key={dim} className="bg-slate-950 border border-slate-800 rounded p-2 space-y-1">
                  <div className="text-[10px] text-slate-400 truncate" title={dim}>
                    {dim}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-100">
                      {val.score !== null ? `${val.score}` : 'N/A'}
                    </span>
                    <Badge
                      variant={
                        val.evidenceBasis === 'MEASURED'
                          ? 'emerald'
                          : val.evidenceBasis === 'UNAVAILABLE'
                            ? 'slate'
                            : 'amber'
                      }
                      size="sm"
                    >
                      {val.evidenceBasis}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>

            {latestEval.reportJson.findings.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-300 font-semibold">
                  Findings ({latestEval.reportJson.findings.length}):
                </div>
                {latestEval.reportJson.findings.slice(0, 6).map((f) => (
                  <div
                    key={f.id}
                    className="bg-slate-950/70 border border-slate-800 rounded p-2 text-[11px] flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-amber-300 font-semibold">
                        [{f.severity}] {f.dimension} ({f.suggestedOperation})
                      </span>
                      <span className="text-slate-500">
                        {f.evidenceBasis} • conf {(f.confidence * 100).toFixed(0)}%
                      </span>
                    </div>
                    <div className="text-slate-300">{f.explanation}</div>
                    <div className="text-cyan-300/90">Action: {f.recommendedAction}</div>
                  </div>
                ))}
              </div>
            )}

            {latestEval.reportJson.unavailableSignals.length > 0 && (
              <div className="text-[11px] text-slate-400 bg-slate-950 border border-slate-800 rounded p-2 space-y-1">
                <div className="text-amber-300 flex items-center gap-1.5 font-semibold">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Unavailable Signals (Never Fabricated):
                </div>
                {latestEval.reportJson.unavailableSignals.map((u, i) => (
                  <div key={i}>
                    • {u.signalName}: {u.reason}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="text-slate-500 py-4 text-center border border-slate-800 rounded">
            No quality evaluation recorded yet.
          </div>
        )}

        {revisions.length > 0 && (
          <div className="pt-3 border-t border-slate-800 space-y-2">
            <div className="text-slate-200 font-semibold flex items-center gap-2">
              <GitBranch className="w-3.5 h-3.5 text-cyan-400" />
              <span>Controlled Revision Proposals ({revisions.length})</span>
            </div>
            {revisions.map((prop) => (
              <div
                key={prop.id}
                className="bg-slate-950 border border-slate-800 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-200">
                      Cycle {prop.cycleKey} (#{prop.attemptNumber}/{prop.maxAttemptsPerCycle})
                    </span>
                    <Badge variant={getStatusBadgeVariant(prop.status)} size="sm">
                      {prop.status}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {prop.beforeAfterDiffJson.length} diff(s)
                    {prop.beforeAfterDiffJson[0] ? ` • Example: ${prop.beforeAfterDiffJson[0].field} -> ${prop.beforeAfterDiffJson[0].rationale}` : ''}
                  </div>
                </div>
                {prop.status === 'VALIDATED' && (
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => handleRevisionDecision(prop, false)}
                    >
                      Reject
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                      onClick={() => handleRevisionDecision(prop, true)}
                    >
                      Approve Revision
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {msg && <div className="text-[11px] text-emerald-300">{msg}</div>}
        {err && <div className="text-[11px] text-rose-300">{err}</div>}
      </div>
    </div>
  );
};
