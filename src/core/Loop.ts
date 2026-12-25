import { FIXED_DT, MAX_FRAME_DT } from './config';

/** Pure fixed-timestep accumulator, separate from requestAnimationFrame so it can be tested. */
export class FixedStepper {
  private accumulator = 0;

  constructor(
    /** `ahead` is when the state this step produces is fully on screen, in seconds from the current frame. */
    private readonly step: (dt: number, ahead: number) => void,
    private readonly dt = FIXED_DT,
  ) {}

  /** Runs due steps and returns the interpolation factor in [0, 1) for rendering. */
  advance(frameDt: number): number {
    this.accumulator += Math.min(Math.max(frameDt, 0), MAX_FRAME_DT);
    // The epsilon stops float drift from dropping a step on exact multiples.
    while (this.accumulator >= this.dt - 1e-9) {
      this.accumulator -= this.dt;
      this.step(this.dt, this.dt - this.accumulator); // rendering blends from the state before this one
    }
    this.accumulator = Math.max(0, this.accumulator);
    return this.accumulator / this.dt;
  }
}

export class Loop {
  private raf = 0;
  private last = 0;
  private readonly stepper: FixedStepper;

  constructor(
    /** `at` is the moment the new state is shown, on the same clock as `now` below. Sample other cars there. */
    step: (dt: number, at: number) => void,
    /** `now` is the display's frame time on the `performance.now()` clock, steadier than reading the clock mid-frame. */
    private readonly render: (alpha: number, dt: number, now: number) => void,
    /** Before the steps: read input devices. */
    private readonly begin: () => void,
  ) {
    this.stepper = new FixedStepper((dt, ahead) => step(dt, this.last + ahead * 1000));
  }

  start(): void {
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
  }

  private readonly tick = (now: number): void => {
    this.raf = requestAnimationFrame(this.tick);
    const dt = Math.max(0, (now - this.last) / 1000);
    this.last = now;
    this.begin();
    this.render(this.stepper.advance(dt), Math.min(dt, MAX_FRAME_DT), now);
  };
}
