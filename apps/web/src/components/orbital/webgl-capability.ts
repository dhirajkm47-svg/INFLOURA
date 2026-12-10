import {
  DEFAULT_ORBITAL_CAMERA,
  EARTH_UNIT_RADIUS,
  clampNumber,
  sanitizeFinite,
  validateViewportBounds,
  type OrbitalCameraConfig,
  type ViewportSize,
} from './orbital-math.js';

export interface WebGLCapabilityResult {
  readonly supported: boolean;
  readonly contextType: 'webgl2' | 'webgl' | null;
  readonly maxTextureSize: number;
  readonly reason: string;
}

export interface EarthTextureTier {
  readonly width: 1024 | 2048;
  readonly height: 512 | 1024;
  readonly tier: 'mobile' | 'desktop';
}

export interface EarthSphereSegments {
  readonly widthSegments: number;
  readonly heightSegments: number;
  readonly atmosphereWidthSegments: number;
  readonly atmosphereHeightSegments: number;
  readonly earthTriangleCount: number;
  readonly atmosphereTriangleCount: number;
  readonly totalTriangleCount: number;
}

export interface PerspectiveCameraPlacement {
  readonly isValid: boolean;
  readonly distance: number;
  readonly fovDeg: number;
  readonly aspect: number;
  readonly earthRadiusPx: number;
  readonly positionX: number;
  readonly positionY: number;
  readonly positionZ: number;
}

export interface WebGLLifecycleInputs {
  readonly isWebGLAvailable: boolean;
  readonly initFailed: boolean;
  readonly chunkFailed: boolean;
  readonly isContextLost: boolean;
  readonly isDisposed: boolean;
  readonly prefersReducedMotion: boolean;
  readonly isVisible: boolean;
  readonly isPageVisible: boolean;
}

export interface WebGLEngineRunState {
  readonly shouldShowFallback: boolean;
  readonly shouldAnimate: boolean;
  readonly shouldRenderStaticPose: boolean;
}

export const MAX_EARTH_TRIANGLES = 3200;
export const MAX_SCENE_DRAW_CALLS = 3;
export const MOBILE_DPR_BREAKPOINT_PX = 480;
export const DESKTOP_TEXTURE_BREAKPOINT_PX = 768;

/**
 * Exact triangle count for Three.js SphereGeometry(r, widthSegments, heightSegments):
 * Top + bottom triangle-fan caps contribute 2 * widthSegments triangles;
 * (heightSegments - 2) middle quad bands contribute 2 * widthSegments * (heightSegments - 2).
 */
export function computeSphereTriangleCount(widthSegments: number, heightSegments: number): number {
  const w = Math.max(3, Math.floor(sanitizeFinite(widthSegments, 3)));
  const h = Math.max(2, Math.floor(sanitizeFinite(heightSegments, 2)));
  return 2 * w * (h - 1);
}

/**
 * Resolves bounded device pixel ratio: <= 1.5 below 480px viewport width, <= 2 on desktop.
 */
export function resolveClampedDpr(devicePixelRatio: number, viewportWidth: number): number {
  const safeDpr = Math.max(1, sanitizeFinite(devicePixelRatio, 1));
  const safeWidth = sanitizeFinite(viewportWidth, 0);
  const maxDpr = safeWidth > 0 && safeWidth < MOBILE_DPR_BREAKPOINT_PX ? 1.5 : 2;
  return clampNumber(safeDpr, 1, maxDpr);
}

/**
 * Selects equirectangular texture resolution: 1024x512 on mobile or constrained GPUs, 2048x1024 on desktop.
 */
export function resolveEarthTextureDimensions(
  viewportWidth: number,
  maxGpuTextureSize = 2048
): EarthTextureTier {
  const safeWidth = sanitizeFinite(viewportWidth, 0);
  const safeMaxTex = sanitizeFinite(maxGpuTextureSize, 2048);

  if (safeWidth > 0 && safeWidth >= DESKTOP_TEXTURE_BREAKPOINT_PX && safeMaxTex >= 2048) {
    return { width: 2048, height: 1024, tier: 'desktop' };
  }
  return { width: 1024, height: 512, tier: 'mobile' };
}

/**
 * Selects SphereGeometry segment counts that guarantee BOTH the Earth mesh
 * and combined Earth + atmosphere scene remain strictly <= 3,200 triangles.
 */
export function resolveEarthSphereSegments(viewportWidth: number): EarthSphereSegments {
  const safeWidth = sanitizeFinite(viewportWidth, 0);
  const isMobile = safeWidth > 0 && safeWidth < MOBILE_DPR_BREAKPOINT_PX;

  const widthSegments = isMobile ? 36 : 40;
  const heightSegments = isMobile ? 24 : 28;
  const atmosphereWidthSegments = 24;
  const atmosphereHeightSegments = 16;

  const earthTriangleCount = computeSphereTriangleCount(widthSegments, heightSegments);
  const atmosphereTriangleCount = computeSphereTriangleCount(
    atmosphereWidthSegments,
    atmosphereHeightSegments
  );

  return {
    widthSegments,
    heightSegments,
    atmosphereWidthSegments,
    atmosphereHeightSegments,
    earthTriangleCount,
    atmosphereTriangleCount,
    totalTriangleCount: earthTriangleCount + atmosphereTriangleCount,
  };
}

