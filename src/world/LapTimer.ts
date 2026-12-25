import type { TrackPath } from './TrackPath';

/** Counts laps from unwrapped distance, so reversing over the line can't farm laps. */
export class LapTimer {
  /** Unwrapped metres since the start line. Negative on the grid. */
  distance = 0;
  private lastS = 0;
  private lapStart = 0;
  completed = 0;
  private started = false;
  time = 0;
  best: number | null = null;

  constructor(private readonly path: TrackPath) {}

  get lap(): number {
    return this.completed + 1;
  }

  get lapTime(): number {
    return this.started ? this.time - this.lapStart : 0;
  }

  reset(s: number): void {
    this.lastS = s;
    this.distance = s > this.path.length / 2 ? s - this.path.length : s;
    this.lapStart = this.completed = this.time = 0;
    this.started = false;
    this.best = null;
  }

  update(s: number, dt: number): void {
    const half = this.path.length / 2;
    let d = s - this.lastS;
    if (d > half) d -= this.path.length;
    else if (d < -half) d += this.path.length;
    this.lastS = s;
    this.distance += d;
    if (!this.started && this.distance >= 0) this.started = true;
    if (!this.started) return;
    this.time += dt;
    if (this.distance >= (this.completed + 1) * this.path.length) {
      const lap = this.time - this.lapStart;
      this.best = this.best === null ? lap : Math.min(this.best, lap);
      this.lapStart = this.time;
      this.completed++;
    }
  }
}
