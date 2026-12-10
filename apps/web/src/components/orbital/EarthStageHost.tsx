import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { EarthOrbitalFallback } from './EarthOrbitalFallback.js';
import { detectWebGLSupport } from './webgl-capability.js';

export interface EarthStageHostProps {
  className?: string | undefined;
  title?: string | undefined;
  compact?: boolean | undefined;
  hideOrbits?: boolean | undefined;
  omitLandmark?: boolean | undefined;
}

const LazyEarthWebGLCanvas = lazy(() => import('./EarthWebGLCanvas.js'));

interface LocalBoundaryProps {
  readonly onError: () => void;
  readonly fallback: React.ReactNode;
  readonly children: React.ReactNode;
}

interface LocalBoundaryState {
  readonly hasError: boolean;
}

/**
 * Minimal local React error boundary catching lazy chunk fetch failures or WebGL mount throws
 * without modifying global app providers or pulling external abstractions.
 */
class EarthStageErrorBoundary extends React.Component<LocalBoundaryProps, LocalBoundaryState> {
  public override state: LocalBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): LocalBoundaryState {
    return { hasError: true };
  }

  public override componentDidCatch(): void {
    this.props.onError();
  }

  public override render(): React.ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export const EarthStageHost: React.FC<EarthStageHostProps> = ({
  className = '',
  title = 'INFLOURA Global Topology (Illustrative Overview)',
  compact = false,
  hideOrbits = false,
  omitLandmark = false,
}) => {
  const [webGLSupported, setWebGLSupported] = useState<boolean>(false);
  const [hasFatalError, setHasFatalError] = useState<boolean>(false);
  const [isContextLost, setIsContextLost] = useState<boolean>(false);

  // Probe WebGL availability safely after client mount (zero module-import browser globals)
  useEffect(() => {
    const capability = detectWebGLSupport();
    setWebGLSupported(capability.supported);
  }, []);

  const handleFatalError = useCallback(() => {
    setHasFatalError(true);
    setIsContextLost(false);
  }, []);

  const fallbackNode = (
    <EarthOrbitalFallback
      className={className}
      title={title}
      compact={compact}
      hideOrbits={hideOrbits}
      omitLandmark={omitLandmark}
    />
  );

  if (!webGLSupported || hasFatalError) {
    return fallbackNode;
  }

  return (
    <div className="relative w-full">
      {isContextLost && <div className="w-full">{fallbackNode}</div>}

      <div className={isContextLost ? 'absolute inset-0 pointer-events-none' : 'w-full'}>
        <EarthStageErrorBoundary fallback={fallbackNode} onError={handleFatalError}>
          <Suspense fallback={fallbackNode}>
            <LazyEarthWebGLCanvas
              className={className}
              title={title}
              compact={compact}
              omitLandmark={omitLandmark}
              isHiddenForContextLoss={isContextLost}
              onContextLostChange={setIsContextLost}
              onFatalError={handleFatalError}
            />
          </Suspense>
        </EarthStageErrorBoundary>
      </div>
    </div>
  );
};
