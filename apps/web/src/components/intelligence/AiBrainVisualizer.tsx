import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MarketingCycle } from '@infloura/schemas';
import type { ApiHealthState } from '../layout/Navbar.js';
import type { HudTone } from '../hud/HudPanel.js';
import { deriveAiBrainVisualState } from './ai-brain-state.js';

export interface AiBrainVisualizerProps {
  readonly activeCycle?: Pick<MarketingCycle, 'state' | 'currentStage' | 'failureReason'> | null | undefined;
  readonly pendingApprovalsCount?: number | null | undefined;
  readonly apiHealthState?: ApiHealthState | null | undefined;
  readonly isIllustrativeDemo?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

const TONE_ACCENT: Record<
  HudTone,
  { stroke: string; fill: string; badge: string }
> = {
  cyan: { stroke: '#22d3ee', fill: 'rgba(6,182,212,0.2)', badge: 'bg-cyan-950/75 text-cyan-300 border-cyan-600/60' },
  emerald: { stroke: '#10b981', fill: 'rgba(16,185,129,0.2)', badge: 'bg-emerald-950/75 text-emerald-300 border-emerald-600/60' },
  amber: { stroke: '#f59e0b', fill: 'rgba(245,158,11,0.22)', badge: 'bg-amber-950/75 text-amber-300 border-amber-600/60' },
  rose: { stroke: '#f43f5e', fill: 'rgba(244,63,94,0.2)', badge: 'bg-rose-950/75 text-rose-300 border-rose-600/60' },
  neutral: { stroke: '#64748b', fill: 'rgba(51,65,85,0.25)', badge: 'bg-slate-900 text-slate-300 border-slate-700' },
};

const NODE_POSITIONS: readonly (readonly [number, number])[] = [
  [110, 36],
  [174, 74],
  [174, 146],
  [110, 184],
  [46, 146],
  [46, 74],
];

export function resolveBrainCssPulsePlayState(params: {
  shouldPulse: boolean;
  prefersReducedMotion: boolean;
  isVisible: boolean;
  isPageVisible: boolean;
}): { readonly animateClass: string; readonly animationPlayState: 'running' | 'paused' } {
  if (!params.shouldPulse || params.prefersReducedMotion) {
    return { animateClass: '', animationPlayState: 'paused' };
  }
  return {
    animateClass: 'hud-brain-pulse',
    animationPlayState: params.isVisible && params.isPageVisible ? 'running' : 'paused',
  };
}

export const AiBrainVisualizer: React.FC<AiBrainVisualizerProps> = ({
  activeCycle = null,
  pendingApprovalsCount = 0,
  apiHealthState = 'checking',
  isIllustrativeDemo = false,
  compact = false,
  className = '',
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [isPageVisible, setIsPageVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );

  useEffect(() => {
    const el = hostRef.current;
    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    if (mql) setPrefersReducedMotion(mql.matches);
    const onMotion = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    const onVis = () => setIsPageVisible(document.visibilityState !== 'hidden');

    if (mql?.addEventListener) mql.addEventListener('change', onMotion);
    else if (mql?.addListener) mql.addListener(onMotion);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);

    const observer =
      el && typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => entry && setIsVisible(entry.isIntersecting), {
            threshold: 0.05,
          })
        : null;
    if (observer && el) observer.observe(el);

    return () => {
      observer?.disconnect();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      if (mql?.removeEventListener) mql.removeEventListener('change', onMotion);
      else if (mql?.removeListener) mql.removeListener(onMotion);
    };
  }, []);

  const derived = useMemo(
    () =>
      deriveAiBrainVisualState({
        activeCycle,
        pendingApprovalsCount,
        apiHealthState,
        isIllustrativeDemo,
      }),
    [activeCycle, pendingApprovalsCount, apiHealthState, isIllustrativeDemo]
  );

  const palette = TONE_ACCENT[derived.tone];
  const pulse = resolveBrainCssPulsePlayState({
    shouldPulse: derived.shouldPulse,
    prefersReducedMotion,
    isVisible,
    isPageVisible,
  });

