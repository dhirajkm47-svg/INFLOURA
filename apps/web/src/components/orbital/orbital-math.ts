/**
 * INFLOURA — Pure 3D Orbital Mathematics & Camera-Space Projection (Phase 2A)
 *
 * COORDINATE SYSTEM & CONVENTIONS:
 * - Right-handed 3D world space centered at Earth's origin (0, 0, 0).
 * - Earth unit radius: R_earth = 1.0.
 * - +X axis: East / screen-right in unrotated camera pose.
 * - +Y axis: North / screen-up in unrotated camera pose.
 * - +Z axis: Toward the default viewer along the camera look axis.
 *
 * ORBIT ROTATION ORDER (world space):
 *   1. Point on local XZ circle at radius r and angle theta:
 *      p_local = (r * cos(theta), 0, r * sin(theta))
 *   2. Tilt orbital plane by inclinationRad around +X: R_x(inclinationRad)
 *   3. Rotate ascending node by ascendingNodeRad around +Y: R_y(ascendingNodeRad)
 *      p_world = R_y(ascendingNodeRad) * R_x(inclinationRad) * p_local
 *
 * CAMERA-SPACE TRANSFORMATION & DEPTH CLASSIFICATION:
 *   1. Camera looks from (0, 0, +distance) toward Earth center (0, 0, 0) along -Z_cam
 *      after applying inverse camera yaw R_y(-yawRad) and inverse camera pitch R_x(-pitchRad).
 *   2. In camera space, Earth's center sits at z_earth_cam = -distance.
 *   3. Camera-space relative depth is:
 *      relativeDepthCam = p_cam.z - earthCenterZCam
 *      - relativeDepthCam >= 0 => 'front' (closer to camera than Earth center plane)
 *      - relativeDepthCam <  0 => 'back'  (farther from camera than Earth center plane)
 *   4. Background silhouette occlusion occurs when depthLayer === 'back' AND the projected
 *      radial distance from Earth center in camera space falls inside Earth's apparent limb.
 */

export type OrbitalPlatformId = 'youtube' | 'instagram' | 'linkedin' | 'x';
export type OrbitalDepthLayer = 'front' | 'back';

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface ValidatedViewport {
  readonly isValid: boolean;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly earthRadiusPx: number;
}

export interface OrbitalCameraConfig {
  readonly distance: number;
  readonly fovDeg: number;
  readonly pitchRad: number;
  readonly yawRad: number;
}

export interface OrbitalPlatformConfig {
  readonly id: OrbitalPlatformId;
  readonly label: string;
  readonly radius: number;
  readonly inclinationRad: number;
  readonly ascendingNodeRad: number;
  readonly initialPhaseRad: number;
  readonly angularVelocityRadPerSec: number;
  readonly accentColor: string;
}

export interface ProjectedOrbitSample {
  readonly id: OrbitalPlatformId;
  readonly label: string;
  readonly worldPosition: Vec3;
  readonly cameraPosition: Vec3;
  readonly screenX: number;
  readonly screenY: number;
  readonly relativeDepthCam: number;
  readonly depthNormalized: number;
  readonly depthLayer: OrbitalDepthLayer;
  readonly isBehindEarthSilhouette: boolean;
  readonly scale: number;
  readonly opacity: number;
  readonly zIndex: 1 | 3;
}

export interface OrbitPathSegmentPoint {
  readonly screenX: number;
  readonly screenY: number;
  readonly depthLayer: OrbitalDepthLayer;
}

export const EARTH_UNIT_RADIUS = 1.0;

export const DEFAULT_ORBITAL_CAMERA: OrbitalCameraConfig = {
  distance: 4.6,
  fovDeg: 38,
  pitchRad: 0.22,
  yawRad: 0.0,
};

/**
 * Four synchronized orbital configurations with well-separated initial phases (90 deg apart)
 * and distinct orbital radii/inclinations. Purely illustrative topology.
 */
export const ORBITAL_PLATFORMS: readonly OrbitalPlatformConfig[] = [
  {
    id: 'youtube',
    label: 'YouTube',
    radius: 1.54,
    inclinationRad: 0.34,
    ascendingNodeRad: -0.25,
    initialPhaseRad: 0.35,
    angularVelocityRadPerSec: 0.28,
    accentColor: '#f43f5e',
  },
  {
    id: 'instagram',
    label: 'Instagram',
    radius: 1.72,
    inclinationRad: -0.38,
    ascendingNodeRad: 0.55,
    initialPhaseRad: 0.35 + Math.PI * 0.5,
    angularVelocityRadPerSec: 0.24,
    accentColor: '#ec4899',
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    radius: 1.62,
    inclinationRad: 0.46,
    ascendingNodeRad: 1.15,
    initialPhaseRad: 0.35 + Math.PI,
    angularVelocityRadPerSec: 0.21,
    accentColor: '#38bdf8',
  },
  {
    id: 'x',
    label: 'X',
    radius: 1.84,
    inclinationRad: -0.26,
    ascendingNodeRad: -0.95,
    initialPhaseRad: 0.35 + Math.PI * 1.5,
    angularVelocityRadPerSec: 0.31,
    accentColor: '#e2e8f0',
  },
] as const;

