import { Euler } from 'three';
import { CAR, TRACK } from '@/core/config';
import { approach, clamp, damp } from '@/core/math';
import type { TrackPath } from '@/world/TrackPath';
import { driftIntensity, HANDLING, Pedals } from './handling';
import { VehicleState, type ITraffic, type IVehicleController, type VehicleInput } from './types';

const GRIP = 15; // lateral m/s^2 before the tyres let go
const BRAKE = 13;
const POWER = 300; // engine power / mass, W/kg
const DRAG = 0.00037;
const NITRO_ACCEL = 7;
const euler = new Euler(0, 0, 0, 'YXZ');

/**
 * Arcade stand-in for Jolt: a bicycle model with a grip limit, gearbox, nitro and rail contact.
 * Used when the WASM engine can't load, and with `?physics=mock` for comparison. Cars pass through each other.
 */
export class MockVehicleController implements IVehicleController {
  readonly state = new VehicleState();
  readonly traffic: ITraffic = { move() {}, remove() {} };
  readonly lost = false;
  private readonly pedals = new Pedals();
  private lateral = 0; // sideways velocity, +right
  private yawRate = 0;
  private pitch = 0;
  private roll = 0;
  private shiftTimer = 0;
  private pathIndex = -1;

  constructor(private readonly path: TrackPath) {}

  reset(x: number, z: number, yaw: number): void {
    const s = this.state;
    s.copy(new VehicleState());
    s.position.set(x, 0, z);
    s.yaw = yaw;
    s.quaternion.setFromEuler(euler.set(0, yaw, 0));
    s.rpm = CAR.idleRpm;
    this.lateral = this.yawRate = this.pitch = this.roll = this.shiftTimer = 0;
    this.pathIndex = -1;
    this.pedals.reset();
  }

  dispose(): void {}

  step(input: Readonly<VehicleInput>, dt: number): void {
    const s = this.state;
    const prevSpeed = s.speed;
    let v = s.speed;

    // --- Longitudinal -----------------------------------------------------
    const { pedals } = this;
    pedals.update(v, input.throttle, input.brake, dt);
    const gas = pedals.reverse ? 0 : pedals.power;
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    s.nitroActive = input.nitro && s.nitro > 0.01 && gas > 0 && v > 3;
    s.nitro = clamp(s.nitro + (s.nitroActive ? -dt / 4 : input.nitro ? 0 : dt / 14), 0, 1);

    const drive = this.shiftTimer > 0 ? 0.25 : 1;
    v += gas * drive * Math.min(9.5, POWER / Math.max(v, 1)) * dt;
    if (s.nitroActive) v += NITRO_ACCEL * Math.max(0, 1 - v / 112) * dt;
    if (pedals.reverse && v > -HANDLING.reverseSpeed) v = Math.max(v - 5 * pedals.power * dt, -HANDLING.reverseSpeed);
    v = approach(v, 0, pedals.brake * BRAKE * dt);
    if (input.handbrake) v = approach(v, 0, 5 * dt);
    v -= DRAG * v * Math.abs(v) * dt;
    v = approach(v, 0, (gas > 0 ? 0.1 : 1.4) * dt); // rolling and engine braking

    // --- Steering ---------------------------------------------------------
    s.steer = damp(s.steer, input.steer, input.steer === 0 ? 9 : 5.5 * input.steerRate, dt);
    const wheelAngle = s.steer * CAR.steerLock(v);
    const gripRate = GRIP / Math.max(Math.abs(v), 4);
    let targetYawRate = (-v * Math.tan(wheelAngle)) / CAR.wheelbase; // steer right = negative yaw
    targetYawRate = clamp(targetYawRate, -gripRate, gripRate);
    if (input.handbrake && v > 6) targetYawRate *= 1.9;
    this.yawRate = damp(this.yawRate, targetYawRate, input.handbrake ? 5 : 9, dt);

    // Rotating the car leaves its momentum behind, which shows up as sideways velocity.
    const turn = this.yawRate * dt;
    s.yaw += turn;
    const c = Math.cos(turn);
    const sn = Math.sin(turn);
    const forward = v * c - this.lateral * sn;
    this.lateral = this.lateral * c + v * sn;
    const speedBefore = Math.hypot(forward, this.lateral);
    this.lateral = damp(this.lateral, 0, input.handbrake ? 1.3 : 7.5, dt);
    // Grip turns most of the sideways speed back into forward speed instead of deleting it.
    const recovered = Math.sqrt(Math.max(0, speedBefore ** 2 - this.lateral ** 2));
    v = Math.sign(forward) * (Math.abs(forward) + (recovered - Math.abs(forward)) * 0.8);

    // --- Integrate --------------------------------------------------------
    const fx = Math.sin(s.yaw);
    const fz = Math.cos(s.yaw);
    s.linearVelocity.set(fx * v - fz * this.lateral, 0, fz * v + fx * this.lateral); // right = (-fz, fx)
    s.position.addScaledVector(s.linearVelocity, dt);
    s.impactImpulse = approach(s.impactImpulse, 0, Math.max(s.impactImpulse, 600) * 6 * dt);
    s.scraping = false;
    v = this.collideWithRail(v);

    s.speed = v;
    s.slip = Math.abs(v) > 2 ? Math.atan2(this.lateral, Math.abs(v)) : 0;
    s.driftIntensity = driftIntensity(s.slip, v);
    s.isDrifting = s.driftIntensity > 0.1;
    s.throttle = pedals.power;
    s.brake = pedals.brake;
    s.handbrake = input.handbrake;
    s.angularVelocity.set(0, this.yawRate, 0);
    this.updateGearbox(dt);
    this.updateBody((v - prevSpeed) / dt, wheelAngle, dt);
  }

