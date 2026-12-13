export interface AtmosphereShaderUniformValues {
  readonly uGlowColorHex: string;
  readonly uIntensity: number;
  readonly uPower: number;
}

export const DEFAULT_ATMOSPHERE_SHADER_CONFIG: AtmosphereShaderUniformValues = {
  uGlowColorHex: '#22d3ee',
  uIntensity: 1.25,
  uPower: 1.85,
};

/**
 * Inline GLSL vertex shader for the outer backface atmospheric Fresnel rim shell.
 * Kept strictly in TypeScript so Vite bundles zero separate .vert/.frag files on Render.
 */
export const EARTH_ATMOSPHERE_VERTEX_SHADER = /* glsl */ `
varying vec3 vNormalView;
varying vec3 vViewDir;

void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vNormalView = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPosition.xyz);
  gl_Position = projectionMatrix * mvPosition;
}
`;

/**
 * Inline GLSL fragment shader producing a restrained cyan Fresnel rim corona
 * around Earth's silhouette without heavy bloom or post-processing passes.
 */
export const EARTH_ATMOSPHERE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uGlowColor;
uniform float uIntensity;
uniform float uPower;

varying vec3 vNormalView;
varying vec3 vViewDir;

void main() {
  float backRim = clamp(-dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
  float glow = pow(clamp(backRim * 2.35, 0.0, 1.0), uPower) * uIntensity;
  gl_FragColor = vec4(uGlowColor, glow);
}
`;
