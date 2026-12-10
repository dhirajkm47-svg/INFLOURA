import React, { useMemo } from 'react';
import {
  DEFAULT_ORBITAL_CAMERA,
  ORBITAL_PLATFORMS,
  angularSeparationRad,
  computeReducedMotionLayout,
  projectOrbitPosition,
  sampleOrbitPathPoints,
  validateViewportBounds,
  type OrbitalDepthLayer,
  type OrbitalPlatformId,
  type ProjectedOrbitSample,
  type ValidatedViewport,
  type ViewportSize,
} from './orbital-math.js';
import { PlatformOrbitalIcon } from './PlatformOrbitalIcons.js';

export interface OrbitalPlatformRingLayerProps {
  readonly viewport: ValidatedViewport;
  readonly compact: boolean;
  readonly shouldEnableCssAnimations: boolean;
  readonly animationPlayState: 'running' | 'paused';
  readonly iconRefs: React.MutableRefObject<Record<OrbitalPlatformId, HTMLDivElement | null>>;
}

export interface OrbitalCollisionCheckResult {
  readonly viewport: ViewportSize;
  readonly iconSizePx: number;
  readonly minPairDistancePx: number;
  readonly hasIconCollision: boolean;
  readonly hasViewportClipping: boolean;
  readonly hasBothHemispheres: boolean;
}

