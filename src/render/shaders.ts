import * as THREE from 'three';

const PLANET_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const PLANET_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uTexture;
  uniform vec3 uRimColor;
  uniform float uDiscovered;
  uniform float uProbed;
  uniform float uSpin;
  uniform float uTime;

  varying vec2 vUv;

  void main() {
    vec2 centered = (vUv - 0.5) * 2.0;
    float r2 = dot(centered, centered);
    if (r2 > 1.0) {
      discard;
    }

    float r = sqrt(r2);
    float z = sqrt(max(0.0, 1.0 - r2));
    vec3 normal = normalize(vec3(centered.x, centered.y, z));

    // Gentle pseudo-spherical UV bulge + axial surface spin
    float c = cos(uSpin);
    float s = sin(uSpin);
    vec2 spun = vec2(centered.x * c - centered.y * s, centered.x * s + centered.y * c);
    vec2 surfUv = spun * (0.485 - 0.055 * r2) + 0.5;
    vec3 albedo = texture2D(uTexture, surfUv).rgb;

    // Warm sunset key light from upper-left
    vec3 sunDir = normalize(vec3(-0.62, 0.64, 0.45));
    float ndotl = dot(normal, sunDir);

    // Stepped lo-fi sunset bands
    float band1 = smoothstep(-0.22, -0.09, ndotl);
    float band2 = smoothstep(0.08, 0.21, ndotl);
    float band3 = smoothstep(0.45, 0.58, ndotl);

    float lightLevel = 0.16 + band1 * 0.34 + band2 * 0.30 + band3 * 0.24;
    vec3 shadowColor = vec3(0.085, 0.095, 0.155);
    vec3 warmTint = mix(vec3(0.88, 0.84, 0.92), vec3(1.06, 0.97, 0.88), band2);

    // Warm amber-terracotta sunset terminator glow
    float terminator = exp(-pow((ndotl + 0.03) * 4.6, 2.0));
    vec3 terminatorGlow = vec3(0.92, 0.50, 0.33) * terminator * 0.28;

    vec3 litSurface = mix(shadowColor, albedo * warmTint, lightLevel) + terminatorGlow * albedo;

    // Soft atmospheric Fresnel rim
    float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 2.5);
    float sunRimWeight = mix(0.28, 1.0, smoothstep(-0.35, 0.6, ndotl));
    float shimmer = 0.96 + 0.04 * sin(uTime * 1.4 + centered.x * 2.0);
    vec3 rimGlow = uRimColor * fresnel * sunRimWeight * 0.72 * shimmer;

    vec3 probedColor = litSurface + rimGlow;

    // Veiled state when discovered but not yet probed
    vec3 veilMist = vec3(0.19, 0.21, 0.29);
    float veilLuma = dot(probedColor, vec3(0.299, 0.587, 0.114));
    vec3 veiledColor = mix(vec3(veilLuma) * vec3(0.95, 0.90, 0.86), probedColor, 0.58);
    veiledColor = mix(veiledColor, veilMist, 0.32) + uRimColor * fresnel * sunRimWeight * 0.25;

    // Undiscovered misty dusk silhouette
    vec3 silhouette = vec3(0.10, 0.115, 0.175) + uRimColor * fresnel * 0.22;

    vec3 finalColor = mix(silhouette, veiledColor, clamp(uDiscovered, 0.0, 1.0));
    finalColor = mix(finalColor, probedColor, clamp(uDiscovered * uProbed, 0.0, 1.0));

    float edgeAlpha = 1.0 - smoothstep(0.965, 1.0, r);
    float stateAlpha = mix(0.90, 1.0, clamp(uDiscovered, 0.0, 1.0));
    gl_FragColor = vec4(finalColor, edgeAlpha * stateAlpha);
  }
`;

/**
 * Stepped warm sunset terminator & Fresnel rim ShaderMaterial for lo-fi planets.
 */
export function createLoFiPlanetMaterial(
  texture: THREE.CanvasTexture,
  rimColor: number,
  discovered: boolean,
  probed: boolean
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTexture: { value: texture },
      uRimColor: { value: new THREE.Color(rimColor) },
      uDiscovered: { value: discovered ? 1.0 : 0.0 },
      uProbed: { value: probed ? 1.0 : 0.0 },
      uSpin: { value: 0.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: PLANET_VERTEX_SHADER,
    fragmentShader: PLANET_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
  });
}

const FOG_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FOG_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uFogTex;
  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec4 fogSample = texture2D(uFogTex, vUv);
    if (fogSample.a < 0.01) {
      discard;
    }
    float grain = (hash12(vUv * 420.0) - 0.5) * 0.025;
    vec3 duskColor = fogSample.rgb + vec3(grain * 0.8, grain * 0.8, grain);
    gl_FragColor = vec4(duskColor, fogSample.a);
  }
`;

let fallbackFogTexture: THREE.DataTexture | null = null;

function getFallbackFogTexture(): THREE.DataTexture {
  if (!fallbackFogTexture) {
    const data = new Uint8Array([18, 21, 33, 224]);
    fallbackFogTexture = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    fallbackFogTexture.needsUpdate = true;
  }
  return fallbackFogTexture;
}

/**
 * Canvas-backed fog-of-war ShaderMaterial mapped across the world plane.
 * Uses subtle dusk grain for warmth while remaining 100% WebGL1/WebGL2 mobile-safe.
 */
export function createFogOverlayMaterial(fogTexture?: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uFogTex: { value: fogTexture ?? getFallbackFogTexture() },
    },
    vertexShader: FOG_VERTEX_SHADER,
    fragmentShader: FOG_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
  });
}
