import assert from 'node:assert/strict';
import {
  DEFAULT_ORBITAL_CAMERA,
  ORBITAL_PLATFORMS,
  angularSeparationRad,
  classifyCameraDepth,
  computeDepthVisualMetrics,
  computeOrbitWorldPosition,
  computeReducedMotionLayout,
  projectOrbitPosition,
  sampleOrbitPathPoints,
  transformWorldToCamera,
  validateViewportBounds,
  type OrbitalCameraConfig,
} from './components/orbital/orbital-math.js';
import {
  EARTH_LANDMASS_POLYGONS,
  EARTH_LANDMASS_PROVENANCE,
  buildEarthLandmassSvgPath,
  projectGeoPointEquirectangular,
  wrapLongitudeDeg,
} from './components/orbital/earth-landmass-data.js';
import { resolveOrbitalCssAnimationState } from './components/orbital/EarthOrbitalFallback.js';

export async function runWebOrbitalMathTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning INFLOURA Phase 2A Orbital Math & Natural Earth Dataset Suite...\n');

  const test = (name: string, fn: () => void) => {
    total++;
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  };

  // 1. Deterministic orbital calculations
  test('1. Orbital position & projection are strictly deterministic for identical inputs', () => {
    const vp = { width: 640, height: 360 };
    const youtube = ORBITAL_PLATFORMS[0]!;
    const a = projectOrbitPosition(youtube, 12.345, vp, DEFAULT_ORBITAL_CAMERA);
    const b = projectOrbitPosition(youtube, 12.345, vp, DEFAULT_ORBITAL_CAMERA);
    assert.deepStrictEqual(a, b);
  });

  // 2. Inclined orbit transformations produce non-planar Y motion and preserve exact orbital radius
  test('2. Inclined orbital plane yields accurate 3D coordinates preserving radius', () => {
    const cfg = {
      radius: 1.75,
      inclinationRad: 0.45,
      ascendingNodeRad: 0.72,
      initialPhaseRad: 0,
      angularVelocityRadPerSec: 1.0,
    };

    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < 16; i++) {
      const t = (i / 16) * Math.PI * 2;
      const pos = computeOrbitWorldPosition(cfg, t);
      const rActual = Math.hypot(pos.x, pos.y, pos.z);
      assert.ok(Math.abs(rActual - cfg.radius) < 1e-9, `Radius drift detected: ${rActual}`);
      minY = Math.min(minY, pos.y);
      maxY = Math.max(maxY, pos.y);
    }

    assert.ok(maxY > 0.5 && minY < -0.5, 'Inclined orbit must traverse positive and negative Y');
  });

  // 3. Camera-space front/back classification differs appropriately from world Z when camera rotates
  test('3. Camera-space classification uses transformed camera coordinates, not raw world Z', () => {
    const worldPoint = { x: 1.6, y: 0, z: 0 }; // World Z = 0
    const yawPlus90: OrbitalCameraConfig = { distance: 4.5, fovDeg: 38, pitchRad: 0, yawRad: Math.PI / 2 };
    const yawMinus90: OrbitalCameraConfig = { distance: 4.5, fovDeg: 38, pitchRad: 0, yawRad: -Math.PI / 2 };

    const camFront = transformWorldToCamera(worldPoint, yawPlus90);
    const depthFront = classifyCameraDepth(camFront, yawPlus90);
    assert.strictEqual(depthFront.depthLayer, 'front');
    assert.ok(depthFront.relativeDepthCam > 1.5);

    const camBack = transformWorldToCamera(worldPoint, yawMinus90);
    const depthBack = classifyCameraDepth(camBack, yawMinus90);
    assert.strictEqual(depthBack.depthLayer, 'back');
    assert.ok(depthBack.relativeDepthCam < -1.5);
  });

  // 4. Exact occlusion boundary and Earth silhouette limb behavior
  test('4. Occlusion boundary classifies z=earthCenter as front and checks Earth silhouette limb', () => {
    const cam = { distance: 4.0, fovDeg: 38, pitchRad: 0, yawRad: 0 };

    const onBoundary = classifyCameraDepth({ x: 0, y: 0, z: -4.0 }, cam);
    assert.strictEqual(onBoundary.depthLayer, 'front');
    assert.strictEqual(onBoundary.relativeDepthCam, 0);
    assert.strictEqual(onBoundary.isBehindEarthSilhouette, false);

    const directlyBehindEarth = classifyCameraDepth({ x: 0.2, y: 0.2, z: -5.4 }, cam);
    assert.strictEqual(directlyBehindEarth.depthLayer, 'back');
    assert.strictEqual(directlyBehindEarth.isBehindEarthSilhouette, true);

    const backButOutsideLimb = classifyCameraDepth({ x: 2.0, y: 0, z: -5.4 }, cam);
    assert.strictEqual(backButOutsideLimb.depthLayer, 'back');
    assert.strictEqual(backButOutsideLimb.isBehindEarthSilhouette, false);
  });

  // 5. Perspective projection validity: near point has larger radial screen offset than far point
  test('5. Perspective projection scales near-camera X offset larger than far-camera X offset', () => {
    const cam: OrbitalCameraConfig = { distance: 4.0, fovDeg: 38, pitchRad: 0, yawRad: 0 };
    const vp = { width: 800, height: 400 };

    // Choose radius 2.0 and compare near X displacement vs far X displacement via projectOrbitPosition
    const nearPlatform = {
      ...ORBITAL_PLATFORMS[0]!,
      radius: 1.6,
      inclinationRad: 0,
      ascendingNodeRad: 0,
      initialPhaseRad: Math.PI * 0.25, // z > 0 (front), x > 0
      angularVelocityRadPerSec: 0,
    };
    const farPlatform = {
      ...nearPlatform,
      initialPhaseRad: -Math.PI * 0.25, // z < 0 (back), identical world x!
    };

    const nearProj = projectOrbitPosition(nearPlatform, 0, vp, cam);
    const farProj = projectOrbitPosition(farPlatform, 0, vp, cam);

    assert.strictEqual(nearProj.zIndex, 3);
    assert.strictEqual(farProj.zIndex, 1);
    assert.ok(nearProj.screenX > farProj.screenX, 'Foreground point should project wider X than background');
  });

  // 6. Scale and opacity strictly bounded and monotonic
  test('6. Depth scale and opacity remain strictly bounded and monotonic across [-r, +r]', () => {
    const r = 1.6;
    const mBack = computeDepthVisualMetrics(-1.6, r);
    const mMid = computeDepthVisualMetrics(0, r);
    const mFront = computeDepthVisualMetrics(1.6, r);

    assert.ok(mBack.scale >= 0.72 && mBack.scale <= 1.12);
    assert.ok(mFront.scale >= 0.72 && mFront.scale <= 1.12);
    assert.ok(mBack.opacity >= 0.42 && mBack.opacity <= 1.0);
    assert.ok(mFront.opacity >= 0.42 && mFront.opacity <= 1.0);
    assert.ok(mBack.scale < mMid.scale && mMid.scale < mFront.scale);
    assert.ok(mBack.opacity < mMid.opacity && mMid.opacity < mFront.opacity);

    const clampedHigh = computeDepthVisualMetrics(99, r);
    const clampedLow = computeDepthVisualMetrics(-99, r);
    assert.strictEqual(clampedHigh.scale, 1.12);
    assert.strictEqual(clampedHigh.opacity, 1.0);
    assert.strictEqual(clampedLow.scale, 0.72);
    assert.strictEqual(clampedLow.opacity, 0.42);
  });

  // 7. Zero-sized and negative viewport safety
  test('7. Zero-sized and negative viewports return safe invalid bounds without NaN/Infinity', () => {
    for (const badVp of [
      { width: 0, height: 0 },
      { width: 640, height: 0 },
      { width: -300, height: 200 },
    ]) {
      const checked = validateViewportBounds(badVp);
      assert.strictEqual(checked.isValid, false);
      assert.strictEqual(checked.earthRadiusPx, 0);

      const sample = projectOrbitPosition(ORBITAL_PLATFORMS[0]!, 5, badVp);
      assert.ok(Number.isFinite(sample.screenX) && Number.isFinite(sample.screenY));
      assert.strictEqual(sample.screenX, 0);
      assert.strictEqual(sample.screenY, 0);

      assert.strictEqual(computeReducedMotionLayout(badVp).length, 0);
      assert.strictEqual(sampleOrbitPathPoints(ORBITAL_PLATFORMS[0]!, badVp).length, 0);
    }
  });

  // 8. Invalid numeric input handling (NaN / Infinity / -Infinity)
  test('8. Invalid numeric inputs (NaN, Infinity, -Infinity) sanitize safely to finite values', () => {
    const sample = projectOrbitPosition(
      ORBITAL_PLATFORMS[1]!,
      Number.NaN,
      { width: Number.POSITIVE_INFINITY, height: Number.NEGATIVE_INFINITY },
      { distance: Number.NaN, fovDeg: Infinity, pitchRad: -Infinity, yawRad: NaN }
    );
    assert.ok(Number.isFinite(sample.worldPosition.x));
    assert.ok(Number.isFinite(sample.worldPosition.y));
    assert.ok(Number.isFinite(sample.worldPosition.z));
    assert.ok(Number.isFinite(sample.screenX));
    assert.ok(Number.isFinite(sample.screenY));
    assert.ok(Number.isFinite(sample.scale));
    assert.ok(Number.isFinite(sample.opacity));

    assert.strictEqual(wrapLongitudeDeg(Number.NaN), 0);
    assert.strictEqual(wrapLongitudeDeg(Number.POSITIVE_INFINITY), 0);
    const pt = projectGeoPointEquirectangular([Number.NaN, Number.POSITIVE_INFINITY], 360, 180, Number.NaN);
    assert.ok(Number.isFinite(pt[0]) && Number.isFinite(pt[1]));
  });

  // 9. Four-platform phase separation
  test('9. Four platform configs preserve identities and >=90 deg initial phase separation', () => {
    const ids = ORBITAL_PLATFORMS.map((p) => p.id);
    assert.deepStrictEqual(ids, ['youtube', 'instagram', 'linkedin', 'x']);

    for (let i = 0; i < ORBITAL_PLATFORMS.length; i++) {
      for (let j = i + 1; j < ORBITAL_PLATFORMS.length; j++) {
        const sep = angularSeparationRad(
          ORBITAL_PLATFORMS[i]!.initialPhaseRad,
          ORBITAL_PLATFORMS[j]!.initialPhaseRad
        );
        assert.ok(sep >= Math.PI / 2 - 1e-6, `Insufficient phase separation: ${sep}`);
      }
    }
  });

  // 10. Reduced-motion static layout places 4 icons without overlap
  test('10. computeReducedMotionLayout positions 4 distinct nodes without icon collisions', () => {
    for (const vp of [
      { width: 320, height: 250 },
      { width: 640, height: 340 },
      { width: 1100, height: 360 },
    ]) {
      const nodes = computeReducedMotionLayout(vp, DEFAULT_ORBITAL_CAMERA);
      assert.strictEqual(nodes.length, 4);

      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const dist = Math.hypot(nodes[i]!.screenX - nodes[j]!.screenX, nodes[i]!.screenY - nodes[j]!.screenY);
          assert.ok(dist >= 40, `Icons too close on ${vp.width}x${vp.height}: ${dist}`);
        }
      }
    }
  });

  // 11. Responsive projection bounds across mobile, tablet, desktop
  test('11. Responsive projections and sampled orbit paths remain safely inside viewport bounds', () => {
    for (const vp of [
      { width: 320, height: 250 },
      { width: 768, height: 320 },
      { width: 1280, height: 360 },
    ]) {
      for (const platform of ORBITAL_PLATFORMS) {
        for (let t = 0; t < 20; t += 2.5) {
          const sample = projectOrbitPosition(platform, t, vp, DEFAULT_ORBITAL_CAMERA);
          assert.ok(sample.screenX >= 0 && sample.screenX <= vp.width);
          assert.ok(sample.screenY >= 0 && sample.screenY <= vp.height);
        }
        const arc = sampleOrbitPathPoints(platform, vp, DEFAULT_ORBITAL_CAMERA, 48);
        assert.strictEqual(arc.length, 49);
        assert.ok(arc.some((p) => p.depthLayer === 'front'));
        assert.ok(arc.some((p) => p.depthLayer === 'back'));
      }
    }
  });

  // 12. Natural Earth landmass provenance, ring closure, geographic bounds & hole integrity
  test('12. Natural Earth landmass dataset has verified provenance, closed polygons, and valid WGS84 bounds', () => {
    assert.strictEqual(EARTH_LANDMASS_PROVENANCE.crs, 'GCS_WGS_1984');
    assert.strictEqual(EARTH_LANDMASS_PROVENANCE.license, 'Public Domain');
    assert.strictEqual(
      EARTH_LANDMASS_PROVENANCE.locallyCalculatedSha256,
      '1926C621AFD6AC67C3F36639BB1236134A48D82226DC675D3E3DF53D02D2A3DE'
    );
    assert.strictEqual(EARTH_LANDMASS_POLYGONS.length, 127);

    let totalHoles = 0;
    for (const poly of EARTH_LANDMASS_POLYGONS) {
      assert.ok(poly.outer.length >= 4, 'Outer ring must have >= 4 vertices');
      const first = poly.outer[0]!;
      const last = poly.outer[poly.outer.length - 1]!;
      assert.strictEqual(first[0], last[0], 'Outer ring must close longitude');
      assert.strictEqual(first[1], last[1], 'Outer ring must close latitude');

      for (const [lon, lat] of poly.outer) {
        assert.ok(Number.isFinite(lon) && lon >= -180 && lon <= 180, `Invalid lon: ${lon}`);
        assert.ok(Number.isFinite(lat) && lat >= -90 && lat <= 90, `Invalid lat: ${lat}`);
      }

      for (const hole of poly.holes) {
        totalHoles++;
        assert.ok(hole.length >= 4, 'Hole ring must have >= 4 vertices');
        const hFirst = hole[0]!;
        const hLast = hole[hole.length - 1]!;
        assert.strictEqual(hFirst[0], hLast[0]);
        assert.strictEqual(hFirst[1], hLast[1]);
        for (const [lon, lat] of hole) {
          assert.ok(Number.isFinite(lon) && lon >= -180 && lon <= 180);
          assert.ok(Number.isFinite(lat) && lat >= -90 && lat <= 90);
        }
      }
    }
    assert.strictEqual(totalHoles, 1, 'Caspian Sea interior hole must be preserved');
  });

  // 13. Equirectangular projection, dateline wrapping, and SVG path builder
  test('13. Earth projection and SVG path generation wrap longitudes and guard invalid sizes', () => {
    assert.strictEqual(wrapLongitudeDeg(190), -170);
    assert.strictEqual(wrapLongitudeDeg(-190), 170);
    assert.strictEqual(wrapLongitudeDeg(0), 0);

    const [px, py] = projectGeoPointEquirectangular([0, 0], 360, 180, 0);
    assert.strictEqual(px, 180);
    assert.strictEqual(py, 90);

    const path = buildEarthLandmassSvgPath(EARTH_LANDMASS_POLYGONS, 360, 180);
    assert.ok(path.startsWith('M') && path.endsWith('Z'));
    assert.ok(path.length > 5000, 'Generated SVG path must include full simplified landmass geometry');

    assert.strictEqual(buildEarthLandmassSvgPath(EARTH_LANDMASS_POLYGONS, 0, 180), '');
    assert.strictEqual(buildEarthLandmassSvgPath(EARTH_LANDMASS_POLYGONS, 360, -10), '');
    assert.strictEqual(buildEarthLandmassSvgPath(EARTH_LANDMASS_POLYGONS, Number.NaN, 180), '');
  });

  // 14. CSS drift and orbit-pulse lifecycle synchronization with visibility and reduced-motion states
  test('14. CSS animation lifecycle pauses off-screen/hidden and disables under reduced motion', () => {
    assert.deepStrictEqual(resolveOrbitalCssAnimationState(false, true, true), {
      shouldEnableCssAnimations: true,
      animationPlayState: 'running',
    });

    assert.deepStrictEqual(resolveOrbitalCssAnimationState(false, false, true), {
      shouldEnableCssAnimations: true,
      animationPlayState: 'paused',
    });

    assert.deepStrictEqual(resolveOrbitalCssAnimationState(false, true, false), {
      shouldEnableCssAnimations: true,
      animationPlayState: 'paused',
    });

    assert.deepStrictEqual(resolveOrbitalCssAnimationState(false, false, false), {
      shouldEnableCssAnimations: true,
      animationPlayState: 'paused',
    });

    for (const isVisible of [true, false]) {
      for (const isPageVisible of [true, false]) {
        assert.deepStrictEqual(resolveOrbitalCssAnimationState(true, isVisible, isPageVisible), {
          shouldEnableCssAnimations: false,
          animationPlayState: 'paused',
        });
      }
    }

    // Returning to visible normal state resumes running state
    assert.deepStrictEqual(resolveOrbitalCssAnimationState(false, true, true), {
      shouldEnableCssAnimations: true,
      animationPlayState: 'running',
    });
  });

  console.log(`\nINFLOURA Orbital Math & Dataset Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-orbital-math.ts') ||
  process.argv[1]?.endsWith('test-web-orbital-math.js')
) {
  runWebOrbitalMathTests()
    .then((result) => {
      console.log('Web Orbital Math Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Web Orbital Math Tests FAILED:', err);
      process.exit(1);
    });
}
