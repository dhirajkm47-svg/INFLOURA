import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  CheckCircle,
  XCircle,
  ShieldCheck,
  Hash,
  Tag,
  Sparkles,
  Eye,
  MessageSquare,
  Film,
  Video,
  AlertTriangle,
  RefreshCw,
  Clock,
  Layers,
  FileCheck,
  Pencil,
  RotateCcw,
  History,
  Save,
} from 'lucide-react';
import type {
  ApprovalAuditEntry,
  ApprovalRequest,
  ContentDraft,
  RenderedMediaAsset,
} from '@infloura/schemas';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { Button } from '../common/Button.js';
import { CodeBlock } from '../common/CodeBlock.js';
import { approvalsApi } from '../../api/approvals.js';
import { draftsApi, type PatchContentDraftResult } from '../../api/drafts.js';
import { mediaApi } from '../../api/media.js';

interface DraftReviewCardProps {
  request: ApprovalRequest;
  draft?: ContentDraft | undefined;
  isReadOnly?: boolean | undefined;
  onApprove: (request: ApprovalRequest) => void;
  onReject: (request: ApprovalRequest) => void;
  onRequestRevision?: ((request: ApprovalRequest) => void) | undefined;
  onDraftUpdated?: ((result: PatchContentDraftResult) => void) | undefined;
  onRefresh?: () => void;
}

