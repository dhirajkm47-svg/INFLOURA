import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Info,
  Inbox,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { Button } from '../common/Button.js';

export type StatusBannerVariant = 'loading' | 'empty' | 'error' | 'warning' | 'info';

export interface StatusStateBannerProps {
  variant: StatusBannerVariant;
  title: string;
  message?: string | undefined;
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
  className?: string | undefined;
}

const VARIANT_STYLES: Record<
  StatusBannerVariant,
  { container: string; iconColor: string; titleColor: string }
> = {
  loading: {
    container: 'bg-cyan-950/25 border-cyan-800/60 text-cyan-100',
    iconColor: 'text-cyan-400',
    titleColor: 'text-cyan-200',
  },
  empty: {
    container: 'bg-slate-950/60 border-dashed border-slate-700/80 text-slate-300',
    iconColor: 'text-slate-400',
    titleColor: 'text-slate-200',
  },
  error: {
    container: 'bg-rose-950/55 border-rose-700/70 text-rose-100',
    iconColor: 'text-rose-400',
    titleColor: 'text-rose-200',
  },
  warning: {
    container: 'bg-amber-950/45 border-amber-700/70 text-amber-100',
    iconColor: 'text-amber-400',
    titleColor: 'text-amber-200',
  },
  info: {
    container: 'bg-cyan-950/30 border-cyan-700/60 text-cyan-100',
    iconColor: 'text-cyan-400',
    titleColor: 'text-cyan-200',
  },
};

export const StatusStateBanner: React.FC<StatusStateBannerProps> = ({
  variant,
  title,
  message,
  actionLabel,
  onAction,
  className = '',
}) => {
  const styles = VARIANT_STYLES[variant];
  const isAlert = variant === 'error' || variant === 'warning';

  const renderIcon = () => {
    switch (variant) {
      case 'loading':
        return <Loader2 className={`w-4 h-4 animate-spin ${styles.iconColor}`} />;
      case 'empty':
        return <Inbox className={`w-4 h-4 ${styles.iconColor}`} />;
      case 'error':
        return <AlertCircle className={`w-4 h-4 ${styles.iconColor}`} />;
      case 'warning':
        return <AlertTriangle className={`w-4 h-4 ${styles.iconColor}`} />;
      case 'info':
      default:
        return <Info className={`w-4 h-4 ${styles.iconColor}`} />;
    }
  };

  return (
    <div
      role={isAlert ? 'alert' : 'status'}
      aria-live={variant === 'error' ? 'assertive' : 'polite'}
      className={`rounded-xl border px-4 py-3.5 font-mono text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${styles.container} ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex-shrink-0" aria-hidden="true">
          {renderIcon()}
        </span>
        <div className="space-y-0.5">
          <p className={`font-semibold ${styles.titleColor}`}>{title}</p>
          {message && <p className="text-slate-300/90 text-[11px] leading-relaxed">{message}</p>}
        </div>
      </div>

      {actionLabel && onAction && (
        <div className="flex-shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={onAction}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            {actionLabel}
          </Button>
        </div>
      )}
    </div>
  );
};
