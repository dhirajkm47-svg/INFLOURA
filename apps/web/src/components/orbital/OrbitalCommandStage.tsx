import React, { useEffect, useMemo, useRef, useState } from 'react';
import { resolveOrbitalCssAnimationState } from './EarthOrbitalFallback.js';
import { EarthStageHost } from './EarthStageHost.js';
import {
  OrbitalPlatformRingLayer,
  applyOrbitSampleTransform,
} from './OrbitalPlatformRingLayer.js';
import {
  DEFAULT_ORBITAL_CAMERA,
  ORBITAL_PLATFORMS,
  computeReducedMotionLayout,
  projectOrbitPosition,
  validateViewportBounds,
  type OrbitalPlatformId,
  type ViewportSize,
} from './orbital-math.js';

export interface OrbitalCommandStageProps {
  className?: string | undefined;
  title?: string | undefined;
  brandSubtitle?: string | undefined;
  compact?: boolean | undefined;
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Composite INFLOURA central command stage layering lazy Three.js WebGL Earth (or Phase 2A SVG/CSS fallback)
 * at zIndex 2 between depth-sorted back (zIndex 1) and front (zIndex 3) social channel orbital rings.
 * Purely illustrative topology; never implies live platform publishing or account connectivity.
 */
export const OrbitalCommandStage: React.FC<OrbitalCommandStageProps> = ({
  className = '',
  title = 'INFLOURA Global Channel Topology (Illustrative Overview)',
  brandSubtitle = 'COMMAND CORE',
  compact = false,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const iconRefs = useRef<Record<OrbitalPlatformId, HTMLDivElement | null>>({
    youtube: null,
    instagram: null,
    linkedin: null,
    x: null,
  });

  const [viewport, setViewport] = useState<ViewportSize>(() => ({
    width: 640,
    height: compact ? 250 : 340,
  }));
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(readReducedMotion);
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [isPageVisible, setIsPageVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: Math.round(rect.width), height: Math.round(rect.height) }
        );
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(mql.matches);

    const onChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(onChange);
      return () => mql.removeListener(onChange);
    }
    return undefined;
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    let intersectionObserver: IntersectionObserver | null = null;

