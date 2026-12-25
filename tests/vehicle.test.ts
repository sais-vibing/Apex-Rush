import { describe, expect, it } from 'vitest';
import { MPS_TO_MPH, TRACK } from '@/core/config';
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
