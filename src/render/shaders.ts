import { ShaderChunk, ShaderLib } from 'three';
import { SUN_DIRECTION } from '@/world/sun';

/**
 * Every change this game makes to three.js' own shaders, in one place. Importing the file applies it,
 * which must happen before the first frame. Materials opt in to a feature through `defines`:
 *
 *   FOLIAGE    wrap light and light shining through, normals kept as modelled on both sides
 *   RIM_LIGHT  bright silhouette edge
 *   VERTEX_AO  baked occlusion from the `occlusion` attribute (0 = open, so a missing attribute is harmless)
 *   SWAY       cloth in the wind, held where uv.x is 0
 *   CROWD      people: instance colour on the shirt only (color.a), arms (uv.x) wave
 *
 * Shadow cascades and height fog apply to everything.
 */

/** x = effects clock in seconds. Uniform clones keep typed arrays by reference, so one write reaches every material. */
export const clock = new Float32Array(4);

type Chunk = keyof typeof ShaderChunk;
const chunks = ShaderChunk as Record<string, string>;

const patch = (name: Chunk, change: (source: string) => string): void => {
  const before = chunks[name]!;
  const after = change(before);
  if (after === before) throw new Error(`three.js changed its "${name}" shader. Update src/render/shaders.ts`);
  chunks[name] = after;
};
const append = (name: Chunk, code: string): void => patch(name, (s) => `${s}\n${code}`);

const glsl = (n: number): string => n.toFixed(5);
const SUN = `vec3(${glsl(SUN_DIRECTION.x)}, ${glsl(SUN_DIRECTION.y)}, ${glsl(SUN_DIRECTION.z)})`;

// --- Fog: exponential with distance, plus a ground mist that thins out with height. ---------------

chunks.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying vec3 vFogRay; // camera to vertex, in world axes
#endif`;
chunks.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogRay = mvPosition.xyz * mat3(viewMatrix);
#endif`;
chunks.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform float fogDensity;
  varying vec3 vFogRay;

  float fogAmount() {
    float d2 = dot(vFogRay, vFogRay);
    // Mist density is exp(-height * falloff), integrated exactly along the ray.
    float k = clamp(vFogRay.y * 0.085, -5.0, 20.0);
    float column = abs(k) > 0.001 ? (1.0 - exp(-k)) / k : 1.0;
    float mist = 0.0026 * exp(-0.085 * clamp(cameraPosition.y, -10.0, 60.0)) * column * max(sqrt(d2) - 12.0, 0.0);
    return 1.0 - exp(-fogDensity * fogDensity * d2 - mist);
  }
  // Warmer towards the sun, by the same amount as the sky behind it.
  vec3 fogTint() {
    float sun = max(dot(normalize(vFogRay), ${SUN}), 0.0);
    return fogColor + vec3(1.0, 0.78, 0.5) * 0.1 * pow(sun, 10.0);
  }
#endif`;
chunks.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogTint(), fogAmount());
#endif`;

// --- Shadows: two maps, see SunLight. Picked by position, so mirrors and puddles get them right too. ---

const CASCADES = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1
  /** 0 in shadow .. 1 in the sun. */
  float sunShadow() {
    vec2 n = abs( vDirectionalShadowCoord[ 0 ].xy - 0.5 ) * 2.0;
    vec2 f = abs( vDirectionalShadowCoord[ 1 ].xy - 0.5 ) * 2.0;
    float leaveNear = smoothstep( 0.82, 0.97, max( n.x, n.y ) );
    float shade = 1.0;
    if ( leaveNear < 1.0 ) {
      DirectionalLightShadow s = directionalLightShadows[ 0 ];
      shade = getShadow( directionalShadowMap[ 0 ], s.shadowMapSize, s.shadowIntensity, s.shadowBias, s.shadowRadius, vDirectionalShadowCoord[ 0 ] );
    }
    if ( leaveNear > 0.0 ) {
      DirectionalLightShadow s = directionalLightShadows[ 1 ];
      float far = getShadow( directionalShadowMap[ 1 ], s.shadowMapSize, s.shadowIntensity, s.shadowBias, s.shadowRadius, vDirectionalShadowCoord[ 1 ] );
      shade = mix( shade, mix( far, 1.0, smoothstep( 0.85, 0.98, max( f.x, f.y ) ) ), leaveNear );
    }
    return shade;
  }
#endif`;
append('shadowmap_pars_fragment', CASCADES);

