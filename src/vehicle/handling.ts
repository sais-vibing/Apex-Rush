import { CAR } from '@/core/config';
import { clamp, damp, lerp, smoothstep } from '@/core/math';

/** How the Jolt car drives. All tuning lives here. Units: kg, m, s, N, radians unless noted. */
export const HANDLING = {
  mass: 1400,
  /** Above the ground point, in chassis space. Higher means more dive and roll. */
  centerOfMass: { y: 0.47, z: -0.06 },
  gravity: 9.81,

  // Suspension. The spring is set by how far the parked car sinks into it.
  staticSag: 0.05,
  dampingRatio: 0.42,
  /**
   * Part of the cornering force's lever over the ground that is cancelled, metres. This replaces anti-roll
   * bars: they keep the body flat but still let the inside wheels lift.
   */
  antiRollLever: 0.21,

  // Engine: `power` is reached near redline.
  power: 540_000,
  driveSplitFront: 0.35,
  /** Traction control: the most the engine may push, m/s^2. */
  maxDriveAccel: 12.5,
  brakeAccel: 14.5,
  brakeSplitFront: 0.62,
  handbrakeTorque: 2600,
  reverseSpeed: 11,
  dragPerMass: 0.00037, // 1/m
  rollingDecel: 0.9,
  /** Drag while leaning on a rail, 1/s. A brush costs nothing, but riding the rail round a corner is slower than driving it. */
  railScrub: 0.5,
  /** Downforce as a share of weight at 80 m/s. */
  downforceAt80: 0.55,

  nitroAccel: 7,
  nitroTopSpeed: 106,
  nitroSeconds: 4,
  nitroRefillSeconds: 14,

  /** Tyre grip by slip angle in degrees. The long flat tail is what makes slides catchable. */
  lateralGrip: [[0, 0], [1, 0.55], [2, 1.02], [3, 1.36], [4.5, 1.6], [7, 1.66], [12, 1.58], [25, 1.42], [90, 1.25]],
  longitudinalGrip: [[0, 0], [0.03, 0.9], [0.07, 1.65], [0.2, 1.55], [1, 1.35]],
  /** What the assists assume the tyres can do, m/s^2. */
  corneringAccel: 14.5,

  /** Rear grip left while the handbrake is on, and while a slide is held on the throttle. */
  driftGrip: 0.4,
  slideGrip: 0.74,
  /** Drift angle at full steering, on the handbrake and on the throttle. */
  handbrakeAngle: 0.72,
  slideAngle: 0.52,
  /** Largest front wheel angle, reached only when counter-steering out of a slide. */
  maxWheelAngle: 0.62,
} as const;

/** Front wheel angle for the driver's steering alone: sharp when slow, calm when fast. */
export const steerAngle = (steer: number, speed: number): number => steer * CAR.steerLock(speed);

/**
 * Turns the front wheels towards where the car is actually going once it slides. Subtle on a stick,
 * stronger on keys and buttons, which can only ask for full lock.
 */
export const counterSteer = (slip: number, speed: number, analog: boolean): number => {
  const active = smoothstep(0.05, 0.16, Math.abs(slip)) * smoothstep(5, 12, speed);
  return slip * active * (analog ? 0.45 : 0.8);
};

/** Rear grip multiplier over time: gone quickly with the handbrake, back gradually so the car doesn't snap straight. */
export const nextRearGrip = (grip: number, handbrake: boolean, holding: boolean, dt: number): number => {
  if (handbrake) return damp(grip, HANDLING.driftGrip, 14, dt);
  const target = holding ? HANDLING.slideGrip : 1;
  return damp(grip, target, target > grip ? 2.6 : 5, dt);
};

/** Yaw rate a car with full grip would have, + = left. Used by stability control. */
export const wantedYawRate = (steer: number, speed: number): number => {
  const limit = HANDLING.corneringAccel / Math.max(Math.abs(speed), 5);
  return clamp((-speed * Math.tan(steerAngle(steer, speed))) / CAR.wheelbase, -limit, limit);
};

export const nextNitro = (nitro: number, active: boolean, held: boolean, dt: number): number =>
  clamp(nitro + (active ? -dt / HANDLING.nitroSeconds : held ? 0 : dt / HANDLING.nitroRefillSeconds), 0, 1);

/** 0..1 for effects. */
export const driftIntensity = (slip: number, speed: number): number => smoothstep(0.1, 0.6, Math.abs(slip)) * smoothstep(4, 16, speed);

/** Total gear ratio that puts a wheel at the gear's top road speed when the engine is at redline. */
export const gearRatios = (): number[] => {
  const radius = lerp(CAR.wheelRadiusFront, CAR.wheelRadiusRear, 0.5);
  return CAR.gearTopSpeed.map((top) => ((CAR.redlineRpm * Math.PI) / 30 / top) * radius);
};

/** The gear a car is most likely in, for other players' cars. Same thresholds as the player's gearbox. */
export const gearAt = (speed: number, gear: number): number => {
  if (speed < 0.3) return speed < -0.3 ? -1 : 0;
  const tops = CAR.gearTopSpeed;
  let g = clamp(gear, 1, CAR.gears);
  while (g < CAR.gears && speed > tops[g - 1]! * 0.97) g++;
  while (g > 1 && speed < tops[g - 2]! * 0.72) g--;
  return g;
};

/** Engine speed that goes with a road speed in that gear, for other players' cars: only their speed is sent. */
export const rpmAt = (speed: number, gear: number): number =>
  clamp((Math.abs(speed) / CAR.gearTopSpeed[Math.max(gear, 1) - 1]!) * CAR.redlineRpm, CAR.idleRpm, CAR.maxRpm);

/** Less than this counts as a foot resting on the pedal. */
const PEDAL_ON = 0.05;
/** Slower than this counts as standing, m/s. */
const STANDSTILL = 0.5;
/** Rolling backwards, the gas brakes until the car is this slow, m/s. */
const GAS_TAKES_OVER = 0.3;
/** After braking to a stop the brake has to stay down this long before the car backs up, or every stop would end in reverse. */
const REVERSE_HOLD_S = 0.15;

/**
 * Two pedals, three jobs: gas drives forward, brake stops and then backs up. Whichever way the car rolls,
 * the pedal for the other way brakes first. Both controllers use this, and only `power` may reach an engine:
 * a gearbox in reverse turns any gas into more speed backwards.
 */
export class Pedals {
  /** Reverse gear is in. */
  reverse = false;
  /** 0..1, pushes in the direction of the gear. */
  power = 0;
  brake = 0;
  private hold = 0;

  /** `v` is the signed forward speed. */
  update(v: number, throttle: number, brake: number, dt: number): void {
    const gas = throttle > PEDAL_ON;
    const stop = brake > PEDAL_ON;
    this.power = 0;
    this.brake = brake;
    if (v > STANDSTILL) {
      this.reverse = false;
      this.power = throttle;
      this.hold = stop ? REVERSE_HOLD_S : 0;
    } else if (gas) {
      this.hold = 0;
      if (v < -GAS_TAKES_OVER) this.brake = Math.max(throttle, brake);
      else {
        this.reverse = false;
        this.power = throttle;
      }
    } else if (!stop) {
      this.hold = 0;
      if (v >= -STANDSTILL) this.reverse = false;
    } else if (this.hold > 0 && v >= -STANDSTILL) this.hold -= dt;
    else {
      this.hold = 0;
      this.reverse = true;
      this.power = brake;
      this.brake = 0;
    }
  }

  reset(): void {
    this.reverse = false;
    this.power = this.brake = this.hold = 0;
  }
}
