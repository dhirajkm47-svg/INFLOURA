import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_ORBITAL_CAMERA,
  ORBITAL_PLATFORMS,
  computeReducedMotionLayout,
  projectOrbitPosition,
  sampleOrbitPathPoints,
  validateViewportBounds,
  type OrbitalDepthLayer,
  type OrbitalPlatformId,
  type ProjectedOrbitSample,
  type ViewportSize,
} from './orbital-math.js';
import {
  EARTH_LANDMASS_POLYGONS,
  buildEarthLandmassSvgPath,
} from './earth-landmass-data.js';
import { PlatformOrbitalIcon } from './PlatformOrbitalIcons.js';

export interface EarthOrbitalFallbackProps {
  className?: string | undefined;
  title?: string | undefined;
  compact?: boolean | undefined;
  hideOrbits?: boolean | undefined;
  omitLandmark?: boolean | undefined;
}

function buildDepthArcPaths(
  points: ReturnType<typeof sampleOrbitPathPoints>,
  layer: OrbitalDepthLayer
): string {
  if (points.length === 0) return '';
  const chunks: string[] = [];
  let inRun = false;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt) continue;
    if (pt.depthLayer === layer) {
      const cmd = inRun ? 'L' : 'M';
      chunks.push(`${cmd}${pt.screenX.toFixed(1)} ${pt.screenY.toFixed(1)}`);
      inRun = true;
    } else {
      inRun = false;
    }
  }

  return chunks.join('');
}

