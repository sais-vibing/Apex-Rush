import { Vector3 } from 'three';
import { CAR, TRACK } from '@/core/config';
import { clamp } from '@/core/math';
import type { VehicleState } from '@/vehicle/types';
import type { TrackPath } from '@/world/TrackPath';
import { FLAME, PUFF, SPARK, type ParticleSink } from './Particles';

/** Exhaust tips in chassis space. */
const EXHAUST = { x: 0.17, y: 0.575, z: -2.36 };
const HALF_WIDTH = 0.98;
/** Centre this far out means the body is touching the rail. Other players' cars don't report contact. */
const AT_RAIL = TRACK.carLimit - 0.15;
/** Cars further away than this get no particles. */
const REACH = 130;

/** Told what the effects show, so what is heard matches it. Only the player's car has one. */
export interface CarSounds {
  /** Every frame. Each 0..1: rubber sliding on the road, wheels rolling on dirt, bodywork scraping. */
  touch(slide: number, verge: number, scrape: number): void;
  hit(impulse: number): void;
  /** One bang from the exhaust. */
  pop(power: number): void;
  shift(): void;
}

const rnd = (spread: number): number => (Math.random() - 0.5) * 2 * spread;

/**
 * Turns what a car is doing into particles. Works from `VehicleState` alone, so the player's car and
 * everyone else's share it. One instance per car, because effects start on changes: a new hit, a gear, a lift.
 */
export class CarEffects {
  private hits = 0;
  private gear = 0;
  private throttle = 0;
  private braking = false;
  private nitro = false;
  /** Pops still to come after lifting off, and the time to the next. */
  private pops = 0;
  private popIn = 0;
  private readonly due = [0, 0, 0, 0];
  private sparksDue = 0;
  private flamesDue = 0;
  private pathIndex = -1;
  /** This frame's contact, see `CarSounds.touch`. */
  private slide = 0;
  private verge = 0;
  private readonly p = new Vector3();
  private readonly v = new Vector3();
  private readonly right = new Vector3();
  private readonly forward = new Vector3();

  /** Forget the past. The next update starts nothing. */
  reset(): void {
    this.hits = this.gear = this.throttle = this.pops = this.sparksDue = this.flamesDue = 0;
    this.braking = this.nitro = false;
    this.due.fill(0);
    this.pathIndex = -1;
  }

  /** Once per frame with the drawn state. `eye` is the camera, for detail by distance. */
  update(s: VehicleState, path: TrackPath, eye: Vector3, dt: number, out: ParticleSink, sounds: CarSounds | null = null): void {
    // Edges are tracked even when nothing is drawn, or a car coming into view would replay them.
    // The count falls back to 0 when a car is reset: that is not a hit.
    const hit = s.impactCount > this.hits;
    this.hits = s.impactCount;
    const shifted = s.gear > this.gear && this.gear > 0;
    this.gear = s.gear;
    const nitroOn = s.nitroActive && !this.nitro;
    this.nitro = s.nitroActive;
    const braking = s.brake > 0.05;
    const lifted = s.speed > 22 && ((this.throttle > 0.6 && s.throttle < 0.2) || (braking && !this.braking));
    this.throttle = s.throttle;
    this.braking = braking;

    const distance = Math.hypot(s.position.x - eye.x, s.position.z - eye.z);
    if (dt <= 0 || distance > REACH) {
      this.pops = 0;
      return;
    }
    const detail = clamp(1.25 - distance / 90, 0.3, 1);
    this.forward.set(0, 0, 1).applyQuaternion(s.quaternion);
    this.right.set(-1, 0, 0).applyQuaternion(s.quaternion);
    this.v.copy(s.linearVelocity);

    const at = path.nearest(s.position.x, s.position.z, this.pathIndex);
    const { lateral, rx, rz } = at; // `at` is reused by the next caller
    this.pathIndex = at.index;

    this.tyres(s, lateral, rx, rz, detail, dt, out);
    if (hit) this.burst(s, detail, out);
    const scraping = this.scrape(s, lateral, rx, rz, detail, dt, out);
    if (sounds) {
      sounds.touch(this.slide, this.verge, scraping ? clamp(Math.abs(s.speed) / 45, 0.12, 1) : 0);
      if (hit) sounds.hit(s.impactImpulse);
      if (shifted) sounds.shift();
    }
    if (shifted && s.speed > 10) this.pop(s, 1, out, sounds);
    if (nitroOn) this.pop(s, 1.7, out, sounds);
    if (lifted) {
      this.pops = 2 + Math.floor(Math.random() * 2);
      this.popIn = 0.04;
    }
    if (this.pops > 0 && (this.popIn -= dt) <= 0) {
      this.pops--;
      this.popIn = 0.06 + Math.random() * 0.1;
      this.pop(s, 0.55 + Math.random() * 0.5, out, sounds);
    }
    if (s.nitroActive) this.jet(s, detail, dt, out);
  }

