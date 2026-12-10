import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EARTH_LANDMASS_POLYGONS } from './components/orbital/earth-landmass-data.js';
import {
  DEFAULT_ATMOSPHERE_SHADER_CONFIG,
  EARTH_ATMOSPHERE_FRAGMENT_SHADER,
  EARTH_ATMOSPHERE_VERTEX_SHADER,
} from './components/orbital/earth-shaders.js';
import {
  EARTH_PRIME_MERIDIAN_YAW_RAD,
  buildLandmassCanvasCommands,
  mapGeoPointToCanvasPixel,
} from './components/orbital/earth-texture-generator.js';
import {
  GpuResourceBag,
  MAX_FRAME_DELTA_SEC,
  OrbitalFrameScheduler,
} from './components/orbital/earth-webgl-engine.js';
import { DEFAULT_ORBITAL_CAMERA, validateViewportBounds } from './components/orbital/orbital-math.js';
import {
  MAX_EARTH_TRIANGLES,
  computePerspectiveCameraPlacement,
  computeSphereTriangleCount,
  detectWebGLSupport,
  resolveClampedDpr,
  resolveEarthSphereSegments,
  resolveEarthTextureDimensions,
  resolveWebGLEngineRunState,
} from './components/orbital/webgl-capability.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runWebEarthWebGLTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning INFLOURA Phase 2B WebGL Earth, Lifecycle & Bundle Isolation Suite...\n');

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

  // 1. Safe WebGL capability detection without browser globals at import time
  test('1. detectWebGLSupport probes safely, handles failures, and releases probe context', () => {
    const nodeEnv = detectWebGLSupport();
    assert.strictEqual(nodeEnv.supported, false);
    assert.strictEqual(nodeEnv.contextType, null);

    let lostCalled = 0;
    const fakeWebgl2 = detectWebGLSupport(() => ({
      getContext: (id: string) =>
        id === 'webgl2'
          ? {
              MAX_TEXTURE_SIZE: 3379,
              getParameter: (p: number) => (p === 3379 ? 4096 : 0),
              getExtension: (name: string) =>
                name === 'WEBGL_lose_context'
                  ? {
                      loseContext: () => {
                        lostCalled++;
                      },
                    }
                  : null,
            }
          : null,
    }));
    assert.strictEqual(fakeWebgl2.supported, true);
    assert.strictEqual(fakeWebgl2.contextType, 'webgl2');
    assert.strictEqual(fakeWebgl2.maxTextureSize, 4096);
    assert.strictEqual(lostCalled, 1);

    const throwingCanvas = detectWebGLSupport(() => ({
      getContext: () => {
        throw new Error('Blocked by GPU blacklist');
      },
    }));
    assert.strictEqual(throwingCanvas.supported, false);
    assert.ok(throwingCanvas.reason.includes('Blocked by GPU blacklist'));
  });

  // 2. DPR, texture tiering & exact SphereGeometry triangle budget checks
  test('2. DPR limits, texture tiers, and exact SphereGeometry triangle counts honor budgets', () => {
    assert.strictEqual(resolveClampedDpr(3, 320), 1.5);
    assert.strictEqual(resolveClampedDpr(3, 479), 1.5);
    assert.strictEqual(resolveClampedDpr(3, 480), 2);
    assert.strictEqual(resolveClampedDpr(3, 1280), 2);
    assert.strictEqual(resolveClampedDpr(Number.NaN, 320), 1);

    assert.deepStrictEqual(resolveEarthTextureDimensions(320, 4096), {
      width: 1024,
      height: 512,
      tier: 'mobile',
    });
    assert.deepStrictEqual(resolveEarthTextureDimensions(1280, 4096), {
      width: 2048,
      height: 1024,
      tier: 'desktop',
    });
    assert.deepStrictEqual(resolveEarthTextureDimensions(1280, 1024), {
      width: 1024,
      height: 512,
      tier: 'mobile',
    });

    for (const width of [320, 479, 480, 768, 1280]) {
      const segs = resolveEarthSphereSegments(width);
      assert.strictEqual(
        segs.earthTriangleCount,
        computeSphereTriangleCount(segs.widthSegments, segs.heightSegments)
      );
      assert.ok(
        segs.earthTriangleCount <= MAX_EARTH_TRIANGLES,
        `Earth mesh ${segs.earthTriangleCount} exceeds ${MAX_EARTH_TRIANGLES}`
      );
      assert.ok(
        segs.totalTriangleCount <= MAX_EARTH_TRIANGLES,
        `Total scene ${segs.totalTriangleCount} exceeds ${MAX_EARTH_TRIANGLES}`
      );
    }
  });

  // 3. Camera distance consistency with Phase 2A validateViewportBounds & edge guards
  test('3. Perspective camera placement matches Phase 2A earthRadiusPx and guards invalid viewports', () => {
    for (const vp of [
      { width: 320, height: 240 },
      { width: 640, height: 340 },
      { width: 1280, height: 360 },
    ]) {
      const checked = validateViewportBounds(vp);
      const placed = computePerspectiveCameraPlacement(vp, DEFAULT_ORBITAL_CAMERA);
      assert.strictEqual(placed.isValid, true);
      assert.strictEqual(placed.earthRadiusPx, checked.earthRadiusPx);

      const fovRad = (placed.fovDeg * Math.PI) / 180;
      const projectedRadiusPx =
        checked.height / (2 * placed.distance * Math.tan(fovRad * 0.5));
      assert.ok(Math.abs(projectedRadiusPx - checked.earthRadiusPx) < 1e-6);
      assert.ok(Math.abs(Math.hypot(placed.positionX, placed.positionY, placed.positionZ) - placed.distance) < 1e-6);
    }

    for (const bad of [
      { width: 0, height: 300 },
      { width: 300, height: -5 },
      { width: Number.NaN, height: Number.POSITIVE_INFINITY },
    ]) {
      const invalid = computePerspectiveCameraPlacement(bad);
      assert.strictEqual(invalid.isValid, false);
      assert.ok(Number.isFinite(invalid.distance) && Number.isFinite(invalid.positionZ));
    }
  });

  // 4. Natural Earth Canvas2D mapping, longitude wrap, Caspian hole & Antarctica boundary
  test('4. Procedural Earth canvas command generator preserves polygons, Caspian hole & polar closure', () => {
    assert.deepStrictEqual(mapGeoPointToCanvasPixel([0, 0], 1024, 512), [512, 256]);
    assert.deepStrictEqual(mapGeoPointToCanvasPixel([-180, 90], 1024, 512), [0, 0]);
    assert.deepStrictEqual(mapGeoPointToCanvasPixel([190, 0], 360, 180, true), [10, 90]);
    assert.deepStrictEqual(mapGeoPointToCanvasPixel([0, 0], 0, 512), [0, 0]);
    assert.deepStrictEqual(mapGeoPointToCanvasPixel([Number.NaN, Number.POSITIVE_INFINITY], 1024, 512), [512, 256]);
    assert.strictEqual(EARTH_PRIME_MERIDIAN_YAW_RAD, -Math.PI * 0.5);

    const cmds = buildLandmassCanvasCommands(EARTH_LANDMASS_POLYGONS, 1024, 512);
    const closeCount = cmds.filter((c) => c.op === 'Z').length;
    assert.strictEqual(closeCount, 128, '127 outer polygons + 1 Caspian Sea hole = 128 closed rings');

    for (const c of cmds) {
      assert.ok(Number.isFinite(c.x) && c.x >= 0 && c.x <= 1024);
      assert.ok(Number.isFinite(c.y) && c.y >= 0 && c.y <= 512);
    }

    // Verify Antarctica keeps continuous South Pole edge (-90 lat => y=512 from x=1024 to x=0 without M break)
    const southPoleEdge = cmds.find(
      (c, i) =>
        i > 0 &&
        c.op === 'L' &&
        c.y === 512 &&
        c.x === 0 &&
        cmds[i - 1]!.y === 512 &&
        cmds[i - 1]!.x === 1024
    );
    assert.ok(southPoleEdge, 'Antarctica polar closing segment must connect via L across South Pole');
    assert.deepStrictEqual(buildLandmassCanvasCommands(EARTH_LANDMASS_POLYGONS, 0, 512), []);
  });

  // 5. Inline GLSL atmosphere shader invariants
  test('5. Inline GLSL shaders define typed Fresnel rim uniforms with zero external files', () => {
    assert.ok(EARTH_ATMOSPHERE_VERTEX_SHADER.includes('vNormalView'));
    assert.ok(EARTH_ATMOSPHERE_VERTEX_SHADER.includes('vViewDir'));
    assert.ok(EARTH_ATMOSPHERE_FRAGMENT_SHADER.includes('uniform vec3 uGlowColor'));
    assert.ok(EARTH_ATMOSPHERE_FRAGMENT_SHADER.includes('uniform float uIntensity'));
    assert.ok(EARTH_ATMOSPHERE_FRAGMENT_SHADER.includes('uniform float uPower'));
    assert.strictEqual(DEFAULT_ATMOSPHERE_SHADER_CONFIG.uGlowColorHex, '#22d3ee');
    assert.ok(DEFAULT_ATMOSPHERE_SHADER_CONFIG.uIntensity > 0 && DEFAULT_ATMOSPHERE_SHADER_CONFIG.uPower > 0);
  });

  // 6. WebGL lifecycle & context-loss/restoration state transitions
  test('6. resolveWebGLEngineRunState enforces fallback and pause transitions deterministically', () => {
    const base = {
      isWebGLAvailable: true,
      initFailed: false,
      chunkFailed: false,
      isContextLost: false,
      isDisposed: false,
      prefersReducedMotion: false,
      isVisible: true,
      isPageVisible: true,
    };

    assert.deepStrictEqual(resolveWebGLEngineRunState(base), {
      shouldShowFallback: false,
      shouldAnimate: true,
      shouldRenderStaticPose: false,
    });

    assert.deepStrictEqual(resolveWebGLEngineRunState({ ...base, isVisible: false }), {
      shouldShowFallback: false,
      shouldAnimate: false,
      shouldRenderStaticPose: false,
    });

    assert.deepStrictEqual(resolveWebGLEngineRunState({ ...base, isPageVisible: false }), {
      shouldShowFallback: false,
      shouldAnimate: false,
      shouldRenderStaticPose: false,
    });

    assert.deepStrictEqual(resolveWebGLEngineRunState({ ...base, prefersReducedMotion: true }), {
      shouldShowFallback: false,
      shouldAnimate: false,
      shouldRenderStaticPose: true,
    });

    for (const override of [
      { isWebGLAvailable: false },
      { initFailed: true },
      { chunkFailed: true },
      { isContextLost: true },
    ]) {
      assert.deepStrictEqual(resolveWebGLEngineRunState({ ...base, ...override }), {
        shouldShowFallback: true,
        shouldAnimate: false,
        shouldRenderStaticPose: false,
      });
    }

    assert.deepStrictEqual(resolveWebGLEngineRunState({ ...base, isDisposed: true }), {
      shouldShowFallback: false,
      shouldAnimate: false,
      shouldRenderStaticPose: false,
    });
  });

  // 7. OrbitalFrameScheduler single-loop invariant & clamped delta time (<= 0.1s)
  test('7. OrbitalFrameScheduler enforces single rAF loop, delta clamp <= 0.1s, and clean stop/dispose', () => {
    let nextId = 1;
    const queued = new Map<number, (nowMs: number) => void>();
    const cancelled: number[] = [];
    const deltas: number[] = [];

    const scheduler = new OrbitalFrameScheduler(
      (cb) => {
        const id = nextId++;
        queued.set(id, cb);
        return id;
      },
      (id) => {
        queued.delete(id);
        cancelled.push(id);
      },
      (dt) => {
        deltas.push(dt);
      }
    );

    scheduler.start();
    scheduler.start(); // Duplicate start must be a no-op
    assert.strictEqual(queued.size, 1);

    const runPending = (nowMs: number) => {
      const entry = [...queued.entries()][0];
      assert.ok(entry, 'Expected pending frame');
      queued.delete(entry[0]);
      entry[1](nowMs);
    };

    runPending(1000);
    assert.strictEqual(deltas[0], 0);
    runPending(1016);
    assert.ok(Math.abs(deltas[1]! - 0.016) < 1e-6);
    runPending(9000); // Massive 7.984s jump must clamp to MAX_FRAME_DELTA_SEC (0.1s)
    assert.strictEqual(deltas[2], MAX_FRAME_DELTA_SEC);

    scheduler.stop();
    assert.strictEqual(queued.size, 0);
    assert.strictEqual(cancelled.length, 1);

    // Resuming after stop resets timestamp so first frame has delta = 0
    scheduler.start();
    runPending(25000);
    assert.strictEqual(deltas[3], 0);

    scheduler.dispose();
    scheduler.start(); // Calling start after dispose must remain no-op
    assert.strictEqual(queued.size, 0);
  });

  // 8. GpuResourceBag idempotent disposal and partial-initialization cleanup
  test('8. GpuResourceBag guarantees idempotent disposal and cleans up on partial init failure', () => {
    let texDisposed = 0;
    let geoDisposed = 0;
    let throwingDisposed = 0;

    const bag = new GpuResourceBag();
    bag.track({
      dispose: () => {
        texDisposed++;
      },
    });
    bag.track({
      dispose: () => {
        throwingDisposed++;
        throw new Error('Simulated driver dispose quirk');
      },
    });
    bag.track({
      dispose: () => {
        geoDisposed++;
      },
    });

    assert.strictEqual(bag.getCount(), 3);
    bag.disposeAll();
    bag.disposeAll(); // Idempotent second call
    assert.strictEqual(texDisposed, 1);
    assert.strictEqual(throwingDisposed, 1);
    assert.strictEqual(geoDisposed, 1);
    assert.strictEqual(bag.isDisposed(), true);
  });

  // 9. Fastify static-asset extension compatibility (apps/api/src/plugins/web-console.ts)
  test('9. Lazy JS chunks satisfy Render static extension policy while binary/shader files are disallowed', () => {
    const webConsolePath = path.resolve(__dirname, '../../api/src/plugins/web-console.ts');
    const webConsoleSrc = fs.readFileSync(webConsolePath, 'utf8');
    assert.ok(webConsoleSrc.includes("'.js': 'application/javascript; charset=utf-8'"));
    assert.ok(webConsoleSrc.includes("'.css': 'text/css; charset=utf-8'"));
    assert.ok(webConsoleSrc.includes('return lowerExt in MIME_TYPES;'));

    for (const forbidden of ['.wasm', '.glb', '.gltf', '.bin', '.hdr', '.ktx2', '.glsl', '.vert', '.frag']) {
      assert.ok(
        !webConsoleSrc.includes(`'${forbidden}'`),
        `Extension ${forbidden} is not in Render web-console allowlist`
      );
    }

    const shadersSrc = fs.readFileSync(path.join(__dirname, 'components/orbital/earth-shaders.ts'), 'utf8');
    assert.ok(!/https?:\/\/|\bfetch\s*\(/i.test(shadersSrc));
    assert.ok(!/^\s*import\s+.*\.(?:glsl|vert|frag)/m.test(shadersSrc));
  });

  // 10. Lazy isolation, App.tsx non-integration & zero JARVIS branding checks
  test('10. Static host, App.tsx, and Phase 2A fallback contain zero Three imports or JARVIS branding', () => {
    const hostSrc = fs.readFileSync(path.join(__dirname, 'components/orbital/EarthStageHost.tsx'), 'utf8');
    const fallbackSrc = fs.readFileSync(path.join(__dirname, 'components/orbital/EarthOrbitalFallback.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(__dirname, 'App.tsx'), 'utf8');
    const mainSrc = fs.readFileSync(path.join(__dirname, 'main.tsx'), 'utf8');

    assert.ok(!/from\s+['"]three['"]/.test(hostSrc), 'EarthStageHost must not statically import three');
    assert.ok(hostSrc.includes("lazy(() => import('./EarthWebGLCanvas.js'))"));
    assert.ok(!/from\s+['"]three['"]/.test(fallbackSrc), 'EarthOrbitalFallback must remain zero-dependency');
    assert.ok(
      !/EarthStageHost|EarthWebGLCanvas|\bthree\b/i.test(appSrc),
      'App.tsx must not statically import EarthStageHost, EarthWebGLCanvas, or Three.js'
    );
    assert.ok(
      !/EarthStageHost|EarthWebGLCanvas|\bthree\b/i.test(mainSrc),
      'main.tsx must not statically import EarthStageHost, EarthWebGLCanvas, or Three.js'
    );

    const orbitalFiles = fs.readdirSync(path.join(__dirname, 'components/orbital'));
    for (const file of orbitalFiles) {
      const content = fs.readFileSync(path.join(__dirname, 'components/orbital', file), 'utf8');
      assert.ok(!/jarvis/i.test(content), `Forbidden branding found in ${file}`);
    }
  });

  console.log(`\nINFLOURA WebGL Earth Suite Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-earth-webgl.ts') ||
  process.argv[1]?.endsWith('test-web-earth-webgl.js')
) {
  runWebEarthWebGLTests()
    .then((result) => {
      console.log('WebGL Earth Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('WebGL Earth Tests FAILED:', err);
      process.exit(1);
    });
}