function readReducedMotionPreference(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function resolveOrbitalCssAnimationState(
  prefersReducedMotion: boolean,
  isVisible: boolean,
  isPageVisible: boolean
): {
  readonly shouldEnableCssAnimations: boolean;
  readonly animationPlayState: 'running' | 'paused';
} {
  if (prefersReducedMotion) {
    return {
      shouldEnableCssAnimations: false,
      animationPlayState: 'paused',
    };
  }
  return {
    shouldEnableCssAnimations: true,
    animationPlayState: isVisible && isPageVisible ? 'running' : 'paused',
  };
}

export function shouldRunFallbackOrbitRafLoop(params: {
  hideOrbits: boolean;
  isValidViewport: boolean;
  prefersReducedMotion: boolean;
  isVisible: boolean;
  isPageVisible: boolean;
}): boolean {
  if (params.hideOrbits || !params.isValidViewport) {
    return false;
  }
  return !params.prefersReducedMotion && params.isVisible && params.isPageVisible;
}

export const EarthOrbitalFallback: React.FC<EarthOrbitalFallbackProps> = ({
  className = '',
  title = 'INFLOURA Global Distribution Topology (Illustrative Overview)',
  compact = false,
  hideOrbits = false,
  omitLandmark = false,
}) => {
  const uid = useId().replace(/:/g, '');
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
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(readReducedMotionPreference);
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [isPageVisible, setIsPageVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );

  // Measure container size safely without horizontal overflow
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

  // Track prefers-reduced-motion live with legacy fallback cleanup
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

  // Pause animation when scrolled off-screen or browser tab hidden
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

  const validatedViewport = useMemo(
    () => validateViewportBounds(viewport),
    [viewport]
  );

  // Precompute Natural Earth landmass equirectangular path mapped to spherical map band
  const mapWidth = Math.max(120, Math.round(validatedViewport.earthRadiusPx * 4));
  const mapHeight = Math.max(60, Math.round(validatedViewport.earthRadiusPx * 2));
  const landmassPath = useMemo(
    () => buildEarthLandmassSvgPath(EARTH_LANDMASS_POLYGONS, mapWidth, mapHeight),
    [mapWidth, mapHeight]
  );

  const orbitalArcs = useMemo(() => {
    if (hideOrbits || !validatedViewport.isValid) return [];
    return ORBITAL_PLATFORMS.map((platform, idx) => {
      const pts = sampleOrbitPathPoints(platform, validatedViewport, DEFAULT_ORBITAL_CAMERA, 72);
      return {
        id: platform.id,
        accentColor: platform.accentColor,
        backPath: buildDepthArcPaths(pts, 'back'),
        frontPath: buildDepthArcPaths(pts, 'front'),
        pulseDelaySec: idx * 1.15,
      };
    });
  }, [hideOrbits, validatedViewport]);

  const staticSamples = useMemo(
    () => (hideOrbits ? [] : computeReducedMotionLayout(validatedViewport, DEFAULT_ORBITAL_CAMERA)),
    [hideOrbits, validatedViewport]
  );

  const applySampleToDom = (sample: ProjectedOrbitSample) => {
    const node = iconRefs.current[sample.id];
    if (!node) return;
    node.style.transform = `translate3d(${sample.screenX.toFixed(1)}px, ${sample.screenY.toFixed(
      1
    )}px, 0) translate(-50%, -50%) scale(${sample.scale.toFixed(3)})`;
    node.style.opacity = sample.opacity.toFixed(3);
    node.style.zIndex = String(sample.zIndex);
  };

  // Apply reduced-motion static coordinates or run imperative rAF loop (0 React rerenders)
  useEffect(() => {
    if (hideOrbits || !validatedViewport.isValid) return undefined;

    for (const sample of staticSamples) {
      applySampleToDom(sample);
    }

    if (
      !shouldRunFallbackOrbitRafLoop({
        hideOrbits,
        isValidViewport: validatedViewport.isValid,
        prefersReducedMotion,
        isVisible,
        isPageVisible,
      })
    ) {
      return undefined;
    }

    let rafId = 0;
    const startMs = performance.now();

    const tick = (nowMs: number) => {
      const elapsedSec = (nowMs - startMs) * 0.001;
      for (const platform of ORBITAL_PLATFORMS) {
        const sample = projectOrbitPosition(
          platform,
          elapsedSec,
          validatedViewport,
          DEFAULT_ORBITAL_CAMERA
        );
        applySampleToDom(sample);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [hideOrbits, validatedViewport, staticSamples, prefersReducedMotion, isVisible, isPageVisible]);

  const { width, height, centerX, centerY, earthRadiusPx } = validatedViewport;
  const { shouldEnableCssAnimations, animationPlayState } = resolveOrbitalCssAnimationState(
    prefersReducedMotion,
    isVisible,
    isPageVisible
  );
  const clipId = `infloura-earth-clip-${uid}`;
  const oceanGradId = `infloura-ocean-grad-${uid}`;
  const terminatorGradId = `infloura-terminator-${uid}`;
  const atmosphereGradId = `infloura-atmosphere-${uid}`;

  const mapTop = centerY - earthRadiusPx;
  const mapLeftBase = centerX - mapWidth * 0.5;

  return (
    <div
      ref={stageRef}
      role={omitLandmark ? undefined : 'region'}
      aria-label={omitLandmark ? undefined : title}
      className={`relative w-full overflow-hidden rounded-xl border border-cyan-500/25 bg-hud-abyss/90 ${
        compact ? 'h-[240px] sm:h-[260px]' : 'h-[270px] sm:h-[320px] lg:h-[360px]'
      } hud-orbital-stage ${className}`}
    >
      {/* Screen-reader context summary (decorative graphics hidden below) */}
      {!omitLandmark && (
        <span className="sr-only">
          Illustrative INFLOURA Earth and social platform orbital display featuring YouTube, Instagram, LinkedIn, and X. Static layout active when reduced motion is enabled.
        </span>
      )}

      {/* Non-telemetry visual tag */}
      <div
        data-orbital-stage-badge="true"
        className="hud-orbital-stage-badge absolute top-3 left-3 z-10 pointer-events-none flex items-center gap-2"
      >
        <span className="px-2 py-0.5 rounded border border-cyan-500/35 bg-slate-950/80 text-[10px] font-mono uppercase tracking-widest text-cyan-300">
          ILLUSTRATIVE ORBITAL VIEW
        </span>
      </div>

      {/* Layer 1 (z-index: 1): Back-hemisphere orbital tracks */}
      {!hideOrbits && validatedViewport.isValid && (
        <svg
          data-orbital-internal-orbits="true"
          aria-hidden="true"
          focusable="false"
          viewBox={`0 0 ${width} ${height}`}
          className="hud-orbital-internal-orbits absolute inset-0 w-full h-full pointer-events-none"
          style={{ zIndex: 1 }}
        >
          {orbitalArcs.map((arc) => (
            <path
              key={`${arc.id}-back`}
              d={arc.backPath}
              fill="none"
              stroke="rgba(34, 211, 238, 0.16)"
              strokeWidth="1.1"
              strokeDasharray="3 4"
            />
          ))}
        </svg>
      )}

      {/* Layer 2 (z-index: 2): Transparent-background 2.5D Earth Sphere with Public-Domain Landmasses */}
      {validatedViewport.isValid && (
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox={`0 0 ${width} ${height}`}
          className="absolute inset-0 w-full h-full pointer-events-none"
          style={{ zIndex: 2 }}
        >
          <defs>
            <clipPath id={clipId}>
              <circle cx={centerX} cy={centerY} r={earthRadiusPx} />
            </clipPath>
            <radialGradient id={oceanGradId} cx="35%" cy="32%" r="72%">
              <stop offset="0%" stopColor="#123456" />
              <stop offset="55%" stopColor="#081a33" />
              <stop offset="100%" stopColor="#030914" />
            </radialGradient>
            <radialGradient id={terminatorGradId} cx="32%" cy="30%" r="74%">
              <stop offset="0%" stopColor="rgba(34, 211, 238, 0.10)" />
              <stop offset="65%" stopColor="rgba(5, 9, 18, 0.18)" />
              <stop offset="100%" stopColor="rgba(2, 6, 15, 0.84)" />
            </radialGradient>
            <radialGradient id={atmosphereGradId} cx="50%" cy="50%" r="50%">
              <stop offset="72%" stopColor="rgba(6, 182, 212, 0)" />
              <stop offset="90%" stopColor="rgba(34, 211, 238, 0.18)" />
              <stop offset="100%" stopColor="rgba(34, 211, 238, 0)" />
            </radialGradient>
          </defs>

          {/* Outer Atmospheric Rim Glow */}
          <circle
            cx={centerX}
            cy={centerY}
            r={earthRadiusPx * 1.18}
            fill={`url(#${atmosphereGradId})`}
          />

          {/* Earth Sphere Base */}
          <circle
            cx={centerX}
            cy={centerY}
            r={earthRadiusPx}
            fill={`url(#${oceanGradId})`}
          />

          {/* Natural Earth Landmass Layer Clipped to Sphere */}
          <g clipPath={`url(#${clipId})`}>
            {/* Subtle Latitude/Longitude Graticule Lines */}
            <ellipse
              cx={centerX}
              cy={centerY}
              rx={earthRadiusPx}
              ry={earthRadiusPx * 0.35}
              fill="none"
              stroke="rgba(34, 211, 238, 0.08)"
              strokeWidth="0.8"
            />
            <ellipse
              cx={centerX}
              cy={centerY}
              rx={earthRadiusPx * 0.45}
              ry={earthRadiusPx}
              fill="none"
              stroke="rgba(34, 211, 238, 0.08)"
              strokeWidth="0.8"
            />

            {/* Tiled Seamless Continent Silhouettes with CSS-only drift */}
            <g
              className={shouldEnableCssAnimations ? 'hud-earth-drift' : ''}
              style={
                shouldEnableCssAnimations
                  ? ({
                      '--hud-drift-width': `${mapWidth}px`,
                      animationPlayState,
                    } as React.CSSProperties)
                  : undefined
              }
            >
              <g transform={`translate(${mapLeftBase}, ${mapTop})`}>
                <path
                  d={landmassPath}
                  fill="rgba(20, 184, 166, 0.28)"
                  stroke="rgba(34, 211, 238, 0.58)"
                  strokeWidth="0.85"
                  fillRule="evenodd"
                />
              </g>
              {shouldEnableCssAnimations && (
                <g transform={`translate(${mapLeftBase - mapWidth}, ${mapTop})`}>
                  <path
                    d={landmassPath}
                    fill="rgba(20, 184, 166, 0.28)"
                    stroke="rgba(34, 211, 238, 0.58)"
                    strokeWidth="0.85"
                    fillRule="evenodd"
                  />
                </g>
              )}
            </g>

            {/* Spherical Terminator Lighting & Shadow Overlay */}
            <circle
              cx={centerX}
              cy={centerY}
              r={earthRadiusPx}
              fill={`url(#${terminatorGradId})`}
            />
          </g>

          {/* Crisp Atmospheric Limb Ring */}
          <circle
            cx={centerX}
            cy={centerY}
            r={earthRadiusPx}
            fill="none"
            stroke="rgba(34, 211, 238, 0.48)"
            strokeWidth="1.25"
          />
        </svg>
      )}

      {/* Layer 3 (z-index: 3): Front-hemisphere orbital tracks & subtle energy pulses */}
      {!hideOrbits && validatedViewport.isValid && (
        <svg
          data-orbital-internal-orbits="true"
          aria-hidden="true"
          focusable="false"
          viewBox={`0 0 ${width} ${height}`}
          className="hud-orbital-internal-orbits absolute inset-0 w-full h-full pointer-events-none"
          style={{ zIndex: 3 }}
        >
          {orbitalArcs.map((arc) => (
            <g key={`${arc.id}-front`}>
              <path
                d={arc.frontPath}
                fill="none"
                stroke="rgba(34, 211, 238, 0.38)"
                strokeWidth="1.25"
              />
              <path
                d={arc.frontPath}
                fill="none"
                stroke={arc.accentColor}
                strokeOpacity="0.65"
                strokeWidth="1.6"
                strokeDasharray="18 140"
                className={shouldEnableCssAnimations ? 'hud-orbit-pulse' : ''}
                style={
                  shouldEnableCssAnimations
                    ? { animationDelay: `${arc.pulseDelaySec}s`, animationPlayState }
                    : undefined
                }
              />
            </g>
          ))}
        </svg>
      )}

      {/* Platform Nodes (imperative DOM transforms between zIndex 1 [back] and zIndex 3 [front]) */}
      {!hideOrbits && (
        <div
          data-orbital-internal-orbits="true"
          aria-hidden="true"
          className="hud-orbital-internal-orbits absolute inset-0 pointer-events-none"
        >
          {ORBITAL_PLATFORMS.map((platform) => (
            <div
              key={platform.id}
              ref={(el) => {
                iconRefs.current[platform.id] = el;
              }}
              data-platform-id={platform.id}
              className="absolute top-0 left-0 will-change-transform"
            >
              <PlatformOrbitalIcon platform={platform.id} sizePx={compact ? 30 : 36} decorative />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
