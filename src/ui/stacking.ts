/** A label on screen: bottom middle, size, and how far it has to move up. Pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  lift: number;
}

const GAP = 3;
/** In label heights. Anything pushed up further is better hidden. */
export const MAX_LIFT = 7;

/**
 * Sets `lift` so that no two boxes overlap. The first one never moves, and each next one goes up just
 * far enough to clear those before it. Hidden ones take no room.
 */
export const stackBoxes = (boxes: readonly Box[]): void => {
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]!;
    let y = box.y;
    // Moving clear of one box can run into another, so start over until nothing is in the way.
    for (let k = 0; k < i; k++) {
      const other = boxes[k]!;
      if (other.lift > MAX_LIFT * other.h) continue;
      const bottom = other.y - other.lift;
      const beside = Math.abs(box.x - other.x) >= (box.w + other.w) / 2 + GAP;
      if (beside || y - box.h >= bottom + GAP || y <= bottom - other.h - GAP + 0.01) continue;
      y = bottom - other.h - GAP;
      k = -1;
    }
    box.lift = box.y - y;
  }
};
