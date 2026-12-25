import {
  BufferAttribute, BufferGeometry, CustomBlending, DataTexture, Frustum, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, OneFactor,
  OneMinusSrcAlphaFactor, RepeatWrapping, ShaderMaterial, Sphere, UniformsLib, UniformsUtils, Vector3, type PerspectiveCamera, type Texture,
} from 'three';
import { TRACK } from '@/core/config';
import { mulberry32 } from '@/core/math';
import { LAYER } from '@/render/layers';
import { clock } from '@/render/shaders';
import { surfaceHeight } from './surface';
import { tileNoise } from './textures';
import type { TrackPath } from './TrackPath';

/** A wet stretch of road: where its middle is along the lap and across the road (+ = right), and its size in metres. */
export interface Patch {
  s: number;
  lateral: number;
  length: number;
  width: number;
}

/** Water runs to the inside of a corner and collects along the kerb line, so that is where most of it lies. */
export const PATCHES: readonly Patch[] = [
  { s: 26, lateral: -4.4, length: 20, width: 5 }, // seen from the grid, under the gantry
  { s: 74, lateral: 4.6, length: 26, width: 5 },
  { s: 205, lateral: -4.8, length: 22, width: 4.6 },
  { s: 330, lateral: 4.4, length: 26, width: 5.4 },
  { s: 478, lateral: 4.2, length: 30, width: 5.8 },
  { s: 604, lateral: 4.4, length: 26, width: 5.4 },
  { s: 752, lateral: 3.9, length: 34, width: 6.4 }, // tree shade across the road
  { s: 842, lateral: -4.3, length: 28, width: 5.6 },
  { s: 992, lateral: -3.8, length: 30, width: 6 },
  { s: 1112, lateral: 4.2, length: 28, width: 5.8 },
  { s: 1262, lateral: 4.4, length: 28, width: 5.4 },
  { s: 1410, lateral: 4.2, length: 26, width: 5.6 },
  { s: 1534, lateral: -4.3, length: 28, width: 5.6 },
  { s: 1648, lateral: 4.4, length: 22, width: 5 },
  { s: 1800, lateral: 4.5, length: 26, width: 5.2 },
  { s: 1925, lateral: -4.6, length: 24, width: 4.8 },
];

/** Beyond this a puddle is a few pixels: it shows the haze colour and the reflection isn't drawn. */
export const PUDDLE_REACH = 130;
const LIFT = 0.006;

/** The circle around each patch. */
export const patchBounds = (path: TrackPath, patches: readonly Patch[]): Sphere[] =>
  patches.map(({ s, lateral, length, width }) =>
    new Sphere(path.at(Math.round((s / path.length) * path.count), lateral, 0, new Vector3()), Math.hypot(length, width) / 2 + 1));

/** Tells whether a patch is close enough and in the picture. No allocation: it runs every frame. */
export class PuddleSight {
  private readonly frustum = new Frustum();
  private readonly m = new Matrix4();

  constructor(private readonly bounds: readonly Sphere[]) {}

