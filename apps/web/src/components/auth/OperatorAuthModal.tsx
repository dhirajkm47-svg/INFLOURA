import React, { useState } from 'react';
import { ShieldAlert, KeyRound, Eye, EyeOff, Loader2, CheckCircle2 } from 'lucide-react';
import type { OperatorIdentity } from '@infloura/schemas';
import { Modal } from '../common/Modal.js';
import { Button } from '../common/Button.js';
import { authApi } from '../../api/auth.js';
import { ApiClientError } from '../../api/client.js';

export function canDismissOperatorAuthModal(canDismiss: boolean, isLoading: boolean): boolean {
  return canDismiss && !isLoading;
}

interface OperatorAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (identity: OperatorIdentity) => void;
  canDismiss?: boolean;
}

export const OperatorAuthModal: React.FC<OperatorAuthModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  canDismiss = true,
}) => {
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setErrorMessage('Please enter an operator or admin API key.');
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const result = await authApi.verifyOperatorAccess(trimmed);
      setApiKey('');
      onSuccess(result.identity);
      onClose();
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          setErrorMessage('Authentication failed: Invalid API key.');
        } else if (err.status === 403) {
          setErrorMessage('Access forbidden: Credentials valid but lack required operator permissions.');
        } else {
          setErrorMessage(err.message || 'Verification request failed.');
        }
      } else {
        setErrorMessage('Failed to connect to the INFLOURA API server.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const isDismissAllowed = canDismissOperatorAuthModal(canDismiss, isLoading);

  const handleClose = () => {
    if (!isDismissAllowed) {
      return; // Force authentication when not dismissible or while verification is in flight
    }
    setErrorMessage(null);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      maxWidth="md"
      title={
        <span className="flex items-center gap-2 text-cyan-400 font-mono">
          <KeyRound className="w-5 h-5 text-cyan-400" />
          INFLOURA Operator Authentication
        </span>
      }
      footer={
        <div className="flex items-center justify-between w-full">
          <div className="text-[11px] text-slate-300 font-mono">
            {canDismiss ? 'Optional in read-only mode' : 'Authentication required'}
          </div>
          <div className="flex items-center gap-2">
            {canDismiss && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleClose}
                disabled={isLoading}
              >
                Cancel
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              onClick={handleSubmit}
              disabled={isLoading || !apiKey.trim()}
              leftIcon={
                isLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )
              }
            >
              {isLoading ? 'Verifying...' : 'Sign In'}
            </Button>
          </div>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-xs text-slate-300 leading-relaxed">
          Enter an authorized <strong className="text-slate-100">Operator</strong> or{' '}
          <strong className="text-slate-100">Admin</strong> API key to access the{' '}
          <span className="text-cyan-300 font-mono">INFLOURA COMMAND CENTER</span>, review marketing content drafts, execute approval decisions, and launch marketing cycles.
        </p>

        {errorMessage && (
          <div
            role="alert"
            className="p-3 bg-rose-950/60 border border-rose-800/80 rounded-lg flex items-start gap-2.5 text-xs text-rose-200 hud-fade-in"
          >
            <ShieldAlert className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
            <div className="flex-1 font-medium leading-relaxed">{errorMessage}</div>
          </div>
        )}

        <div className="space-y-1.5">
          <label htmlFor="infloura-operator-api-key" className="block text-xs font-medium text-slate-300 font-mono">
            API Secret Key
          </label>
          <div className="relative">
            <input
              id="infloura-operator-api-key"
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="e.g. op_live_..."
              autoFocus
              disabled={isLoading}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2.5 pr-10 text-sm font-mono text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 transition-colors"
            />
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              aria-label={showKey ? 'Hide API secret key' : 'Show API secret key'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-1 rounded"
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <div className="p-3 bg-slate-950/70 border border-slate-800/90 rounded-lg text-[11px] text-slate-300 space-y-1 font-mono">
          <div className="text-slate-200 font-medium">Session Storage Notice:</div>
          <div>
            Credentials are kept only in the active browser tab session (`sessionStorage`) and are never written to permanent localStorage or exposed externally.
          </div>
        </div>
      </form>
    </Modal>
  );
};