export const DraftReviewCard: React.FC<DraftReviewCardProps> = ({
  request,
  draft,
  isReadOnly = false,
  onApprove,
  onReject,
  onRequestRevision,
  onDraftUpdated,
  onRefresh,
}) => {
  const [showRawPayload, setShowRawPayload] = useState(false);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [isLoadingMedia, setIsLoadingMedia] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isRenderingReel, setIsRenderingReel] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Inline edit state (PATCH /v1/content-drafts/:id)
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editHookText, setEditHookText] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editCaption, setEditCaption] = useState('');
  const [editCta, setEditCta] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editNotice, setEditNotice] = useState<string | null>(null);

  // Audit history state (GET /v1/approvals/:id/audit)
  const [showAudit, setShowAudit] = useState(false);
  const [auditEntries, setAuditEntries] = useState<ApprovalAuditEntry[] | null>(null);
  const [isLoadingAudit, setIsLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const payload = request.payload as Record<string, any>;
  const isPending = request.status === 'PENDING';
  const canEditDraft =
    !isReadOnly &&
    (request.status === 'PENDING' ||
      request.status === 'REVISION_REQUESTED' ||
      request.status === 'REJECTED');
  const displayPlatform = draft?.platform ?? payload?.platform ?? 'INSTAGRAM';
  const displayFormat = draft?.format ?? payload?.format ?? 'UNKNOWN';
  const mediaAsset = (payload?.mediaAsset || payload?.structuredContent?.mediaAsset) as
    | RenderedMediaAsset
    | undefined;
  const isReelDraft = payload?.format === 'SHORT_VIDEO_SCRIPT';

  // Helper to extract exact filename from local preview URL
  const extractFilename = (previewUrl: string): string | null => {
    try {
      const parsed = new URL(previewUrl, 'http://localhost');
      const parts = parsed.pathname.split('/');
      return parts[parts.length - 1] || null;
    } catch {
      const parts = previewUrl.split(/[/\\]/);
      return parts[parts.length - 1] || null;
    }
  };

  const isMountedRef = useRef(true);
  const isAcquiringTicketRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Acquire or refresh ephemeral media ticket for secure native video streaming
  const acquireStreamingTicket = useCallback(async () => {
    if (!mediaAsset?.localPreviewUrl) {
      setStreamUrl(null);
      return;
    }

    if (isAcquiringTicketRef.current) return;
    isAcquiringTicketRef.current = true;
    setIsLoadingMedia(true);
    setMediaError(null);

    try {
      const filename = extractFilename(mediaAsset.localPreviewUrl);
      if (!filename) {
        throw new Error('Invalid local preview URL: filename could not be extracted');
      }

      const res = await mediaApi.getStreamingTicket(filename);
      if (isMountedRef.current) {
        setStreamUrl(res.streamUrl);
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setMediaError(err?.message || 'Failed to authorize native video streaming');
      }
    } finally {
      isAcquiringTicketRef.current = false;
      if (isMountedRef.current) {
        setIsLoadingMedia(false);
      }
    }
  }, [mediaAsset?.localPreviewUrl]);

  useEffect(() => {
    acquireStreamingTicket();
  }, [acquireStreamingTicket, mediaAsset?.sha256Hash]);

  // Handler for on-demand Reel rendering
  const handleRenderReel = async () => {
    setIsRenderingReel(true);
    setRenderError(null);
    try {
      await draftsApi.renderReel(request.draftId);
      if (onRefresh) {
        onRefresh();
      }
    } catch (err: any) {
      setRenderError(err?.message || 'Failed to render reel');
    } finally {
      setIsRenderingReel(false);
    }
  };

  const openInlineEditor = () => {
    const initialTitle = String(draft?.title ?? payload?.title ?? '');
    const initialHook = String(draft?.hook?.hookText ?? payload?.hookText ?? '');
    const initialBody = String(draft?.body ?? payload?.primaryBody ?? '');
    const initialCaption = String(draft?.caption ?? payload?.caption ?? '');
    const initialCta = String(draft?.callToAction ?? payload?.callToActionText ?? '');
    const tagsArray = Array.isArray(draft?.hashtags)
      ? draft.hashtags
      : Array.isArray(payload?.hashtags)
      ? payload.hashtags
      : [];

    setEditTitle(initialTitle);
    setEditHookText(initialHook);
    setEditBody(initialBody);
    setEditCaption(initialCaption);
    setEditCta(initialCta);
    setEditHashtags(tagsArray.join(', '));
    setEditError(null);
    setEditNotice(null);
    setIsEditing(true);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setEditError(null);
    setEditNotice(null);

    if (!editBody.trim()) {
      setEditError('Draft body content cannot be empty.');
      return;
    }

    const hashtags = editHashtags
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    setIsSavingEdit(true);
    try {
      const result = await draftsApi.updateDraft(request.draftId, {
        ...(editTitle.trim() ? { title: editTitle.trim() } : {}),
        ...(editHookText.trim() ? { hook: { hookText: editHookText.trim() } } : {}),
        body: editBody.trim(),
        ...(editCaption.trim() ? { caption: editCaption.trim() } : {}),
        ...(editCta.trim() ? { callToAction: editCta.trim() } : {}),
        hashtags,
      });

      const refreshedApproval = result.createdApproval ?? result.updatedApprovals[0] ?? null;
      const newHash = refreshedApproval?.payloadHash ?? result.draft.payloadHash;
      setEditNotice(
        `Draft saved cleanly. Refreshed canonical hash: ${newHash.slice(0, 16)}...`
      );
      setIsEditing(false);
      onDraftUpdated?.(result);
      onRefresh?.();
      if (showAudit) {
        const refreshedAudit = await approvalsApi
          .getApprovalAudit(refreshedApproval?.id ?? request.id)
          .catch(() => null);
        if (refreshedAudit) setAuditEntries(refreshedAudit);
      }
    } catch (err: unknown) {
      setEditError((err as Error)?.message || 'Failed to save draft edits');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleToggleAudit = async () => {
    if (showAudit) {
      setShowAudit(false);
      return;
    }
    setShowAudit(true);
    setIsLoadingAudit(true);
    setAuditError(null);
    try {
      const entries = await approvalsApi.getApprovalAudit(request.id);
      setAuditEntries(entries);
    } catch (err: unknown) {
      setAuditError((err as Error)?.message || 'Failed to load approval audit trail.');
    } finally {
      setIsLoadingAudit(false);
    }
  };

  return (
    <div
      className="border border-slate-800 rounded-xl bg-slate-900/90 overflow-hidden shadow-lg shadow-black/30"
      data-testid={`approval-card-${request.id}`}
    >
      {/* Header */}
      <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-cyan-950 text-cyan-300 border border-cyan-800">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono font-bold text-sm text-slate-100">
                Draft Review #{request.draftId.slice(0, 12)}
              </span>
              <Badge variant={getStatusBadgeVariant(request.status)} size="sm">
                <span data-testid={`approval-status-${request.id}`}>{request.status}</span>
              </Badge>
              {draft?.cycleId && (
                <span className="text-[11px] font-mono text-slate-400">
                  Cycle: #{draft.cycleId.slice(0, 12)}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 font-mono mt-0.5">
              Platform: <span className="text-cyan-300 font-semibold">{displayPlatform}</span> | Format:{' '}
              <span className="text-cyan-300 font-semibold">{displayFormat}</span> | Action:{' '}
              <span className="text-slate-300">{request.actionType}</span> | Submitted:{' '}
              {new Date(request.createdAt).toLocaleString()}
            </p>
          </div>
        </div>

        {/* Cryptographic Hash & Edit/Audit Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {canEditDraft && !isEditing && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Pencil className="w-3.5 h-3.5" />}
              onClick={openInlineEditor}
              data-testid={`edit-draft-btn-${request.draftId}`}
            >
              Edit Draft
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<History className="w-3.5 h-3.5" />}
            onClick={handleToggleAudit}
            data-testid={`toggle-audit-btn-${request.id}`}
          >
            {showAudit ? 'Hide Audit' : 'Audit History'}
          </Button>
          <div
            className="flex items-center gap-1.5 px-2.5 py-1 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-slate-400"
            title={request.payloadHash}
          >
            <Hash className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-[11px] truncate max-w-[140px]" data-testid={`approval-hash-${request.id}`}>
              {request.payloadHash}
            </span>
          </div>
        </div>
      </div>

      {/* Content Preview Body */}
      <div className="p-5 space-y-4">
        {editNotice && (
          <div
            className="p-2.5 rounded-lg bg-emerald-950/50 border border-emerald-700/60 text-xs font-mono text-emerald-200"
            data-testid={`draft-edit-notice-${request.draftId}`}
          >
            {editNotice}
          </div>
        )}

        {isEditing && (
          <form
            onSubmit={handleSaveEdit}
            className="p-4 rounded-xl bg-slate-950/90 border border-cyan-700/60 space-y-3"
            data-testid={`draft-editor-${request.draftId}`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-bold text-cyan-300">
                Atomic Draft Editor (PATCH /v1/content-drafts/{request.draftId.slice(0, 12)})
              </span>
              <span className="text-[11px] font-mono text-slate-400">
                Saves atomically &amp; refreshes approval payloadHash
              </span>
            </div>

            {editError && (
              <div role="alert" className="p-2.5 bg-rose-950/80 border border-rose-800 rounded text-xs font-mono text-rose-200">
                {editError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-mono text-slate-300 mb-1">Title</label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  data-testid={`edit-title-${request.draftId}`}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono text-slate-300 mb-1">Primary Hook</label>
                <input
                  type="text"
                  value={editHookText}
                  onChange={(e) => setEditHookText(e.target.value)}
                  data-testid={`edit-hook-${request.draftId}`}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-mono text-slate-300 mb-1">Body / Script *</label>
              <textarea
                rows={4}
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                data-testid={`edit-body-${request.draftId}`}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-mono text-slate-300 mb-1">Caption</label>
                <textarea
                  rows={2}
                  value={editCaption}
                  onChange={(e) => setEditCaption(e.target.value)}
                  data-testid={`edit-caption-${request.draftId}`}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div className="space-y-2">
                <div>
                  <label className="block text-[11px] font-mono text-slate-300 mb-1">Call To Action</label>
                  <input
                    type="text"
                    value={editCta}
                    onChange={(e) => setEditCta(e.target.value)}
                    data-testid={`edit-cta-${request.draftId}`}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-slate-300 mb-1">Hashtags (comma-separated)</label>
                  <input
                    type="text"
                    value={editHashtags}
                    onChange={(e) => setEditHashtags(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setIsEditing(false)} disabled={isSavingEdit}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                type="submit"
                isLoading={isSavingEdit}
                leftIcon={<Save className="w-3.5 h-3.5" />}
                data-testid={`save-draft-btn-${request.draftId}`}
              >
                Save Edits &amp; Refresh Hash
              </Button>
            </div>
          </form>
        )}

        {/* Title / Hook Preview */}
        {payload?.title && (
          <div>
            <label className="block text-[11px] font-mono uppercase tracking-wider text-cyan-400 font-semibold mb-1">
              Headline / Primary Hook
            </label>
            <div className="text-base font-semibold text-slate-100 bg-slate-950/80 border border-slate-800 rounded-lg p-3">
              {payload.title}
            </div>
          </div>
        )}

        {/* Primary Body & Caption */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {payload?.primaryBody && (
            <div>
              <label className="block text-[11px] font-mono uppercase tracking-wider text-slate-400 font-semibold mb-1">
                Body Content / Spoken Script
              </label>
              <div className="text-xs text-slate-200 bg-slate-950/60 border border-slate-800 rounded-lg p-3 whitespace-pre-wrap leading-relaxed h-40 overflow-y-auto font-mono">
                {payload.primaryBody}
              </div>
            </div>
          )}

          {payload?.caption && (
            <div>
              <label className="block text-[11px] font-mono uppercase tracking-wider text-slate-400 font-semibold mb-1">
                Post Caption & CTA
              </label>
              <div className="text-xs text-slate-200 bg-slate-950/60 border border-slate-800 rounded-lg p-3 whitespace-pre-wrap leading-relaxed h-40 overflow-y-auto">
                <p className="mb-2">{payload.caption}</p>
                {payload.callToActionText && (
                  <p className="font-semibold text-cyan-300 mt-2 p-1.5 bg-cyan-950/60 border border-cyan-800 rounded text-[11px]">
                    👉 {payload.callToActionText}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Vertical 9:16 Video Player Section */}
        {mediaAsset ? (
          <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <div className="flex items-center gap-2 text-xs font-mono font-semibold text-cyan-300">
                <Video className="w-4 h-4 text-cyan-400" />
                <span>Verified 9:16 Video Reel Preview</span>
              </div>
              {isPending && (
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRenderingReel ? 'animate-spin text-cyan-400' : ''}`} />}
                  onClick={handleRenderReel}
                  disabled={isRenderingReel}
                >
                  {isRenderingReel ? 'Re-rendering...' : 'Re-render Reel'}
                </Button>
              )}
            </div>

            {/* Video Player Display */}
            <div className="flex flex-col md:flex-row items-center md:items-start gap-6">
              <div className="w-full max-w-[240px] aspect-[9/16] rounded-xl overflow-hidden border border-slate-700 bg-black flex items-center justify-center shadow-2xl relative">
                {isLoadingMedia ? (
                  <div className="text-center p-4 space-y-2">
                    <RefreshCw className="w-6 h-6 animate-spin text-cyan-400 mx-auto" />
                    <p className="text-[11px] font-mono text-slate-400">Streaming video bytes...</p>
                  </div>
                ) : mediaError ? (
                  <div className="text-center p-4 space-y-3">
                    <AlertTriangle className="w-6 h-6 text-rose-400 mx-auto" />
                    <p className="text-[11px] font-mono text-rose-300">{mediaError}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isLoadingMedia ? 'animate-spin text-cyan-400' : ''}`} />}
                      onClick={acquireStreamingTicket}
                      disabled={isLoadingMedia}
                    >
                      {isLoadingMedia ? 'Refreshing...' : 'Refresh Playback'}
                    </Button>
                  </div>
                ) : streamUrl ? (
                  <video
                    controls
                    playsInline
                    preload="metadata"
                    {...({ referrerPolicy: 'no-referrer' } as any)}
                    src={streamUrl}
                    className="w-full h-full object-contain bg-black"
                    aria-label={`Video reel preview for draft ${request.draftId}`}
                    onError={() => {
                      setMediaError('Video playback error or streaming ticket expired.');
                    }}
                  />
                ) : (
                  <p className="text-xs font-mono text-slate-500">No media loaded</p>
                )}
              </div>

              {/* Verified Technical Metadata Grid */}
              <div className="flex-1 space-y-3 w-full">
                <h4 className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1.5">
                  <FileCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Authoritative Physical Metadata</span>
                </h4>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono">
                  <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-lg">
                    <span className="text-slate-500 block text-[10px] uppercase">Dimensions</span>
                    <span className="font-semibold text-slate-200">
                      {mediaAsset.dimensions.width}×{mediaAsset.dimensions.height}
                    </span>
                  </div>

                  <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-lg">
                    <span className="text-slate-500 block text-[10px] uppercase">Duration</span>
                    <span className="font-semibold text-slate-200 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-cyan-400" />
                      {mediaAsset.durationSeconds.toFixed(1)}s
                    </span>
                  </div>

                  <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-lg">
                    <span className="text-slate-500 block text-[10px] uppercase">Codecs</span>
                    <span className="font-semibold text-slate-200">
                      {mediaAsset.codec.video.toUpperCase()} / {mediaAsset.codec.audio.toUpperCase()}
                    </span>
                  </div>

                  <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-lg">
                    <span className="text-slate-500 block text-[10px] uppercase">File Size</span>
                    <span className="font-semibold text-slate-200">
                      {mediaAsset.fileSizeBytes
                        ? `${(mediaAsset.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB`
                        : 'Unknown'}
                    </span>
                  </div>

                  <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-lg">
                    <span className="text-slate-500 block text-[10px] uppercase">Engine</span>
                    <span className="font-semibold text-slate-200">
                      {mediaAsset.isMock ? (
                        <span className="text-amber-400">Mock Renderer</span>
                      ) : (
                        <span className="text-emerald-400">FFmpeg Native</span>
                      )}
                    </span>
                  </div>

                  <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-lg">
                    <span className="text-slate-500 block text-[10px] uppercase">Safe Margin</span>
                    <span className="font-semibold text-slate-200 flex items-center gap-1">
                      <Layers className="w-3 h-3 text-slate-400" />
                      T:{mediaAsset.safeZone.topMarginPx} B:{mediaAsset.safeZone.bottomMarginPx}
                    </span>
                  </div>
                </div>

                {/* Physical SHA-256 Checksum */}
                <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-lg font-mono text-xs">
                  <span className="text-slate-500 block text-[10px] uppercase mb-0.5">Physical SHA-256 Hash</span>
                  <div className="flex items-center gap-1.5 text-cyan-400 text-[11px] break-all select-all">
                    <Hash className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{mediaAsset.sha256Hash}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : isReelDraft && isPending ? (
          /* Render Reel Prompt Card for drafts without media */
          <div className="p-4 rounded-xl bg-slate-950/70 border border-dashed border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-amber-950/60 text-amber-300 border border-amber-800">
                <Film className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-mono font-semibold text-slate-200">
                  Video Reel Not Yet Rendered
                </p>
                <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                  Spoken voiceover, kinetic subtitles, and vertical 9:16 composition have not been generated.
                </p>
              </div>
            </div>

            <Button
              variant="outline"
              size="sm"
              leftIcon={
                <Sparkles
                  className={`w-4 h-4 text-cyan-400 ${isRenderingReel ? 'animate-spin' : ''}`}
                />
              }
              onClick={handleRenderReel}
              disabled={isRenderingReel}
            >
              {isRenderingReel ? 'Compositing Reel...' : 'Render Reel Video'}
            </Button>
          </div>
        ) : null}

        {renderError && (
          <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 text-xs font-mono flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{renderError}</span>
          </div>
        )}

        {/* Tags & Keyword Trigger */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {payload?.keywordTrigger && (
            <div className="flex items-center gap-1 px-2.5 py-1 bg-amber-950/80 border border-amber-800 text-amber-300 rounded-md text-xs font-mono font-semibold">
              <MessageSquare className="w-3.5 h-3.5" />
              <span>DM Trigger: &quot;{payload.keywordTrigger}&quot;</span>
            </div>
          )}
          {Array.isArray(payload?.hashtags) &&
            payload.hashtags.map((tag: string) => (
              <span
                key={tag}
                className="flex items-center gap-0.5 px-2 py-0.5 bg-slate-800 text-slate-300 rounded text-xs font-mono"
              >
                <Tag className="w-3 h-3 text-slate-500" />
                {tag.startsWith('#') ? tag : `#${tag}`}
              </span>
            ))}
        </div>

        {/* Verified Facts & Guardrail Check Pill */}
        <div className="flex items-center justify-between p-3 rounded-lg bg-emerald-950/30 border border-emerald-900/60 text-xs text-emerald-300 font-mono">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Product Claims Verified Against InstaFlow Fact Repository</span>
          </div>
          <button
            onClick={() => setShowRawPayload(!showRawPayload)}
            className="text-xs text-cyan-400 hover:text-cyan-300 underline focus:outline-none"
          >
            {showRawPayload ? 'Hide Full Payload' : 'View Payload JSON'}
          </button>
        </div>

        {showRawPayload && (
          <CodeBlock
            data={payload}
            title="Approval Payload Canonical Representation"
            defaultExpanded={true}
          />
        )}

        {/* Audit History Panel */}
        {showAudit && (
          <div
            className="p-3.5 bg-slate-950 border border-slate-800 rounded-lg space-y-2 text-xs font-mono"
            data-testid={`audit-history-panel-${request.id}`}
          >
            <div className="flex items-center justify-between">
              <span className="text-cyan-300 font-semibold flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" />
                Approval Audit Trail ({auditEntries?.length ?? 0} entries)
              </span>
            </div>
            {isLoadingAudit ? (
              <div className="text-slate-400">Loading audit history...</div>
            ) : auditError ? (
              <div className="text-rose-300">{auditError}</div>
            ) : !auditEntries || auditEntries.length === 0 ? (
              <div className="text-slate-500">No audit transitions recorded yet.</div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {auditEntries.map((entry) => (
                  <div key={entry.id} className="px-2.5 py-1.5 rounded bg-slate-900 border border-slate-800/80 flex flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        <span className="text-slate-400">{entry.previousStatus}</span>
                        <span className="text-cyan-400 mx-1">&rarr;</span>
                        <span className="text-slate-100 font-semibold">{entry.newStatus}</span>
                        <span className="text-slate-500 ml-2">({entry.actor})</span>
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {new Date(entry.createdAt).toLocaleString()}
                      </span>
                    </div>
                    {entry.metadata && Object.keys(entry.metadata).length > 0 && (
                      <div className="text-[10px] text-slate-400 truncate">
                        {JSON.stringify(entry.metadata)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Reviewer Feedback / Decisions info if not pending */}
        {request.reviewerFeedback && (
          <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono">
            <span className="text-slate-400 font-semibold">Operator Feedback: </span>
            <span className="text-slate-200">{request.reviewerFeedback}</span>
            {request.approvedBy && (
              <span className="text-slate-500 block mt-0.5">
                By: {request.approvedBy} at {request.approvedAt}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Decision Footer */}
      {isPending && (
        <div className="px-5 py-3.5 bg-slate-950 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-xs text-slate-400 font-mono flex items-center gap-1.5">
            <Eye className="w-3.5 h-3.5 text-cyan-400" />
            Human approval required before dry-run export / execution gate
          </span>
          <div className="flex items-center gap-2 flex-wrap">
            {onRequestRevision && (
              <Button
                variant="outline"
                size="sm"
                disabled={isReadOnly}
                leftIcon={<RotateCcw className="w-4 h-4 text-amber-400" />}
                onClick={() => onRequestRevision(request)}
                data-testid={`request-revision-btn-${request.id}`}
              >
                Request Revision
              </Button>
            )}
            <Button
              variant="danger"
              size="sm"
              disabled={isReadOnly}
              leftIcon={<XCircle className="w-4 h-4" />}
              onClick={() => onReject(request)}
              data-testid={`reject-btn-${request.id}`}
            >
              Reject Draft
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={isReadOnly}
              leftIcon={<CheckCircle className="w-4 h-4" />}
              onClick={() => onApprove(request)}
              data-testid={`approve-btn-${request.id}`}
            >
              Approve Draft
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