export function sanitizeFinite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function clampNumber(value: number, min: number, max: number): number {
  const safe = sanitizeFinite(value, min);
  if (safe < min) return min;
  if (safe > max) return max;
  return safe;
}

export function normalizeAngleRad(angleRad: number): number {
  const safe = sanitizeFinite(angleRad, 0);
  const twoPi = Math.PI * 2;
  const wrapped = safe % twoPi;
  return wrapped < 0 ? wrapped + twoPi : wrapped;
}

/**
 * Computes angular separation [0, PI] between two orbital phases.
 */
export function angularSeparationRad(phaseARad: number, phaseBRad: number): number {
  const diff = Math.abs(normalizeAngleRad(phaseARad) - normalizeAngleRad(phaseBRad));
  return diff > Math.PI ? Math.PI * 2 - diff : diff;
}

/**
 * Validates viewport dimensions and derives a bounded Earth pixel radius
 * that guarantees orbital tracks fit comfortably without horizontal clipping.
 */
export function validateViewportBounds(viewport: ViewportSize): ValidatedViewport {
  const rawW = sanitizeFinite(viewport.width, 0);
  const rawH = sanitizeFinite(viewport.height, 0);

  if (rawW <= 0 || rawH <= 0) {
    return {
      isValid: false,
      width: 0,
      height: 0,
      centerX: 0,
      centerY: 0,
      earthRadiusPx: 0,
    };
  }

  // Apparent screen-height fraction keeping all orbits inside viewport bounds
  const minDim = Math.min(rawW, rawH);
  const earthRadiusPx = clampNumber(minDim * 0.22, 24, 96);

  return {
    isValid: true,
    width: rawW,
    height: rawH,
    centerX: rawW * 0.5,
    centerY: rawH * 0.5,
    earthRadiusPx,
  };
}

/**
 * Computes the 3D world-space position of an orbiting node at elapsed time t (seconds).
 * Order: local circle (XZ) -> X inclination -> Y ascending-node yaw.
 */
export function computeOrbitWorldPosition(
  config: Pick<
    OrbitalPlatformConfig,
    'radius' | 'inclinationRad' | 'ascendingNodeRad' | 'initialPhaseRad' | 'angularVelocityRadPerSec'
  >,
  elapsedSeconds: number
): Vec3 {
  const r = Math.max(EARTH_UNIT_RADIUS + 0.1, sanitizeFinite(config.radius, 1.6));
  const inc = sanitizeFinite(config.inclinationRad, 0);
  const node = sanitizeFinite(config.ascendingNodeRad, 0);
  const phase0 = sanitizeFinite(config.initialPhaseRad, 0);
  const omega = sanitizeFinite(config.angularVelocityRadPerSec, 0);
  const t = sanitizeFinite(elapsedSeconds, 0);

  const theta = phase0 + omega * t;
  const lx = r * Math.cos(theta);
  const lz = r * Math.sin(theta);

  // Rotate around X by inclinationRad
  const cosInc = Math.cos(inc);
  const sinInc = Math.sin(inc);
  const ix = lx;
  const iy = -lz * sinInc;
  const iz = lz * cosInc;

  // Rotate around Y by ascendingNodeRad
  const cosNode = Math.cos(node);
  const sinNode = Math.sin(node);
  const wx = ix * cosNode + iz * sinNode;
  const wy = iy;
  const wz = -ix * sinNode + iz * cosNode;

  return { x: wx, y: wy, z: wz };
}

/**
 * Transforms a 3D world-space point into right-handed camera space.
 * Camera is located at +distance along rotated Z looking toward origin (-Z_cam).
 */
export function transformWorldToCamera(
  worldPos: Vec3,
  camera: OrbitalCameraConfig = DEFAULT_ORBITAL_CAMERA
): Vec3 {
  const x = sanitizeFinite(worldPos.x, 0);
  const y = sanitizeFinite(worldPos.y, 0);
  const z = sanitizeFinite(worldPos.z, 0);

  const yaw = sanitizeFinite(camera.yawRad, 0);
  const pitch = sanitizeFinite(camera.pitchRad, DEFAULT_ORBITAL_CAMERA.pitchRad);
  const distance = Math.max(1.25, sanitizeFinite(camera.distance, DEFAULT_ORBITAL_CAMERA.distance));

  // Inverse yaw (-yaw around Y)
  const cosY = Math.cos(-yaw);
  const sinY = Math.sin(-yaw);
  const x1 = x * cosY + z * sinY;
  const y1 = y;
  const z1 = -x * sinY + z * cosY;

  // Inverse pitch (-pitch around X)
  const cosP = Math.cos(-pitch);
  const sinP = Math.sin(-pitch);
  const x2 = x1;
  const y2 = y1 * cosP - z1 * sinP;
  const z2 = y1 * sinP + z1 * cosP;

  return {
    x: x2,
    y: y2,
    z: z2 - distance,
  };
}

