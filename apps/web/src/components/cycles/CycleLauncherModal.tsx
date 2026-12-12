import React, { useState } from 'react';
import { Play, Sparkles } from 'lucide-react';
import { Modal } from '../common/Modal.js';
import { Button } from '../common/Button.js';
import type { CreateCyclePayload } from '../../api/cycles.js';

interface CycleLauncherModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (payload: CreateCyclePayload) => Promise<void>;
}

export const CycleLauncherModal: React.FC<CycleLauncherModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
}) => {
  const [channel, setChannel] = useState<'INSTAGRAM'>('INSTAGRAM');
  const [targetAudience, setTargetAudience] = useState('CREATORS');
  const [funnelStage, setFunnelStage] = useState('MOFU_CONSIDERATION');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);

    try {
      await onSubmit({
        triggerType: 'MANUAL_OPERATOR',
        scope: {
          channel,
          targetAudience,
          funnelStage,
        },
        idempotencyKey: `idem_ui_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        maxStageAttempts: 3,
      });
      onClose();
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to start marketing cycle');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-cyan-400" />
          <span>Launch Marketing Cycle</span>
        </div>
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            isLoading={isSubmitting}
            leftIcon={<Play className="w-4 h-4 fill-current" />}
          >
            Start 11-Stage Run
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 text-xs font-mono">
            {error}
          </div>
        )}

        {/* Target Channel */}
        <div>
          <label className="block text-xs font-mono font-medium text-slate-300 mb-1.5">
            Target Channel
          </label>
          <select
            value={channel}
            onChange={(e) => setChannel(e.target.value as any)}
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
      </form>
    </Modal>
  );
};
