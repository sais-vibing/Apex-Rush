import { describe, expect, it } from 'vitest';
import { FIXED_DT, MPS_TO_MPH, TRACK } from '@/core/config';
import { Pedals } from '@/vehicle/handling';
import { VehicleState } from '@/vehicle/types';
import { drive, path, spawn } from './helpers';

describe('MockVehicleController', () => {
  it('accelerates forward along +Z and shifts up', () => {
    const car = spawn();
    drive(car, { throttle: 1 }, 4);
    expect(car.state.position.z).toBeGreaterThan(40);
    expect(car.state.speed * MPS_TO_MPH).toBeGreaterThan(60);
    expect(car.state.gear).toBeGreaterThan(1);
  });

  it('steers right towards -X and left towards +X', () => {
    const right = spawn();
    drive(right, { throttle: 1 }, 1);
    drive(right, { throttle: 0.3, steer: 1 }, 0.5);
    expect(right.state.position.x).toBeLessThan(-0.1);
    expect(right.state.yaw).toBeLessThan(0);
    const left = spawn();
    drive(left, { throttle: 1 }, 1);
    drive(left, { throttle: 0.3, steer: -1 }, 0.5);
    expect(left.state.position.x).toBeGreaterThan(0.1);
  });

  it('brakes to a stop, then reverses', () => {
    const car = spawn();
    drive(car, { throttle: 1 }, 2);
    drive(car, { brake: 1 }, 5);
    expect(car.state.speed).toBeLessThan(-1);
    expect(car.state.gear).toBe(-1);
  });

  it('gas while rolling backwards brakes to a stop and then drives forward', () => {
    const car = spawn();
    drive(car, { brake: 1 }, 6);
    expect(car.state.speed).toBeLessThan(-9.5);
    expect(car.state.gear).toBe(-1);
    let last = car.state.speed;
    drive(car, { throttle: 1 }, 3, () => {
      expect(car.state.speed).toBeGreaterThan(last - 0.02);
      if (last < -0.6) expect([car.state.throttle, car.state.brake]).toEqual([0, 1]); // brakes and brake lights, no power
      last = car.state.speed;
    });
    expect(car.state.speed).toBeGreaterThan(5);
    expect(car.state.gear).toBeGreaterThan(0);
  });

  it('brake at speed only brakes, and reverses after a short hold at standstill', () => {
    const car = spawn();
    drive(car, { throttle: 1 }, 2.6);
    expect(car.state.speed).toBeGreaterThan(20);
    let stood = 0;
    let last = car.state.speed;
    drive(car, { brake: 1 }, 6, () => {
      if (car.state.speed > 0.5) {
        expect(car.state.speed).toBeLessThan(last);
        expect(car.state.gear).not.toBe(-1);
        expect(car.state.brake).toBe(1);
      } else if (car.state.brake === 1) stood += FIXED_DT;
      last = car.state.speed;
    });
    expect(stood).toBeGreaterThan(0.12);
    expect(stood).toBeLessThan(0.3);
    expect(car.state.speed).toBeLessThan(-5);
    expect(car.state.gear).toBe(-1);
  });

  it('a tap on the brake that stops the car leaves it standing', () => {
    const car = spawn();
    drive(car, { throttle: 1 }, 1);
    for (let i = 0; i < 300 && car.state.speed > 0.3; i++) drive(car, { brake: 1 }, FIXED_DT);
    drive(car, { brake: 1 }, 0.08);
    drive(car, {}, 1);
    expect(Math.abs(car.state.speed)).toBeLessThan(0.35);
  });

  it('slides more on the handbrake than on grip alone', () => {
    const peakSlip = (handbrake: boolean): number => {
      const car = spawn();
      drive(car, { throttle: 1 }, 2);
      let peak = 0;
      for (let i = 0; i < 30; i++) {
        drive(car, { throttle: 1, steer: 1, handbrake }, 1 / 60);
        peak = Math.max(peak, Math.abs(car.state.slip));
      }
      return peak;
    };
    expect(peakSlip(true)).toBeGreaterThan(peakSlip(false) * 2);
  });

  it('drains nitro while boosting and refills afterwards', () => {
    const car = spawn();
    drive(car, { throttle: 1 }, 1);
    drive(car, { throttle: 1, nitro: true }, 1);
    const drained = car.state.nitro;
    expect(drained).toBeLessThan(0.8);
    drive(car, {}, 2);
    expect(car.state.nitro).toBeGreaterThan(drained);
  });

  it('never leaves the rails, gains energy or goes NaN under erratic input', () => {
    const car = spawn();
    for (let i = 0; i < 400; i++) {
      drive(car, { throttle: 1, steer: Math.sin(i * 0.7) > 0 ? 1 : -1, handbrake: i % 7 === 0, nitro: i % 3 === 0 }, 0.15);
      const { position, speed } = car.state;
      expect(Number.isFinite(position.x + position.z + speed)).toBe(true);
      expect(Math.abs(path.nearest(position.x, position.z).lateral)).toBeLessThan(TRACK.carLimit + 0.3);
      expect(speed).toBeLessThan(115);
    }
  });
});