  /** Smoke from sliding rubber on the road, dust from anything rolling beside it. */
  private tyres(s: VehicleState, lateral: number, rx: number, rz: number, detail: number, dt: number, out: ParticleSink): void {
    const { p, v } = this;
    const pace = Math.abs(s.speed);
    this.slide = this.verge = 0;
    for (let i = 0; i < 4; i++) {
      const wheel = s.wheels[i]!;
      const hub = CAR.wheels[i]!;
      p.set(hub.x, 0, hub.z).applyQuaternion(s.quaternion);
      const across = Math.abs(lateral + p.x * rx + p.z * rz);
      const onVerge = across > TRACK.roadHalfWidth;
      const slide = clamp((Math.max(wheel.slip, i > 1 ? s.driftIntensity * 0.9 : 0) - 0.22) / 0.6, 0, 1);
      const amount = !wheel.grounded ? 0 : onVerge ? clamp((pace - 4) / 26, 0, 1) * (i > 1 ? 1 : 0.6) + slide * 0.4 : slide;
      if (wheel.grounded && onVerge) this.verge += clamp(pace / 30, 0, 1) / 4;
      else if (wheel.grounded) this.slide = Math.max(this.slide, slide);
      if (amount <= 0.02) {
        this.due[i] = 0;
        continue;
      }
      this.due[i]! += (onVerge ? 26 : 30) * (0.35 + 0.65 * amount) * detail * dt;
      while (this.due[i]! >= 1) {
        this.due[i]!--;
        // Spread along the way covered this frame, or fast cars would leave separate balls.
        const back = Math.random() * dt;
        const x = s.position.x + p.x - v.x * back + rnd(0.12);
        const z = s.position.z + p.z - v.z * back + rnd(0.12);
        const y = s.groundY + 0.12;
        if (onVerge) {
          const tone = 0.85 + Math.random() * 0.3;
          out.spawn(PUFF, x, y, z, v.x * 0.24 + rnd(1.3), 0.9 + Math.random() * 1.8, v.z * 0.24 + rnd(1.3),
            0.9 + Math.random() * 0.8, 0.5, 2.6 + Math.random() * 1.4, 0.66 * tone, 0.52 * tone, 0.36 * tone, 0.34 * amount + 0.06);
        } else {
          out.spawn(PUFF, x, y, z, v.x * 0.3 + rnd(0.9), 0.5 + Math.random() * 0.9, v.z * 0.3 + rnd(0.9),
            0.9 + Math.random() * 0.8, 0.45, 2.3 + Math.random() * 1.3, 0.86, 0.87, 0.9, 0.34 * amount + 0.05);
        }
      }
    }
  }

  private burst(s: VehicleState, detail: number, out: ParticleSink): void {
    const { p, v } = this;
    p.copy(s.impactPoint).sub(s.position);
    if (p.lengthSq() > 16) return; // not a hit on this car's body
    p.setY(0).normalize().negate(); // away from what was hit
    const n = Math.round(clamp(s.impactImpulse / 420, 8, 46) * detail);
    for (let i = 0; i < n; i++) {
      const kick = 1.5 + Math.random() * 5;
      this.spark(s.impactPoint.x, Math.max(s.impactPoint.y, 0.2), s.impactPoint.z,
        v.x * (0.35 + Math.random() * 0.4) + p.x * kick + rnd(2.4), 0.8 + Math.random() * 4.2, v.z * (0.35 + Math.random() * 0.4) + p.z * kick + rnd(2.4), out);
    }
  }