/**
 * Classifies depth strictly in camera space relative to Earth center plane (z = -distance).
 */
export function classifyCameraDepth(
  cameraPos: Vec3,
  camera: OrbitalCameraConfig = DEFAULT_ORBITAL_CAMERA
): {
  readonly relativeDepthCam: number;
  readonly depthLayer: OrbitalDepthLayer;
  readonly isBehindEarthSilhouette: boolean;
} {
  const distance = Math.max(1.25, sanitizeFinite(camera.distance, DEFAULT_ORBITAL_CAMERA.distance));
  const earthCenterZCam = -distance;
  const relativeDepthCam = sanitizeFinite(cameraPos.z, earthCenterZCam) - earthCenterZCam;
  const depthLayer: OrbitalDepthLayer = relativeDepthCam >= 0 ? 'front' : 'back';

  // Exact apparent limb cone radius check in camera space
  const zCamAbs = Math.max(0.1, -sanitizeFinite(cameraPos.z, earthCenterZCam));
  const sinAlpha = EARTH_UNIT_RADIUS / distance;
  const limbRadiusAtZ = zCamAbs * Math.tan(Math.asin(Math.min(0.999, sinAlpha)));
  const radialFromLookAxis = Math.hypot(
    sanitizeFinite(cameraPos.x, 0),
    sanitizeFinite(cameraPos.y, 0)
  );

  const isBehindEarthSilhouette =
    depthLayer === 'back' && radialFromLookAxis <= limbRadiusAtZ;

  return {
    relativeDepthCam,
    depthLayer,
    isBehindEarthSilhouette,
  };
}

export function computeDepthVisualMetrics(
  relativeDepthCam: number,
  orbitRadius: number
): {
  readonly depthNormalized: number;
  readonly scale: number;
  readonly opacity: number;
} {
  const r = Math.max(EARTH_UNIT_RADIUS + 0.1, sanitizeFinite(orbitRadius, 1.6));
  const depthNormalized = clampNumber(sanitizeFinite(relativeDepthCam, 0) / r, -1, 1);
  const t = (depthNormalized + 1) * 0.5; // [0..1] where 1 = nearest foreground

  return {
    depthNormalized,
    scale: clampNumber(0.72 + t * 0.4, 0.72, 1.12),
    opacity: clampNumber(0.42 + t * 0.58, 0.42, 1.0),
  };
}

/**
 * Projects a platform orbit position at elapsedSeconds into bounded viewport coordinates.
 */
export function projectOrbitPosition(
  platform: OrbitalPlatformConfig,
  elapsedSeconds: number,
  viewport: ViewportSize,
  camera: OrbitalCameraConfig = DEFAULT_ORBITAL_CAMERA
): ProjectedOrbitSample {
  const safeViewport = validateViewportBounds(viewport);
  const worldPosition = computeOrbitWorldPosition(platform, elapsedSeconds);
  const cameraPosition = transformWorldToCamera(worldPosition, camera);
  const depthInfo = classifyCameraDepth(cameraPosition, camera);
  const metrics = computeDepthVisualMetrics(depthInfo.relativeDepthCam, platform.radius);

  if (!safeViewport.isValid) {
    return {
      id: platform.id,
      label: platform.label,
      worldPosition,
      cameraPosition,
      screenX: 0,
      screenY: 0,
      relativeDepthCam: depthInfo.relativeDepthCam,
      depthNormalized: metrics.depthNormalized,
      depthLayer: depthInfo.depthLayer,
      isBehindEarthSilhouette: depthInfo.isBehindEarthSilhouette,
      scale: metrics.scale,
      opacity: metrics.opacity,
      zIndex: depthInfo.depthLayer === 'front' ? 3 : 1,
    };
  }

  const distance = Math.max(1.25, sanitizeFinite(camera.distance, DEFAULT_ORBITAL_CAMERA.distance));
  const fovRad = (clampNumber(camera.fovDeg, 15, 90) * Math.PI) / 180;
  const tanHalfFov = Math.tan(fovRad * 0.5);
  const zPerspective = Math.max(0.25, -cameraPosition.z);

  // Match Earth pixel scale consistently so orbit radius scales cleanly with Earth radius
  const worldToScreenScale =
    safeViewport.earthRadiusPx / (EARTH_UNIT_RADIUS / (distance * tanHalfFov));

  const ndcX = cameraPosition.x / (zPerspective * tanHalfFov);
  const ndcY = cameraPosition.y / (zPerspective * tanHalfFov);

  const margin = 24;
  const rawX = safeViewport.centerX + ndcX * worldToScreenScale;
  const rawY = safeViewport.centerY - ndcY * worldToScreenScale;

  const minX = Math.min(safeViewport.centerX, margin);
  const maxX = Math.max(safeViewport.centerX, safeViewport.width - margin);
  const minY = Math.min(safeViewport.centerY, margin);
  const maxY = Math.max(safeViewport.centerY, safeViewport.height - margin);

  return {
    id: platform.id,
    label: platform.label,
    worldPosition,
    cameraPosition,
    screenX: clampNumber(rawX, minX, maxX),
    screenY: clampNumber(rawY, minY, maxY),
    relativeDepthCam: depthInfo.relativeDepthCam,
    depthNormalized: metrics.depthNormalized,
    depthLayer: depthInfo.depthLayer,
    isBehindEarthSilhouette: depthInfo.isBehindEarthSilhouette,
    scale: metrics.scale,
    opacity: metrics.opacity,
    zIndex: depthInfo.depthLayer === 'front' ? 3 : 1,
  };
}

