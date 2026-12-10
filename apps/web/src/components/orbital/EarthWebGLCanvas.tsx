import React, { useEffect, useRef } from 'react';
import { createEarthWebGLEngine, type EarthWebGLEngine } from './earth-webgl-engine.js';

export interface EarthWebGLCanvasProps {
  className?: string | undefined;
  title?: string | undefined;
  compact?: boolean | undefined;
  omitLandmark?: boolean | undefined;
  isHiddenForContextLoss?: boolean | undefined;
  onContextLostChange?: ((isLost: boolean) => void) | undefined;
  onFatalError?: ((reason: string) => void) | undefined;
}

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const EarthWebGLCanvas: React.FC<EarthWebGLCanvasProps> = ({
  className = '',
  title = 'INFLOURA Global Earth WebGL View (Illustrative Overview)',
  compact = false,
  omitLandmark = false,
  isHiddenForContextLoss = false,
  onContextLostChange,
  onFatalError,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onContextLostChangeRef = useRef(onContextLostChange);
  const onFatalErrorRef = useRef(onFatalError);
  onContextLostChangeRef.current = onContextLostChange;
  onFatalErrorRef.current = onFatalError;

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return undefined;

    let unmounted = false;
    let engine: EarthWebGLEngine | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let intersectionObserver: IntersectionObserver | null = null;

    const initialRect = container.getBoundingClientRect();
    const initialWidth = initialRect.width > 0 ? Math.round(initialRect.width) : 640;
    const initialHeight = initialRect.height > 0 ? Math.round(initialRect.height) : compact ? 250 : 340;
    const initialReducedMotion = readReducedMotion();
    const initialPageVisible =
      typeof document === 'undefined' ? true : document.visibilityState !== 'hidden';

    try {
      engine = createEarthWebGLEngine({
        canvas,
        initialViewport: { width: initialWidth, height: initialHeight },
        initialFlags: {
          prefersReducedMotion: initialReducedMotion,
          isVisible: true,
          isPageVisible: initialPageVisible,
          isContextLost: false,
        },
        onContextLossError: (reason) => {
          if (!unmounted) {
            onFatalErrorRef.current?.(reason);
          }
        },
      });
    } catch (err) {
      if (!unmounted) {
        onFatalErrorRef.current?.(
          err instanceof Error ? err.message : 'WebGL Earth renderer initialization failed.'
        );
      }
      return undefined;
    }

    if (unmounted) {
      engine.dispose();
      return undefined;
    }

    const activeEngine = engine;

    // ResizeObserver updates aspect/DPR/camera-distance cleanly without distortion
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (unmounted) return;
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          activeEngine.resize({
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          });
        }
      });
      resizeObserver.observe(container);
    }

    // IntersectionObserver pauses WebGL rendering when scrolled off-screen
    if (typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          if (unmounted) return;
          const entry = entries[0];
          if (entry) {
            activeEngine.setLifecycleFlags({ isVisible: entry.isIntersecting });
          }
        },
        { threshold: 0.05 }
      );
      intersectionObserver.observe(container);
    }

    // Document visibility pause/resume
    const handleVisibilityChange = () => {
      if (unmounted) return;
      activeEngine.setLifecycleFlags({
        isPageVisible: document.visibilityState !== 'hidden',
      });
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    // Live prefers-reduced-motion tracking
    const mql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const handleMotionChange = (event: MediaQueryListEvent) => {
      if (unmounted) return;
      activeEngine.setLifecycleFlags({ prefersReducedMotion: event.matches });
    };
    if (mql) {
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', handleMotionChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(handleMotionChange);
      }
    }

    // WebGL context loss & recovery handlers
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      if (unmounted) return;
      activeEngine.handleContextLost();
      onContextLostChangeRef.current?.(true);
    };

    const handleContextRestored = () => {
      if (unmounted) return;
      const restored = activeEngine.handleContextRestored();
      if (restored) {
        onContextLostChangeRef.current?.(false);
      } else {
        onFatalErrorRef.current?.('WebGL context restoration failed.');
      }
    };

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    return () => {
      unmounted = true;
      canvas.removeEventListener('webglcontextlost', handleContextLost, false);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (mql) {
        if (typeof mql.removeEventListener === 'function') {
          mql.removeEventListener('change', handleMotionChange);
        } else if (typeof mql.removeListener === 'function') {
          mql.removeListener(handleMotionChange);
        }
      }
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      activeEngine.dispose();
    };
  }, [compact]);

  return (
    <div
      ref={containerRef}
      role={omitLandmark ? undefined : 'region'}
      aria-label={omitLandmark ? undefined : title}
      aria-hidden={isHiddenForContextLoss ? true : undefined}
      className={`relative w-full overflow-hidden rounded-xl border border-cyan-500/25 bg-hud-abyss/90 ${
        compact ? 'h-[240px] sm:h-[260px]' : 'h-[270px] sm:h-[320px] lg:h-[360px]'
      } hud-orbital-stage ${isHiddenForContextLoss ? 'opacity-0 pointer-events-none' : 'opacity-100'} ${className}`}
    >
      {!omitLandmark && (
        <span className="sr-only">
          Illustrative INFLOURA 3D Earth WebGL visualization. Automatically pauses when off-screen, hidden, or when reduced motion is enabled.
        </span>
      )}

      <div className="absolute top-3 left-3 z-10 pointer-events-none flex items-center gap-2">
        <span className="px-2 py-0.5 rounded border border-cyan-500/35 bg-slate-950/80 text-[10px] font-mono uppercase tracking-widest text-cyan-300">
          ILLUSTRATIVE GLOBE VIEW
        </span>
      </div>

      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="block w-full h-full pointer-events-none"
      />
    </div>
  );
};

export default EarthWebGLCanvas;
