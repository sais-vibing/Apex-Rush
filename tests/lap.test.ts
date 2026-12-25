import { expect, it } from 'vitest';
import { FIXED_DT, TRACK } from '@/core/config';
import { angleDelta, clamp } from '@/core/math';
import { neutralInput } from '@/vehicle/types';
import { LapTimer } from '@/world/LapTimer';
import { path, spawn } from './helpers';

it('can be driven for two full laps by a simple autopilot', () => {
  const car = spawn();
  const laps = new LapTimer(path);
  laps.reset(10);
  const input = neutralInput();
  let index = -1;
  let scrapes = 0;
  for (let i = 0; i < 240 / FIXED_DT && laps.lap < 3; i++) {
    const s = car.state;
    const hit = path.nearest(s.position.x, s.position.z, index);
    index = hit.index;
    laps.update(hit.s, FIXED_DT);
    if (Math.abs(hit.lateral) > TRACK.carLimit - 0.02) scrapes++;
    const ahead = path.wrap(index + 6 + Math.round(s.speed * 0.35));
    const wanted = Math.atan2(path.x[ahead]! - s.position.x, path.z[ahead]! - s.position.z);
    input.steer = clamp(-angleDelta(s.yaw, wanted) * 4, -1, 1);
    let bend = 0;
    for (let k = 0; k < 50; k++) bend = Math.max(bend, Math.abs(path.curvature[path.wrap(index + k)]!));
    const limit = Math.min(60, Math.sqrt(9 / Math.max(bend, 1e-4)));
    input.throttle = s.speed < limit ? 1 : 0;
    input.brake = s.speed > limit + 3 ? 1 : 0;
    car.step(input, FIXED_DT);
  }
  expect(laps.lap).toBe(3);
  expect(laps.best).toBeGreaterThan(25);
  expect(laps.best).toBeLessThan(110);
  expect(scrapes).toBeLessThan(60);
});
