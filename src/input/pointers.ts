export interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** A thumb is wide and drifts while it holds a pad, so a pad keeps hold of it this far outside its edge. */
const REACH = 26;

/** Index of the box nearest to the point, or -1 when none is within reach. */
export const padAt = (x: number, y: number, boxes: readonly Box[], reach = REACH): number => {
  let best = -1;
  let nearest = reach;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    const d = Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom));
    if (d < nearest || (d === 0 && best < 0)) {
      best = i;
      nearest = d;
    }
  }
  return best;
};

/** Which finger is on which pad. Every finger counts by its own `pointerId`, so any number can hold at once. No DOM. */
export class HeldPads<P> {
  private readonly fingers = new Map<number, P>();

  /** `pad` is null when the finger is on none. Returns true when something changed. */
  put(pointerId: number, pad: P | null): boolean {
    if ((this.fingers.get(pointerId) ?? null) === pad) return false;
    if (pad === null) this.fingers.delete(pointerId);
    else this.fingers.set(pointerId, pad);
    return true;
  }

  has(pad: P): boolean {
    for (const p of this.fingers.values()) if (p === pad) return true;
    return false;
  }

  all(): IterableIterator<P> {
    return this.fingers.values();
  }

  clear(): void {
    this.fingers.clear();
  }
}
