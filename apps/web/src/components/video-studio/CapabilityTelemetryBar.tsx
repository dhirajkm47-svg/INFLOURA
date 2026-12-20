import React, { useState } from 'react';
import {
  Cpu,
  Wifi,
  WifiOff,
  SlidersHorizontal,
  ShieldCheck,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import {
  videoStudioApi,
  type AiProviderStatusDto,
  type AiVideoProviderKind,
  type MediaCapabilitiesDto,
} from '../../api/video-studio.js';
import { Badge } from '../common/Badge.js';
import { Button } from '../common/Button.js';

interface CapabilityTelemetryBarProps {
  workspaceId: string;
  capabilities: MediaCapabilitiesDto | null;
  providers: AiProviderStatusDto[];
  onRefresh: () => Promise<void>;
}

const PROVIDER_LABELS: Record<AiVideoProviderKind, string> = {
  SCENE_PLANNER: 'AI Scene Planner',
  VISION: 'Multimodal Vision',
  STT: 'Speech-to-Text',
};

function statusBadgeVariant(status: AiProviderStatusDto['connectionStatus']) {
  switch (status) {
    case 'CONNECTED':
      return 'emerald' as const;
    case 'CONFIGURED_UNVERIFIED':
      return 'amber' as const;
    case 'CONNECTION_FAILED':
      return 'rose' as const;
    case 'DISABLED':
    default:
      return 'slate' as const;
  }
}

export const CapabilityTelemetryBar: React.FC<CapabilityTelemetryBarProps> = ({
  workspaceId,
  capabilities,
  providers,
  onRefresh,
}) => {
  const [configOpen, setConfigOpen] = useState(false);
  const [selectedKind, setSelectedKind] = useState<AiVideoProviderKind>('VISION');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [model, setModel] = useState('gpt-4o-mini');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [enforceHttps, setEnforceHttps] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSaveConfig = async () => {
    setBusy(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const payload: Parameters<typeof videoStudioApi.configureAiProvider>[1] = {
        providerKind: selectedKind,
        enabled,
        enforceHttps,
      };
      if (enabled && baseUrl.trim()) payload.baseUrl = baseUrl.trim();
      if (enabled && apiKey.trim()) payload.apiKey = apiKey.trim();
      if (enabled && model.trim()) payload.model = model.trim();
      const updated = await videoStudioApi.configureAiProvider(workspaceId, payload);
      setApiKey(''); // Never retain entered secret in UI state after submit
      setFeedback(`${PROVIDER_LABELS[selectedKind]} updated -> ${updated.connectionStatus}.`);
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg((err as Error)?.message || 'Failed to update provider configuration.');
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async (kind: AiVideoProviderKind, useFormValues: boolean) => {
    setBusy(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const testPayload: Parameters<typeof videoStudioApi.testAiProviderConnection>[1] = {
        providerKind: kind,
      };
      if (useFormValues) {
        if (baseUrl.trim()) testPayload.baseUrl = baseUrl.trim();
        if (apiKey.trim()) testPayload.apiKey = apiKey.trim();
        if (model.trim()) testPayload.model = model.trim();
        testPayload.enforceHttps = enforceHttps;
      }
      const tested = await videoStudioApi.testAiProviderConnection(workspaceId, testPayload);
      setFeedback(
        `${PROVIDER_LABELS[kind]} probe: ${tested.connectionStatus}${tested.lastLatencyMs !== null ? ` (${tested.lastLatencyMs}ms)` : ''} — ${tested.lastDiagnostic || ''}`
      );
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg((err as Error)?.message || 'Connection test failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="infloura-hud-panel rounded-xl p-4 space-y-3 font-mono text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-cyan-300 font-semibold tracking-wider uppercase">
            <Cpu className="w-4 h-4 text-cyan-400" />
            <span>Runtime & Provider Matrix</span>
          </div>

          <Badge
            variant={capabilities?.ffmpegAvailable && capabilities?.ffprobeAvailable ? 'emerald' : 'amber'}
            size="sm"
          >
            {capabilities?.ffmpegAvailable && capabilities?.ffprobeAvailable
              ? `FFMPEG READY (${capabilities.ffmpegVersion || 'verified'})`
              : 'FFMPEG / FFPROBE UNAVAILABLE ON HOST'}
          </Badge>

          {providers.map((p) => (
            <div key={p.providerKind} className="flex items-center gap-1.5">
              <Badge variant={statusBadgeVariant(p.connectionStatus)} size="sm">
                {p.connectionStatus === 'CONNECTED' ? (
                  <Wifi className="w-3 h-3 mr-1" />
                ) : (
                  <WifiOff className="w-3 h-3 mr-1" />
                )}
                <span>
                  {p.providerKind}: {p.connectionStatus}
                </span>
              </Badge>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            onClick={() => onRefresh()}
          >
            Refresh Telemetry
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />}
            onClick={() => setConfigOpen((v) => !v)}
          >
            {configOpen ? 'Hide AI Providers' : 'Configure AI Providers'}
          </Button>
        </div>
      </div>

      {capabilities && !capabilities.isAvailable && capabilities.diagnosticHint && (
        <div className="text-[11px] text-amber-300/90 bg-amber-950/30 border border-amber-800/50 rounded-lg px-3 py-1.5 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
          <span>{capabilities.diagnosticHint}</span>
        </div>
      )}

      {configOpen && (
        <div className="pt-3 border-t border-cyan-900/50 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {providers.map((p) => (
              <div
                key={p.providerKind}
                className="bg-slate-950/80 border border-slate-800 rounded-lg p-3 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-cyan-300 font-semibold">{PROVIDER_LABELS[p.providerKind]}</span>
                  <Badge variant={statusBadgeVariant(p.connectionStatus)} size="sm">
                    {p.connectionStatus}
                  </Badge>
                </div>
                <div className="text-[11px] text-slate-400 space-y-0.5">
                  <div>Endpoint: {p.endpointHost || 'Not configured'}</div>
                  <div>Model: {p.model || '—'}</div>
                  <div>
                    Capabilities:{' '}
                    {[
                      p.capabilities.supportsStructuredScenePlan && 'JSON-Plan',
                      p.capabilities.supportsVideoFrames && 'Frames/Images',
                      p.capabilities.supportsAudioTranscription && 'STT',
                    ]
                      .filter(Boolean)
                      .join(', ') || 'None'}
                  </div>
                  {p.lastDiagnostic && <div className="text-slate-500 truncate">{p.lastDiagnostic}</div>}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !p.configured}
                    onClick={() => handleTestConnection(p.providerKind, false)}
                  >
                    Test Configured
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSelectedKind(p.providerKind);
                      if (p.endpointHost) setBaseUrl(p.endpointHost);
                      if (p.model) setModel(p.model);
                      setEnabled(true);
                    }}
                  >
                    Select
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-slate-950/90 border border-cyan-900/40 rounded-lg p-3 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-slate-200 font-semibold">
                <ShieldCheck className="w-4 h-4 text-cyan-400" />
                <span>In-Memory Provider Configuration (Keys masked, never persisted or logged)</span>
              </div>
              <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="accent-cyan-500"
                />
                <span>Enable {selectedKind}</span>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <select
                value={selectedKind}
                onChange={(e) => setSelectedKind(e.target.value as AiVideoProviderKind)}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200"
              >
                <option value="SCENE_PLANNER">SCENE_PLANNER</option>
                <option value="VISION">VISION</option>
                <option value="STT">STT</option>
              </select>
              <input
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                disabled={!enabled}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 disabled:opacity-50"
              />
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Model ID (e.g. gpt-4o-mini)"
                disabled={!enabled}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 disabled:opacity-50"
              />
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Bearer API key (optional if unchanged)"
                disabled={!enabled}
                autoComplete="off"
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-slate-200 disabled:opacity-50"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enforceHttps}
                  onChange={(e) => setEnforceHttps(e.target.checked)}
                  className="accent-cyan-500"
                />
                <span>Enforce HTTPS & SSRF guard (blocks metadata/RFC1918 & non-HTTPS remote URLs)</span>
              </label>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => handleTestConnection(selectedKind, true)}
                >
                  Test Connection (/models)
                </Button>
                <Button size="sm" variant="primary" disabled={busy} onClick={handleSaveConfig}>
                  Save Runtime Config (ADMIN)
                </Button>
              </div>
            </div>

            {feedback && (
              <div className="text-emerald-300 bg-emerald-950/40 border border-emerald-800/60 rounded px-2.5 py-1.5 flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                <span>{feedback}</span>
              </div>
            )}
            {errorMsg && (
              <div className="text-rose-300 bg-rose-950/40 border border-rose-800/60 rounded px-2.5 py-1.5 flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 flex-shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
