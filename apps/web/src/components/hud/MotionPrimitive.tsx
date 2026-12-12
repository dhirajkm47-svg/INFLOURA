import React from 'react';

export interface HudRevealProps {
  children: React.ReactNode;
  delayMs?: number | undefined;
  className?: string | undefined;
}

/**
 * CSS-only entrance primitive respecting prefers-reduced-motion via hud-tokens.css.
 */
export const HudReveal: React.FC<HudRevealProps> = ({
  children,
  delayMs = 0,
  className = '',
}) => {
  const clampedDelay = Math.max(0, Math.min(delayMs, 180));

  return (
    <div
      className={`hud-panel-enter hud-motion-safe ${className}`}
      style={clampedDelay > 0 ? { animationDelay: `${clampedDelay}ms` } : undefined}
    >
      {children}
    </div>
  );
};

export interface HudSignalDotProps {
  tone: 'cyan' | 'emerald' | 'amber' | 'rose';
  pulse?: boolean | undefined;
  className?: string | undefined;
}

const DOT_BG: Record<HudSignalDotProps['tone'], string> = {
  cyan: 'bg-cyan-400',
  emerald: 'bg-emerald-400',
  amber: 'bg-amber-400',
  rose: 'bg-rose-400',
};

export const HudSignalDot: React.FC<HudSignalDotProps> = ({
  tone,
  pulse = false,
  className = '',
}) => {
  return (
    <span aria-hidden="true" className={`relative inline-flex h-2 w-2 flex-shrink-0 ${className}`}>
      {pulse && (
        <span
          className={`hud-pulse-indicator animate-ping absolute inline-flex h-full w-full rounded-full opacity-70 ${DOT_BG[tone]}`}
        />
      )}
      <span className={`relative inline-flex rounded-full h-2 w-2 ${DOT_BG[tone]}`} />
    </span>
  );
};