/**
 * Samples an inclined orbital path into viewport coordinates tagged by camera-space depth.
 */
export function sampleOrbitPathPoints(
  platform: OrbitalPlatformConfig,
  viewport: ViewportSize,
  camera: OrbitalCameraConfig = DEFAULT_ORBITAL_CAMERA,
  segments = 64
): readonly OrbitPathSegmentPoint[] {
  const safeViewport = validateViewportBounds(viewport);
  if (!safeViewport.isValid) return [];

  const count = Math.max(12, Math.min(180, Math.floor(sanitizeFinite(segments, 64))));
  const distance = Math.max(1.25, sanitizeFinite(camera.distance, DEFAULT_ORBITAL_CAMERA.distance));
  const fovRad = (clampNumber(camera.fovDeg, 15, 90) * Math.PI) / 180;
  const tanHalfFov = Math.tan(fovRad * 0.5);
  const worldToScreenScale =
    safeViewport.earthRadiusPx / (EARTH_UNIT_RADIUS / (distance * tanHalfFov));

  const points: OrbitPathSegmentPoint[] = [];

  for (let i = 0; i <= count; i++) {
    const theta = (i / count) * Math.PI * 2;
    const worldPos = computeOrbitWorldPosition(
      {
        radius: platform.radius,
        inclinationRad: platform.inclinationRad,
        ascendingNodeRad: platform.ascendingNodeRad,
        initialPhaseRad: theta,
        angularVelocityRadPerSec: 0,
      },
      0
    );
    const camPos = transformWorldToCamera(worldPos, camera);
    const depth = classifyCameraDepth(camPos, camera);
    const zPersp = Math.max(0.25, -camPos.z);

    const screenX = safeViewport.centerX + (camPos.x / (zPersp * tanHalfFov)) * worldToScreenScale;
    const screenY = safeViewport.centerY - (camPos.y / (zPersp * tanHalfFov)) * worldToScreenScale;

    points.push({
      screenX: sanitizeFinite(screenX, safeViewport.centerX),
      screenY: sanitizeFinite(screenY, safeViewport.centerY),
      depthLayer: depth.depthLayer,
    });
  }

  return points;
}

/**
 * Deterministic static layout for prefers-reduced-motion.
 * Places all 4 platforms symmetrically on clear front-facing / lateral positions
 * without overlapping icons or Earth center occlusion.
 */
export function computeReducedMotionLayout(
  viewport: ViewportSize,
  camera: OrbitalCameraConfig = DEFAULT_ORBITAL_CAMERA
): readonly ProjectedOrbitSample[] {
  const safeViewport = validateViewportBounds(viewport);
  if (!safeViewport.isValid) return [];

  // Front-hemisphere phases placing the 4 platforms in distinct visual quadrants:
  // youtube (lower-right), instagram (lower-left), linkedin (upper-left), x (upper-right)
  const staticPhases: Record<OrbitalPlatformId, number> = {
    youtube: 0.35,
    instagram: 3.45,
    linkedin: 4.05,
    x: 0.45,
  };

  return ORBITAL_PLATFORMS.map((platform) => {
    const staticConfig: OrbitalPlatformConfig = {
      ...platform,
      initialPhaseRad: staticPhases[platform.id],
      angularVelocityRadPerSec: 0,
    };
    return projectOrbitPosition(staticConfig, 0, safeViewport, camera);
  });
}