    if (el && typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) {
            setIsVisible(entry.isIntersecting);
          }
        },
        { threshold: 0.05 }
      );
      intersectionObserver.observe(el);
    }

    const handleVisibilityChange = () => {
      setIsPageVisible(document.visibilityState !== 'hidden');
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      intersectionObserver?.disconnect();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, []);

  const validatedViewport = useMemo(() => validateViewportBounds(viewport), [viewport]);
  const staticSamples = useMemo(
    () => computeReducedMotionLayout(validatedViewport, DEFAULT_ORBITAL_CAMERA),
    [validatedViewport]
  );

  // Elapsed-time imperative rAF loop paused deterministically in sync with Earth engine & CSS pulses
  const elapsedAccumRef = useRef<number>(0);

  useEffect(() => {
    if (!validatedViewport.isValid) return undefined;

    for (const sample of staticSamples) {
      applyOrbitSampleTransform(iconRefs.current[sample.id], sample);
    }

    if (prefersReducedMotion || !isVisible || !isPageVisible) {
      return undefined;
    }

    let rafId = 0;
    let lastMs = performance.now();

    const tick = (nowMs: number) => {
      const dt = Math.min(0.1, Math.max(0, (nowMs - lastMs) * 0.001));
      lastMs = nowMs;
      elapsedAccumRef.current += dt;

      for (const platform of ORBITAL_PLATFORMS) {
        const sample = projectOrbitPosition(
          platform,
          elapsedAccumRef.current,
          validatedViewport,
          DEFAULT_ORBITAL_CAMERA
        );
        applyOrbitSampleTransform(iconRefs.current[platform.id], sample);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [validatedViewport, staticSamples, prefersReducedMotion, isVisible, isPageVisible]);

  const { shouldEnableCssAnimations, animationPlayState } = resolveOrbitalCssAnimationState(
    prefersReducedMotion,
    isVisible,
    isPageVisible
  );

  return (
    <div
      ref={stageRef}
      role="region"
      aria-label={title}
      className={`relative w-full overflow-hidden rounded-xl border border-cyan-500/35 bg-hud-abyss/90 ${
        compact ? 'h-[320px] sm:h-[350px]' : 'h-[380px] sm:h-[430px] lg:h-[470px]'
      } hud-orbital-stage ${className}`}
    >
      <span className="sr-only">
        Illustrative INFLOURA channel topology centered around Earth with YouTube, Instagram, LinkedIn, and X orbital tracks. Does not represent live account publishing or connection telemetry.
      </span>

      {/* Top Holographic Projector Beam & Floor Pedestal Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-32 mx-auto w-44 hud-holo-projector-beam"
        style={{ zIndex: 0 }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-6 bottom-0 h-20 hud-holo-pedestal"
        style={{ zIndex: 0 }}
      />

      {/* Layered atmospheric hologram glow + subtle concentric energy rings behind Earth */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 hud-hero-glow" style={{ zIndex: 0 }} />
      <svg
        aria-hidden="true"
        viewBox="0 0 600 440"
        preserveAspectRatio="xMidYMid meet"
        className="pointer-events-none absolute inset-0 w-full h-full opacity-80"
        style={{ zIndex: 1 }}
      >
        <defs>
          <linearGradient id="haloGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.85" />
            <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#a855f7" stopOpacity="0.75" />
          </linearGradient>
          <linearGradient id="haloGoldGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.2" />
            <stop offset="35%" stopColor="#fbbf24" stopOpacity="0.7" />
            <stop offset="70%" stopColor="#a855f7" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.25" />
          </linearGradient>
        </defs>
        <ellipse cx="300" cy="215" rx="255" ry="158" fill="none" stroke="url(#haloGrad)" strokeWidth="1.5" strokeDasharray="5 6" />
        <ellipse cx="300" cy="215" rx="236" ry="86" transform="rotate(-11 300 215)" fill="none" stroke="url(#haloGoldGrad)" strokeWidth="1.6" />
        <ellipse cx="300" cy="215" rx="205" ry="195" fill="none" stroke="rgba(34,211,238,0.34)" strokeWidth="1.3" />
        {/* Layered Holographic Base Pedestal Rings */}
        <ellipse cx="300" cy="396" rx="235" ry="30" fill="none" stroke="rgba(34,211,238,0.68)" strokeWidth="1.8" />
        <ellipse cx="300" cy="404" rx="190" ry="21" fill="none" stroke="rgba(168,85,247,0.55)" strokeWidth="1.4" strokeDasharray="8 6" />
        <ellipse cx="300" cy="411" rx="140" ry="13" fill="none" stroke="rgba(103,232,249,0.55)" strokeWidth="1.1" />
      </svg>

      {/* Clear non-telemetry disclaimer label */}
      <div className="absolute top-2.5 left-2.5 right-2.5 z-10 pointer-events-none flex items-center justify-between gap-2">
        <span className="px-2 py-0.5 rounded border border-cyan-500/40 bg-slate-950/75 text-[9px] font-mono uppercase tracking-widest text-cyan-300/90 whitespace-nowrap backdrop-blur-sm">
          ILLUSTRATIVE CHANNEL TOPOLOGY
        </span>
        <span className="hidden 2xl:inline-block px-2 py-0.5 rounded border border-violet-500/35 bg-slate-950/75 text-[9px] font-mono uppercase tracking-widest text-violet-300 whitespace-nowrap shrink-0 backdrop-blur-sm">
          4-CHANNEL ORBITAL GRID
        </span>
      </div>

      {/* Centered Holographic Identity Stamp Floating Cleanly Over Globe Equator */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center justify-center text-center px-4"
      >
        <div className="px-4 py-2 rounded-2xl bg-[radial-gradient(ellipse_at_center,rgba(2,7,18,0.74)_0%,rgba(2,7,18,0.38)_60%,transparent_88%)]">
          <div className="font-mono text-xl sm:text-2xl font-bold tracking-[0.28em] text-white drop-shadow-[0_2px_16px_rgba(34,211,238,0.9)]">
            INFLOURA
          </div>
          <div className="font-mono text-sm sm:text-base font-bold tracking-[0.38em] text-cyan-200 mt-0.5 drop-shadow-[0_0_12px_rgba(34,211,238,0.75)]">
            {brandSubtitle}
          </div>
          <div className="h-px w-36 mx-auto my-1.5 bg-gradient-to-r from-transparent via-cyan-300/90 to-transparent" />
          <div className="font-mono text-[9px] sm:text-[10px] tracking-[0.18em] text-cyan-100 uppercase drop-shadow-[0_1px_6px_rgba(3,10,24,0.95)]">
            Plan • Create • Approve • Execute
          </div>
        </div>
      </div>

      {/* Layer 2 (z-index: 2): Transparent-backdrop WebGL Earth or Fallback Earth Sphere */}
      <div className="relative w-full h-full" style={{ zIndex: 2 }}>
        <EarthStageHost
          compact={compact}
          title={title}
          hideOrbits
          omitLandmark
          className="hud-orbital-embedded"
        />
      </div>

      {/* Layers 1 & 3 (z-index: 1 behind Earth / 3 in front): Synchronized Platform Orbital Rings */}
      <OrbitalPlatformRingLayer
        viewport={validatedViewport}
        compact={compact}
        shouldEnableCssAnimations={shouldEnableCssAnimations}
        animationPlayState={animationPlayState}
        iconRefs={iconRefs}
      />
    </div>
  );
};
