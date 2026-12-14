import React, { useState } from 'react';
import { ShieldAlert, KeyRound, Eye, EyeOff, Loader2, CheckCircle2 } from 'lucide-react';
import type { OperatorIdentity } from '@infloura/schemas';
import { Modal } from '../common/Modal.js';
import { Button } from '../common/Button.js';
import { authApi } from '../../api/auth.js';
import { ApiClientError, getStoredWorkspaceId, setStoredWorkspaceId } from '../../api/client.js';

interface OperatorAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (identity: OperatorIdentity, workspaceId: string) => void;
  canDismiss?: boolean;
}

export const OperatorAuthModal: React.FC<OperatorAuthModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  canDismiss = true,
}) => {
  const [apiKey, setApiKey] = useState('');
  const [workspaceInput, setWorkspaceInput] = useState(() => getStoredWorkspaceId() || 'default');
  const [showKey, setShowKey] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    const ws = workspaceInput.trim() || 'default';
    if (!trimmed) {
      setErrorMessage('Please enter an authorized Admin or API key.');
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);

    try {
      setStoredWorkspaceId(ws);
      const result = await authApi.verifyOperatorAccess(trimmed);
      setApiKey('');
      onSuccess(result.identity, ws);
      onClose();
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          setErrorMessage('Authentication failed: Invalid API key.');
        } else if (err.status === 403) {
          setErrorMessage(
            err.message || 'Access forbidden: Credentials lack required operator or workspace permissions.'
          );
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

  const handleClose = () => {
    if (!canDismiss && !isLoading) {
      return;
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
          Operator Authentication
        </span>
      }
      footer={
        <div className="flex items-center justify-between w-full">
          <div className="text-[11px] text-slate-500 font-mono">
            {canDismiss ? 'Optional in read-only / dev mode' : 'Authentication required'}
          </div>
          <div className="flex items-center gap-2">
            {canDismiss && (
              <Button variant="ghost" size="sm" onClick={handleClose} disabled={isLoading}>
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
        <p className="text-xs text-slate-400 leading-relaxed">
          Enter an authorized <strong className="text-slate-200">Admin / API Key</strong> and target{' '}
          <strong className="text-slate-200">Workspace ID</strong> (`x-workspace-id`) to submit CampaignBriefs, edit drafts, and record approval decisions.
        </p>

        {errorMessage && (
          <div className="p-3 bg-rose-950/60 border border-rose-800/80 rounded-lg flex items-start gap-2.5 text-xs text-rose-300">
            <ShieldAlert className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
            <div className="flex-1 font-medium leading-relaxed">{errorMessage}</div>
          </div>
        )}

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-300 font-mono">
            Workspace Context (x-workspace-id)
          </label>
          <input
            type="text"
            value={workspaceInput}
            onChange={(e) => setWorkspaceInput(e.target.value)}
            placeholder="default"
            disabled={isLoading}
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2 text-sm font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-500"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-300 font-mono">
            API Secret Key (Bearer / x-api-key)
          </label>
          <div className="relative">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Enter configured INFLOURA_API_KEY..."
              autoFocus
              disabled={isLoading}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2.5 pr-10 text-sm font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 transition-colors"
            />
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              aria-label={showKey ? 'Hide API key' : 'Show API key'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 p-1 focus:outline-none"
              tabIndex={-1}
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <div className="p-3 bg-slate-950/70 border border-slate-800/90 rounded-lg text-[11px] text-slate-500 space-y-1 font-mono">
          <div className="text-slate-400 font-medium">Session Storage Notice:</div>
          <div>
            Credentials are kept only in browser memory and active tab `sessionStorage` and are never written to `localStorage`.
          </div>
        </div>
      </form>
    </Modal>
  );
};
