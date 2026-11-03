import React, { useState } from 'react';
import { CheckCircle, XCircle } from 'lucide-react';
import { Modal } from '../common/Modal.js';
import { Button } from '../common/Button.js';
import type { ApprovalRequest, ReviewFeedbackCategory } from '@infloura/schemas';

interface ApprovalDecisionModalProps {
  isOpen: boolean;
  onClose: () => void;
  request: ApprovalRequest | null;
  mode: 'approve' | 'reject';
  onConfirm: (
    requestId: string,
    mode: 'approve' | 'reject',
    expectedPayloadHash: string,
    feedback?: string | undefined,
    feedbackCategory?: ReviewFeedbackCategory | undefined
  ) => Promise<void>;
}

export const ApprovalDecisionModal: React.FC<ApprovalDecisionModalProps> = ({
  isOpen,
  onClose,
  request,
  mode,
  onConfirm,
}) => {
  const [feedback, setFeedback] = useState('');
  const [feedbackCategory, setFeedbackCategory] = useState<ReviewFeedbackCategory>('BRAND_VOICE_CONCERN');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!request) return null;

  const isApprove = mode === 'approve';

  const handleConfirm = async () => {
    setIsSubmitting(true);
    setError(null);

    try {
      await onConfirm(
        request.id,
        mode,
        request.payloadHash,
        feedback.trim() || undefined,
        !isApprove ? feedbackCategory : undefined
      );
      onClose();
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to submit decision');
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
          {isApprove ? (
            <CheckCircle className="w-5 h-5 text-emerald-400" />
          ) : (
            <XCircle className="w-5 h-5 text-rose-400" />
          )}
          <span>{isApprove ? 'Confirm Approval' : 'Confirm Rejection'}</span>
        </div>
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            variant={isApprove ? 'primary' : 'danger'}
            onClick={handleConfirm}
            isLoading={isSubmitting}
          >
            {isApprove ? 'Approve & Release to Outbox' : 'Reject Draft'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="p-3 bg-rose-950/80 border border-rose-800 rounded-lg text-rose-200 text-xs font-mono">
            {error}
          </div>
        )}

        <div className="p-3 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-slate-300">
          <div>
            <span className="text-slate-500">Draft ID: </span>
            <span className="text-slate-200">{request.draftId}</span>
          </div>
          <div className="mt-1">
            <span className="text-slate-500">Payload Hash: </span>
            <span className="text-cyan-400 truncate block">{request.payloadHash}</span>
          </div>
        </div>

        {!isApprove && (
          <div>
            <label className="block text-xs font-mono font-medium text-slate-300 mb-1.5">
              Rejection Reason Category
            </label>
            <select
              value={feedbackCategory}
              onChange={(e) => setFeedbackCategory(e.target.value as ReviewFeedbackCategory)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-rose-500"
            >
              <option value="BRAND_VOICE_CONCERN">BRAND_VOICE_CONCERN — Tone / brand mismatch</option>
              <option value="PRODUCT_FACT_CONCERN">PRODUCT_FACT_CONCERN — Incorrect product fact</option>
              <option value="CLAIM_CONCERN">CLAIM_CONCERN — Unverified marketing claim</option>
              <option value="FORMAT_CONCERN">FORMAT_CONCERN — Formatting or hook pattern issue</option>
              <option value="CTA_CONCERN">CTA_CONCERN — Weak or incorrect call-to-action</option>
              <option value="FACTUAL_CONCERN">FACTUAL_CONCERN — General factual error</option>
              <option value="GENERAL">GENERAL — Other operator feedback</option>
            </select>
          </div>
        )}

        <div>
          <label className="block text-xs font-mono font-medium text-slate-300 mb-1.5">
            Operator Feedback / Notes (Optional)
          </label>
          <textarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            rows={3}
            placeholder={isApprove ? 'Optional sign-off notes...' : 'Explain why this draft was rejected...'}
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono focus:outline-none focus:border-cyan-500 placeholder:text-slate-600"
          />
        </div>
      </div>
    </Modal>
  );
};