/**
 * Computes Three.js PerspectiveCamera position along Phase 2A's camera pitch/yaw axes
 * at the exact distance required so the unit Earth sphere projects to Phase 2A earthRadiusPx.
 */
export function computePerspectiveCameraPlacement(
  viewport: ViewportSize,
  camera: OrbitalCameraConfig = DEFAULT_ORBITAL_CAMERA
): PerspectiveCameraPlacement {
  const checked = validateViewportBounds(viewport);
  const fovDeg = clampNumber(camera.fovDeg, 15, 90);
  const pitchRad = sanitizeFinite(camera.pitchRad, DEFAULT_ORBITAL_CAMERA.pitchRad);
  const yawRad = sanitizeFinite(camera.yawRad, DEFAULT_ORBITAL_CAMERA.yawRad);

  if (!checked.isValid || checked.earthRadiusPx <= 0) {
    const fallbackDist = Math.max(1.25, sanitizeFinite(camera.distance, DEFAULT_ORBITAL_CAMERA.distance));
    return {
      isValid: false,
      distance: fallbackDist,
      fovDeg,
      aspect: 1,
      earthRadiusPx: 0,
      positionX: 0,
      positionY: 0,
      positionZ: fallbackDist,
    };
  }

  const fovRad = (fovDeg * Math.PI) / 180;
  const tanHalfFov = Math.tan(fovRad * 0.5);
  const distance = (EARTH_UNIT_RADIUS * checked.height) / (2 * checked.earthRadiusPx * tanHalfFov);
  const aspect = checked.width / checked.height;

  // Inverse of Phase 2A transformWorldToCamera: c_world = R_y(yaw) * R_x(pitch) * (0, 0, +distance)
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);

  const px0 = 0;
  const py0 = -distance * sinP;
  const pz0 = distance * cosP;

  const positionX = px0 * cosY + pz0 * sinY;
  const positionY = py0;
  const positionZ = -px0 * sinY + pz0 * cosY;

  return {
    isValid: true,
    distance,
    fovDeg,
    aspect,
    earthRadiusPx: checked.earthRadiusPx,
    positionX,
    positionY,
    positionZ,
  };
}

/**
 * Pure lifecycle decision helper controlling fallback display, continuous rAF spin, and static render.
 */
export function resolveWebGLEngineRunState(input: WebGLLifecycleInputs): WebGLEngineRunState {
  const shouldShowFallback =
    !input.isWebGLAvailable || input.initFailed || input.chunkFailed || input.isContextLost;

  if (input.isDisposed || shouldShowFallback) {
    return {
      shouldShowFallback,
      shouldAnimate: false,
      shouldRenderStaticPose: false,
    };
  }

  const canRenderLive = input.isVisible && input.isPageVisible;

  return {
    shouldShowFallback: false,
    shouldAnimate: canRenderLive && !input.prefersReducedMotion,
    shouldRenderStaticPose: input.prefersReducedMotion,
  };
}

export interface WebGLProbeContext {
  getParameter?: ((pname: number) => unknown) | undefined;
  getExtension?: ((name: string) => { loseContext?: () => void } | null) | undefined;
  MAX_TEXTURE_SIZE?: number | undefined;
}

export interface WebGLProbeCanvas {
  getContext: (id: string, attrs?: Record<string, unknown>) => unknown;
}

/**
 * Safely probes browser WebGL availability on demand (zero globals read at module import time)
 * and immediately releases the probe context so hardware GL slots are not leaked.
 */
export function detectWebGLSupport(
  canvasFactory?: () => WebGLProbeCanvas | null
): WebGLCapabilityResult {
  try {
    const canvas: WebGLProbeCanvas | null =
      canvasFactory !== undefined
        ? canvasFactory()
        : typeof document !== 'undefined' && typeof document.createElement === 'function'
          ? (document.createElement('canvas') as unknown as WebGLProbeCanvas)
          : null;

    if (!canvas || typeof canvas.getContext !== 'function') {
      return {
        supported: false,
        contextType: null,
        maxTextureSize: 0,
        reason: 'Canvas WebGL probe unavailable in current environment.',
      };
    }

    const attrs = { alpha: true, antialias: true, powerPreference: 'high-performance' };
    const gl = canvas.getContext('webgl2', attrs) as WebGLProbeContext | null;

    if (!gl || typeof gl !== 'object') {
      return {
        supported: false,
        contextType: null,
        maxTextureSize: 0,
        reason: 'WebGL2 context unavailable (required by Three.js 0.187.0).',
      };
    }

    let maxTextureSize = 2048;
    if (typeof gl.getParameter === 'function') {
      const paramKey = typeof gl.MAX_TEXTURE_SIZE === 'number' ? gl.MAX_TEXTURE_SIZE : 0x0d33;
      const measured = Number(gl.getParameter(paramKey));
      if (Number.isFinite(measured) && measured > 0) {
        maxTextureSize = measured;
      }
    }

    if (typeof gl.getExtension === 'function') {
      const loseExt = gl.getExtension('WEBGL_lose_context');
      if (loseExt && typeof loseExt.loseContext === 'function') {
        loseExt.loseContext();
      }
    }

    return {
      supported: true,
      contextType: 'webgl2',
      maxTextureSize,
      reason: 'WebGL2 supported.',
    };
  } catch (err) {
    return {
      supported: false,
      contextType: null,
      maxTextureSize: 0,
      reason: err instanceof Error ? err.message : 'WebGL detection failed.',
    };
  }
}
