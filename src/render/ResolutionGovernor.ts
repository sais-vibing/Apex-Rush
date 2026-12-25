const TARGET = 1 / 60;
const WINDOW = 45; // frames per decision
const MIN_RATIO = 0.6;
const HOLD = 30; // decisions to wait after a drop turned out to be useless

/**
 * Trades render resolution for frame rate. Drops quickly when frames run long, and climbs back
 * cautiously: vsync hides spare GPU time, so going up is always a guess that may have to be undone.
 *
 * A drop that doesn't shorten frames is undone. Then something else is the limit (CPU, a 30 Hz
 * battery saver, a capped webview) and a blurry picture would buy nothing.
 */
export class ResolutionGovernor {
  pixelRatio: number;
  private readonly frames: number[] = [];
  private calm = 0;
  private patience = 6;
  private drop: { ratio: number; median: number } | null = null;
  private hold = 0;

  constructor(private max: number) {
    this.pixelRatio = max;
  }

  /** New ceiling after a quality change. Starts over, since old measurements no longer apply. */
  setMax(max: number): void {
    this.max = this.pixelRatio = max;
    this.frames.length = this.calm = this.hold = 0;
    this.patience = 6;
    this.drop = null;
  }

  /** Returns true when `pixelRatio` changed. */
  sample(dt: number): boolean {
    if (dt <= 0 || dt >= 0.1) return false; // tab switch or stall, says nothing about the GPU
    this.frames.push(dt);
    if (this.frames.length < WINDOW) return false;
    const median = this.frames.sort((a, b) => a - b)[WINDOW >> 1]!;
    this.frames.length = 0;

    const { drop } = this;
    this.drop = null;
    if (drop && median > drop.median * 0.93) {
      this.hold = HOLD;
      return this.set(drop.ratio);
    }
    if (this.hold > 0) {
      this.hold--;
      return false;
    }

    if (median > TARGET * 1.15) {
      this.drop = { ratio: this.pixelRatio, median };
      if (this.calm < 2 && this.pixelRatio < this.max) this.patience = Math.min(this.patience * 2, 48); // last climb failed
      this.calm = 0;
      return this.set(this.pixelRatio * Math.max(0.72, Math.sqrt((TARGET * 0.95) / median)));
    }
    if (++this.calm < this.patience) return false;
    this.calm = 0;
    return this.set(this.pixelRatio * 1.12);
  }

  private set(ratio: number): boolean {
    const next = Math.round(Math.min(this.max, Math.max(Math.min(MIN_RATIO, this.max), ratio)) * 20) / 20;
    if (next === this.pixelRatio) return false;
    this.pixelRatio = next;
    return true;
  }
}
