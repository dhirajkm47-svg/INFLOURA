import React from 'react';

/**
 * Pure CSS/SVG Deep-Space Galactic Backdrop for INFLOURA Command Center.
 * Preserves dark cosmic negative space while rendering a top-center spiral galaxy,
 * layered starfield, cyan/violet nebulae, distant ringed/cratered planets,
 * and a subtle reflective deck floor without external network requests.
 */
export const GalacticBackdrop: React.FC = () => {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden z-0">
      {/* Crisp Multi-Scale Starfield */}
      <div className="absolute inset-0 hud-cosmic-stars opacity-90" />

      {/* Top-Center Spiral Galaxy, Cratered Upper-Right Moon & Distant Cosmic Bodies */}
      <svg
        viewBox="0 0 1600 900"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 w-full h-full opacity-90"
      >
        <defs>
          {/* Spiral Galaxy Core & Dust Gradients */}
          <radialGradient id="galaxyCoreGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#fff7ed" stopOpacity="0.98" />
            <stop offset="20%" stopColor="#fde68a" stopOpacity="0.82" />
            <stop offset="48%" stopColor="#c084fc" stopOpacity="0.46" />
            <stop offset="76%" stopColor="#38bdf8" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#02040a" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="galaxyArmCyan" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0" />
            <stop offset="50%" stopColor="#a855f7" stopOpacity="0.52" />
            <stop offset="100%" stopColor="#f472b6" stopOpacity="0" />
          </linearGradient>

          {/* Cratered Upper-Right Moon */}
          <radialGradient id="craterMoonGrad" cx="32%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.9" />
            <stop offset="35%" stopColor="#334155" stopOpacity="0.88" />
            <stop offset="75%" stopColor="#0f172a" stopOpacity="0.96" />
            <stop offset="100%" stopColor="#020617" stopOpacity="1" />
          </radialGradient>

          {/* Left Shadowed Planet */}
          <radialGradient id="shadowPlanetGrad" cx="72%" cy="38%" r="68%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.58" />
            <stop offset="42%" stopColor="#1e293b" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#02040a" stopOpacity="0.98" />
          </radialGradient>

          {/* Upper-Center Projector Vertical Ray */}
          <linearGradient id="ceilingBeamGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#67e8f9" stopOpacity="0.42" />
            <stop offset="55%" stopColor="#3b82f6" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#02040a" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Top-Center Angled Spiral Galaxy */}
        <g transform="translate(760 88) rotate(-22)">
          <ellipse cx="0" cy="0" rx="190" ry="62" fill="url(#galaxyCoreGlow)" />
          <ellipse
            cx="0"
            cy="0"
            rx="168"
            ry="44"
            fill="none"
            stroke="url(#galaxyArmCyan)"
            strokeWidth="12"
            opacity="0.72"
          />
          <ellipse
            cx="6"
            cy="2"
            rx="118"
            ry="26"
            fill="none"
            stroke="rgba(254, 240, 138, 0.52)"
            strokeWidth="5"
          />
          <ellipse cx="0" cy="0" rx="34" ry="15" fill="#fef3c7" opacity="0.88" />
        </g>

        {/* Subtle Vertical Holographic Projector Shaft Behind Earth */}
        <rect x="752" y="0" width="96" height="420" fill="url(#ceilingBeamGrad)" opacity="0.55" />

        {/* Upper-Right Cratered Moon Catching Cyan Sunlight */}
        <g transform="translate(1545 142)">
          <circle cx="0" cy="0" r="82" fill="url(#craterMoonGrad)" />
          <circle cx="0" cy="0" r="82" fill="none" stroke="rgba(103, 232, 249, 0.45)" strokeWidth="1.5" />
          <circle cx="-26" cy="-18" r="14" fill="rgba(15, 23, 42, 0.55)" stroke="rgba(148, 163, 184, 0.25)" strokeWidth="1" />
          <circle cx="14" cy="-36" r="9" fill="rgba(15, 23, 42, 0.5)" />
          <circle cx="-18" cy="24" r="11" fill="rgba(15, 23, 42, 0.5)" />
          <circle cx="24" cy="18" r="7" fill="rgba(15, 23, 42, 0.45)" />
        </g>

        {/* Distant Ringed Gas Planet */}
        <g transform="translate(1425 275) rotate(-18)">
          <circle cx="0" cy="0" r="24" fill="url(#craterMoonGrad)" opacity="0.82" />
          <ellipse cx="0" cy="2" rx="46" ry="10" fill="none" stroke="rgba(165, 243, 252, 0.4)" strokeWidth="1.4" />
        </g>

        {/* Mid-Left Eclipse Planet Near Growth Overview / Earth Gap */}
        <circle cx="645" cy="272" r="46" fill="url(#shadowPlanetGrad)" opacity="0.88" />

        {/* Subtle Silhouette Asteroids in Deep Space Corners */}
        <polygon points="105,695 148,682 170,710 138,735 98,722" fill="#0f172a" opacity="0.7" />
        <polygon points="1465,675 1515,660 1545,692 1512,724 1468,708" fill="#0f172a" opacity="0.72" />
      </svg>

      {/* Reflective Futuristic Metallic Deck Floor at Bottom */}
      <div className="absolute inset-x-0 bottom-0 h-56 hud-space-floor opacity-85" />
    </div>
  );
};
