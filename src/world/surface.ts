import { TRACK } from '@/core/config';
import { clamp, lerp } from '@/core/math';
import type { TrackPath } from './TrackPath';

/** One point of a cross-section: metres right of the centre line, and height. */
export interface ProfilePoint {
  lateral: number;
  y: number;
}

const { roadHalfWidth: road, shoulderHalfWidth: outer, railOffset } = TRACK;

/** Centre line to the outer edge. The road mesh, the verge mesh, the colliders and remote cars all use these heights. */
export const ROAD_PROFILE: readonly ProfilePoint[] = [{ lateral: 0, y: 0 }, { lateral: road, y: 0 }];
export const VERGE_PROFILE: readonly ProfilePoint[] = [
  { lateral: road, y: 0 }, { lateral: road + 0.25, y: -0.005 }, { lateral: road + 1.5, y: -0.02 }, { lateral: outer, y: -0.045 },
];
/** W-beam, bottom to top. `inset` is how far it sticks out towards the road. */
export const RAIL_BEAM = [
  { inset: 0, y: 0.44 }, { inset: 0.07, y: 0.49 }, { inset: 0.07, y: 0.55 }, { inset: 0, y: 0.6 }, { inset: 0.07, y: 0.65 }, { inset: 0.07, y: 0.71 }, { inset: 0, y: 0.76 },
] as const;
/** Lateral distance of the face a car can touch. */
export const RAIL_FACE = railOffset - Math.max(...RAIL_BEAM.map((p) => p.inset));

const SEGMENTS = [ROAD_PROFILE, VERGE_PROFILE].flatMap((p) => p.slice(1).map((b, i) => ({ a: p[i]!, b })));

/** Ground height at a distance from the centre line, inside the rails. */
export const surfaceHeight = (lateral: number): number => {
  const d = clamp(Math.abs(lateral), 0, outer);
  for (const { a, b } of SEGMENTS) if (d <= b.lateral) return lerp(a.y, b.y, (d - a.lateral) / (b.lateral - a.lateral));
  return SEGMENTS[SEGMENTS.length - 1]!.b.y;
};

export interface Sweep {
  position: Float32Array;
  index: number[];
}

/**
 * Sweeps a cross-section around the circuit, one row per path sample plus one that closes the loop.
 * Points run left to right for an upward-facing surface. Triangles wind counter-clockwise seen from
 * the front, which is what both three.js and Jolt treat as the solid side.
 */
export const sweep = (path: TrackPath, profile: readonly ProfilePoint[]): Sweep => {
  const cols = profile.length;
  const position = new Float32Array((path.count + 1) * cols * 3);
  const index: number[] = [];
  for (let i = 0; i <= path.count; i++) {
    const k = path.wrap(i);
    profile.forEach(({ lateral, y }, c) => {
      const v = i * cols + c;
      position[v * 3] = path.x[k]! - path.tz[k]! * lateral;
      position[v * 3 + 1] = y;
      position[v * 3 + 2] = path.z[k]! + path.tx[k]! * lateral;
      if (i < path.count && c < cols - 1) index.push(v, v + 1, v + cols, v + 1, v + cols + 1, v + cols);
    });
  }
  return { position, index };
};

/** The same profile on the other side of the road, reordered so it still faces up (or towards the road). */
export const mirrored = <T extends ProfilePoint>(profile: readonly T[]): T[] => profile.map((p) => ({ ...p, lateral: -p.lateral })).reverse();
