import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { TRACK } from '@/core/config';
import { CarEffects } from '@/fx/CarEffects';
import { FLAME, MAX_PARTICLES, Particles, PUFF, SPARK, type ParticleKind, type ParticleSink } from '@/fx/Particles';
import { clock } from '@/render/shaders';
import { gearAt } from '@/vehicle/handling';
import { VehicleState } from '@/vehicle/types';
import { path } from './helpers';

const DT = 1 / 60;
const eye = new Vector3(0, 2, 40);

class Counter implements ParticleSink {
  readonly n: Record<ParticleKind, number> = { [PUFF]: 0, [SPARK]: 0, [FLAME]: 0 };
  readonly points: Vector3[] = [];
  spawn(kind: ParticleKind, x: number, y: number, z: number, ...rest: number[]): void {
    expect([x, y, z, ...rest].every(Number.isFinite)).toBe(true);
    this.n[kind]++;
    this.points.push(new Vector3(x, y, z));
  }
}

/** A car driving straight at `lateral` metres right of the centre line, 45 m into the lap. */
const car = (lateral = 0, speed = 30): VehicleState => {
  const s = new VehicleState();
  path.at(30, lateral, 0, s.position);
  s.yaw = path.yawAt(30);
  s.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), s.yaw);
  s.linearVelocity.set(Math.sin(s.yaw) * speed, 0, Math.cos(s.yaw) * speed);
  s.speed = speed;
  s.gear = 3;
  s.throttle = 1;
  for (const w of s.wheels) w.grounded = true;
  return s;
};
const run = (fx: CarEffects, s: VehicleState, out: ParticleSink, frames = 30): void => {
  for (let i = 0; i < frames; i++) fx.update(s, path, eye, DT, out);
};

describe('CarEffects', () => {
  it('leaves nothing behind a car that just drives', () => {
    const out = new Counter();
    run(new CarEffects(), car(), out, 120);
    expect(out.n).toEqual({ [PUFF]: 0, [SPARK]: 0, [FLAME]: 0 });
  });

  it('smokes when the tyres slide on the road and raises dust on the verge', () => {
    const slide = new Counter();
    const s = car();
    for (const w of s.wheels) w.slip = 0.9;
    run(new CarEffects(), s, slide);
    expect(slide.n[PUFF]).toBeGreaterThan(20);

    const dust = new Counter();
    run(new CarEffects(), car(TRACK.roadHalfWidth + 0.4), dust);
    expect(dust.n[PUFF]).toBeGreaterThan(8);
  });

  it('bursts sparks once for each new hit, at the point of the hit', () => {
    const fx = new CarEffects();
    const s = car();
    const out = new Counter();
    run(fx, s, out);
    s.impactCount = 1;
    s.impactImpulse = 9000;
    s.impactPoint.copy(s.position).add(new Vector3(0.9, 0.5, 1));
    fx.update(s, path, eye, DT, out);
    const burst = out.n[SPARK];
    expect(burst).toBeGreaterThan(6);
    expect(Math.max(...out.points.map((p) => p.distanceTo(s.impactPoint)))).toBeLessThan(0.1);
    run(fx, s, out);
    expect(out.n[SPARK]).toBe(burst);
  });

  it('makes no sparks when the hit count falls back to 0 on a reset, and notices the next hit', () => {
    const fx = new CarEffects();
    const s = car();
    s.impactImpulse = 9000;
    s.impactPoint.copy(s.position);
    s.impactPoint.x += 0.9;
    s.impactCount = 7;
    run(fx, s, new Counter());
    const out = new Counter();
    s.impactCount = 0; // R
    run(fx, s, out);
    expect(out.n[SPARK]).toBe(0);
    s.impactCount = 1;
    run(fx, s, out);
    expect(out.n[SPARK]).toBeGreaterThan(0);
  });

  it('starts nothing on the first frame after its own reset', () => {
    const fx = new CarEffects();
    run(fx, car(), new Counter());
    fx.reset();
    const s = car();
    s.throttle = 0;
    s.gear = 1;
    const out = new Counter();
    fx.update(s, path, eye, DT, out);
    expect(out.n).toEqual({ [PUFF]: 0, [SPARK]: 0, [FLAME]: 0 });
  });

  it('scrapes along a rail on the side that touches it, for either rail', () => {
    for (const side of [-1, 1]) {
      const s = car(side * TRACK.carLimit);
      const out = new Counter();
      run(new CarEffects(), s, out);
      expect(out.n[SPARK]).toBeGreaterThan(5);
      const lateral = out.points.filter((p) => p.y > 0.4).map((p) => path.nearest(p.x, p.z).lateral * side);
      expect(Math.min(...lateral)).toBeGreaterThan(TRACK.carLimit + 0.5);
    }
  });

  it('fires the exhaust on an upshift, on lifting off and with nitro, but not on a downshift', () => {
    const flames = (change: (s: VehicleState) => void): number => {
      const fx = new CarEffects();
      const s = car();
      run(fx, s, new Counter());
      const out = new Counter();
      change(s);
      run(fx, s, out);
      return out.n[FLAME];
    };
    expect(flames((s) => s.gear++)).toBeGreaterThan(0);
    expect(flames((s) => { s.throttle = 0; })).toBeGreaterThan(0);
    expect(flames((s) => { s.nitroActive = true; })).toBeGreaterThan(10);
    expect(flames((s) => s.gear--)).toBe(0);
  });

  it('draws nothing for cars far away or while the clock stands still', () => {
    const s = car();
    for (const w of s.wheels) w.slip = 1;
    const out = new Counter();
    new CarEffects().update(s, path, new Vector3(400, 0, 400), DT, out);
    new CarEffects().update(s, path, eye, 0, out);
    expect(out.points).toHaveLength(0);
  });
});

