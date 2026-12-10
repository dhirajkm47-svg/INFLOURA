import {
  AdditiveBlending,
  AmbientLight,
  BackSide,
  CanvasTexture,
  Color,
  DirectionalLight,
  Mesh,
  MeshPhongMaterial,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three';
import { DEFAULT_ORBITAL_CAMERA, EARTH_UNIT_RADIUS, type ViewportSize } from './orbital-math.js';
import {
  DEFAULT_ATMOSPHERE_SHADER_CONFIG,
  EARTH_ATMOSPHERE_FRAGMENT_SHADER,
  EARTH_ATMOSPHERE_VERTEX_SHADER,
} from './earth-shaders.js';
import {
  EARTH_PRIME_MERIDIAN_YAW_RAD,
  renderEarthTextureCanvas,
} from './earth-texture-generator.js';
import {
  MAX_EARTH_TRIANGLES,
  MAX_SCENE_DRAW_CALLS,
  computePerspectiveCameraPlacement,
  resolveClampedDpr,
  resolveEarthSphereSegments,
  resolveEarthTextureDimensions,
  resolveWebGLEngineRunState,
  type EarthTextureTier,
} from './webgl-capability.js';

export const EARTH_ROTATION_RAD_PER_SEC = (Math.PI * 2) / 52; // Smooth ~52s full axial rotation
export const MAX_FRAME_DELTA_SEC = 0.1;

export interface DisposableGpuHandle {
  dispose: () => void;
}

export interface EarthEngineLifecycleFlags {
  prefersReducedMotion: boolean;
  isVisible: boolean;
  isPageVisible: boolean;
  isContextLost: boolean;
}

export interface EarthEngineMetrics {
  readonly earthTriangleCount: number;
  readonly atmosphereTriangleCount: number;
  readonly totalTriangleCount: number;
  readonly drawCalls: number;
  readonly textureTier: EarthTextureTier;
  readonly appliedDpr: number;
}

export interface EarthWebGLEngine {
  readonly getMetrics: () => EarthEngineMetrics;
  readonly isDisposed: () => boolean;
  readonly resize: (viewport: ViewportSize) => void;
  readonly setLifecycleFlags: (flags: Partial<EarthEngineLifecycleFlags>) => void;
  readonly handleContextLost: () => void;
  readonly handleContextRestored: () => boolean;
  readonly renderStaticFrame: () => void;
  readonly dispose: () => void;
}

export interface CreateEarthWebGLEngineOptions {
  readonly canvas: HTMLCanvasElement;
  readonly initialViewport: ViewportSize;
  readonly initialFlags?: Partial<EarthEngineLifecycleFlags> | undefined;
  readonly maxGpuTextureSize?: number | undefined;
  readonly onContextLossError?: ((reason: string) => void) | undefined;
}

/**
 * Tracks allocated GPU resources so partial initialization failure or repeated dispose()
 * cleans up every allocated buffer/texture/shader/renderer safely and idempotently.
 */
export class GpuResourceBag {
  private readonly items: DisposableGpuHandle[] = [];
  private disposed = false;

  public track<T extends DisposableGpuHandle>(resource: T): T {
    if (this.disposed) {
      try {
        resource.dispose();
      } catch {
        // Ignore disposal error on already-closed bag
      }
      throw new Error('Cannot allocate GPU resource after GpuResourceBag disposal.');
    }
    this.items.push(resource);
    return resource;
  }

  public getCount(): number {
    return this.items.length;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public disposeAll(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      if (!item) continue;
      try {
        item.dispose();
      } catch {
        // Ensure remaining resources still dispose even if one handle throws
      }
    }
    this.items.length = 0;
  }
}

/**
 * Coordinates rAF scheduling, delta clamping (<= 0.1s), and single-loop guarantees
 * independently from DOM/WebGL objects so lifecycle invariants are deterministic and unit-testable.
 */
export class OrbitalFrameScheduler {
  private rafId: number | null = null;
  private lastTimestampMs: number | null = null;
  private disposed = false;

  public constructor(
    private readonly requestFrame: (cb: (nowMs: number) => void) => number,
    private readonly cancelFrame: (id: number) => void,
    private readonly onTick: (deltaSec: number) => void
  ) {}

  public isRunning(): boolean {
    return this.rafId !== null && !this.disposed;
  }

  public start(): void {
    if (this.disposed || this.rafId !== null) return;
    this.lastTimestampMs = null;

    const step = (nowMs: number) => {
      this.rafId = null;
      if (this.disposed) return;

      const deltaSec =
        this.lastTimestampMs === null
          ? 0
          : Math.min(MAX_FRAME_DELTA_SEC, Math.max(0, (nowMs - this.lastTimestampMs) * 0.001));
      this.lastTimestampMs = nowMs;

      this.onTick(deltaSec);
      if (!this.disposed) {
        this.rafId = this.requestFrame(step);
      }
    };

    this.rafId = this.requestFrame(step);
  }

  public stop(): void {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.lastTimestampMs = null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
  }
}

interface BuiltSceneGraph {
  readonly bag: GpuResourceBag;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly earthMesh: Mesh;
  readonly earthMaterial: MeshPhongMaterial;
  readonly earthGeometry: SphereGeometry;
  readonly atmosphereGeometry: SphereGeometry;
  readonly atmosphereMaterial: ShaderMaterial;
  readonly textureTier: EarthTextureTier;
  readonly earthTriangleCount: number;
  readonly atmosphereTriangleCount: number;
  readonly totalTriangleCount: number;
  earthTexture: CanvasTexture;
}

function buildSceneGraph(
  viewport: ViewportSize,
  maxTextureSize: number,
  currentRotationY: number
): BuiltSceneGraph {
  const bag = new GpuResourceBag();

  try {
    const placement = computePerspectiveCameraPlacement(viewport, DEFAULT_ORBITAL_CAMERA);
    const segments = resolveEarthSphereSegments(viewport.width);
    if (segments.earthTriangleCount > MAX_EARTH_TRIANGLES) {
      throw new Error(
        `Earth geometry exceeds max triangle budget (${segments.earthTriangleCount} > ${MAX_EARTH_TRIANGLES}).`
      );
    }

    const scene = new Scene();
    const camera = new PerspectiveCamera(placement.fovDeg, placement.aspect, 0.1, 100);
    camera.position.set(placement.positionX, placement.positionY, placement.positionZ);
    camera.lookAt(0, 0, 0);

    // Subtle key/fill directional illumination tuned for tactical dark-abyss globe contrast
    const ambientLight = new AmbientLight(0x93c5fd, 1.05);
    scene.add(ambientLight);

    const keyLight = new DirectionalLight(0xe0f2fe, 1.85);
    keyLight.position.set(3.5, 2.2, 4.0);
    scene.add(keyLight);

    const rimLight = new DirectionalLight(0x06b6d4, 0.65);
    rimLight.position.set(-3.0, -1.2, -2.5);
    scene.add(rimLight);

    const textureTier = resolveEarthTextureDimensions(viewport.width, maxTextureSize);
    const texCanvas = renderEarthTextureCanvas(textureTier.width, textureTier.height);
    const earthTexture = bag.track(new CanvasTexture(texCanvas));
    earthTexture.colorSpace = SRGBColorSpace;
    earthTexture.anisotropy = 4;
    earthTexture.needsUpdate = true;

    const earthGeometry = bag.track(
      new SphereGeometry(EARTH_UNIT_RADIUS, segments.widthSegments, segments.heightSegments)
    );
    const earthMaterial = bag.track(
      new MeshPhongMaterial({
        map: earthTexture,
        specular: new Color(0x155e75),
        shininess: 14,
        emissive: new Color(0x051829),
        emissiveIntensity: 0.48,
      })
    );
    const earthMesh = new Mesh(earthGeometry, earthMaterial);
    earthMesh.rotation.y = currentRotationY;
    scene.add(earthMesh);

    const atmosphereGeometry = bag.track(
      new SphereGeometry(
        EARTH_UNIT_RADIUS * 1.06,
        segments.atmosphereWidthSegments,
        segments.atmosphereHeightSegments
      )
    );
    const atmosphereMaterial = bag.track(
      new ShaderMaterial({
        uniforms: {
          uGlowColor: { value: new Color(DEFAULT_ATMOSPHERE_SHADER_CONFIG.uGlowColorHex) },
          uIntensity: { value: DEFAULT_ATMOSPHERE_SHADER_CONFIG.uIntensity },
          uPower: { value: DEFAULT_ATMOSPHERE_SHADER_CONFIG.uPower },
        },
        vertexShader: EARTH_ATMOSPHERE_VERTEX_SHADER,
        fragmentShader: EARTH_ATMOSPHERE_FRAGMENT_SHADER,
        side: BackSide,
        blending: AdditiveBlending,
        transparent: true,
        depthWrite: false,
      })
    );
    const atmosphereMesh = new Mesh(atmosphereGeometry, atmosphereMaterial);
    scene.add(atmosphereMesh);

    return {
      bag,
      scene,
      camera,
      earthMesh,
      earthMaterial,
      earthGeometry,
      atmosphereGeometry,
      atmosphereMaterial,
      textureTier,
      earthTriangleCount: segments.earthTriangleCount,
      atmosphereTriangleCount: segments.atmosphereTriangleCount,
      totalTriangleCount: segments.totalTriangleCount,
      earthTexture,
    };
  } catch (err) {
    bag.disposeAll();
    throw err;
  }
}

export function createEarthWebGLEngine(options: CreateEarthWebGLEngineOptions): EarthWebGLEngine {
  const { canvas, initialViewport, onContextLossError } = options;

  let currentViewport: ViewportSize = {
    width: Math.max(0, initialViewport.width),
    height: Math.max(0, initialViewport.height),
  };

  let flags: EarthEngineLifecycleFlags = {
    prefersReducedMotion: options.initialFlags?.prefersReducedMotion ?? false,
    isVisible: options.initialFlags?.isVisible ?? true,
    isPageVisible: options.initialFlags?.isPageVisible ?? true,
    isContextLost: options.initialFlags?.isContextLost ?? false,
  };

  let disposed = false;
  let initFailed = false;
  let appliedDpr = resolveClampedDpr(
    typeof window !== 'undefined' ? window.devicePixelRatio : 1,
    currentViewport.width
  );
  let earthRotationY = EARTH_PRIME_MERIDIAN_YAW_RAD;

  const rendererBag = new GpuResourceBag();
  let renderer: WebGLRenderer;
  let graph: BuiltSceneGraph;

  try {
    renderer = rendererBag.track(
      new WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
      })
    );
    renderer.setPixelRatio(appliedDpr);
    const safeInitW = Math.max(1, Math.round(currentViewport.width || 1));
    const safeInitH = Math.max(1, Math.round(currentViewport.height || 1));
    renderer.setSize(safeInitW, safeInitH, false);

    const maxTex = options.maxGpuTextureSize ?? renderer.capabilities.maxTextureSize ?? 2048;
    graph = buildSceneGraph(currentViewport, maxTex, earthRotationY);
  } catch (err) {
    initFailed = true;
    rendererBag.disposeAll();
    throw err;
  }

  const renderOnce = () => {
    if (disposed || initFailed || flags.isContextLost) return;
    if (currentViewport.width <= 0 || currentViewport.height <= 0) return;
    renderer.render(graph.scene, graph.camera);
  };

  const scheduler = new OrbitalFrameScheduler(
    (cb) => window.requestAnimationFrame(cb),
    (id) => window.cancelAnimationFrame(id),
    (deltaSec) => {
      earthRotationY = (earthRotationY + EARTH_ROTATION_RAD_PER_SEC * deltaSec) % (Math.PI * 2);
      graph.earthMesh.rotation.y = earthRotationY;
      renderOnce();
    }
  );

  const syncScheduling = (forceStaticRender = false) => {
    const runState = resolveWebGLEngineRunState({
      isWebGLAvailable: true,
      initFailed,
      chunkFailed: false,
      isContextLost: flags.isContextLost,
      isDisposed: disposed,
      prefersReducedMotion: flags.prefersReducedMotion,
      isVisible: flags.isVisible,
      isPageVisible: flags.isPageVisible,
    });

    if (runState.shouldAnimate) {
      scheduler.start();
    } else {
      scheduler.stop();
      if (runState.shouldRenderStaticPose) {
        earthRotationY = EARTH_PRIME_MERIDIAN_YAW_RAD;
        graph.earthMesh.rotation.y = earthRotationY;
        renderOnce();
      } else if (forceStaticRender && !runState.shouldShowFallback) {
        renderOnce();
      }
    }
  };

  const resize = (nextViewport: ViewportSize) => {
    if (disposed || initFailed) return;
    currentViewport = {
      width: Math.max(0, nextViewport.width),
      height: Math.max(0, nextViewport.height),
    };
    const placement = computePerspectiveCameraPlacement(currentViewport, DEFAULT_ORBITAL_CAMERA);
    if (!placement.isValid) return;

    appliedDpr = resolveClampedDpr(
      typeof window !== 'undefined' ? window.devicePixelRatio : 1,
      currentViewport.width
    );
    renderer.setPixelRatio(appliedDpr);
    renderer.setSize(Math.round(currentViewport.width), Math.round(currentViewport.height), false);

    graph.camera.fov = placement.fovDeg;
    graph.camera.aspect = placement.aspect;
    graph.camera.position.set(placement.positionX, placement.positionY, placement.positionZ);
    graph.camera.lookAt(0, 0, 0);
    graph.camera.updateProjectionMatrix();

    if (!scheduler.isRunning() && !flags.isContextLost) {
      renderOnce();
    }
  };

  const setLifecycleFlags = (next: Partial<EarthEngineLifecycleFlags>) => {
    if (disposed || initFailed) return;
    const prevReduced = flags.prefersReducedMotion;
    flags = { ...flags, ...next };
    syncScheduling(prevReduced !== flags.prefersReducedMotion);
  };

  const handleContextLost = () => {
    if (disposed) return;
    flags = { ...flags, isContextLost: true };
    scheduler.stop();
    graph.bag.disposeAll();
  };

  const handleContextRestored = (): boolean => {
    if (disposed || initFailed) return false;
    try {
      const maxTex = options.maxGpuTextureSize ?? renderer.capabilities.maxTextureSize ?? 2048;
      graph = buildSceneGraph(currentViewport, maxTex, earthRotationY);
      flags = { ...flags, isContextLost: false };
      resize(currentViewport);
      syncScheduling(true);
      return true;
    } catch (err) {
      initFailed = true;
      scheduler.stop();
      graph.bag.disposeAll();
      if (onContextLossError) {
        onContextLossError(err instanceof Error ? err.message : 'Context restoration failed.');
      }
      return false;
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    scheduler.dispose();
    graph.bag.disposeAll();
    rendererBag.disposeAll();
  };

  // Start initial render / animation loop strictly honoring initial lifecycle flags
  resize(currentViewport);
  syncScheduling(true);

  return {
    getMetrics: () => ({
      earthTriangleCount: graph.earthTriangleCount,
      atmosphereTriangleCount: graph.atmosphereTriangleCount,
      totalTriangleCount: graph.totalTriangleCount,
      drawCalls: Math.min(MAX_SCENE_DRAW_CALLS, 2),
      textureTier: graph.textureTier,
      appliedDpr,
    }),
    isDisposed: () => disposed,
    resize,
    setLifecycleFlags,
    handleContextLost,
    handleContextRestored,
    renderStaticFrame: renderOnce,
    dispose,
  };
}