describe('Pedals', () => {
  const at = (p: Pedals, v: number, throttle: number, brake: number, dt = FIXED_DT) => {
    p.update(v, throttle, brake, dt);
    return [p.reverse, p.power, p.brake];
  };

  it('never gives power against the way the car rolls, at any speed and with any pedals', () => {
    const p = new Pedals();
    for (let i = 0; i < 20_000; i++) {
      const v = Math.sin(i * 1.7) * (i % 3 ? 1 : 40);
      const throttle = i % 4 ? Math.abs(Math.sin(i)) : 0;
      const brake = i % 5 ? Math.abs(Math.cos(i * 0.3)) : 0;
      p.update(v, throttle, brake, FIXED_DT);
      if (p.reverse) expect(v).toBeLessThanOrEqual(0.5);
      if (p.reverse && throttle > 0.05) expect(p.power).toBe(0);
      if (v < -0.3 && throttle > 0.05) expect(p.power).toBe(0);
    }
  });

  it('gas after reverse: brakes, then first gear, with no wait', () => {
    const p = new Pedals();
    expect(at(p, 0, 0, 1)).toEqual([true, 1, 0]); // standing, not braked before: backs up at once
    expect(at(p, -8, 1, 0)).toEqual([true, 0, 1]);
    expect(at(p, -0.4, 0.6, 0)).toEqual([true, 0, 0.6]);
    expect(at(p, -0.2, 1, 0)).toEqual([false, 1, 0]);
  });

  it('waits at a standstill after braking, and starts the wait again for the next stop', () => {
    const p = new Pedals();
    at(p, 5, 0, 1);
    expect(at(p, 0.1, 0, 1, 0.1)).toEqual([false, 0, 1]);
    expect(at(p, 0, 0, 1, 0.1)).toEqual([false, 0, 1]);
    expect(at(p, 0, 0, 1)).toEqual([true, 1, 0]);
    at(p, 5, 0, 1);
    expect(at(p, 0, 0, 1)).toEqual([false, 0, 1]);
    expect(at(p, 0, 1, 0)).toEqual([false, 1, 0]); // gas cuts the wait short
  });

  it('ignores a foot resting on the gas while backing up', () => {
    expect(at(new Pedals(), -3, 0.04, 1)).toEqual([true, 1, 0]);
  });
});

describe('VehicleState', () => {
  it('interpolates halfway between snapshots', () => {
    const a = new VehicleState();
    const b = new VehicleState();
    b.position.set(2, 0, 4);
    b.speed = 10;
    b.gear = 3;
    const mid = new VehicleState().interpolate(a, b, 0.5);
    expect(mid.position.toArray()).toEqual([1, 0, 2]);
    expect(mid.speed).toBe(5);
    expect(mid.gear).toBe(3);
  });
});
