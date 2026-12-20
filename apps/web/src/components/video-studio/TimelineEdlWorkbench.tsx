import React, { useState, useEffect } from 'react';
import {
  Clapperboard,
  Volume2,
  Captions,
  ArrowUp,
  ArrowDown,
  Save,
  CheckSquare,
  Sparkles,
} from 'lucide-react';
import {
  videoStudioApi,
  type VideoEdlDto,
  type VideoEdlRecordDto,
  type VideoScenePlanDto,
  type ProjectLinkedAssetDto,
} from '../../api/video-studio.js';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { Button } from '../common/Button.js';

interface TimelineEdlWorkbenchProps {
  workspaceId: string;
  projectId: string;
  edlRecord: VideoEdlRecordDto | null;
  scenePlans: VideoScenePlanDto[];
  projectAssets: ProjectLinkedAssetDto[];
  onRefresh: () => Promise<void>;
}

export const TimelineEdlWorkbench: React.FC<TimelineEdlWorkbenchProps> = ({
  workspaceId,
  projectId,
  edlRecord,
  scenePlans,
  projectAssets,
  onRefresh,
}) => {
  const [draftEdl, setDraftEdl] = useState<VideoEdlDto | null>(edlRecord?.edlJson ?? null);
  const [brief, setBrief] = useState('High-contrast 9:16 vertical product showcase reel');
  const [script, setScript] = useState('Stop scrolling now. See how this works in seconds.');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setDraftEdl(edlRecord?.edlJson ?? null);
  }, [edlRecord]);

  const fps = draftEdl ? draftEdl.canvas.fpsNum / draftEdl.canvas.fpsDen : 30;
  const totalFrames = draftEdl
    ? draftEdl.videoClips.reduce((m, c) => Math.max(m, c.timelineEndFrame), 0)
    : 0;

  const assetNameById = new Map(projectAssets.map((pa) => [pa.assetId, pa.asset.originalFilename]));

  const handleMoveClip = (index: number, dir: -1 | 1) => {
    if (!draftEdl) return;
    const nextIdx = index + dir;
    if (nextIdx < 0 || nextIdx >= draftEdl.videoClips.length) return;
    const copy = [...draftEdl.videoClips];
    const [item] = copy.splice(index, 1);
    if (!item) return;
    copy.splice(nextIdx, 0, item);

    // Re-pack contiguous frames safely while preserving individual clip source durations
    let cursor = 0;
    const repacked = copy.map((c, idx) => {
      const dur = Math.max(1, c.timelineEndFrame - c.timelineStartFrame);
      const updated = {
        ...c,
        timelineStartFrame: cursor,
        timelineEndFrame: cursor + dur,
        transitionIn: idx === 0 ? { type: 'NONE' as const, durationFrames: 0 } : c.transitionIn,
      };
      cursor += dur;
      return updated;
    });
    setDraftEdl({ ...draftEdl, videoClips: repacked });
  };

  const handleToggleTrackDucking = (trackId: string) => {
    if (!draftEdl) return;
    const nextTracks = draftEdl.audioTracks.map((t) =>
      t.id === trackId
        ? {
            ...t,
            ducking: {
              enabled: !(t.ducking?.enabled ?? false),
              duckGain: t.ducking?.duckGain ?? 0.25,
            },
          }
        : t
    );
    setDraftEdl({ ...draftEdl, audioTracks: nextTracks });
  };

  const handleUpdateTrackGain = (trackId: string, gain: number) => {
    if (!draftEdl) return;
    setDraftEdl({
      ...draftEdl,
      audioTracks: draftEdl.audioTracks.map((t) => (t.id === trackId ? { ...t, gain } : t)),
    });
  };

  const handleToggleSubtitles = () => {
    if (!draftEdl) return;
    setDraftEdl({
      ...draftEdl,
      subtitles: { ...draftEdl.subtitles, enabled: !draftEdl.subtitles.enabled },
    });
  };

  const handleUpdateCueText = (cueId: string, text: string) => {
    if (!draftEdl || draftEdl.subtitles.source?.kind !== 'INLINE_CUES') return;
    setDraftEdl({
      ...draftEdl,
      subtitles: {
        ...draftEdl.subtitles,
        source: {
          kind: 'INLINE_CUES',
          cues: draftEdl.subtitles.source.cues.map((c) => (c.id === cueId ? { ...c, text } : c)),
        },
      },
    });
  };

  const handleSaveEdl = async () => {
    if (!draftEdl) return;
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const nextRev = (edlRecord?.revision ?? 0) + 1;
      const saved = await videoStudioApi.saveProjectEdl(workspaceId, projectId, {
        expectedRevision: edlRecord?.revision ?? 0,
        edl: { ...draftEdl, edlRevision: nextRev },
      });
      setMsg(`Saved immutable EDL revision #${saved.revision} (hash ${saved.edlHash.slice(0, 10)}).`);
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Failed to save EDL revision.');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateScenePlan = async () => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await videoStudioApi.enqueueScenePlanGeneration(workspaceId, projectId, {
        profile: 'REEL_9_16',
        targetDurationMs: 6000,
        brief,
        script,
      });
      setMsg('Enqueued AI Scene Planning proposal job cleanly (awaiting worker / manual review).');
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Failed to enqueue scene planning job.');
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptAndApprovePlan = async (planId: string) => {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await videoStudioApi.acceptScenePlan(workspaceId, projectId, planId);
      await videoStudioApi.approveEdlFromPlan(workspaceId, projectId, planId);
      setMsg(`Explicitly approved ScenePlan ${planId.slice(0, 12)} into immutable EDL revision (zero auto-render).`);
      await onRefresh();
    } catch (e: unknown) {
      setErr((e as Error)?.message || 'Failed to validate/approve ScenePlan into EDL.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* AI ScenePlan Proposal Console */}
      <div className="infloura-hud-panel rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-cyan-300 font-semibold uppercase tracking-wider flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-cyan-400" />
            AI Scene Plan Proposals ({scenePlans.length})
          </span>
          <span className="text-[11px] text-slate-400">
            Proposals remain isolated from approved EDLs until explicit human approval
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <input
            type="text"
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="Creative brief"
            className="bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={script}
              onChange={(e) => setScript(e.target.value)}
              placeholder="Narration / hook script"
              className="flex-1 bg-slate-950 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
            />
            <Button size="sm" variant="outline" disabled={busy} onClick={handleGenerateScenePlan}>
              Enqueue AI Plan
            </Button>
          </div>
        </div>

        {scenePlans.length > 0 && (
          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {scenePlans.map((sp) => (
              <div
                key={sp.id}
                className="bg-slate-950/80 border border-slate-800 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-100 font-semibold">Plan Revision #{sp.planRevision}</span>
                    <Badge variant={getStatusBadgeVariant(sp.status)} size="sm">
                      {sp.status}
                    </Badge>
                    {sp.acceptedEdlRevision && (
                      <Badge variant="cyan" size="sm">
                        EDL Rev #{sp.acceptedEdlRevision}
                      </Badge>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {sp.scenePlanJson.scenes.length} scene(s) • {(sp.scenePlanJson.targetDurationMs / 1000).toFixed(1)}s • {sp.scenePlanJson.narrativeSummary}
                  </div>
                </div>
                {sp.status !== 'ACCEPTED' && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    leftIcon={<CheckSquare className="w-3.5 h-3.5" />}
                    onClick={() => handleAcceptAndApprovePlan(sp.id)}
                  >
                    Validate & Approve EDL
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Deterministic EDL Timeline & Track Editor */}
      <div className="infloura-hud-panel rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clapperboard className="w-4 h-4 text-cyan-400" />
            <span className="text-cyan-300 font-semibold uppercase tracking-wider">
              Approved Timeline Workbench {edlRecord ? `(EDL Rev #${edlRecord.revision})` : '(No EDL Saved)'}
            </span>
          </div>
          {draftEdl && (
            <div className="flex items-center gap-3">
              <span className="text-[11px] text-slate-400">
                {draftEdl.canvas.width}x{draftEdl.canvas.height} @ {fps.toFixed(0)}fps • {(totalFrames / fps).toFixed(2)}s
              </span>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                leftIcon={<Save className="w-3.5 h-3.5" />}
                onClick={handleSaveEdl}
              >
                Save New EDL Revision
              </Button>
            </div>
          )}
        </div>

        {!draftEdl ? (
          <div className="text-slate-500 py-6 text-center border border-slate-800 rounded-lg">
            No EDL revision exists yet. Approve an AI Scene Plan above or save an EDL via API.
          </div>
        ) : (
          <div className="space-y-4">
            {/* Visual Timeline Strip */}
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-2">
              <div className="text-[11px] text-slate-400 flex justify-between">
                <span>VIDEO TRACK ({draftEdl.videoClips.length} clips)</span>
                <span>0.00s — {(totalFrames / fps).toFixed(2)}s</span>
              </div>
              <div className="flex gap-1 w-full h-10 bg-slate-900 rounded p-1 overflow-x-auto">
                {draftEdl.videoClips.map((clip, i) => {
                  const span = Math.max(1, clip.timelineEndFrame - clip.timelineStartFrame);
                  const widthPct = totalFrames > 0 ? Math.max(10, Math.round((span / totalFrames) * 100)) : 20;
                  return (
                    <div
                      key={clip.id}
                      style={{ width: `${widthPct}%` }}
                      className="h-full bg-cyan-950/80 border border-cyan-500/40 rounded px-2 flex items-center justify-between text-[10px] text-cyan-200 flex-shrink-0"
                    >
                      <span className="truncate">
                        #{i + 1} {assetNameById.get(clip.assetId) || clip.assetId.slice(0, 8)}
                      </span>
                      <div className="flex items-center gap-0.5 ml-1">
                        <button
                          type="button"
                          onClick={() => handleMoveClip(i, -1)}
                          disabled={i === 0}
                          className="p-0.5 hover:text-white disabled:opacity-30"
                          title="Move earlier"
                        >
                          <ArrowUp className="w-3 h-3 -rotate-90" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveClip(i, 1)}
                          disabled={i === draftEdl.videoClips.length - 1}
                          className="p-0.5 hover:text-white disabled:opacity-30"
                          title="Move later"
                        >
                          <ArrowDown className="w-3 h-3 -rotate-90" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Audio Tracks & Subtitles */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="text-slate-200 font-semibold flex items-center gap-2">
                  <Volume2 className="w-3.5 h-3.5 text-violet-400" />
                  <span>Audio Mixing & Ducking ({draftEdl.audioTracks.length})</span>
                </div>
                {draftEdl.audioTracks.length === 0 ? (
                  <div className="text-[11px] text-slate-500">No separate audio tracks attached to EDL.</div>
                ) : (
                  draftEdl.audioTracks.map((t) => (
                    <div key={t.id} className="border border-slate-800 rounded p-2 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-200">{t.trackKind} ({t.id})</span>
                        <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={t.ducking?.enabled ?? false}
                            onChange={() => handleToggleTrackDucking(t.id)}
                            className="accent-cyan-500"
                          />
                          Ducking
                        </label>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-400">
                        <span>Gain: {t.gain.toFixed(2)}</span>
                        <input
                          type="range"
                          min="0"
                          max="1.5"
                          step="0.05"
                          value={t.gain}
                          onChange={(e) => handleUpdateTrackGain(t.id, Number(e.target.value))}
                          className="flex-1 accent-cyan-500"
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-slate-200 font-semibold flex items-center gap-2">
                    <Captions className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Subtitle Track & Cues</span>
                  </div>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftEdl.subtitles.enabled}
                      onChange={handleToggleSubtitles}
                      className="accent-cyan-500"
                    />
                    Burn Subtitles
                  </label>
                </div>
                {draftEdl.subtitles.source?.kind === 'INLINE_CUES' ? (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {draftEdl.subtitles.source.cues.map((cue) => (
                      <div key={cue.id} className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-500 w-20 flex-shrink-0">
                          {(cue.startFrame / fps).toFixed(1)}s–{(cue.endFrame / fps).toFixed(1)}s
                        </span>
                        <input
                          type="text"
                          value={cue.text}
                          onChange={(e) => handleUpdateCueText(cue.id, e.target.value)}
                          className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-200"
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500">
                    {draftEdl.subtitles.source?.kind === 'ASSET'
                      ? `Linked subtitle asset: ${draftEdl.subtitles.source.assetId}`
                      : 'No inline subtitle cues attached.'}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {msg && <div className="text-[11px] text-emerald-300">{msg}</div>}
        {err && <div className="text-[11px] text-rose-300">{err}</div>}
      </div>
    </div>
  );
};
