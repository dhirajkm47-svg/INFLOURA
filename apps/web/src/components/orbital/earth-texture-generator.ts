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
  oceanTop: '#020816',
  oceanEquator: '#0b386c',
  oceanBottom: '#020816',
  graticuleStroke: 'rgba(56, 189, 248, 0.16)',
  landFill: '#124660',
  coastlineStroke: 'rgba(125, 211, 252, 0.96)',
};

const CITY_LIGHT_HUBS: readonly (readonly [lon: number, lat: number, strength: number])[] = [
  [-74.0, 40.7, 1.0],   // New York
  [-87.6, 41.8, 0.85],  // Chicago
  [-118.2, 34.0, 0.9],  // Los Angeles
  [-122.4, 37.7, 0.8],  // San Francisco
  [-99.1, 19.4, 0.85],  // Mexico City
  [-46.6, -23.5, 0.9],  // Sao Paulo
  [-58.4, -34.6, 0.75], // Buenos Aires
  [-0.1, 51.5, 1.0],    // London
  [2.3, 48.8, 0.95],    // Paris
  [13.4, 52.5, 0.85],   // Berlin
  [12.5, 41.9, 0.8],    // Rome
  [37.6, 55.7, 0.85],   // Moscow
  [31.2, 30.0, 0.9],    // Cairo
  [55.3, 25.2, 0.95],   // Dubai
  [72.8, 19.0, 1.0],    // Mumbai
  [77.2, 28.6, 1.0],    // Delhi
  [77.6, 12.9, 0.9],    // Bengaluru
  [103.8, 1.3, 0.95],   // Singapore
  [114.1, 22.3, 0.95],  // Hong Kong
  [121.4, 31.2, 1.0],   // Shanghai
  [116.4, 39.9, 0.95],  // Beijing
  [139.7, 35.6, 1.0],   // Tokyo
  [126.9, 37.5, 0.9],   // Seoul
  [151.2, -33.8, 0.85], // Sydney
  [28.0, -26.2, 0.8],   // Johannesburg
];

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
  ctx.lineWidth = Math.max(1.15, safeW / 800);
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Warm gold & orange illuminated metropolitan hubs across major continents (pure Canvas2D)
  for (const [lon, lat, strength] of CITY_LIGHT_HUBS) {
    const [cx, cy] = mapGeoPointToCanvasPixel([lon, lat], safeW, safeH, true);
    const radius = Math.max(2.6, (safeW / 270) * strength);
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 2.8);
    glow.addColorStop(0, 'rgba(255, 251, 235, 1)');
    glow.addColorStop(0.28, 'rgba(253, 224, 71, 0.85)');
    glow.addColorStop(0.58, 'rgba(249, 115, 22, 0.45)');
    glow.addColorStop(1, 'rgba(34, 211, 238, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 2.8, 0, Math.PI * 2);
    ctx.fill();
  }

  return canvas;
}
