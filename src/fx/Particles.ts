import {
  BufferAttribute, CustomBlending, DataTexture, DynamicDrawUsage, InstancedBufferGeometry, InstancedInterleavedBuffer,
  InterleavedBufferAttribute, LinearFilter, LinearMipmapLinearFilter, Mesh, OneFactor, OneMinusSrcAlphaFactor, RepeatWrapping, ShaderMaterial,
  UniformsLib, UniformsUtils,
} from 'three';
import { clamp, smoothstep } from '@/core/math';
import { LAYER, setLayer } from '@/render/layers';
import { clock } from '@/render/shaders';
import { tileNoise } from '@/world/textures';

/** Smoke and dust are lit and cover what is behind them. Sparks and flames only add light. */
export const PUFF = 0;
export const SPARK = 1;
export const FLAME = 2;
export type ParticleKind = typeof PUFF | typeof SPARK | typeof FLAME;

/** Largest pool of any quality level. The buffer is made once and kept. */
export const MAX_PARTICLES = 1024;
const STRIDE = 16;
const DEAD = -1e6;

/** What emitters need. Tests pass a fake. Plain numbers, so spawning allocates nothing. */
export interface ParticleSink {
  spawn(
    kind: ParticleKind, x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, size: number, grown: number, r: number, g: number, b: number, alpha: number,
  ): void;
}

const vertexShader = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
attribute vec4 aStart; // position, time of birth
attribute vec4 aMove;  // velocity, lifetime
attribute vec4 aLook;  // size at birth, size at death, kind, random
attribute vec4 aTint;
uniform vec4 uClock;
#if NUM_DIR_LIGHT_SHADOWS > 1
  uniform sampler2DShadow directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];
  uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];
#endif
varying vec2 vAt;
varying vec4 vTint;
varying vec3 vKind; // kind, age 0..1, random
varying float vHeight;

void main() {
  float age = uClock.x - aStart.w;
  float t = age / aMove.w;
  if ( t < 0.0 || t >= 1.0 ) { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); return; }

  float kind = aLook.z;
  vec3 p = aStart.xyz;
  vec3 v = aMove.xyz;
  float size = mix( aLook.x, aLook.y, 1.0 - ( 1.0 - t ) * ( 1.0 - t ) );
  vec3 light = vec3( 1.0 );
  vec4 view;
  if ( kind == 1.0 ) {
    // Ballistic, with one bounce off the road and then a skid.
    const float g = 9.81;
    float land = ( v.y + sqrt( v.y * v.y + 2.0 * g * max( p.y, 0.0 ) ) ) / g;
    p.xz += v.xz * ( 1.0 - exp( -0.9 * age ) ) / 0.9;
    if ( age < land ) { p.y += v.y * age - 0.5 * g * age * age; v.y -= g * age; }
    else {
      float after = age - land;
      float up = 0.42 * ( g * land - v.y );
      p.y = max( 0.012, up * after - 0.5 * g * after * after );
      v.y = p.y > 0.013 ? up - g * after : 0.0;
    }
    view = viewMatrix * vec4( p, 1.0 );
    vec3 dir = mat3( viewMatrix ) * v;
    vec2 along = dot( dir.xy, dir.xy ) > 0.0001 ? normalize( dir.xy ) : vec2( 1.0, 0.0 );
    float trail = clamp( length( dir.xy ) * 0.028, 0.03, 0.55 );
    float thin = max( size, -view.z * 0.0011 ); // never thinner than about a pixel
    view.xy += along * position.x * trail + vec2( -along.y, along.x ) * position.y * thin;
  } else {
    p += v * ( kind == 0.0 ? ( 1.0 - exp( -2.4 * age ) ) / 2.4 : age );
    #if NUM_DIR_LIGHT_SHADOWS > 1
      if ( kind == 0.0 ) {
        // One shadow lookup per corner instead of per pixel: smoke is soft anyway.
        vec3 s = ( directionalShadowMatrix[ 0 ] * vec4( p, 1.0 ) ).xyz;
        vec3 w = ( directionalShadowMatrix[ 1 ] * vec4( p, 1.0 ) ).xyz;
        bool near = max( abs( s.x - 0.5 ), abs( s.y - 0.5 ) ) < 0.47;
        float sun = near ? texture( directionalShadowMap[ 0 ], s - vec3( 0.0, 0.0, 0.001 ) ) : texture( directionalShadowMap[ 1 ], w - vec3( 0.0, 0.0, 0.002 ) );
        light = vec3( 0.30, 0.34, 0.40 ) + vec3( 0.62, 0.56, 0.47 ) * sun;
      }
    #endif
    view = viewMatrix * vec4( p, 1.0 );
    size = min( size, -view.z * 0.5 );
    float turn = aLook.w * 6.283 + ( aLook.w - 0.5 ) * age * 2.0;
    vec2 q = position.xy * size;
    view.xy += vec2( q.x * cos( turn ) - q.y * sin( turn ), q.x * sin( turn ) + q.y * cos( turn ) );
  }

  vec4 mvPosition = view;
  vAt = position.xy;
  vKind = vec3( kind, t, aLook.w );
  vHeight = cameraPosition.y + dot( viewMatrix[ 1 ].xyz, view.xyz );
  // Right in front of the lens a puff would cover the whole screen.
  vTint = vec4( aTint.rgb * light, aTint.a * ( kind == 0.0 ? smoothstep( 1.0, 3.5, -view.z ) : 1.0 ) );
  gl_Position = projectionMatrix * view;
  #include <fog_vertex>
}`;

const fragmentShader = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform sampler2D uPuff;
varying vec2 vAt;
varying vec4 vTint;
varying vec3 vKind;
varying float vHeight;

void main() {
  float t = vKind.y;
  vec3 rgb;
  float cover = 0.0;
  if ( vKind.x == 0.0 ) {
    float puff = texture2D( uPuff, vAt + 0.5 ).r;
    // Thins out from the edges as it ages, and melts into the road instead of being cut off by it.
    float a = vTint.a * smoothstep( t * 0.5, t * 0.5 + 0.55, puff ) * ( 1.0 - t ) * min( t * 14.0, 1.0 ) * smoothstep( 0.0, 0.35, vHeight );
    if ( a < 0.004 ) discard;
    rgb = vTint.rgb * ( 0.82 + 0.3 * puff ) * a;
    cover = a;
  } else if ( vKind.x == 1.0 ) {
    float across = 1.0 - abs( vAt.y ) * 2.0;
    float tail = smoothstep( -0.5, 0.45, vAt.x );
    rgb = vTint.rgb * across * tail * ( 1.0 - t * t ) * vTint.a;
  } else {
    float puff = texture2D( uPuff, vAt + 0.5 ).r;
    rgb = mix( vTint.rgb, vTint.rgb * vec3( 1.0, 0.45, 0.2 ), t ) * puff * puff * ( 1.0 - t ) * vTint.a;
  }
  float haze = fogAmount();
  gl_FragColor = vec4( rgb * ( 1.0 - haze ) + fogTint() * haze * cover, cover );
}`;

