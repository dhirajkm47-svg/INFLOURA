import React from 'react';
import type { OrbitalPlatformId } from './orbital-math.js';

export interface PlatformOrbitalIconProps {
  platform: OrbitalPlatformId;
  sizePx?: number | undefined;
  className?: string | undefined;
  decorative?: boolean | undefined;
}

const PLATFORM_LABELS: Record<OrbitalPlatformId, string> = {
  youtube: 'YouTube',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  x: 'X',
};

const PLATFORM_RING_CLASSES: Record<OrbitalPlatformId, string> = {
  youtube: 'border-rose-400/80 bg-gradient-to-br from-rose-600/90 to-red-900/95 text-white shadow-[0_0_18px_rgba(244,63,94,0.6)]',
  instagram: 'border-pink-300/80 bg-gradient-to-tr from-amber-500/90 via-rose-500/90 to-violet-600/95 text-white shadow-[0_0_18px_rgba(236,72,153,0.6)]',
  linkedin: 'border-sky-300/80 bg-gradient-to-br from-sky-500/90 to-blue-700/95 text-white shadow-[0_0_18px_rgba(56,189,248,0.6)]',
  x: 'border-cyan-200/70 bg-slate-950/95 text-white shadow-[0_0_18px_rgba(34,211,238,0.45)]',
};

function renderPlatformVector(platform: OrbitalPlatformId, iconSize: number): React.ReactNode {
  switch (platform) {
    case 'youtube':
      return (
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <rect
            x="2.25"
            y="5.25"
            width="19.5"
            height="13.5"
            rx="4"
            stroke="currentColor"
            strokeWidth="1.7"
            fill="rgba(244, 63, 94, 0.14)"
          />
          <path d="M10.2 9.1L15.6 12L10.2 14.9V9.1Z" fill="currentColor" />
        </svg>
      );
    case 'instagram':
      return (
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <rect
            x="3.25"
            y="3.25"
            width="17.5"
            height="17.5"
            rx="5"
            stroke="currentColor"
            strokeWidth="1.7"
            fill="rgba(236, 72, 153, 0.12)"
          />
          <circle cx="12" cy="12" r="3.9" stroke="currentColor" strokeWidth="1.7" />
          <circle cx="17.1" cy="6.9" r="1.15" fill="currentColor" />
        </svg>
      );
    case 'linkedin':
      return (
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <rect
            x="3.25"
            y="3.25"
            width="17.5"
            height="17.5"
            rx="3.5"
            stroke="currentColor"
            strokeWidth="1.7"
            fill="rgba(56, 189, 248, 0.12)"
          />
          <circle cx="8" cy="8.2" r="1.15" fill="currentColor" />
          <path d="M8 11.1V16.6" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <path
            d="M11.6 16.6V11.3M11.6 13C11.6 11.7 12.6 10.9 13.9 10.9C15.2 10.9 16 11.7 16 13.2V16.6"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'x':
      return (
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M4.5 4.5L10.9 13.1L4.4 19.5H6.5L11.8 14.3L15.7 19.5H19.5L12.8 10.5L18.8 4.5H16.7L11.9 9.3L8.3 4.5H4.5Z"
            fill="currentColor"
          />
        </svg>
      );
  }
}

export const PlatformOrbitalIcon: React.FC<PlatformOrbitalIconProps> = ({
  platform,
  sizePx = 36,
  className = '',
  decorative = true,
}) => {
  const safeSize = Math.max(24, Math.min(64, sizePx));
  const vectorSize = Math.round(safeSize * 0.56);
  const label = PLATFORM_LABELS[platform];

  return (
    <div
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : `${label} orbital platform icon`}
      aria-hidden={decorative ? true : undefined}
      style={{ width: `${safeSize}px`, height: `${safeSize}px` }}
      className={`rounded-full border backdrop-blur-sm flex items-center justify-center select-none ${PLATFORM_RING_CLASSES[platform]} ${className}`}
      title={label}
    >
      {renderPlatformVector(platform, vectorSize)}
    </div>
  );
};
