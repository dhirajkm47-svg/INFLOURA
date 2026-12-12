import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_ORBITAL_CAMERA,
  ORBITAL_PLATFORMS,
  computeReducedMotionLayout,
  projectOrbitPosition,
  sampleOrbitPathPoints,
} from './components/orbital/orbital-math.js';
import {
  buildOrbitalLayerArcPath,
  evaluateOrbitalCompositionGeometry,
} from './components/orbital/OrbitalPlatformRingLayer.js';
import { EarthOrbitalFallback, resolveOrbitalCssAnimationState, shouldRunFallbackOrbitRafLoop } from './components/orbital/EarthOrbitalFallback.js';
import { EarthStageHost } from './components/orbital/EarthStageHost.js';
import { EarthWebGLCanvas } from './components/orbital/EarthWebGLCanvas.js';
import { OrbitalCommandStage } from './components/orbital/OrbitalCommandStage.js';
import { detectWebGLSupport } from './components/orbital/webgl-capability.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runWebOrbitalStageTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let passed = 0;
  let total = 0;

  console.log('\nRunning INFLOURA WP-R1 Earth + Platform Orbital Composition Tests...\n');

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

  // 1. Back & front hemisphere SVG path splitting from sampleOrbitPathPoints
  test('1. OrbitalPlatformRingLayer splits front and back SVG arcs cleanly', () => {
    const vp = { width: 640, height: 340 };
    for (const platform of ORBITAL_PLATFORMS) {
      const pts = sampleOrbitPathPoints(platform, vp, DEFAULT_ORBITAL_CAMERA, 72);
      const backPath = buildOrbitalLayerArcPath(pts, 'back');
      const frontPath = buildOrbitalLayerArcPath(pts, 'front');
      assert.ok(backPath.startsWith('M') && backPath.includes('L'));
      assert.ok(frontPath.startsWith('M') && frontPath.includes('L'));
    }
    assert.strictEqual(buildOrbitalLayerArcPath([], 'front'), '');
  });

  // 2. Responsive geometry, collision avoidance, and clipping safety across breakpoints
  test('2. Responsive orbital composition avoids icon overlap and viewport clipping at 320/375/768/1280px', () => {
    const viewports = [
      { vp: { width: 320, height: 240 }, compact: true },
      { vp: { width: 375, height: 270 }, compact: false },
      { vp: { width: 768, height: 320 }, compact: false },
      { vp: { width: 1280, height: 360 }, compact: false },
    ];

    for (const { vp, compact } of viewports) {
      const metrics = evaluateOrbitalCompositionGeometry(vp, compact);
      assert.strictEqual(metrics.hasIconCollision, false, `Collision at ${vp.width}x${vp.height}`);
      assert.strictEqual(metrics.hasViewportClipping, false, `Clipping at ${vp.width}x${vp.height}`);
      assert.strictEqual(metrics.hasBothHemispheres, true, `Missing depth split at ${vp.width}x${vp.height}`);
      assert.ok(metrics.minPairDistancePx >= metrics.iconSizePx);
    }

    const invalidMetrics = evaluateOrbitalCompositionGeometry({ width: 0, height: 0 }, false);
    assert.strictEqual(invalidMetrics.hasIconCollision, true);
    assert.strictEqual(invalidMetrics.hasViewportClipping, true);
  });

  // 3. Perspective scaling & opacity continuity matching zIndex depth transitions
  test('3. Orbit projections map zIndex 1 behind Earth and zIndex 3 in front monotonically', () => {
    const vp = { width: 640, height: 340 };
    const sawZ1 = new Set<string>();
    const sawZ3 = new Set<string>();

    for (const platform of ORBITAL_PLATFORMS) {
      for (let t = 0; t < 35; t += 0.5) {
        const sample = projectOrbitPosition(platform, t, vp, DEFAULT_ORBITAL_CAMERA);
        assert.ok(sample.scale >= 0.72 && sample.scale <= 1.12);
        assert.ok(sample.opacity >= 0.42 && sample.opacity <= 1.0);
        if (sample.depthLayer === 'back') {
          assert.strictEqual(sample.zIndex, 1);
          sawZ1.add(platform.id);
        } else {
          assert.strictEqual(sample.zIndex, 3);
          sawZ3.add(platform.id);
        }
      }
    }
    assert.strictEqual(sawZ1.size, 4);
    assert.strictEqual(sawZ3.size, 4);

    const staticLayout = computeReducedMotionLayout(vp, DEFAULT_ORBITAL_CAMERA);
    assert.strictEqual(staticLayout.length, 4);
    assert.ok(staticLayout.every((s) => s.zIndex === 3 && !s.isBehindEarthSilhouette));
  });

  // 4. Tightened WebGL2-only capability probe rejects WebGL1-only contexts cleanly
  test('4. detectWebGLSupport accepts WebGL2, rejects WebGL1-only, and releases probe context', () => {
    let gl2Lost = 0;
    const webgl2 = detectWebGLSupport(() => ({
      getContext: (id: string) =>
        id === 'webgl2'
          ? {
              MAX_TEXTURE_SIZE: 0x0d33,
              getParameter: () => 2048,
              getExtension: () => ({ loseContext: () => gl2Lost++ }),
            }
          : null,
    }));
    assert.strictEqual(webgl2.supported, true);
    assert.strictEqual(webgl2.contextType, 'webgl2');
    assert.strictEqual(gl2Lost, 1);

    // WebGL1-only context must be rejected cleanly so Three.js 0.187.0 chunk is never fetched
    const webgl1Only = detectWebGLSupport(() => ({
      getContext: (id: string) =>
        id === 'webgl'
          ? {
              MAX_TEXTURE_SIZE: 0x0d33,
              getParameter: () => 2048,
            }
          : null,
    }));
    assert.strictEqual(webgl1Only.supported, false);
    assert.strictEqual(webgl1Only.contextType, null);

    const unsupported = detectWebGLSupport(() => ({ getContext: () => null }));
    assert.strictEqual(unsupported.supported, false);
  });

  // 5. Fallback hideOrbits preservation & CSS animation pause synchronization
  test('5. EarthOrbitalFallback preserves standalone default orbits and supports hideOrbits composition', () => {
    const fallbackSrc = fs.readFileSync(
      path.join(__dirname, 'components/orbital/EarthOrbitalFallback.tsx'),
      'utf8'
    );
    assert.ok(fallbackSrc.includes('hideOrbits?: boolean'));
    assert.ok(fallbackSrc.includes('hideOrbits = false'));
    assert.ok(fallbackSrc.includes('!hideOrbits && validatedViewport.isValid'));

    assert.deepStrictEqual(resolveOrbitalCssAnimationState(false, true, true), {
      shouldEnableCssAnimations: true,
      animationPlayState: 'running',
    });
    assert.deepStrictEqual(resolveOrbitalCssAnimationState(false, false, true), {
      shouldEnableCssAnimations: true,
      animationPlayState: 'paused',
    });
    assert.deepStrictEqual(resolveOrbitalCssAnimationState(true, true, true), {
      shouldEnableCssAnimations: false,
      animationPlayState: 'paused',
    });
  });

  // 6. Lazy isolation, disclaimer branding, and App.tsx non-integration invariants
  test('6. OrbitalCommandStage keeps Three.js lazy, carries illustrative disclaimer, and leaves App.tsx untouched', () => {
    const stageSrc = fs.readFileSync(
      path.join(__dirname, 'components/orbital/OrbitalCommandStage.tsx'),
      'utf8'
    );
    const ringSrc = fs.readFileSync(
      path.join(__dirname, 'components/orbital/OrbitalPlatformRingLayer.tsx'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.join(__dirname, 'App.tsx'), 'utf8');

    assert.ok(!/from\s+['"]three['"]/.test(stageSrc), 'OrbitalCommandStage must not import three');
    assert.ok(!/from\s+['"]three['"]/.test(ringSrc), 'OrbitalPlatformRingLayer must not import three');
    assert.ok(stageSrc.includes('ILLUSTRATIVE CHANNEL TOPOLOGY'));
    assert.ok(!/jarvis/i.test(stageSrc) && !/jarvis/i.test(ringSrc));
    assert.ok(!/OrbitalCommandStage|OrbitalPlatformRingLayer/.test(appSrc));
  });

  // 7. Embedded badge compound CSS selector & actual SSR DOM relationship
  test('7. Embedded badge selector uses same-element compound selector and preserves outer/standalone badges', () => {
    const tokensCss = fs.readFileSync(path.join(__dirname, 'styles/hud-tokens.css'), 'utf8');

    assert.ok(
      tokensCss.includes('.hud-orbital-stage.hud-orbital-embedded > div:first-of-type'),
      'Embedded badge rule must use compound selector .hud-orbital-stage.hud-orbital-embedded > div:first-of-type'
    );
    assert.ok(
      !tokensCss.includes('.hud-orbital-embedded .hud-orbital-stage'),
      'Broken descendant combinator .hud-orbital-embedded .hud-orbital-stage must not remain'
    );

    const standaloneHostHtml = renderToStaticMarkup(React.createElement(EarthStageHost));
    assert.ok(standaloneHostHtml.includes('hud-orbital-stage'));
    assert.ok(!standaloneHostHtml.includes('hud-orbital-embedded'));
    assert.ok(standaloneHostHtml.includes('ILLUSTRATIVE ORBITAL VIEW'));
    assert.ok(standaloneHostHtml.includes('data-orbital-internal-orbits="true"'));

    const composedHtml = renderToStaticMarkup(React.createElement(OrbitalCommandStage));
    assert.ok(composedHtml.includes('ILLUSTRATIVE CHANNEL TOPOLOGY'));
    assert.ok(
      /class="[^"]*hud-orbital-stage[^"]*hud-orbital-embedded/.test(composedHtml),
      'Composed stage inner Earth container must place hud-orbital-stage and hud-orbital-embedded on the same element'
    );
    assert.ok(
      !/hud-orbital-stage[^>]*hud-orbital-embedded[^>]*ILLUSTRATIVE CHANNEL TOPOLOGY/.test(composedHtml),
      'Outer container holding ILLUSTRATIVE CHANNEL TOPOLOGY must not carry hud-orbital-embedded'
    );
  });

  // 8. Fallback hideOrbits forwarding & rAF gating prevents duplicate orbital loop in composed fallback
  test('8. EarthStageHost forwards hideOrbits=true to EarthOrbitalFallback and disables fallback rAF scheduling', () => {
    const composedHostHtml = renderToStaticMarkup(
      React.createElement(EarthStageHost, { hideOrbits: true, className: 'hud-orbital-embedded' })
    );
    assert.ok(
      !composedHostHtml.includes('data-orbital-internal-orbits="true"'),
      'Composed host with hideOrbits=true must suppress internal fallback orbit SVGs/nodes'
    );

    const standaloneFallbackHtml = renderToStaticMarkup(React.createElement(EarthOrbitalFallback));
    assert.ok(
      standaloneFallbackHtml.includes('data-orbital-internal-orbits="true"'),
      'Standalone EarthOrbitalFallback default (hideOrbits=false) must preserve internal orbits'
    );

    const composedStageHtml = renderToStaticMarkup(React.createElement(OrbitalCommandStage));
    const nodeMatches = composedStageHtml.match(/data-orbital-node="/g) ?? [];
    assert.strictEqual(nodeMatches.length, 4, 'Exactly 4 platform nodes rendered by parent OrbitalPlatformRingLayer');
    assert.ok(!composedStageHtml.includes('data-orbital-internal-orbits="true"'));

    // Deterministic rAF scheduling guard checks
    assert.strictEqual(
      shouldRunFallbackOrbitRafLoop({
        hideOrbits: true,
        isValidViewport: true,
        prefersReducedMotion: false,
        isVisible: true,
        isPageVisible: true,
      }),
      false
    );
    assert.strictEqual(
      shouldRunFallbackOrbitRafLoop({
        hideOrbits: false,
        isValidViewport: true,
        prefersReducedMotion: false,
        isVisible: true,
        isPageVisible: true,
      }),
      true
    );
    for (const flag of [
      { prefersReducedMotion: true },
      { isVisible: false },
      { isPageVisible: false },
      { isValidViewport: false },
    ]) {
      assert.strictEqual(
        shouldRunFallbackOrbitRafLoop({
          hideOrbits: false,
          isValidViewport: true,
          prefersReducedMotion: false,
          isVisible: true,
          isPageVisible: true,
          ...flag,
        }),
        false
      );
    }
  });

  // 9. Embedded omitLandmark avoids duplicate nested Earth regions while preserving standalone accessibility
  test('9. omitLandmark suppresses duplicate nested Earth regions and sr-only labels without breaking standalone', () => {
    const standaloneHostHtml = renderToStaticMarkup(React.createElement(EarthStageHost));
    assert.strictEqual(
      (standaloneHostHtml.match(/role="region"/g) ?? []).length,
      1,
      'Standalone EarthStageHost must expose exactly 1 region landmark'
    );
    assert.ok(standaloneHostHtml.includes('aria-label="INFLOURA Global Topology (Illustrative Overview)"'));

    const standaloneWebGLHtml = renderToStaticMarkup(React.createElement(EarthWebGLCanvas));
    assert.strictEqual((standaloneWebGLHtml.match(/role="region"/g) ?? []).length, 1);

    const embeddedWebGLHtml = renderToStaticMarkup(
      React.createElement(EarthWebGLCanvas, { omitLandmark: true })
    );
    assert.strictEqual((embeddedWebGLHtml.match(/role="region"/g) ?? []).length, 0);
    assert.ok(!embeddedWebGLHtml.includes('class="sr-only"'));

    const hideOrbitsStandaloneHtml = renderToStaticMarkup(
      React.createElement(EarthOrbitalFallback, { hideOrbits: true })
    );
    assert.strictEqual(
      (hideOrbitsStandaloneHtml.match(/role="region"/g) ?? []).length,
      1,
      'hideOrbits must not silently disable landmark semantics'
    );

    const composedStageHtml = renderToStaticMarkup(React.createElement(OrbitalCommandStage));
    assert.strictEqual(
      (composedStageHtml.match(/role="region"/g) ?? []).length,
      1,
      'OrbitalCommandStage must expose only the single outer region landmark'
    );
    assert.strictEqual(
      (composedStageHtml.match(/class="sr-only"/g) ?? []).length,
      1,
      'OrbitalCommandStage must expose only 1 screen-reader summary span'
    );
  });

  console.log(`\nINFLOURA Orbital Stage Tests Passed: ${passed}/${total} tests passing (100%)\n`);

  return {
    success: passed === total,
    testsPassed: passed,
    totalTests: total,
  };
}

if (
  process.argv[1]?.endsWith('test-web-orbital-stage.ts') ||
  process.argv[1]?.endsWith('test-web-orbital-stage.js')
) {
  runWebOrbitalStageTests()
    .then((result) => {
      console.log('Orbital Stage Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Orbital Stage Tests FAILED:', err);
      process.exit(1);
    });
}
