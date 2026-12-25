import { CustomBlending, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, OneFactor, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';
import { mulberry32 } from '@/core/math';
import { LAYER, setLayer } from '@/render/layers';
import { clock } from '@/render/shaders';
import { SUN_DIRECTION } from './sun';
import type { TerrainField } from './TerrainField';
import type { TrackPath } from './TrackPath';

const COUNT = 90;
const LENGTH = 27;

const vertexShader = /* glsl */ `
attribute vec4 aFoot; // where it meets the ground, width
uniform vec3 uSun;
varying vec2 vAt;
varying float vStrength;
varying float vSeed;
void main() {
  vec3 foot = aFoot.xyz;
  vec3 middle = foot + uSun * ${LENGTH.toFixed(1)} * 0.3;
  vec3 ray = middle - cameraPosition;
  float d = length(ray);
  ray /= d;
  // The card turns about the sun's direction to face the camera. Seen end-on it would be a line, so it fades.
  vec3 side = cross(uSun, ray);
  float tilt = length(side);
  side /= max(tilt, 0.001);
  vec3 p = foot + uSun * position.y * ${LENGTH.toFixed(1)} + side * position.x * aFoot.w * (0.75 + 0.5 * position.y);
  // Dust in the air scatters light mostly forwards: strongest when looking towards the sun.
  float towards = max(dot(ray, uSun), 0.0);
  vStrength = smoothstep(5.0, 18.0, d) * (1.0 - smoothstep(80.0, 150.0, d)) * smoothstep(0.08, 0.4, tilt) * (0.4 + 1.5 * towards * towards);
  vAt = vec2(position.x + 0.5, position.y);
  vSeed = fract(foot.x * 0.37 + foot.z * 0.71);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const fragmentShader = /* glsl */ `
uniform vec4 uClock;
varying vec2 vAt;
varying float vStrength;
varying float vSeed;
void main() {
  // Multisampling reads a little outside the card. A negative base gives NaN, and bloom turns one NaN into a black screen.
  vec2 at = clamp(vAt, 0.0, 1.0);
  float across = 1.0 - pow(abs(at.x * 2.0 - 1.0), 2.0);
  float streaks = 0.7 + 0.3 * sin(vAt.x * 17.0 + vSeed * 40.0) * sin(vAt.x * 7.0 + vSeed * 9.0 + uClock.x * 0.25);
  float along = smoothstep(0.0, 0.16, at.y) * pow(1.0 - at.y, 1.3);
  gl_FragColor = vec4(vec3(1.0, 0.86, 0.62) * 0.3 * across * across * streaks * along * vStrength, 0.0);
}`;

/**
 * Sunbeams through the canopy, as cards that turn to the camera. They stand where a ray from the sun gets
 * through to the ground but passes close by a few trees, which is where a gap in the forest is.
 */
export const createLightShafts = (path: TrackPath, terrain: TerrainField, trees: readonly { x: number; z: number }[]): Mesh => {
  const rand = mulberry32(4711);
  const foot = new Float32Array(COUNT * 4);
  const p = new Vector3();
  let n = 0;
  for (let tries = 0; n < COUNT && tries < 6000; tries++) {
    path.at(Math.floor(rand() * path.count), (rand() < 0.5 ? -1 : 1) * (4 + rand() * 13), 0, p);
    let blocked = false;
    let beside = 0;
    for (const t of trees) {
      // The canopy is between about 7 and 20 m up. Take the ray at half of that.
      const dx = t.x - p.x;
      const dz = t.z - p.z;
      if (Math.abs(dx) > 30 || Math.abs(dz) > 30) continue;
      const flat = Math.hypot(SUN_DIRECTION.x, SUN_DIRECTION.z);
      const ux = SUN_DIRECTION.x / flat;
      const uz = SUN_DIRECTION.z / flat;
      const along = dx * ux + dz * uz;
      if (along < 5 || along > 24) continue;
      const off = Math.abs(dx * uz - dz * ux);
      if (off < 1.3) blocked = true;
      else if (off < 5.5) beside++;
    }
    if (blocked || beside < 2) continue;
    foot.set([p.x, Math.max(terrain.heightAt(p.x, p.z), 0) - 0.2, p.z, 1.1 + rand() * 2.1], n++ * 4);
  }
  const g = new InstancedBufferGeometry();
  const card = new PlaneGeometry(1, 1).translate(0, 0.5, 0);
  g.setIndex(card.getIndex());
  g.setAttribute('position', card.getAttribute('position'));
  g.setAttribute('aFoot', new InstancedBufferAttribute(foot, 4));
  g.instanceCount = n;
  const mesh = setLayer(new Mesh(g, new ShaderMaterial({
    name: 'LightShafts', vertexShader, fragmentShader, transparent: true, depthWrite: false, side: DoubleSide,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor,
    uniforms: { uSun: { value: SUN_DIRECTION }, uClock: { value: clock } },
  })), LAYER.view);
  mesh.name = 'light-shafts';
  mesh.frustumCulled = false;
  mesh.renderOrder = 8;
  return mesh;
};
