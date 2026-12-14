import React, { useMemo, useState } from 'react';
import { Play, Sparkles, ShieldCheck, CheckCircle2, AlertTriangle } from 'lucide-react';
import type { ContentFormat, ContentPlatform, MarketingCycle } from '@infloura/schemas';
import { Modal } from '../common/Modal.js';
import { Button } from '../common/Button.js';
import {
  SUPPORTED_CAMPAIGN_PLATFORM_FORMATS,
  type CreateCyclePayload,
} from '../../api/cycles.js';

interface CycleLauncherModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (payload: CreateCyclePayload) => Promise<MarketingCycle | void>;
}

const DEFAULT_PAIR_KEYS = [
  'INSTAGRAM::SHORT_VIDEO_SCRIPT',
  'INSTAGRAM::CAROUSEL_OUTLINE',
];

function pairKey(platform: ContentPlatform, format: ContentFormat): string {
  return `${platform}::${format}`;
}

export const CycleLauncherModal: React.FC<CycleLauncherModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
}) => {
  const [launchMode, setLaunchMode] = useState<'campaign-brief' | 'legacy'>('campaign-brief');

  // CampaignBrief fields
  const [businessName, setBusinessName] = useState('');
  const [productSummary, setProductSummary] = useState('');
  const [targetAudienceBrief, setTargetAudienceBrief] = useState('');
  const [marketingObjective, setMarketingObjective] = useState('');
  const [brandVoice, setBrandVoice] = useState('');
  const [constraintsText, setConstraintsText] = useState('');
  const [selectedPairKeys, setSelectedPairKeys] = useState<string[]>(DEFAULT_PAIR_KEYS);

  // Legacy cycle fields
  const [channel, setChannel] = useState<'INSTAGRAM'>('INSTAGRAM');
  const [targetAudience, setTargetAudience] = useState('CREATORS');
  const [funnelStage, setFunnelStage] = useState('MOFU_CONSIDERATION');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<MarketingCycle | null>(null);

  const selectedPairs = useMemo(() => {
    return SUPPORTED_CAMPAIGN_PLATFORM_FORMATS.filter((item) =>
      selectedPairKeys.includes(pairKey(item.platform, item.format))
    );
  }, [selectedPairKeys]);

  const togglePair = (platform: ContentPlatform, format: ContentFormat) => {
    const key = pairKey(platform, format);
    setSelectedPairKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const resetAndClose = () => {
    setError(null);
    setCreatedResult(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (launchMode === 'campaign-brief') {
      if (!businessName.trim()) {
        setError('Business name is required.');
        return;
      }
      if (!productSummary.trim()) {
        setError('Product summary is required.');
        return;
      }
      if (!targetAudienceBrief.trim()) {
        setError('Target audience is required.');
        return;
      }
      if (!marketingObjective.trim()) {
        setError('Marketing objective is required.');
        return;
      }
      if (!brandVoice.trim()) {
        setError('Brand voice is required.');
        return;
      }
      if (selectedPairs.length === 0) {
        setError('Select at least one verified platform × format combination.');
        return;
      }

      const platforms = Array.from(new Set(selectedPairs.map((p) => p.platform)));
      const desiredFormats = Array.from(new Set(selectedPairs.map((p) => p.format)));
      const keyConstraints = constraintsText
        .split(/\r?\n|;/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      setIsSubmitting(true);
      try {
        const result = await onSubmit({
          triggerType: 'MANUAL_OPERATOR',
          scope: {
            channel: 'INSTAGRAM',
            targetAudience: targetAudienceBrief.trim(),
            funnelStage: 'MOFU_CONSIDERATION',
          },
          campaignExecutionMode: 'DRY_RUN_EXPORT',
          brief: {
            businessName: businessName.trim(),
            productSummary: productSummary.trim(),
            targetAudience: targetAudienceBrief.trim(),
            marketingObjective: marketingObjective.trim(),
            platforms,
            desiredFormats,
            brandVoice: brandVoice.trim(),
            keyConstraints,
          },
          idempotencyKey: `idem_ui_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          maxStageAttempts: 3,
        });
        if (result) {
          setCreatedResult(result);
        } else {
          resetAndClose();
        }
      } catch (err: unknown) {
        setError((err as Error)?.message || 'Failed to launch Campaign Brief cycle');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await onSubmit({
        triggerType: 'MANUAL_OPERATOR',
        scope: {
          channel,
          targetAudience,
          funnelStage,
        },
        idempotencyKey: `idem_ui_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        maxStageAttempts: 3,
      });
      if (result) {
        setCreatedResult(result);
      } else {
        resetAndClose();
      }
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to start marketing cycle');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={resetAndClose}
      maxWidth="lg"
      title={
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-cyan-400" />
          <span>Launch INFLOURA Campaign Cycle</span>
        </div>
      }
      footer={
        createdResult ? (
          <Button variant="primary" onClick={resetAndClose} data-testid="view-launched-cycle-btn">
            View Cycle in Pipeline
          </Button>
        ) : (
          <>
            <Button variant="outline" onClick={resetAndClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleSubmit}
              isLoading={isSubmitting}
              data-testid="submit-cycle-btn"
              leftIcon={<Play className="w-4 h-4 fill-current" />}
            >
              {launchMode === 'campaign-brief' ? 'Submit Campaign Brief (Dry-Run)' : 'Start 11-Stage Run'}
            </Button>
          </>
        )
      }
    >
      {createdResult ? (
        <div className="space-y-4" data-testid="cycle-launch-confirmation">
          <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-700/60 space-y-2">
            <div className="flex items-center gap-2 text-emerald-300 font-mono text-sm font-bold">
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
              Campaign Cycle Created
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs font-mono pt-1">
              <div>
                <div className="text-slate-400">Cycle ID</div>
                <div className="text-slate-100 break-all" data-testid="launched-cycle-id">
                  {createdResult.id}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Current State</div>
                <div className="text-cyan-300 font-semibold" data-testid="launched-cycle-state">
                  {createdResult.state}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Current Stage</div>
                <div className="text-slate-200">{createdResult.currentStage}</div>
              </div>
              <div>
                <div className="text-slate-400">Execution Mode</div>
                <div className="text-emerald-300">DRY_RUN_EXPORT</div>
              </div>
            </div>
          </div>
          <p className="text-xs text-slate-400 font-mono">
            Click &ldquo;View Cycle in Pipeline&rdquo; to inspect research provenance, strategy, generated drafts, and approval workflow.
          </p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setLaunchMode('campaign-brief');
                  setError(null);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                  launchMode === 'campaign-brief'
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                Campaign Brief (Multi-Format)
              </button>
              <button
                type="button"
                onClick={() => {
                  setLaunchMode('legacy');
                  setError(null);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                  launchMode === 'legacy'
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                    : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                Legacy Scope Mode
              </button>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-300 bg-emerald-950/60 border border-emerald-800/70 px-2.5 py-1 rounded-full">
              <ShieldCheck className="w-3.5 h-3.5" />
              DRY_RUN_EXPORT ONLY
            </span>
          </div>

          {error && (
            <div
              role="alert"
              data-testid="cycle-launch-error"
              className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 text-xs font-mono flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {launchMode === 'campaign-brief' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-mono font-medium text-slate-300 mb-1">
                    Business Name <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    placeholder="e.g. Acme Studio AI"
                    data-testid="brief-business-name"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-mono font-medium text-slate-300 mb-1">
                    Brand Voice <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={brandVoice}
                    onChange={(e) => setBrandVoice(e.target.value)}
                    placeholder="e.g. Clear, evidence-led, practical"
                    data-testid="brief-brand-voice"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-mono font-medium text-slate-300 mb-1">
                  Product Summary <span className="text-rose-400">*</span>
                </label>
                <textarea
                  rows={2}
                  value={productSummary}
                  onChange={(e) => setProductSummary(e.target.value)}
                  placeholder="Concise factual summary of the product or service..."
                  data-testid="brief-product-summary"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-500 resize-y"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-mono font-medium text-slate-300 mb-1">
                    Target Audience <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={targetAudienceBrief}
                    onChange={(e) => setTargetAudienceBrief(e.target.value)}
                    placeholder="e.g. Independent creators and small B2B marketing teams"
                    data-testid="brief-target-audience"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-mono font-medium text-slate-300 mb-1">
                    Marketing Objective <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={marketingObjective}
                    onChange={(e) => setMarketingObjective(e.target.value)}
                    placeholder="e.g. Educate users on safe human-approved workflows"
                    data-testid="brief-marketing-objective"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-mono font-medium text-slate-300 mb-1.5">
                  Verified Platform × Format Combinations ({selectedPairs.length}/7 selected)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {SUPPORTED_CAMPAIGN_PLATFORM_FORMATS.map((item) => {
                    const key = pairKey(item.platform, item.format);
                    const checked = selectedPairKeys.includes(key);
                    return (
                      <label
                        key={key}
                        className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-[11px] font-mono cursor-pointer transition-colors ${
                          checked
                            ? 'bg-cyan-950/50 border-cyan-500/60 text-cyan-100'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePair(item.platform, item.format)}
                          data-testid={`pair-${item.platform}-${item.format}`}
                          className="accent-cyan-400"
                        />
                        <span className="truncate">{item.label}</span>
                      </label>
                    );
                  })}
                </div>
                <p className="mt-1 text-[10px] text-slate-500 font-mono">
                  Only the 7 backend-verified platform × format combinations are permitted; unsupported cross-combinations are excluded.
                </p>
              </div>

              <div>
                <label className="block text-xs font-mono font-medium text-slate-300 mb-1">
                  Key Constraints (one per line or semicolon-separated)
                </label>
                <textarea
                  rows={2}
                  value={constraintsText}
                  onChange={(e) => setConstraintsText(e.target.value)}
                  placeholder="No unverified metrics&#10;External publishing remains disabled"
                  data-testid="brief-key-constraints"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-500 resize-y"
                />
              </div>

              <div>
                <label className="block text-xs font-mono font-medium text-slate-300 mb-1">
                  Orchestrator Scope Adapter (Local Demo Locked)
                </label>
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as 'INSTAGRAM')}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-300 font-mono focus:outline-none focus:border-cyan-500"
                >
                  <option value="INSTAGRAM">INSTAGRAM (Dry-Run Scope Adapter Active)</option>
                  <option value="LINKEDIN" disabled>LINKEDIN (Live adapter unavailable in local demo)</option>
                  <option value="TWITTER" disabled>TWITTER (Live adapter unavailable in local demo)</option>
                  <option value="YOUTUBE" disabled>YOUTUBE (Live adapter unavailable in local demo)</option>
                </select>
              </div>

              <div className="p-3 bg-cyan-950/35 border border-cyan-900/60 rounded-lg text-[11px] font-mono text-cyan-200/90 leading-relaxed">
                Execution runs with <span className="text-emerald-300 font-semibold">campaignExecutionMode: DRY_RUN_EXPORT</span>. Research provenance (LIVE_RESEARCH / MOCK_RESEARCH / BRIEF_ONLY_ASSUMPTION) is preserved and external publishing stays disabled.
              </div>
            </div>
          ) : (
            <>
              {/* Target Channel */}
              <div>
                <label className="block text-xs font-mono font-medium text-slate-300 mb-1.5">
                  Target Channel
                </label>
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value as 'INSTAGRAM')}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                >
                  <option value="INSTAGRAM">INSTAGRAM (Reels, Carousels, Stories)</option>
                  <option value="LINKEDIN" disabled>
                    LINKEDIN (Adapter unavailable in local demo)
                  </option>
                  <option value="TWITTER" disabled>
                    TWITTER (Adapter unavailable in local demo)
                  </option>
                  <option value="YOUTUBE" disabled>
                    YOUTUBE (Adapter unavailable in local demo)
                  </option>
                </select>
              </div>

              {/* Target Audience */}
              <div>
                <label className="block text-xs font-mono font-medium text-slate-300 mb-1.5">
                  Target Audience Segment
                </label>
                <select
                  value={targetAudience}
                  onChange={(e) => setTargetAudience(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                >
                  <option value="CREATORS">CREATORS (Solopreneurs, Influencers, UGC)</option>
                  <option value="FOUNDERS">FOUNDERS (B2B SaaS, Early-stage CEOs)</option>
                  <option value="MARKETERS">MARKETERS (Growth Leads, Social Media Managers)</option>
                  <option value="AGENCIES">AGENCIES (Client Management, Marketing Ops)</option>
                </select>
              </div>

              {/* Funnel Stage */}
              <div>
                <label className="block text-xs font-mono font-medium text-slate-300 mb-1.5">
                  Funnel Stage Objective
                </label>
                <select
                  value={funnelStage}
                  onChange={(e) => setFunnelStage(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-cyan-500"
                >
                  <option value="TOFU_AWARENESS">TOFU — Problem Awareness & Viral Reach</option>
                  <option value="MOFU_CONSIDERATION">MOFU — Solution Consideration & Frameworks</option>
                  <option value="BOFU_CONVERSION">BOFU — Direct Conversion & Keyword Triggers</option>
                </select>
              </div>

              {/* Information Callout */}
              <div className="p-3 bg-cyan-950/40 border border-cyan-900/60 rounded-lg text-xs text-cyan-200/90 leading-relaxed">
                <p className="font-semibold text-cyan-300 mb-1">Execution Pipeline:</p>
                <p>
                  Cycle will run Research, Trend Analysis, Opportunity Scoring, Strategy, and Generation, halting at <strong>Stage 7 (Human Approval)</strong> for your cryptographic review.
                </p>
              </div>
            </>
          )}
        </form>
      )}
    </Modal>
  );
};
