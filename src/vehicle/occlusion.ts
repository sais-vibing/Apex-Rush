import { BufferAttribute, Matrix4, Vector3, type BufferGeometry, type Mesh, type Object3D } from 'three';
import { CAR } from '@/core/config';
import { smoothstep } from '@/core/math';
import { ARCH_RADIUS, deckHeight } from './carBody';

/** 0 = open sky, 1 = no light gets there. Positions are in chassis space. */
type Occlusion = (x: number, y: number, z: number) => number;

/** Darkness of the exterior: sills, wheel arches, the seam under the cabin, the recess at the tail. */
export const bodyOcclusion: Occlusion = (x, y, z) => {
  let open = 1 - 0.62 * smoothstep(0.5, 0.12, y);
  for (const [i, wheel] of CAR.wheels.entries()) {
    if (Math.sign(x) !== Math.sign(wheel.x) || Math.abs(x) < 0.45) continue;
    const d = Math.hypot(z - wheel.z, y - (i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear));
    open *= 1 - 0.7 * smoothstep(ARCH_RADIUS + 0.1, ARCH_RADIUS - 0.03, d);
  }
  if (z > -1.7 && z < 1.05 && Math.abs(x) < 0.84) open *= 1 - 0.4 * smoothstep(0.075, 0, Math.abs(y - deckHeight(z)));
  if (z < -2.23) open *= 1 - 0.35 * smoothstep(0.62, 0.9, Math.abs(x)) - 0.3 * smoothstep(0.6, 0.35, y);
  return 1 - open;
};

/** Darkness of the interior: footwells, under the dash, the roof lining, corners of the doors. */
export const cabinOcclusion: Occlusion = (x, y, z) => {
  let open = 1 - 0.88 * smoothstep(0.8, 0.36, y);
  open *= 1 - 0.55 * smoothstep(1.1, 1.22, y);
  if (z > 0.3) open *= 1 - 0.5 * smoothstep(0.77, 0.62, y);
  open *= 1 - 0.35 * smoothstep(0.7, 0.82, Math.abs(x)) * smoothstep(0.84, 0.7, y);
  return 1 - open;
};

/** Writes the `occlusion` attribute that materials with the VERTEX_AO define read. */
export const bakeOcclusion = (geometry: BufferGeometry, occlusion: Occlusion, toChassis = new Matrix4()): void => {
  const position = geometry.getAttribute('position');
  const p = new Vector3();
  const out = new Float32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).applyMatrix4(toChassis);
    out[i] = occlusion(p.x, p.y, p.z);
  }
  geometry.setAttribute('occlusion', new BufferAttribute(out, 1));
};

/** The same for every mesh below `root`, which must not have a parent yet. */
export const bakeTree = (root: Object3D, occlusion: Occlusion): void => {
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const { geometry } = o as Mesh;
    if (geometry && !geometry.hasAttribute('occlusion')) bakeOcclusion(geometry, occlusion, o.matrixWorld);
  });
};
