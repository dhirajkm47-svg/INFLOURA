import {
  EARTH_LANDMASS_POLYGONS,
  wrapLongitudeDeg,
  type EarthLandmassPolygon,
  type GeoPoint,
} from './earth-landmass-data.js';
import { clampNumber, sanitizeFinite } from './orbital-math.js';

export interface CanvasPathCommand {
  readonly op: 'M' | 'L' | 'Z';
  readonly x: number;
  readonly y: number;
}

export interface EarthTexturePalette {
  readonly oceanTop: string;
  readonly oceanEquator: string;
  readonly oceanBottom: string;
  readonly graticuleStroke: string;
  readonly landFill: string;
  readonly coastlineStroke: string;
}

export const DEFAULT_EARTH_TEXTURE_PALETTE: EarthTexturePalette = {
  oceanTop: '#030914',
  oceanEquator: '#0c2d52',
  oceanBottom: '#030914',
  graticuleStroke: 'rgba(34, 211, 238, 0.09)',
  landFill: '#114252',
  coastlineStroke: 'rgba(34, 211, 238, 0.78)',
};

/**
 * Initial SphereGeometry Y rotation (radians) so u = 0.5 (Prime Meridian, lon = 0 deg)
 * faces the +Z viewer with East (+lon) on screen-right (+X) and West (-lon) on screen-left (-X),
 * aligning with Phase 2A EarthOrbitalFallback at elapsed = 0.
 */
export const EARTH_PRIME_MERIDIAN_YAW_RAD = -Math.PI * 0.5;

/**
 * Maps WGS84 [lonDeg, latDeg] onto equirectangular Canvas2D pixel coordinates.
 * Wraps arbitrary longitudes safely into [-180, 180] and clamps latitude into [-90, 90].
 */
export function mapGeoPointToCanvasPixel(
  point: GeoPoint,
  width: number,
  height: number,
  wrapLon = false
): readonly [x: number, y: number] {
  const safeW = Number.isFinite(width) && width > 0 ? width : 0;
  const safeH = Number.isFinite(height) && height > 0 ? height : 0;
  if (safeW === 0 || safeH === 0) return [0, 0];

  const rawLon = sanitizeFinite(point[0], 0);
  const rawLat = sanitizeFinite(point[1], 0);
  const clampedLon = wrapLon ? wrapLongitudeDeg(rawLon) : clampNumber(rawLon, -180, 180);
  const clampedLat = clampNumber(rawLat, -90, 90);

  const x = ((clampedLon + 180) / 360) * safeW;
  const y = ((90 - clampedLat) / 180) * safeH;
  return [x, y];
}

/**
 * Generates deterministic Canvas2D draw commands for an array of Earth landmass polygons + holes.
 * Preserves winding for evenodd fill, breaks non-polar antimeridian jumps, and keeps Antarctica's -90 polar edge.
 */
export function buildLandmassCanvasCommands(
  polygons: readonly EarthLandmassPolygon[],
  width: number,
  height: number
): readonly CanvasPathCommand[] {
  const safeW = Number.isFinite(width) && width > 0 ? width : 0;
  const safeH = Number.isFinite(height) && height > 0 ? height : 0;
  if (safeW === 0 || safeH === 0) return [];

  const commands: CanvasPathCommand[] = [];

  const pushRing = (ring: readonly GeoPoint[]) => {
    if (ring.length < 4) return;
    let firstX = 0;
    let firstY = 0;

    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      if (!pt) continue;
      const [x, y] = mapGeoPointToCanvasPixel(pt, safeW, safeH, false);

      if (i === 0) {
        firstX = x;
        firstY = y;
        commands.push({ op: 'M', x, y });
      } else {
        const prev = ring[i - 1];
        const dLon = prev ? Math.abs(pt[0] - prev[0]) : 0;
        if (dLon > 180 && Math.abs(pt[1]) < 89.9) {
          commands.push({ op: 'M', x, y });
        } else {
          commands.push({ op: 'L', x, y });
        }
      }
    }

    commands.push({ op: 'Z', x: firstX, y: firstY });
  };

  for (const poly of polygons) {
    pushRing(poly.outer);
    for (const hole of poly.holes) {
      pushRing(hole);
    }
  }

  return commands;
}

/**
 * Renders the Natural Earth 1:110m landmass + bathymetry canvas on demand in the browser.
 * Pure CSS/Canvas2D only: zero external images, zero network requests.
 */
export function renderEarthTextureCanvas(
  width: number,
  height: number,
  polygons: readonly EarthLandmassPolygon[] = EARTH_LANDMASS_POLYGONS,
  palette: EarthTexturePalette = DEFAULT_EARTH_TEXTURE_PALETTE
): HTMLCanvasElement {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new Error('Canvas 2D rendering requires a browser document.');
  }

  const safeW = Math.max(64, Math.round(sanitizeFinite(width, 1024)));
  const safeH = Math.max(32, Math.round(sanitizeFinite(height, 512)));
  const canvas = document.createElement('canvas');
  canvas.width = safeW;
  canvas.height = safeH;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context for Earth texture generation.');
  }

  // Deep ocean bathymetric latitude gradient
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, safeH);
  oceanGrad.addColorStop(0, palette.oceanTop);
  oceanGrad.addColorStop(0.5, palette.oceanEquator);
  oceanGrad.addColorStop(1, palette.oceanBottom);
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, safeW, safeH);

  // Subtle tactical coordinate graticule lines every 30 degrees
  ctx.strokeStyle = palette.graticuleStroke;
  ctx.lineWidth = Math.max(0.75, safeW / 1280);
  ctx.beginPath();
  for (let lon = -150; lon <= 150; lon += 30) {
    const x = ((lon + 180) / 360) * safeW;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, safeH);
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = ((90 - lat) / 180) * safeH;
    ctx.moveTo(0, y);
    ctx.lineTo(safeW, y);
  }
  ctx.stroke();

  // Continents & islands + Caspian Sea interior hole rendered via evenodd fill rule
  const commands = buildLandmassCanvasCommands(polygons, safeW, safeH);
  ctx.beginPath();
  for (const cmd of commands) {
    if (cmd.op === 'M') {
      ctx.moveTo(cmd.x, cmd.y);
    } else if (cmd.op === 'L') {
      ctx.lineTo(cmd.x, cmd.y);
    } else {
      ctx.closePath();
    }
  }

  ctx.fillStyle = palette.landFill;
  ctx.fill('evenodd');

  ctx.strokeStyle = palette.coastlineStroke;
  ctx.lineWidth = Math.max(1.0, safeW / 900);
  ctx.lineJoin = 'round';
  ctx.stroke();

  return canvas;
}
