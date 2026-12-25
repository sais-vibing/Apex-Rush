import { BackSide, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, type Texture, type WebGLRenderer } from 'three';
import { HAZE, SUN_DIRECTION } from './sun';

const vertexShader = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0);
    gl_Position = p.xyww; // pinned to the far plane
  }`;

const fragmentShader = /* glsl */ `
  uniform vec3 uSun;
  uniform vec3 uHaze;
  uniform float uDisc;
  varying vec3 vDir;

  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
    return v;
  }

  void main() {
    vec3 d = normalize(vDir);
    float up = max(d.y, 0.0);
    vec3 zenith = vec3(0.10, 0.25, 0.56);
    vec3 col = mix(uHaze, zenith, pow(smoothstep(0.0, 0.75, up), 0.62));

    float sun = max(dot(d, uSun), 0.0);
    col += vec3(1.0, 0.78, 0.5) * (pow(sun, 10.0) * 0.10 + pow(sun, 90.0) * 0.18);

    // Clouds on a flat layer, fading out towards the horizon.
    vec2 cp = d.xz / (up + 0.16) * 1.25;
    float c = smoothstep(0.50, 0.82, fbm(cp + 3.7)) * smoothstep(0.03, 0.22, up);
    float shade = fbm(cp * 1.9 + 9.0);
    col = mix(col, mix(vec3(0.66, 0.72, 0.80), vec3(0.96, 0.95, 0.92), shade), c * 0.75);

    // Two ranges of far mountains, dissolving into haze.
    float az = atan(d.x, d.z);
    vec2 ring = vec2(cos(az), sin(az));
    float landward = (1.0 - smoothstep(-0.1, 0.75, ring.y));
    float far = 0.015 + (0.03 + 0.11 * fbm(ring * 4.0 + 20.0)) * landward;
    float near = 0.0 + (0.02 + 0.10 * fbm(ring * 7.0 + 50.0)) * landward;
    col = mix(col, mix(uHaze, vec3(0.20, 0.30, 0.38), 0.32), 1.0 - smoothstep(far - 0.002, far + 0.002, d.y));
    col = mix(col, mix(uHaze, vec3(0.12, 0.20, 0.20), 0.52), 1.0 - smoothstep(near - 0.002, near + 0.002, d.y));

    // Below the horizon only matters for the environment map.
    col = mix(col, vec3(0.17, 0.17, 0.14), (1.0 - smoothstep(-0.12, 0.0, d.y)) * (1.0 - uDisc));

    // Only the disc itself is bright enough to bloom.
    col += vec3(1.0, 0.86, 0.66) * 14.0 * smoothstep(0.99955, 0.9998, sun) * uDisc;
    gl_FragColor = vec4(col, 1.0);
  }`;

const createSkyMaterial = (disc: boolean): ShaderMaterial =>
  new ShaderMaterial({
    vertexShader,
    fragmentShader,
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { uSun: { value: SUN_DIRECTION }, uHaze: { value: HAZE }, uDisc: { value: disc ? 1 : 0 } },
  });

export const createSky = (): Mesh => {
  const sky = new Mesh(new SphereGeometry(1, 48, 24), createSkyMaterial(true));
  sky.name = 'sky';
  sky.frustumCulled = false;
  return sky;
};

/** Prefiltered sky for image-based lighting. Clearcoat paint looks like plastic without it. */
export const createEnvironment = (renderer: WebGLRenderer): Texture => {
  const scene = new Scene();
  const dome = new Mesh(new SphereGeometry(10, 48, 24), createSkyMaterial(false));
  dome.frustumCulled = false;
  scene.add(dome);
  const pmrem = new PMREMGenerator(renderer);
  const env = pmrem.fromScene(scene, 0, 0.1, 100).texture;
  pmrem.dispose();
  dome.geometry.dispose();
  dome.material.dispose();
  return env;
};