const SUN_LIGHT = /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )
  // Light 0 is the sun. Light 1 exists only to own the far shadow map.
  getDirectionalLightInfo( directionalLights[ 0 ], directLight );
  float sunlit = 1.0;
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1
    if ( receiveShadow ) sunlit = sunShadow();
  #endif
  vec3 sunColor = directLight.color;
  directLight.color *= sunlit;
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  // A glint on glass or paint can be 50 times white, and bloom would turn it into a floodlight.
  reflectedLight.directSpecular = min( reflectedLight.directSpecular, vec3( 2.0 ) );
  #ifdef USE_CLEARCOAT
    clearcoatSpecularDirect = min( clearcoatSpecularDirect, vec3( 2.0 ) );
  #endif
  #ifdef FOLIAGE
  {
    float facing = dot( geometryNormal, directLight.direction );
    float wrap = saturate( ( facing + 0.6 ) / 1.6 ) - saturate( facing );
    float through = pow( saturate( dot( geometryViewDir, -directLight.direction ) ), 3.0 );
    // A canopy shadows itself, but light still bounces around inside it.
    float reach = mix( 0.3, 1.0, sunlit );
    reflectedLight.directDiffuse += sunColor * BRDF_Lambert( material.diffuseContribution ) * reach
      * ( wrap * 0.55 + ( 0.12 + through * FOLIAGE ) * vec3( 1.1, 1.0, 0.42 ) );
  }
  #endif
#endif
`;
patch('lights_fragment_begin', (s) => {
  const from = s.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
  const to = s.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )');
  return from > 0 && to > from ? s.slice(0, from) + SUN_LIGHT + s.slice(to) : s;
});

// --- Opt-in features. --------------------------------------------------------------------------------

append('normal_fragment_begin', /* glsl */ `
#ifdef FOLIAGE
  normal = normalize( vNormal ); // the cards fake a volume, so their backs must not flip it
#endif`);

append('opaque_fragment', /* glsl */ `
#ifdef RIM_LIGHT
{
  float edge = pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 3.0 );
  float up = transformNormalByInverseViewMatrix( geometryNormal, viewMatrix ).y;
  gl_FragColor.rgb += RIM_LIGHT * edge * smoothstep( -0.35, 0.6, up );
}
#endif`);

append('color_pars_vertex', /* glsl */ `
#ifdef VERTEX_AO
  attribute float occlusion;
  varying float vOcclusion;
#endif
#if defined( SWAY ) || defined( CROWD )
  uniform vec4 uClock;
#endif`);
append('color_vertex', /* glsl */ `
#ifdef VERTEX_AO
  vOcclusion = occlusion;
#endif
#ifdef CROWD
  // Skin, hair and trousers differ from person to person too.
  float tone = fract( sin( dot( instanceMatrix[ 3 ].xz, vec2( 39.3468, 11.135 ) ) ) * 24634.6345 );
  vColor.rgb = mix( color.rgb * mix( 0.35, 1.25, tone ), instanceColor.rgb, color.a );
#endif`);
append('color_pars_fragment', /* glsl */ `
#ifdef VERTEX_AO
  varying float vOcclusion;
#endif`);
append('aomap_fragment', /* glsl */ `
#ifdef VERTEX_AO
{
  float open = 1.0 - vOcclusion;
  reflectedLight.indirectDiffuse *= open;
  reflectedLight.indirectSpecular *= open;
  reflectedLight.directDiffuse *= mix( 1.0, open, 0.4 );
  clearcoatSpecularIndirect *= open;
}
#endif`);

append('beginnormal_vertex', /* glsl */ `
#ifdef SWAY
  objectNormal.x -= cos( uClock.x * 3.4 + instanceMatrix[ 3 ].x * 0.37 + instanceMatrix[ 3 ].z * 0.23 + position.y * 1.3 - uv.x * 3.0 ) * 0.7 * uv.x;
#endif`);

append('begin_vertex', /* glsl */ `
#ifdef SWAY
{
  float phase = uClock.x * 3.4 + instanceMatrix[ 3 ].x * 0.37 + instanceMatrix[ 3 ].z * 0.23;
  float loose = uv.x * uv.x;
  transformed.z += ( sin( phase + position.y * 1.3 - uv.x * 3.0 ) * 0.17 + sin( phase * 2.3 + position.y * 2.9 ) * 0.05 ) * loose;
  transformed.x += sin( phase * 0.8 ) * 0.03 * loose;
}
#endif
#ifdef CROWD
{
  float who = fract( sin( dot( instanceMatrix[ 3 ].xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  float beat = uClock.x * ( 4.0 + who * 4.0 ) + who * 40.0;
  float keen = step( 0.35, who );
  // The calm ones let their arms hang: half a turn about the shoulders, which keeps the triangles facing out.
  if ( uv.x > 0.0 && keen < 0.5 ) transformed = vec3( position.x * 0.78, 2.72 - position.y, -position.z );
  transformed.y += abs( sin( beat ) ) * 0.07 * keen;
  transformed.x += sin( beat * 1.3 ) * 0.16 * uv.x * ( position.y - 1.35 ) * keen;
}
#endif`);

(ShaderLib.physical as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms.uClock = { value: clock };
