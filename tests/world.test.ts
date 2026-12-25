import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { FixedStepper } from '@/core/Loop';
import { formatTime } from '@/ui/format';
import { LapTimer } from '@/world/LapTimer';
import { path } from './helpers';

describe('TrackPath', () => {
  it('starts heading +Z with right pointing to -X', () => {
    expect(path.yawAt(0)).toBeCloseTo(0, 1);
    expect(path.at(0, 3, 0, new Vector3()).x).toBeLessThan(-2.9);
  });

  it('round-trips a lateral offset through nearest()', () => {
    for (const i of [0, 300, 700, 1100]) {
      const p = path.at(i, -4, 0, new Vector3());
      const hit = path.nearest(p.x, p.z);
      expect(hit.lateral).toBeCloseTo(-4, 1);
      expect(Math.abs(hit.index - i)).toBeLessThanOrEqual(1);
    }
  });

  it('never bends tighter than the ribbon meshes can follow', () => {
    expect(Math.max(...path.curvature.map(Math.abs))).toBeLessThan(1 / 14);
  });
});

describe('LapTimer', () => {
  const run = (t: LapTimer, metres: number, from: number): number => {
    const step = Math.sign(metres) * 1.5;
    let s = from;
    for (let d = 0; d < Math.abs(metres); d += 1.5) {
      s = (s + step + path.length) % path.length;
      t.update(s, 1 / 60);
    }
    return s;
  };

  it('starts the clock at the line and counts a full lap', () => {
    const t = new LapTimer(path);
    t.reset(path.length - 14);
    let s = run(t, 10, path.length - 14);
    expect(t.lapTime).toBe(0);
    s = run(t, path.length - 50, s);
    expect(t.lap).toBe(1);
    run(t, 70, s);
    expect(t.lap).toBe(2);
    expect(t.best).toBeGreaterThan(0);
  });

  it('gives no lap for crossing the line backwards and forwards', () => {
    const t = new LapTimer(path);
    t.reset(5);
    let s = 5;
    for (let i = 0; i < 4; i++) {
      s = run(t, -30, s);
      s = run(t, 30, s);
    }
    expect(t.lap).toBe(1);
    expect(t.best).toBeNull();
  });
});

describe('FixedStepper', () => {
  it('runs the same number of steps at any frame rate', () => {
    const count = (fps: number): number => {
      let n = 0;
      const s = new FixedStepper(() => n++);
      for (let i = 0; i < fps * 2; i++) s.advance(1 / fps);
      return n;
    };
    for (const fps of [30, 60, 144]) expect(Math.abs(count(fps) - 120)).toBeLessThanOrEqual(1);
  });

  it('drops time after a long stall instead of spiralling', () => {
    let n = 0;
    new FixedStepper(() => n++).advance(30);
    expect(n).toBeLessThanOrEqual(6);
  });
  it('tells each step when its result is fully on screen', () => {
    const ahead: number[] = [];
    const stepper = new FixedStepper((_, a) => ahead.push(a), 0.01);
    const alpha = stepper.advance(0.025);
    expect(ahead).toHaveLength(2);
    expect(ahead[0]).toBeCloseTo(-0.005);
    expect(ahead[1]).toBeCloseTo((1 - alpha) * 0.01);
  });
});

it('formats lap times', () => {
  expect(formatTime(null)).toBe('--:--.---');
  expect(formatTime(117.851)).toBe('01:57.851');
});