  readonly any = (eye: PerspectiveCamera): boolean => {
    const { frustum, m, bounds } = this;
    frustum.setFromProjectionMatrix(m.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
    for (const b of bounds) {
      if (b.distanceToPoint(eye.position) < PUDDLE_REACH && frustum.intersectsSphere(b)) return true;
    }
    return false;
  };
}

const vertexShader = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
#include <shadowmap_pars_vertex>
attribute vec2 aAt; // place in the patch, -1..1 along and across
uniform mat4 uMirror;
varying vec2 vAt;
varying vec3 vWorld;
varying vec4 vMirror;
void main() {
  vec4 worldPosition = vec4(position, 1.0); // the mesh stays at the origin
  vec4 mvPosition = viewMatrix * worldPosition;
  gl_Position = projectionMatrix * mvPosition;
  vAt = aAt;
  vWorld = position;
  vMirror = uMirror * vec4(position.x, 0.0, position.z, 1.0);
  #include <shadowmap_vertex>
  #include <fog_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <common>
#include <packing>
#include <fog_pars_fragment>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
uniform vec4 uClock;
uniform sampler2D uNoise;      // r = clouds, g = cell edges, ba = ripple slope
uniform sampler2D uReflection;
uniform float uLive;           // 0 = no picture to reflect
varying vec2 vAt;
varying vec3 vWorld;
varying vec4 vMirror;

void main() {
  vec2 at = vWorld.xz;
  float clouds = texture2D(uNoise, at * 0.055).r * 0.7 + texture2D(uNoise, at * 0.21).r * 0.3;
  // How deep the water is: 1 in the middle, down to 0 on a ragged edge.
  vec2 e = clamp(abs(vAt), 0.0, 1.0);
  float inside = 1.0 - pow(pow(e.x, 3.0) + pow(e.y, 3.0), 0.333);
  float depth = inside * 1.5 + (clouds - 0.5) * 1.9 - 0.12;
  float damp = smoothstep(-0.02, 0.2, depth) * smoothstep(0.0, 0.12, inside);
  if (damp < 0.004) discard;
  float pool = smoothstep(0.24, 0.32, depth) * damp;

  vec3 toEye = cameraPosition - vWorld;
  float d = length(toEye);
  float grazing = 1.0 - clamp(toEye.y / d, 0.0, 1.0);
  float fresnel = 0.05 + 0.95 * pow(grazing, 4.0);

  // Ripples only on standing water. They shrink with distance, or far puddles would shimmer.
  float t = uClock.x;
  vec2 slope = texture2D(uNoise, at * 0.32 + vec2(t * 0.021, t * 0.013)).ba + texture2D(uNoise, at * 0.27 - vec2(t * 0.017, t * 0.024)).ba - 1.0;
  vec2 uv = vMirror.xy / max(vMirror.w, 0.001) + slope * vec2(0.02, 0.045) * pool / (1.0 + d * 0.05);
  // Wet asphalt is rough: the same picture, blurred. Standing water is nearly a mirror.
  vec3 seen = textureLod(uReflection, clamp(uv, 0.002, 0.998), mix(3.6, 0.3, pool)).rgb;
  vec3 haze = fogColor * 0.85;
  seen = mix(haze, seen, uLive * (1.0 - smoothstep(${(PUDDLE_REACH - 35).toFixed(1)}, ${(PUDDLE_REACH - 5).toFixed(1)}, d)));
  vec3 rgb = min(seen, vec3(4.0)) * fresnel * mix(0.3, 1.0, pool) * damp;

  // Light bent by the ripples, thrown on the shallow rim: two cell patterns drifting through each other.
  float sun = 1.0;
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 1
    sun = sunShadow();
  #endif
  float rim = smoothstep(0.02, 0.2, depth) * (1.0 - smoothstep(0.34, 0.75, depth)) * damp * (1.0 - smoothstep(25.0, 55.0, d));
  if (rim * sun > 0.003) {
    vec2 q = at * 0.23 + slope * 0.03;
    float a = texture2D(uNoise, q + vec2(t * 0.031, t * 0.012)).g;
    float b = texture2D(uNoise, q.yx * 1.27 - vec2(t * 0.019, t * 0.028)).g;
    rgb += vec3(1.0, 0.9, 0.7) * 0.6 * pow(min(a, b), 2.0) * rim * sun;
  }

  // What is left of the road under it: darker when wet, darker still under water.
  float cover = damp * mix(0.42, 0.62, pool);
  float fog = fogAmount();
  gl_FragColor = vec4(rgb * (1.0 - fog) + fogTint() * fog * cover, cover);
}`;

/** Every wet patch in one mesh and one draw call. */
export class Puddles {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  readonly sight: PuddleSight;

  /** `mirror` is PuddleReflection's matrix, kept by reference. */
  constructor(path: TrackPath, mirror: Matrix4) {
    this.sight = new PuddleSight(patchBounds(path, PATCHES));
    const material = new ShaderMaterial({
      name: 'Puddles', vertexShader, fragmentShader, lights: true, fog: true, transparent: true, depthWrite: false,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      uniforms: UniformsUtils.merge([UniformsLib.lights, UniformsLib.fog]),
    });
    Object.assign(material.uniforms, {
      uClock: { value: clock }, uNoise: { value: waterTexture() }, uReflection: { value: null }, uMirror: { value: mirror }, uLive: { value: 0 },
    });
    this.mesh = new Mesh(patchGeometry(path, PATCHES), material);
    this.mesh.name = 'puddles';
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1.5; // over the verge, under the cars' contact shadows
    this.mesh.layers.set(LAYER.view);
  }

  setReflection(texture: Texture | null): void {
    const { uReflection, uLive } = this.mesh.material.uniforms;
    uReflection!.value = texture;
    uLive!.value = texture ? 1 : 0;
  }
}

/** Strips that follow the road and its cross-section. */
export const patchGeometry = (path: TrackPath, patches: readonly Patch[]): BufferGeometry => {
  const position: number[] = [];
  const at: number[] = [];
  const index: number[] = [];
  const p = new Vector3();
  const spacing = path.length / path.count;
  const { roadHalfWidth: road } = TRACK;
  for (const { s, lateral, length, width } of patches) {
    const middle = Math.round(s / spacing);
    const half = Math.ceil(length / 2 / spacing);
    const lo = lateral - width / 2;
    const hi = lateral + width / 2;
    // Columns at the ends and wherever the cross-section bends in between.
    const cols = [lo, ...[-road - 0.25, -road, road, road + 0.25].filter((x) => x > lo && x < hi), hi];
    const base = position.length / 3;
    for (let row = -half; row <= half; row++) {
      cols.forEach((x, c) => {
        path.at(middle + row, x, surfaceHeight(x) + LIFT, p);
        position.push(p.x, p.y, p.z);
        at.push(row / half, ((x - lateral) / width) * 2);
        const v = base + (row + half) * cols.length + c;
        if (row < half && c < cols.length - 1) index.push(v, v + 1, v + cols.length, v + 1, v + cols.length + 1, v + cols.length);
      });
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  g.setAttribute('aAt', new BufferAttribute(new Float32Array(at), 2));
  g.setIndex(index);
  return g;
};

const waterTexture = (): DataTexture => {
  const n = 256;
  const clouds = tileNoise(n, n, 4, 4, 5, 71);
  const waves = tileNoise(n, n, 10, 10, 3, 72);
  const rand = mulberry32(73);
  // One cell centre per lattice square. The bright lines run where two centres are equally far away.
  const cells = 9;
  const jitter = Float32Array.from({ length: cells * cells * 2 }, () => 0.12 + rand() * 0.76);
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const u = (x / n) * cells;
      const v = (y / n) * cells;
      let first = 9;
      let second = 9;
      for (let cy = Math.floor(v) - 1; cy <= Math.floor(v) + 1; cy++) {
        for (let cx = Math.floor(u) - 1; cx <= Math.floor(u) + 1; cx++) {
          const k = (((cy + cells) % cells) * cells + ((cx + cells) % cells)) * 2;
          const d = Math.hypot(cx + jitter[k]! - u, cy + jitter[k + 1]! - v);
          if (d < first) [first, second] = [d, first];
          else if (d < second) second = d;
        }
      }
      const right = waves[y * n + ((x + 1) % n)]! - waves[i]!;
      const down = waves[((y + 1) % n) * n + x]! - waves[i]!;
      data[i * 4] = clouds[i]! * 255;
      data[i * 4 + 1] = Math.exp(-(second - first) * 5) * 255;
      data[i * 4 + 2] = Math.min(255, Math.max(0, 127.5 + right * 1900));
      data[i * 4 + 3] = Math.min(255, Math.max(0, 127.5 + down * 1900));
    }
  }
  const t = new DataTexture(data, n, n);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
};
