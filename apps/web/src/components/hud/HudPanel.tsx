import React from 'react';

export type HudTone = 'cyan' | 'emerald' | 'amber' | 'rose' | 'neutral';

export interface HudPanelProps {
  children: React.ReactNode;
  title?: React.ReactNode | undefined;
  subtitle?: React.ReactNode | undefined;
  classification?: string | undefined;
  headerAction?: React.ReactNode | undefined;
  footer?: React.ReactNode | undefined;
  tone?: HudTone | undefined;
  className?: string | undefined;
  bodyClassName?: string | undefined;
  noPadding?: boolean | undefined;
}

const TONE_BORDER: Record<HudTone, string> = {
  cyan: 'border-cyan-500/30',
  emerald: 'border-emerald-500/30',
  amber: 'border-amber-500/35',
  rose: 'border-rose-500/35',
  neutral: 'border-slate-800/90',
};

const TONE_CORNER: Record<HudTone, string> = {
  cyan: 'border-cyan-400/75',
  emerald: 'border-emerald-400/75',
  amber: 'border-amber-400/75',
  rose: 'border-rose-400/75',
  neutral: 'border-slate-500/60',
};

const TONE_CHIP: Record<HudTone, string> = {
  cyan: 'bg-cyan-950/70 text-cyan-300 border-cyan-700/60',
  emerald: 'bg-emerald-950/70 text-emerald-300 border-emerald-700/60',
  amber: 'bg-amber-950/70 text-amber-300 border-amber-700/60',
  rose: 'bg-rose-950/70 text-rose-300 border-rose-700/60',
  neutral: 'bg-slate-900 text-slate-300 border-slate-700',
};

export const HudPanel: React.FC<HudPanelProps> = ({
  children,
  title,
  subtitle,
  classification,
  headerAction,
  footer,
  tone = 'cyan',
  className = '',
  bodyClassName = '',
  noPadding = false,
}) => {
  const hasHeader = Boolean(title || subtitle || classification || headerAction);

  return (
    <section
      className={`relative hud-panel-surface rounded-xl border ${TONE_BORDER[tone]} overflow-hidden ${className}`}
    >
      {/* Tactical HUD Corner Reticles */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 left-0 w-2.5 h-2.5 border-t-2 border-l-2 rounded-tl-xl ${TONE_CORNER[tone]}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 right-0 w-2.5 h-2.5 border-t-2 border-r-2 rounded-tr-xl ${TONE_CORNER[tone]}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-0 left-0 w-2.5 h-2.5 border-b-2 border-l-2 rounded-bl-xl ${TONE_CORNER[tone]}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-0 right-0 w-2.5 h-2.5 border-b-2 border-r-2 rounded-br-xl ${TONE_CORNER[tone]}`}
      />

      {hasHeader && (
        <div className="px-5 py-3.5 bg-slate-950/75 border-b border-cyan-500/15 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            {classification && (
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-mono uppercase tracking-widest font-semibold ${TONE_CHIP[tone]}`}
                >
                  {classification}
                </span>
              </div>
            )}
            {title && (
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2 font-mono">
                {title}
              </h3>
            )}
            {subtitle && <div className="text-xs text-slate-400 font-mono">{subtitle}</div>}
          </div>
          {headerAction && <div className="flex-shrink-0">{headerAction}</div>}
        </div>
      )}

      <div className={`${noPadding ? '' : 'p-5'} ${bodyClassName}`}>{children}</div>

      {footer && (
        <div className="px-5 py-3 bg-slate-950/60 border-t border-slate-800/80">{footer}</div>
      )}
    </section>
  );
};
