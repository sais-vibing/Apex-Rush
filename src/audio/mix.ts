import { CAR } from '@/core/config';
import { clamp } from '@/core/math';

/** What the numbers in `VehicleState` should sound like. Pure functions, all tuning in one place. */

/** Oscillator pitch: one engine cycle is two turns of the crank. */
export const cycleHz = (rpm: number): number => clamp(rpm, 700, CAR.maxRpm * 1.05) / 120;

/** 0 idling .. 1 at the limiter. */
export const revs = (rpm: number): number => clamp((rpm - CAR.idleRpm) / (CAR.maxRpm - CAR.idleRpm), 0, 1);

export interface EngineMix {
  /** How hard the engine is pushed into the distortion. */
  load: number;
  /** Low-pass corner, Hz. */
  cutoff: number;
  level: number;
}

/** `load` 0 coasting .. 1 full throttle. Writes into `out`, so it can run every frame. */
export const engineMix = (rpm: number, load: number, out: EngineMix): EngineMix => {
  const r = revs(rpm);
  out.load = 0.35 + 0.65 * load;
  out.cutoff = 420 + 1900 * r + load * (900 + 5200 * r * r);
  out.level = 0.13 + 0.42 * r + 0.45 * load * (0.55 + 0.45 * r);
  return out;
};

/** Tyre howl, 0..1. `slide` is the loosest tyre on the road. */
export const squealLevel = (slide: number, speed: number): number => clamp(slide, 0, 1) ** 1.3 * clamp((Math.abs(speed) - 3) / 10, 0, 1);

/** How loud a hit of this many newton seconds is, 0 for a brush. 14 000 is 10 m/s straight into a rail. */
export const hitLevel = (impulse: number): number => (impulse < 500 ? 0 : clamp(impulse / 14_000, 0.05, 1) ** 0.6);

/** Rivals further away than this are silent, metres. */
export const EARSHOT = 95;
export const rivalLevel = (distance: number): number => {
  const near = clamp(1 - distance / EARSHOT, 0, 1);
  return (near * near) / (1 + distance / 14);
};

/** Pitch change from cars moving apart (`apart` > 0) or together, m/s. */
export const doppler = (apart: number): number => 343 / (343 + clamp(apart, -90, 90));

/** Loudness is heard on a curve, so half way on the slider should sound half as loud. */
export const masterGain = (volume: number, muted: boolean): number => (muted ? 0 : clamp(volume, 0, 1) ** 2);