  private collideWithRail(v: number): number {
    const s = this.state;
    const hit = this.path.nearest(s.position.x, s.position.z, this.pathIndex);
    this.pathIndex = hit.index;
    const over = Math.abs(hit.lateral) - TRACK.carLimit;
    if (over <= 0) return v;

    const side = Math.sign(hit.lateral);
    s.scraping = Math.abs(v) > 2;
    s.position.x -= hit.rx * side * over;
    s.position.z -= hit.rz * side * over;
    const vn = (s.linearVelocity.x * hit.rx + s.linearVelocity.z * hit.rz) * side;
    if (vn <= 0) return v;
    const impulse = vn * HANDLING.mass;
    if (vn > 1.5 && impulse > s.impactImpulse * 1.2) {
      s.impactCount++;
      s.impactImpulse = impulse;
      s.impactPoint.set(s.position.x + hit.rx * side, 0.5, s.position.z + hit.rz * side);
    }

    // Cancel the velocity into the rail, bounce a little, scrub speed, nudge the nose along the rail.
    s.linearVelocity.x -= hit.rx * side * vn * 1.25;
    s.linearVelocity.z -= hit.rz * side * vn * 1.25;
    s.linearVelocity.multiplyScalar(1 - Math.min(0.3, vn * 0.02));
    const fx = Math.sin(s.yaw);
    const fz = Math.cos(s.yaw);
    const facing = Math.sign(fx * hit.tx + fz * hit.tz) || 1;
    const nose = (fx * hit.rx + fz * hit.rz) * side; // > 0 when pointing at the rail
    if (nose > 0) s.yaw += side * facing * Math.min(nose, 0.06);
    this.lateral = -s.linearVelocity.x * fz + s.linearVelocity.z * fx;
    return s.linearVelocity.x * fx + s.linearVelocity.z * fz;
  }

  private updateGearbox(dt: number): void {
    const s = this.state;
    const speed = Math.abs(s.speed);
    const tops = CAR.gearTopSpeed;
    if (this.pedals.reverse || s.speed < -0.3) s.gear = -1;
    else if (speed < 0.3 && s.throttle === 0) s.gear = 0;
    else {
      if (s.gear < 1) s.gear = 1;
      const top = tops[s.gear - 1]!;
      const below = tops[s.gear - 2];
      if (speed > top * 0.97 && s.gear < CAR.gears) {
        s.gear++;
        this.shiftTimer = 0.14;
      } else if (below !== undefined && speed < below * 0.72) s.gear--;
    }
    const top = s.gear > 0 ? tops[s.gear - 1]! : 14;
    const road = s.gear === 0 ? 0 : (speed / top) * CAR.redlineRpm;
    const target = Math.max(CAR.idleRpm + s.throttle * 900, road);
    s.rpm = damp(s.rpm, Math.min(target, CAR.maxRpm), 16, dt);
  }

  private updateBody(accel: number, wheelAngle: number, dt: number): void {
    const s = this.state;
    const lateralAccel = this.yawRate * s.speed; // + = accelerating left
    this.pitch = damp(this.pitch, clamp(-accel * 0.0022, -0.028, 0.035), 7, dt); // + = nose down
    this.roll = damp(this.roll, clamp(lateralAccel * 0.0026, -0.045, 0.045), 7, dt); // + = lean to the right
    s.quaternion.setFromEuler(euler.set(this.pitch, s.yaw, this.roll));

    for (let i = 0; i < 4; i++) {
      const hub = CAR.wheels[i]!;
      const w = s.wheels[i]!;
      const radius = i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear;
      const locked = i >= 2 && s.handbrake;
      if (!locked) w.spin += (s.speed / radius) * dt;
      w.steer = i < 2 ? wheelAngle : 0;
      w.slip = i < 2 ? s.driftIntensity * 0.3 : locked && Math.abs(s.speed) > 3 ? 1 : s.driftIntensity;
      // Undo the chassis lean at the hub so the tyres stay on the road.
      w.offsetY = hub.z * Math.sin(this.pitch) - hub.x * Math.sin(this.roll);
    }
  }
}
