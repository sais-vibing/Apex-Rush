import { Quaternion, Vector3 } from 'three';
import { lerp } from '@/core/math';

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number; // 0..1, backs up once stopped (see `Pedals`)
  steer: number; // -1 left .. +1 right
  handbrake: boolean;
  nitro: boolean;
  /** How fast steering builds up, 1 = normal. Keys and buttons are all or nothing, so this is what "sensitivity" can change. */
  steerRate: number;
  /** Steering comes from a stick, which the driver already moves smoothly: follow it closely and assist less. */
  analog: boolean;
}

export const neutralInput = (): VehicleInput => ({ throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false, steerRate: 1, analog: false });

export class WheelState {
  spin = 0; // radians, unwrapped
  steer = 0; // radians, +right
  /** Vertical hub offset in chassis space, caused by suspension travel. */
  offsetY = 0;
  /** How hard the tyre is sliding, 0 rolling .. 1 fully loose. For smoke, marks and squeal. */
  slip = 0;
  grounded = true;
}

/**
 * Everything rendering, HUD and networking need to know about a car.
 * `position` is on the ground under the chassis centre, NOT the centre of mass.
 */
export class VehicleState {
  readonly position = new Vector3();
  readonly quaternion = new Quaternion();
  readonly linearVelocity = new Vector3();
  readonly angularVelocity = new Vector3();
  readonly wheels = [new WheelState(), new WheelState(), new WheelState(), new WheelState()] as const;
  /** Heading without body pitch and roll. */
  yaw = 0;
  /** Signed forward speed, m/s. */
  speed = 0;
  /** Smoothed steering, -1..1, +right. */
  steer = 0;
  /** Power and brakes as the car applies them, not the pedals: brake pedal in reverse gear is `throttle`. */
  throttle = 0;
  brake = 0;
  handbrake = false;
  nitroActive = false;
  /** Remaining nitro, 0..1. */
  nitro = 1;
  rpm = 0;
  /** -1 reverse, 0 neutral, 1..n. */
  gear = 0;
  /** Angle between heading and travel, radians. Large while drifting. */
  slip = 0;

  // --- For effects and sound. Physics fills these in, nothing in the simulation reads them back. ---
  isDrifting = false;
  /** 0..1, combines slide angle and speed. */
  driftIntensity = 0;
  /** Newton seconds of the last hit, fading out over about a third of a second so no frame rate can miss it. */
  impactImpulse = 0;
  /** Goes up by one per new hit. Compare with the last value seen to start a one-shot effect. */
  impactCount = 0;
  /** World position of the last hit. */
  readonly impactPoint = new Vector3();
  /** The body is sliding along a rail or another car right now. */
  scraping = false;
  /** Wheels touching the ground, 0..4. */
  groundedWheels = 4;
  /** Height of the ground under the car. The body itself moves up and down on its springs. */
  groundY = 0;
  /** Just placed or reset: other cars pass through. */
  ghost = false;

  copy(s: VehicleState): this {
    return this.interpolate(s, s, 1);
  }

  /** Blend two snapshots. Used between fixed steps. */
  interpolate(a: VehicleState, b: VehicleState, t: number): this {
    this.position.lerpVectors(a.position, b.position, t);
    this.quaternion.slerpQuaternions(a.quaternion, b.quaternion, t);
    this.linearVelocity.lerpVectors(a.linearVelocity, b.linearVelocity, t);
    this.angularVelocity.lerpVectors(a.angularVelocity, b.angularVelocity, t);
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i]!;
      const wa = a.wheels[i]!;
      const wb = b.wheels[i]!;
      w.spin = lerp(wa.spin, wb.spin, t);
      w.steer = lerp(wa.steer, wb.steer, t);
      w.offsetY = lerp(wa.offsetY, wb.offsetY, t);
      w.slip = lerp(wa.slip, wb.slip, t);
      w.grounded = wb.grounded;
    }
    this.yaw = lerp(a.yaw, b.yaw, t); // yaw is kept unwrapped, so a plain lerp is safe
    this.speed = lerp(a.speed, b.speed, t);
    this.steer = lerp(a.steer, b.steer, t);
    this.throttle = lerp(a.throttle, b.throttle, t);
    this.brake = lerp(a.brake, b.brake, t);
    this.nitro = lerp(a.nitro, b.nitro, t);
    this.rpm = lerp(a.rpm, b.rpm, t);
    this.slip = lerp(a.slip, b.slip, t);
    this.gear = b.gear;
    this.handbrake = b.handbrake;
    this.nitroActive = b.nitroActive;
    this.isDrifting = b.isDrifting;
    this.driftIntensity = lerp(a.driftIntensity, b.driftIntensity, t);
    this.impactImpulse = b.impactImpulse;
    this.impactCount = b.impactCount;
    this.impactPoint.copy(b.impactPoint);
    this.scraping = b.scraping;
    this.groundedWheels = b.groundedWheels;
    this.groundY = lerp(a.groundY, b.groundY, t);
    this.ghost = b.ghost;
    return this;
  }
}

/** Where another car is at the end of the coming step. */
export interface CarPose {
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  /** Signed forward speed, m/s. */
  readonly speed: number;
}

/** Other players' cars as solid obstacles. */
export interface ITraffic {
  /** Call for every car before each step. Creates the obstacle on first use. `ghost` cars are passed through. */
  move(id: number, pose: CarPose, ghost: boolean, dt: number): void;
  remove(id: number): void;
}

/** The physics seam. Nothing outside `vehicle/` and `physics/` may depend on an implementation. */
export interface IVehicleController {
  readonly state: VehicleState;
  readonly traffic: ITraffic;
  /** The car is somewhere it can't drive out of. The game answers with a reset. */
  readonly lost: boolean;
  step(input: Readonly<VehicleInput>, dt: number): void;
  /** Puts the car at rest on the road. `ghostFor` seconds without contact with other cars. */
  reset(x: number, z: number, yaw: number, ghostFor?: number): void;
  dispose(): void;
}