describe('Particles', () => {
  const spawn = (p: Particles, n: number): void => {
    for (let i = 0; i < n; i++) p.spawn(PUFF, i, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1);
  };
  const buffer = (p: Particles) => (p.mesh.geometry.getAttribute('aStart') as unknown as { data: { array: Float32Array; version: number; updateRanges: { start: number; count: number }[] } }).data;

  it('uploads only what is new, in two pieces when the ring wraps, and never an empty piece', () => {
    const p = new Particles(10);
    p.flush(); // the whole buffer, once
    const b = buffer(p);
    const { version } = b;
    p.flush();
    expect(b.version).toBe(version); // nothing new, nothing sent
    spawn(p, 7);
    p.flush();
    expect(b.updateRanges).toEqual([{ start: 0, count: 7 * 16 }]);
    spawn(p, 5);
    p.flush();
    expect(b.updateRanges).toEqual([{ start: 0, count: 2 * 16 }, { start: 7 * 16, count: 3 * 16 }]);
    spawn(p, 8); // ends exactly at the end of the ring
    p.flush();
    expect(b.updateRanges).toEqual([{ start: 2 * 16, count: 8 * 16 }]);
  });

  it('keeps to its limit and overwrites the oldest', () => {
    const p = new Particles(MAX_PARTICLES * 5);
    expect(p.mesh.geometry.instanceCount).toBe(MAX_PARTICLES);
    p.setLimit(4);
    spawn(p, 6);
    expect([...Array(4).keys()].map((i) => buffer(p).array[i * 16])).toEqual([4, 5, 2, 3]);
  });

  it('forgets every particle on clear', () => {
    clock[0] = 50;
    const p = new Particles(8);
    spawn(p, 8);
    p.clear();
    for (let i = 0; i < 8; i++) expect(buffer(p).array[i * 16 + 3]).toBeLessThan(-1000);
    clock[0] = 0;
  });
});

describe('gearAt', () => {
  it('climbs through the gears and does not flutter around a shift', () => {
    expect(gearAt(0, 3)).toBe(0); // standing still is neutral
    let gear = 1;
    let changes = 0;
    for (let v = 0.5; v < 90; v += 0.5) {
      const next = gearAt(v, gear);
      expect(next).toBeGreaterThanOrEqual(gear);
      gear = next;
    }
    expect(gear).toBeGreaterThan(4);
    const at = 40;
    gear = gearAt(at, 3);
    for (let i = 0; i < 60; i++) {
      const next = gearAt(at + (i % 2 ? 0.3 : -0.3), gear);
      if (next !== gear) changes++;
      gear = next;
    }
    expect(changes).toBeLessThanOrEqual(1);
  });
});

