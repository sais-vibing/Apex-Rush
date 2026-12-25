import type Jolt from 'jolt-physics/wasm';
import { finish } from './colliders';
import type { JoltModule } from './loadJolt';

/** Outline of the body seen from above, [z, half width], and its height. Rounded at the corners so rails turn the car instead of stopping it. */
const HULL_PLAN = [[-2.24, 0.8], [-1.95, 0.95], [-1.2, 1], [1.3, 1], [1.85, 0.92], [2.12, 0.74], [2.3, 0.45]] as const;
const HULL_BOTTOM = 0.2;
/** The widest band sits at the height of the centre of mass, so leaning on a rail doesn't tip the car. */
const HULL_WAIST = [0.4, 0.54] as const;
const HULL_TOP = 0.8;
const ROOF = [[-1.2, 0.5], [0.4, 0.55]] as const;
const ROOF_TOP = 1.17;

/** Convex outline of the car in chassis space. The caller owns one reference. */
export const carHull = (J: JoltModule): Jolt.Shape => {
  const settings = new J.ConvexHullShapeSettings();
  const p = new J.Vec3(0, 0, 0);
  const add = (z: number, half: number, y: number): void => {
    for (const side of [-1, 1]) {
      p.Set(half * side, y, z);
      settings.mPoints.push_back(p);
    }
  };
  for (const [z, half] of HULL_PLAN) {
    add(z, half * 0.96, HULL_BOTTOM);
    add(z, half, HULL_WAIST[0]);
    add(z, half, HULL_WAIST[1]);
    if (z < 1.6) add(z, half * 0.93, HULL_TOP);
  }
  for (const [z, half] of ROOF) add(z, half, ROOF_TOP);
  J.destroy(p);
  return finish(J, settings);
};
