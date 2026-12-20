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
  cyan: 'border-cyan-400/40',
  emerald: 'border-emerald-400/40',
  amber: 'border-amber-400/45',
  rose: 'border-rose-400/45',
  neutral: 'border-slate-700/90',
};

const TONE_CORNER: Record<HudTone, string> = {
  cyan: 'border-cyan-300 shadow-[0_0_8px_rgba(34,211,238,0.65)]',
  emerald: 'border-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.6)]',
  amber: 'border-amber-300 shadow-[0_0_8px_rgba(245,158,11,0.6)]',
  rose: 'border-rose-300 shadow-[0_0_8px_rgba(244,63,94,0.6)]',
  neutral: 'border-slate-400/70',
};

const TONE_CHIP: Record<HudTone, string> = {
  cyan: 'bg-cyan-950/75 text-cyan-200 border-cyan-500/50',
  emerald: 'bg-emerald-950/75 text-emerald-200 border-emerald-500/50',
  amber: 'bg-amber-950/75 text-amber-200 border-amber-500/50',
  rose: 'bg-rose-950/75 text-rose-200 border-rose-500/50',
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
      className={`relative hud-panel-surface rounded-2xl border ${TONE_BORDER[tone]} overflow-hidden ${className}`}
    >
      {/* Top holographic specular beam */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-cyan-300/75 to-transparent"
      />
      {/* Tactical HUD Corner Reticles */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 left-0 w-3.5 h-3.5 border-t-2 border-l-2 rounded-tl-2xl ${TONE_CORNER[tone]}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 right-0 w-3.5 h-3.5 border-t-2 border-r-2 rounded-tr-2xl ${TONE_CORNER[tone]}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-0 left-0 w-3.5 h-3.5 border-b-2 border-l-2 rounded-bl-2xl ${TONE_CORNER[tone]}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-0 right-0 w-3.5 h-3.5 border-b-2 border-r-2 rounded-br-2xl ${TONE_CORNER[tone]}`}
      />

      {hasHeader && (
        <div className="px-4 py-2.5 bg-slate-950/25 border-b border-cyan-400/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            {classification && (
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase tracking-[0.18em] font-semibold opacity-85 ${TONE_CHIP[tone]}`}
                >
                  {classification}
                </span>
              </div>
            )}
            {title && (
              <h3 className="text-sm font-semibold text-white flex items-center gap-2 font-mono tracking-wide">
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