  const stageArcs = useMemo(() => {
    const r = 92;
    const cx = 110;
    const cy = 110;
    const count = derived.totalStages;
    const span = (Math.PI * 2) / count;
    const gap = 0.09;

    return Array.from({ length: count }, (_, idx) => {
      const a0 = -Math.PI * 0.5 + idx * span + gap * 0.5;
      const a1 = -Math.PI * 0.5 + (idx + 1) * span - gap * 0.5;
      const x0 = cx + r * Math.cos(a0);
      const y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1);
      const y1 = cy + r * Math.sin(a1);
      const active =
        derived.stageIndex !== null &&
        (derived.visualState === 'completed' || idx <= derived.stageIndex);
      const isCurrent = derived.stageIndex !== null && idx === derived.stageIndex;
      return {
        idx,
        d: `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`,
        active,
        isCurrent,
      };
    });
  }, [derived.stageIndex, derived.totalStages, derived.visualState]);

  const svgSize = compact ? 132 : 172;

  return (
    <div
      ref={hostRef}
      role="region"
      aria-label={`INFLOURA AI Intelligence Core — ${derived.badgeLabel}`}
      className={`rounded-xl border border-cyan-400/35 bg-gradient-to-br from-[#06142c]/80 via-[#040a1b]/75 to-[#1a1038]/65 ${
        compact ? 'p-2.5 gap-2.5' : 'p-4 gap-4'
      } flex flex-col sm:flex-row items-center shadow-[inset_0_0_24px_rgba(34,211,238,0.12)] ${className}`}
    >
      <div className="flex-shrink-0 relative flex items-center justify-center">
        <svg
          width={svgSize}
          height={svgSize}
          viewBox="0 0 220 220"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id="neuralLobeGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.95" />
              <stop offset="55%" stopColor="#3b82f6" stopOpacity="0.82" />
              <stop offset="100%" stopColor="#a855f7" stopOpacity="0.9" />
            </linearGradient>
            <radialGradient id="neuralCoreAura" cx="50%" cy="48%" r="48%">
              <stop offset="0%" stopColor={palette.stroke} stopOpacity="0.45" />
              <stop offset="55%" stopColor="#6366f1" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#050912" stopOpacity="0" />
            </radialGradient>
          </defs>

          <circle cx="110" cy="110" r="96" fill="url(#neuralCoreAura)" />

          {/* Subtle violet perimeter telemetry guide ring */}
          <circle
            cx="110"
            cy="110"
            r="102"
            fill="none"
            stroke="rgba(168, 85, 247, 0.35)"
            strokeWidth="1.2"
            strokeDasharray="3 5"
          />

          {/* Outer 11-stage progress ring */}
          {stageArcs.map((seg) => (
            <path
              key={seg.idx}
              d={seg.d}
              fill="none"
              stroke={seg.active ? palette.stroke : 'rgba(56, 189, 248, 0.22)'}
              strokeWidth={seg.isCurrent ? '4.5' : '2.8'}
              strokeLinecap="round"
              strokeOpacity={seg.active ? (seg.isCurrent ? 1 : 0.78) : 0.65}
            />
          ))}

          {/* Synapse chords & cortical frame */}
          <g stroke="url(#neuralLobeGrad)" strokeOpacity="0.45" strokeWidth="1.25">
            {NODE_POSITIONS.map(([x, y], i) => {
              const next = NODE_POSITIONS[(i + 1) % NODE_POSITIONS.length]!;
              return (
                <React.Fragment key={i}>
                  <line x1="110" y1="110" x2={x} y2={y} />
                  <line x1={x} y1={y} x2={next[0]} y2={next[1]} />
                </React.Fragment>
              );
            })}
          </g>

          {/* Neural lobes silhouette & brain stem */}
          <g
            className={pulse.animateClass}
            style={
              pulse.animateClass
                ? { animationPlayState: pulse.animationPlayState }
                : undefined
            }
          >
            {/* Left & Right Cortical Hemispheres */}
            <path
              d="M107 60 C90 54, 68 62, 62 80 C53 84, 49 98, 55 110 C50 124, 58 138, 72 140 C78 152, 95 154, 107 146 Z"
              fill={palette.fill}
              stroke="url(#neuralLobeGrad)"
              strokeWidth="2.1"
            />
            <path
              d="M113 60 C130 54, 152 62, 158 80 C167 84, 171 98, 165 110 C170 124, 162 138, 148 140 C142 152, 125 154, 113 146 Z"
              fill="rgba(139, 92, 246, 0.2)"
              stroke="url(#neuralLobeGrad)"
              strokeWidth="2.1"
            />
            {/* Brain Stem */}
            <path
              d="M104 146 L104 166 C104 170, 116 170, 116 166 L116 146"
              fill="rgba(6, 182, 212, 0.18)"
              stroke={palette.stroke}
              strokeWidth="1.8"
            />
            {/* Cortical Synaptic Gyri Lines */}
            <path
              d="M72 86 Q86 80 96 92 M66 108 Q82 104 98 114 M76 128 Q90 122 102 132"
              fill="none"
              stroke="#67e8f9"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <path
              d="M148 86 Q134 80 124 92 M154 108 Q138 104 122 114 M144 128 Q130 122 118 132"
              fill="none"
              stroke="#c084fc"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <circle cx="110" cy="108" r="7" fill="#22d3ee" />
          </g>

          {/* Outer Synaptic Nodes */}
          {NODE_POSITIONS.map(([x, y], i) => (
            <circle
              key={i}
              cx={x}
              cy={y}
              r="4.5"
              fill="#07152c"
              stroke={i % 2 === 0 ? palette.stroke : '#c084fc'}
              strokeWidth="1.8"
            />
          ))}
        </svg>
      </div>

      {/* Accessible status & checkpoint details (functional with or without animation) */}
      <div className="min-w-0 flex-1 space-y-2 text-center sm:text-left">
        <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-mono uppercase tracking-widest font-semibold ${palette.badge}`}
          >
            {derived.badgeLabel}
          </span>
          {derived.demoLabel && (
            <span className="inline-flex items-center px-2 py-0.5 rounded border border-cyan-700/50 bg-cyan-950/50 text-[10px] font-mono uppercase tracking-widest text-cyan-300">
              {derived.demoLabel}
            </span>
          )}
        </div>

        <h4 className="text-sm font-mono font-bold text-slate-100 leading-snug break-words">
          {derived.headline}
        </h4>

        <p className="text-xs font-mono text-slate-400 leading-relaxed">{derived.detail}</p>

        {derived.stageIndex !== null && (
          <div className="text-[11px] font-mono text-slate-300">
            Stage Checkpoint: {derived.stageIndex + 1} / {derived.totalStages}
          </div>
        )}

        <span className="sr-only">
          AI Intelligence state: {derived.visualState}. {derived.headline}. {derived.detail}
        </span>
      </div>
    </div>
  );
};
