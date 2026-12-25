import { expect, it } from 'vitest';
import { ResolutionGovernor } from '@/render/ResolutionGovernor';

/** Simulates a GPU whose frame time grows with pixel count, behind 60 Hz vsync. */
const simulate = (costAtFull: number, seconds: number): { ratio: number; changes: number } => {
  const g = new ResolutionGovernor(1.5);
  let changes = 0;
  for (let t = 0; t < seconds; ) {
    const gpu = costAtFull * (g.pixelRatio / 1.5) ** 2;
    const dt = Math.max(1 / 60, gpu);
    if (g.sample(dt)) changes++;
    t += dt;
  }
  return { ratio: g.pixelRatio, changes };
};

it('stays at full resolution on a fast GPU', () => {
  expect(simulate(0.008, 60)).toEqual({ ratio: 1.5, changes: 0 });
});

it('lowers resolution until a slow GPU reaches about 60 FPS', () => {
  const { ratio } = simulate(0.03, 20);
  expect(0.03 * (ratio / 1.5) ** 2).toBeLessThan((1 / 60) * 1.2);
  expect(ratio).toBeGreaterThan(0.6);
});

it('does not keep oscillating', () => {
  expect(simulate(0.03, 120).changes).toBeLessThan(14);
});

it('ignores long stalls', () => {
  const g = new ResolutionGovernor(1.5);
  for (let i = 0; i < 200; i++) g.sample(0.4);
  expect(g.pixelRatio).toBe(1.5);
});

it('keeps full resolution when the frame rate is capped by something else', () => {
  const g = new ResolutionGovernor(1.5);
  let below = 0;
  for (let i = 0; i < 30 * 60; i++) {
    g.sample(1 / 30);
    if (g.pixelRatio < 1.5) below++;
  }
  expect(g.pixelRatio).toBe(1.5);
  expect(below).toBeLessThan(30 * 6); // only brief probes
});
