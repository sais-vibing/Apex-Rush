import type { TrackPath } from './TrackPath';

const FIRST_ROW = 10; // metres behind the start line
const ROW_GAP = 6;
const LANE = 2.7;

export interface GridSlot {
  x: number;
  z: number;
  yaw: number;
  /** Distance along the lap, for the lap timer. */
  s: number;
}

/** Staggered two-lane grid along the track. Slot 0 is pole. Neighbours in one lane are 12 m apart. */
export const gridSlot = (path: TrackPath, slot: number): GridSlot => {
  const back = FIRST_ROW + slot * ROW_GAP;
  const i = path.wrap(-Math.round((back * path.count) / path.length));
  const lateral = slot % 2 === 0 ? LANE : -LANE;
  // Same formula as TrackPath.at, without needing a Vector3.
  return { x: path.x[i]! - path.tz[i]! * lateral, z: path.z[i]! + path.tx[i]! * lateral, yaw: path.yawAt(i), s: (i * path.length) / path.count };
};
