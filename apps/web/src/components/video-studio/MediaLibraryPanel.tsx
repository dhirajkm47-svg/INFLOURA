import React, { useState, useEffect } from 'react';
import { Upload, HardDrive, Film, Music, Image as ImageIcon, Link2, Trash2, Eye } from 'lucide-react';
import {
  videoStudioApi,
  type MediaAssetDto,
  type ProjectLinkedAssetDto,
  type WorkspaceQuotaDto,
} from '../../api/video-studio.js';
import { Badge, getStatusBadgeVariant } from '../common/Badge.js';
import { Button } from '../common/Button.js';

interface MediaLibraryPanelProps {
  workspaceId: string;
  projectId: string | null;
  assets: MediaAssetDto[];
  projectAssets: ProjectLinkedAssetDto[];
  quota: WorkspaceQuotaDto | null;
  onRefresh: () => Promise<void>;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const MediaLibraryPanel: React.FC<MediaLibraryPanelProps> = ({
  workspaceId,
  projectId,
  assets,
  projectAssets,
  quota,
  onRefresh,
}) => {
  const [mediaKind, setMediaKind] = useState<'VIDEO' | 'AUDIO' | 'IMAGE'>('VIDEO');
  const [linkRole, setLinkRole] = useState<'SOURCE' | 'BROLL' | 'VOICEOVER' | 'MUSIC'>('SOURCE');
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<{ asset: MediaAssetDto; url: string } | null>(null);

  useEffect(() => {
    return () => {
      if (previewAsset) {
        URL.revokeObjectURL(previewAsset.url);
      }
    };
  }, [previewAsset]);

  const linkedIds = new Set(projectAssets.map((pa) => pa.assetId));

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await videoStudioApi.uploadMediaAsset({
        workspaceId,
        file,
        mediaKind,
      });
      setStatusMsg(`Uploaded "${res.originalFilename}" -> ${res.status} (${res.storageState})`);
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg((err as Error)?.message || 'Media upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleLinkAsset = async (assetId: string) => {
    if (!projectId) return;
    setErrorMsg(null);
    try {
      await videoStudioApi.linkAssetToProject(workspaceId, projectId, {
        assetId,
        role: linkRole,
      });
      setStatusMsg(`Linked asset ${assetId.slice(0, 12)} as ${linkRole}.`);
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg((err as Error)?.message || 'Failed to link asset to project.');
    }
  };

  const handleDeleteAsset = async (assetId: string) => {
    setErrorMsg(null);
    try {
      const res = await videoStudioApi.deleteMediaAsset(workspaceId, assetId);
      setStatusMsg(`Asset ${assetId.slice(0, 12)} -> ${res.asset.status}`);
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg((err as Error)?.message || 'Delete failed.');
    }
  };

  const handlePreview = async (asset: MediaAssetDto) => {
    setErrorMsg(null);
    try {
      if (previewAsset) {
        URL.revokeObjectURL(previewAsset.url);
      }
      const url = await videoStudioApi.fetchAuthenticatedObjectUrl(
        workspaceId,
        `/media-assets/${encodeURIComponent(asset.id)}/content`
      );
      setPreviewAsset({ asset, url });
    } catch (err: unknown) {
      setErrorMsg((err as Error)?.message || 'Unable to load preview stream.');
    }
  };

  const usedTotal = (quota?.usedBytes ?? 0) + (quota?.reservedBytes ?? 0);
  const pct = quota && quota.maxTotalBytes > 0 ? Math.min(100, Math.round((usedTotal / quota.maxTotalBytes) * 100)) : 0;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 font-mono text-xs">
      {/* Left: Quota + Uploader + Linked Assets */}
      <div className="infloura-hud-panel rounded-xl p-4 space-y-4">
        <div className="flex items-center justify-between">
          <span className="text-cyan-300 font-semibold uppercase tracking-wider flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-cyan-400" />
            Workspace Storage Quota
          </span>
          <Badge variant="cyan" size="sm">
            {pct}% USED
          </Badge>
        </div>

        <div className="space-y-1.5">
          <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden border border-slate-800">
            <div
              className="h-full bg-gradient-to-r from-cyan-500 to-blue-500 transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex justify-between text-[11px] text-slate-400">
            <span>Committed: {formatBytes(quota?.usedBytes)}</span>
            <span>Reserved: {formatBytes(quota?.reservedBytes)}</span>
            <span>Cap: {formatBytes(quota?.maxTotalBytes)}</span>
          </div>
          <div className="text-[11px] text-slate-500">
            Active upload slots: {quota?.activeUploadSlots ?? 0} / {quota?.maxConcurrentUploads ?? 0}
          </div>
        </div>

        <div className="pt-3 border-t border-slate-800 space-y-2.5">
          <div className="text-slate-200 font-semibold flex items-center gap-2">
            <Upload className="w-3.5 h-3.5 text-cyan-400" />
            <span>Stream Source Media Upload</span>
          </div>
          <div className="flex gap-2">
            <select
              value={mediaKind}
              onChange={(e) => setMediaKind(e.target.value as 'VIDEO' | 'AUDIO' | 'IMAGE')}
              className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200"
            >
              <option value="VIDEO">VIDEO (MP4/MOV)</option>
              <option value="IMAGE">IMAGE (PNG/JPEG)</option>
              <option value="AUDIO">AUDIO (MP3/WAV/M4A)</option>
            </select>
            <select
              value={linkRole}
              onChange={(e) => setLinkRole(e.target.value as any)}
              className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200"
            >
              <option value="SOURCE">Link as SOURCE</option>
              <option value="BROLL">Link as BROLL</option>
              <option value="VOICEOVER">Link as VOICEOVER</option>
              <option value="MUSIC">Link as MUSIC</option>
            </select>
          </div>
          <label className="block border border-dashed border-cyan-700/60 hover:border-cyan-400/80 bg-slate-950/60 rounded-lg p-3 text-center cursor-pointer transition-colors">
            <span className="text-cyan-300">
              {uploading ? 'Streaming & Validating...' : 'Select Local File to Upload (Binary PUT)'}
            </span>
            <input
              type="file"
              disabled={uploading}
              onChange={handleFileSelected}
              className="hidden"
            />
          </label>
          {statusMsg && <div className="text-[11px] text-emerald-300">{statusMsg}</div>}
          {errorMsg && <div className="text-[11px] text-rose-300">{errorMsg}</div>}
        </div>

        {previewAsset && (
          <div className="pt-3 border-t border-slate-800 space-y-2">
            <div className="text-[11px] text-cyan-300 truncate">
              Preview: {previewAsset.asset.originalFilename}
            </div>
            {previewAsset.asset.mediaKind === 'VIDEO' && (
              <video controls src={previewAsset.url} className="w-full rounded border border-slate-800 max-h-48 bg-black" />
            )}
            {previewAsset.asset.mediaKind === 'AUDIO' && (
              <audio controls src={previewAsset.url} className="w-full" />
            )}
            {previewAsset.asset.mediaKind === 'IMAGE' && (
              <img src={previewAsset.url} alt={previewAsset.asset.originalFilename} className="w-full rounded border border-slate-800 max-h-48 object-contain bg-black" />
            )}
          </div>
        )}
      </div>

      {/* Right 2 cols: Workspace Asset Inventory */}
      <div className="lg:col-span-2 infloura-hud-panel rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-cyan-300 font-semibold uppercase tracking-wider">
            Workspace Media Library ({assets.length})
          </span>
          <span className="text-[11px] text-slate-400">
            Project Linked: {projectAssets.length} asset(s)
          </span>
        </div>

        <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
          {assets.length === 0 ? (
            <div className="text-slate-500 py-8 text-center border border-slate-800/80 rounded-lg">
              No media assets uploaded in workspace "{workspaceId}".
            </div>
          ) : (
            assets.map((asset) => {
              const isLinked = linkedIds.has(asset.id);
              return (
                <div
                  key={asset.id}
                  className="bg-slate-950/75 border border-slate-800 hover:border-cyan-800/60 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 transition-colors"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      {asset.mediaKind === 'VIDEO' ? (
                        <Film className="w-3.5 h-3.5 text-cyan-400 flex-shrink-0" />
                      ) : asset.mediaKind === 'AUDIO' ? (
                        <Music className="w-3.5 h-3.5 text-violet-400 flex-shrink-0" />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                      )}
                      <span className="text-slate-100 font-semibold truncate">
                        {asset.originalFilename}
                      </span>
                      <Badge variant={getStatusBadgeVariant(asset.status)} size="sm">
                        {asset.status}
                      </Badge>
                      {isLinked && (
                        <Badge variant="cyan" size="sm">
                          LINKED
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 flex flex-wrap gap-3">
                      <span>{formatBytes(asset.actualSizeBytes ?? asset.expectedSizeBytes)}</span>
                      <span>{asset.metadataJson?.width ? `${asset.metadataJson.width}x${asset.metadataJson.height}` : 'Dimensions N/A'}</span>
                      <span>{asset.metadataJson?.durationMs ? `${(asset.metadataJson.durationMs / 1000).toFixed(1)}s` : 'Dur N/A'}</span>
                      {asset.rejectionReason && (
                        <span className="text-rose-400">Reason: {asset.rejectionReason}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {asset.status === 'VALIDATED' && asset.storageState === 'COMMITTED' && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          leftIcon={<Eye className="w-3 h-3" />}
                          onClick={() => handlePreview(asset)}
                        >
                          Preview
                        </Button>
                        {projectId && !isLinked && (
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<Link2 className="w-3 h-3" />}
                            onClick={() => handleLinkAsset(asset.id)}
                          >
                            Link
                          </Button>
                        )}
                      </>
                    )}
                    {asset.status !== 'DELETED' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        leftIcon={<Trash2 className="w-3 h-3 text-rose-400" />}
                        onClick={() => handleDeleteAsset(asset.id)}
                      >
                        Purge
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