  /** Returns true while the body rubs along something. */
  private scrape(s: VehicleState, lateral: number, rx: number, rz: number, detail: number, dt: number, out: ParticleSink): boolean {
    const { p, v, right, forward } = this;
    const atRail = Math.abs(lateral) > AT_RAIL;
    const pace = Math.abs(s.speed);
    if (pace < 5 || !(atRail || s.scraping)) {
      this.sparksDue = 0;
      return false;
    }
    // `impactPoint` only moves on a harder hit, so along a rail work out the touching side instead.
    const side = Math.sign(lateral) * (right.x * rx + right.z * rz < 0 ? -1 : 1); // 1 = the car's right
    if (!atRail && p.copy(s.impactPoint).sub(s.position).lengthSq() > 9) return true;
    this.sparksDue += 85 * clamp(pace / 40, 0.2, 1) * detail * dt;
    while (this.sparksDue >= 1) {
      this.sparksDue--;
      const along = rnd(1.9);
      const x = atRail ? s.position.x + right.x * side * HALF_WIDTH + forward.x * along : s.impactPoint.x;
      const z = atRail ? s.position.z + right.z * side * HALF_WIDTH + forward.z * along : s.impactPoint.z;
      const y = atRail ? 0.45 + Math.random() * 0.3 : Math.max(s.impactPoint.y, 0.2);
      const away = -side * (0.6 + Math.random() * 2.2);
      this.spark(x, y, z, v.x * (0.45 + Math.random() * 0.35) + right.x * away + rnd(0.7), rnd(1) + 1.2, v.z * (0.45 + Math.random() * 0.35) + right.z * away + rnd(0.7), out);
    }
    return true;
  }

  private spark(x: number, y: number, z: number, vx: number, vy: number, vz: number, out: ParticleSink): void {
    const heat = 5 + Math.random() * 9; // far above 1.0, so the bloom picks them up
    out.spawn(SPARK, x, y, z, vx, vy, vz, 0.35 + Math.random() * 0.65, 0.014, 0.014, heat, heat * 0.5, heat * 0.14, 1);
  }

  /** One bang: a hot white-blue core with an orange cloud around it, travelling with the car. */
  private pop(s: VehicleState, power: number, out: ParticleSink, sounds: CarSounds | null): void {
    sounds?.pop(power);
    for (const side of SIDES) {
      this.tip(s, side);
      for (let i = 0; i < 5; i++) {
        const speed = 1.5 + i * 1.5 + Math.random();
        const core = i < 2;
        this.flame(speed, 0.07 + Math.random() * 0.07 + i * 0.008, (core ? 0.16 : 0.24) * power, (core ? 0.26 : 0.55) * power, core ? 5 : 9, core ? 8 : 3.4, core ? 18 : 0.9, out);
      }
      const { p, v, forward } = this;
      for (let i = 0; i < 2; i++) this.spark(p.x, p.y, p.z, v.x - forward.x * (3 + Math.random() * 5) + rnd(0.8), rnd(0.8), v.z - forward.z * (3 + Math.random() * 5) + rnd(0.8), out);
    }
  }

  private jet(s: VehicleState, detail: number, dt: number, out: ParticleSink): void {
    this.flamesDue += 55 * detail * dt;
    while (this.flamesDue >= 1) {
      this.flamesDue--;
      this.tip(s, Math.random() < 0.5 ? 1 : -1);
      const hot = Math.random() < 0.3;
      this.flame(5 + Math.random() * 3, 0.08 + Math.random() * 0.05, 0.17, 0.32, hot ? 8 : 1.6, 3.2, hot ? 1.2 : 11, out);
    }
  }

  /** Puts `p` at an exhaust tip. */
  private tip(s: VehicleState, side: number): void {
    this.p.set(EXHAUST.x * side, EXHAUST.y, EXHAUST.z).applyQuaternion(s.quaternion).add(s.position);
  }

  private flame(backwards: number, life: number, size: number, grown: number, r: number, g: number, b: number, out: ParticleSink): void {
    const { p, v, forward: f } = this;
    out.spawn(FLAME, p.x, p.y, p.z, v.x - f.x * backwards + rnd(0.3), v.y + 0.2 + rnd(0.3), v.z - f.z * backwards + rnd(0.3), life, size, grown, r, g, b, 1);
  }
}

const SIDES = [-1, 1] as const;