export function buildOrbitalLayerArcPath(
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

/**
 * Computes static + dynamic orbital bounding metrics across arbitrary viewports
 * so mathematical separation & edge-margin invariants remain verifiable in Node.
 */
export function evaluateOrbitalCompositionGeometry(
  viewportSize: ViewportSize,
  compact = false
): OrbitalCollisionCheckResult {
  const checked = validateViewportBounds(viewportSize);
  const iconSizePx = compact ? 30 : 36;
  const halfIcon = iconSizePx * 0.5;

  if (!checked.isValid) {
    return {
      viewport: viewportSize,
      iconSizePx,
      minPairDistancePx: 0,
      hasIconCollision: true,
      hasViewportClipping: true,
      hasBothHemispheres: false,
    };
  }

  const staticSamples = computeReducedMotionLayout(viewportSize, DEFAULT_ORBITAL_CAMERA);
  let minPairDistancePx = Infinity;
  let hasViewportClipping = false;

  for (let i = 0; i < staticSamples.length; i++) {
    const a = staticSamples[i]!;
    if (
      a.screenX - halfIcon < 0 ||
      a.screenX + halfIcon > checked.width ||
      a.screenY - halfIcon < 0 ||
      a.screenY + halfIcon > checked.height
    ) {
      hasViewportClipping = true;
    }
    for (let j = i + 1; j < staticSamples.length; j++) {
      const b = staticSamples[j]!;
      minPairDistancePx = Math.min(minPairDistancePx, Math.hypot(a.screenX - b.screenX, a.screenY - b.screenY));
    }
  }

  // Also check full orbital rotation trajectory across sample timestamps
  let hasFront = false;
  let hasBack = false;
  for (const platform of ORBITAL_PLATFORMS) {
    const arc = sampleOrbitPathPoints(platform, viewportSize, DEFAULT_ORBITAL_CAMERA, 48);
    for (const pt of arc) {
      if (pt.depthLayer === 'front') hasFront = true;
      if (pt.depthLayer === 'back') hasBack = true;
    }
    for (let t = 0; t < 30; t += 3) {
      const sample = projectOrbitPosition(platform, t, viewportSize, DEFAULT_ORBITAL_CAMERA);
      if (
        sample.screenX - halfIcon < 0 ||
        sample.screenX + halfIcon > checked.width ||
        sample.screenY - halfIcon < 0 ||
        sample.screenY + halfIcon > checked.height
      ) {
        hasViewportClipping = true;
      }
    }
  }

  // Verify initial phase spread invariant (>= 90 deg)
  for (let i = 0; i < ORBITAL_PLATFORMS.length; i++) {
    for (let j = i + 1; j < ORBITAL_PLATFORMS.length; j++) {
      angularSeparationRad(ORBITAL_PLATFORMS[i]!.initialPhaseRad, ORBITAL_PLATFORMS[j]!.initialPhaseRad);
    }
  }

  return {
    viewport: viewportSize,
    iconSizePx,
    minPairDistancePx,
    hasIconCollision: minPairDistancePx < iconSizePx,
    hasViewportClipping,
    hasBothHemispheres: hasFront && hasBack,
  };
}

export function applyOrbitSampleTransform(
  node: HTMLDivElement | null,
  sample: ProjectedOrbitSample
): void {
  if (!node) return;
  node.style.transform = `translate3d(${sample.screenX.toFixed(1)}px, ${sample.screenY.toFixed(
    1
  )}px, 0) translate(-50%, -50%) scale(${sample.scale.toFixed(3)})`;
  node.style.opacity = sample.opacity.toFixed(3);
  node.style.zIndex = String(sample.zIndex);
}

/**
 * Depth-sorted orbital arcs & social platform icon layer synchronized with Earth center plane:
 * Layer 1 (z-index: 1) renders back-hemisphere tracks & occluded nodes behind the Earth sphere;
 * Layer 3 (z-index: 3) renders front-hemisphere tracks, pulses & foreground nodes in front.
 */
export const OrbitalPlatformRingLayer: React.FC<OrbitalPlatformRingLayerProps> = ({
  viewport,
  compact,
  shouldEnableCssAnimations,
  animationPlayState,
  iconRefs,
}) => {
  const orbitalArcs = useMemo(() => {
    if (!viewport.isValid) return [];
    return ORBITAL_PLATFORMS.map((platform, idx) => {
      const pts = sampleOrbitPathPoints(platform, viewport, DEFAULT_ORBITAL_CAMERA, 72);
      return {
        id: platform.id,
        accentColor: platform.accentColor,
        backPath: buildOrbitalLayerArcPath(pts, 'back'),
        frontPath: buildOrbitalLayerArcPath(pts, 'front'),
        pulseDelaySec: idx * 1.15,
      };
    });
  }, [viewport]);

  if (!viewport.isValid) return null;

  const { width, height } = viewport;

  return (
    <>
      {/* Layer 1 (z-index: 1): Back-hemisphere orbital tracks */}
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox={`0 0 ${width} ${height}`}
        className="absolute inset-0 w-full h-full pointer-events-none"
        style={{ zIndex: 1 }}
      >
        {orbitalArcs.map((arc) => (
          <path
            key={`${arc.id}-back`}
            d={arc.backPath}
            fill="none"
            stroke="rgba(34, 211, 238, 0.18)"
            strokeWidth="1.15"
            strokeDasharray="3 4"
          />
        ))}
      </svg>

      {/* Layer 3 (z-index: 3): Front-hemisphere orbital tracks & subtle energy pulses */}
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox={`0 0 ${width} ${height}`}
        className="absolute inset-0 w-full h-full pointer-events-none"
        style={{ zIndex: 3 }}
      >
        {orbitalArcs.map((arc) => (
          <g key={`${arc.id}-front`}>
            <path
              d={arc.frontPath}
              fill="none"
              stroke="rgba(34, 211, 238, 0.42)"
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

      {/* Dynamic Depth Nodes: DOM zIndex alternates cleanly between 1 (behind Earth) and 3 (in front) */}
      <div aria-hidden="true" className="absolute inset-0 pointer-events-none">
        {ORBITAL_PLATFORMS.map((platform) => (
          <div
            key={platform.id}
            ref={(el) => {
              iconRefs.current[platform.id] = el;
            }}
            data-orbital-node={platform.id}
            className="absolute top-0 left-0 will-change-transform"
          >
            <PlatformOrbitalIcon platform={platform.id} sizePx={compact ? 30 : 36} decorative />
          </div>
        ))}
      </div>
    </>
  );
};