/**
 * Every particle in the game: one buffer, one draw call. A particle is written once, when it is born; the
 * vertex shader works out where it is now. So a frame costs an upload of the new ones and nothing else.
 *
 * Premultiplied blending lets smoke (covers) and fire (adds) share the draw.
 */
export class Particles implements ParticleSink {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly data = new Float32Array(MAX_PARTICLES * STRIDE);
  private readonly buffer: InstancedInterleavedBuffer;
  /** Reused, because a new range object every frame would be garbage. */
  private readonly ranges = [{ start: 0, count: 0 }, { start: 0, count: 0 }];
  private next = 0;
  private fresh = 0;
  /** The next upload must be the whole buffer. */
  private whole = true;
  private limit = 0;

  constructor(limit: number) {
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.buffer = new InstancedInterleavedBuffer(this.data, STRIDE).setUsage(DynamicDrawUsage) as InstancedInterleavedBuffer;
    ['aStart', 'aMove', 'aLook', 'aTint'].forEach((name, i) => g.setAttribute(name, new InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    const material = new ShaderMaterial({
      name: 'Particles', vertexShader, fragmentShader, lights: true, fog: true, transparent: true, depthWrite: false,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: UniformsUtils.merge([UniformsLib.lights, UniformsLib.fog]),
    });
    material.uniforms.uClock = { value: clock };
    material.uniforms.uPuff = { value: puffTexture() };
    this.mesh = setLayer(new Mesh(g, material), LAYER.view);
    this.mesh.name = 'particles';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.setLimit(limit);
    this.clear();
  }

  setLimit(limit: number): void {
    this.limit = clamp(limit, 1, MAX_PARTICLES);
    this.mesh.geometry.instanceCount = this.limit;
    this.next = 0;
  }

  /** Overwrites the oldest one when the pool is full. */
  spawn(
    kind: ParticleKind, x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, size: number, grown: number, r: number, g: number, b: number, alpha: number,
  ): void {
    const { data } = this;
    const o = this.next * STRIDE;
    data[o] = x;
    data[o + 1] = y;
    data[o + 2] = z;
    data[o + 3] = clock[0]!;
    data[o + 4] = vx;
    data[o + 5] = vy;
    data[o + 6] = vz;
    data[o + 7] = life;
    data[o + 8] = size;
    data[o + 9] = grown;
    data[o + 10] = kind;
    data[o + 11] = Math.random();
    data[o + 12] = r;
    data[o + 13] = g;
    data[o + 14] = b;
    data[o + 15] = alpha;
    this.next = (this.next + 1) % this.limit;
    this.fresh = Math.min(this.fresh + 1, this.limit);
  }

  /** Call once per frame after spawning. Uploads the new particles only. */
  flush(): void {
    const { fresh, buffer } = this;
    if (fresh === 0 && !this.whole) return;
    buffer.updateRanges.length = 0;
    if (!this.whole) {
      const from = this.next - fresh;
      if (from >= 0) this.range(0, from, fresh);
      else {
        if (this.next > 0) this.range(0, 0, this.next); // a range of 0 would mean "everything" to WebGL
        this.range(1, from + this.limit, -from);
      }
    }
    this.fresh = 0;
    this.whole = false;
    buffer.needsUpdate = true;
  }

  clear(): void {
    this.data.fill(0);
    for (let i = 0; i < MAX_PARTICLES; i++) this.data[i * STRIDE + 3] = DEAD;
    this.fresh = this.next = 0;
    this.whole = true;
  }

  private range(slot: 0 | 1, first: number, count: number): void {
    const r = this.ranges[slot]!;
    r.start = first * STRIDE;
    r.count = count * STRIDE;
    this.buffer.updateRanges.push(r);
  }
}

/** A round, cloudy blob. */
const puffTexture = (): DataTexture => {
  const n = 128;
  const noise = tileNoise(n, n, 5, 5, 4, 61);
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const r = Math.hypot(x - n / 2 + 0.5, y - n / 2 + 0.5) / (n / 2);
      const v = smoothstep(1, 0.1, r + (noise[i]! - 0.5) * 0.85) * smoothstep(1, 0.8, r);
      data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v * 255;
      data[i * 4 + 3] = 255;
    }
  }
  const t = new DataTexture(data, n, n);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
};
