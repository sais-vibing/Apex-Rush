/**
 * WORLD CONVENTION (every system relies on this; see claude.md):
 *   metres, seconds, radians. +Y up. A vehicle's forward is local +Z.
 *   Therefore the vehicle's RIGHT is local -X and its LEFT is +X.
 *   Positive yaw (about +Y) turns LEFT. Input `steer` is +1 = RIGHT.
 */
export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;
export const MPS_TO_MPH = 2.236936;

export const CAR = {
  wheelRadiusFront: 0.34,
  wheelRadiusRear: 0.355,
  /** Wheel hub positions in chassis space: FL, FR, RL, RR. */
  wheels: [
    { x: 0.83, z: 1.35 },
    { x: -0.83, z: 1.35 },
    { x: 0.81, z: -1.3 },
    { x: -0.81, z: -1.3 },
  ],
  wheelbase: 2.65,
  gears: 7,
  idleRpm: 1000,
  redlineRpm: 8600,
  maxRpm: 9000,
  /** Top road speed of each gear in m/s at redline. */
  gearTopSpeed: [22, 33, 45, 57, 69, 81, 96],
  /** Front wheel angle at full steering, radians. Shrinks with speed. */
  steerLock: (speed: number): number => 0.52 / (1 + Math.abs(speed) * 0.085),
  /** How far a wheel can move up into the arch and down out of it from where it rests, metres. */
  suspension: { up: 0.055, down: 0.05 },
  /** Steering wheel rotation at full lock, for the cockpit only. */
  steeringWheelLock: 1.7,
} as const;

/** Cars pass through each other for this long after being placed or reset, and until they no longer overlap. */
export const GHOST_SECONDS = 2;

export const TRACK = {
  roadHalfWidth: 6,
  shoulderHalfWidth: 9.4,
  railOffset: 8.3,
  /** Furthest the car's centre may get from the centre line before touching the rail. */
  carLimit: 7.15,
} as const;

export type QualityName = 'high' | 'medium' | 'low';

/** One shadow map: a square of `radius` metres each way, redrawn every `every` frames. */
export interface Cascade {
  readonly size: number;
  readonly radius: number;
  readonly every: number;
}

export interface TargetSize {
  readonly width: number;
  readonly height: number;
}

export interface Quality {
  readonly name: QualityName;
  readonly maxPixelRatio: number;
  readonly msaa: number;
  readonly nearShadow: Cascade;
  readonly farShadow: Cascade;
  readonly roadTexture: number;
  readonly sceneryDensity: number;
  readonly anisotropy: number;
  /** Puddles and what they reflect. null = dry road. */
  readonly puddles: TargetSize | null;
  /** The view behind the car, shared by all cockpit mirrors. null = they show the sky. */
  readonly mirror: TargetSize | null;
  /** Particles alive at once. */
  readonly particles: number;
  readonly lightShafts: boolean;
}

export const QUALITY: Record<QualityName, Quality> = {
  high: {
    name: 'high', maxPixelRatio: 1.5, msaa: 4, roadTexture: 1024, sceneryDensity: 1, anisotropy: 16,
    nearShadow: { size: 2048, radius: 21, every: 1 }, farShadow: { size: 2048, radius: 115, every: 2 },
    puddles: { width: 384, height: 192 }, mirror: { width: 768, height: 192 }, particles: 1024, lightShafts: true,
  },
  medium: {
    name: 'medium', maxPixelRatio: 1.25, msaa: 2, roadTexture: 1024, sceneryDensity: 0.7, anisotropy: 8,
    nearShadow: { size: 1536, radius: 21, every: 1 }, farShadow: { size: 1024, radius: 100, every: 2 },
    puddles: { width: 256, height: 128 }, mirror: { width: 512, height: 128 }, particles: 512, lightShafts: true,
  },
  low: {
    name: 'low', maxPixelRatio: 1, msaa: 0, roadTexture: 512, sceneryDensity: 0.45, anisotropy: 4,
    nearShadow: { size: 1024, radius: 18, every: 1 }, farShadow: { size: 1024, radius: 80, every: 3 },
    puddles: null, mirror: null, particles: 192, lightShafts: false,
  },
};

/**
 * `?q=` in the address wins, then the saved choice, then a guess for the first visit: "high" on computers, "low" on
 * phones and tablets, "medium" only on the few with a graphics chip known to be fast. `gpu` is asked only when needed.
 */
export const pickQuality = (search: string, saved: QualityName | null, coarsePointer: boolean, gpu: () => string = () => ''): Quality => {
  const q = new URLSearchParams(search).get('q');
  if (q === 'low' || q === 'medium' || q === 'high') return QUALITY[q];
  return QUALITY[saved ?? (!coarsePointer ? 'high' : isFastPhoneGpu(gpu()) ? 'medium' : 'low')];
};

/**
 * Flagship Android chips from 2022 on. Memory and core counts say little (mid-range phones have 8 GB and 8 cores too),
 * and iPhones only ever say "Apple GPU", so they start on low.
 */
export const isFastPhoneGpu = (name: string): boolean => /Adreno \(TM\) (7[4-9]\d|8[3-9]\d)|Immortalis|Xclipse 9[4-9]\d/i.test(name);
