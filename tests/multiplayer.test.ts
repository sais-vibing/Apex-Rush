import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { pickQuality, TRACK } from '@/core/config';
import { DEFAULT_SETTINGS, loadProfile, loadSettings, saveProfile, saveSettings } from '@/core/settings';
import { inviteUrl, roomFromSearch } from '@/net/invite';
import { MAX_PLAYERS, type CarPacket } from '@/net/protocol';
import { CarSample, RENDER_DELAY_MS, SnapshotBuffer } from '@/net/SnapshotBuffer';
import { countdownLabel } from '@/race/countdown';
import { canEnter } from '@/race/phase';
import { positionOf } from '@/race/ranking';
import { gridSlot } from '@/world/grid';
import { LapTimer } from '@/world/LapTimer';
import { drive, path, spawn } from './helpers';

const at = (t: number, z: number, extra: Partial<CarPacket> = {}): CarPacket =>
  ({ t, x: 0, y: 0, z, qx: 0, qy: 0, qz: 0, qw: 1, speed: 50, steer: 0, braking: false, nitro: false, ghost: false, lap: 1, progress: z, ...extra });

describe('SnapshotBuffer', () => {
  it('replays steady motion 100 ms late, whatever the clocks say', () => {
    const b = new SnapshotBuffer();
    const out = new CarSample();
    for (let t = 0; t <= 1000; t += 50) b.push(at(t + 5_000_000, t * 0.05), t + 30);
    b.sample(1030, out);
    expect(out.position.z).toBeCloseTo((1000 - RENDER_DELAY_MS) * 0.05, 1);
    expect(out.progress).toBeCloseTo(out.position.z, 5);
  });

  it('stays smooth when packets arrive unevenly', () => {
    const b = new SnapshotBuffer();
    const out = new CarSample();
    const jitter = [0, 35, 5, 40, 10, 25, 0, 30];
    const inbox = Array.from({ length: 80 }, (_, i) => ({ p: at(i * 50, i * 2.5), due: i * 50 + 20 + jitter[i % 8]! })).sort((a, c) => a.due - c.due);
    let last = -1;
    let worst = 0;
    for (let now = 0; now < 3900; now += 1000 / 60) {
      while (inbox[0] && inbox[0].due <= now) b.push(inbox.shift()!.p, now);
      if (now < 600) continue;
      b.sample(now, out);
      if (last >= 0) worst = Math.max(worst, Math.abs(out.position.z - last - 50 / 60));
      last = out.position.z;
    }
    expect(worst).toBeLessThan(0.3); // ideal is 0.83 m a frame
  });

  it('coasts briefly when packets stop, then holds', () => {
    const b = new SnapshotBuffer();
    const out = new CarSample();
    for (let t = 0; t <= 500; t += 50) b.push(at(t, t * 0.05), t);
    b.sample(700, out);
    expect(out.position.z).toBeCloseTo(30, 1);
    b.sample(5000, out);
    expect(out.position.z).toBeCloseTo(35, 1);
  });

  it('jumps instead of sliding when a car is moved', () => {
    const b = new SnapshotBuffer();
    const out = new CarSample();
    b.push(at(0, 0), 0);
    b.push(at(50, 500), 50);
    b.sample(125, out);
    expect(out.position.z).toBe(0);
    b.sample(151, out);
    expect(out.position.z).toBe(500);
  });

  it('starts over after the sender was asleep, and ignores repeats', () => {
    const b = new SnapshotBuffer();
    const out = new CarSample();
    expect(b.sample(0, out)).toBe(false);
    b.push(at(0, 0), 0);
    b.push(at(50, 2.5), 50);
    b.push(at(50, 99), 55);
    b.push(at(100, 5), 9000);
    b.sample(9100, out);
    expect(out.position.z).toBeCloseTo(5);
  });
});

describe('grid', () => {
  const slots = Array.from({ length: MAX_PLAYERS }, (_, i) => gridSlot(path, i));

  it('puts every car on the road, behind the line, facing along the track', () => {
    for (const s of slots) {
      const hit = path.nearest(s.x, s.z);
      expect(Math.abs(hit.lateral)).toBeLessThan(TRACK.roadHalfWidth - 1.2);
      expect(hit.s).toBeGreaterThan(path.length - 60);
      expect(hit.s).toBeCloseTo(s.s, 0);
      expect(Math.sin(s.yaw) * hit.tx + Math.cos(s.yaw) * hit.tz).toBeGreaterThan(0.999);
    }
  });

  it('never overlaps two cars (4.6 x 2.1 m)', () => {
    slots.forEach((a, i) => slots.slice(i + 1).forEach((b) => {
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const ahead = Math.abs(dx * Math.sin(a.yaw) + dz * Math.cos(a.yaw));
      const beside = Math.abs(dx * Math.cos(a.yaw) - dz * Math.sin(a.yaw));
      expect(ahead > 5.5 || beside > 3).toBe(true);
    }));
  });
});

describe('ranking', () => {
  it('orders the grid from pole back, although it sits before the line', () => {
    const runners = [0, 1, 2].map((id) => {
      const laps = new LapTimer(path);
      laps.reset(gridSlot(path, id).s);
      return { id, progress: laps.distance, finishTime: Infinity };
    });
    expect(runners.every((r) => r.progress < 0)).toBe(true);
    expect(runners.map((r) => positionOf(r, runners))).toEqual([1, 2, 3]);
  });

  it('puts finishers first by time, then the rest by distance', () => {
    const r = [
      { id: 1, progress: 9999, finishTime: Infinity }, { id: 2, progress: 5700, finishTime: 81 },
      { id: 3, progress: 5701, finishTime: 80 }, { id: 4, progress: 100, finishTime: Infinity },
    ];
    expect(r.map((x) => positionOf(x, r))).toEqual([3, 2, 1, 4]);
  });
});

it('allows only sensible phase changes', () => {
  expect(canEnter('menu', 'lobby') && canEnter('lobby', 'countdown') && canEnter('countdown', 'racing') && canEnter('racing', 'finished') && canEnter('finished', 'lobby')).toBe(true);
  expect(canEnter('menu', 'racing') || canEnter('lobby', 'racing') || canEnter('racing', 'countdown')).toBe(false);
});

it('labels the countdown', () => {
  expect([3900, 3000, 2001, 2000, 1, 0, -899, -900].map(countdownLabel)).toEqual(['Get ready', '3', '3', '2', '1', 'GO', 'GO', '']);
});

describe('invites', () => {
  const page = (url: string): URL => new URL(url);
  it('swaps localhost for the Wi-Fi address and keeps the port', () => {
    expect(inviteUrl(page('http://localhost:5173/'), '192.168.1.39', 'ABC23')).toBe('http://192.168.1.39:5173/?room=ABC23');
    expect(inviteUrl(page('http://127.0.0.1:3000/'), null, 'ABC23')).toBe('http://127.0.0.1:3000/?room=ABC23');
  });
  it('keeps public addresses', () => {
    expect(inviteUrl(page('https://fast-car.trycloudflare.com/?q=low'), '192.168.1.39', 'ABC23')).toBe('https://fast-car.trycloudflare.com/?room=ABC23');
  });
  it('reads the room from the link', () => {
    expect(roomFromSearch('?q=low&room=abc23')).toBe('ABC23');
    expect(roomFromSearch('')).toBe('');
  });
});

describe('settings and profile', () => {
  const memory = (init: Record<string, string> = {}) => {
    const data = new Map(Object.entries(init));
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };
  it('round-trips and defaults', () => {
    const store = memory();
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
    expect(loadProfile(store, () => 0)).toEqual({ name: 'Racer_01', paint: 'crimson' });
    saveSettings(store, { quality: 'medium', ownNametag: false, showFps: false, steering: 1.3, fov: 70, deadzone: 0.2, volume: 0.35, muted: true });
    saveProfile(store, { name: 'Ann', paint: 'emerald' });
    expect(loadSettings(store)).toEqual({ quality: 'medium', ownNametag: false, showFps: false, steering: 1.3, fov: 70, deadzone: 0.2, volume: 0.35, muted: true });
    expect(loadProfile(store)).toEqual({ name: 'Ann', paint: 'emerald' });
  });
  it('repairs bad data and works without storage', () => {
    const bad = memory({ 'apex-rush.settings': '{"fov":900,"steering":"x","quality":"ultra","volume":-3,"muted":"yes"}', 'apex-rush.profile': '{{' });
    expect(loadSettings(bad)).toEqual({ ...DEFAULT_SETTINGS, fov: 80, volume: 0 });
    expect(loadProfile(null, () => 0.5).name).toMatch(/^Racer_\d\d$/);
  });
  it('picks quality from the address, then the saved choice, then the device', () => {
    expect(pickQuality('?q=low', 'high', false).name).toBe('low');
    expect(pickQuality('', 'medium', true).name).toBe('medium');
    expect(pickQuality('', null, true).name).toBe('low');
    expect(pickQuality('', null, false).name).toBe('high');
  });
  it('starts phones on low, and only the fastest on medium', () => {
    const first = (gpu: string): string => pickQuality('', null, true, () => gpu).name;
    expect(['ANGLE (Qualcomm, Adreno (TM) 750, OpenGL ES 3.2)', 'Mali-G720-Immortalis MC12', 'Xclipse 940'].map(first)).toEqual(['medium', 'medium', 'medium']);
    expect(['Apple GPU', 'Adreno (TM) 619', 'Adreno (TM) 710', 'Mali-G68', ''].map(first)).toEqual(['low', 'low', 'low', 'low', 'low']);
    // A saved choice wins, and then the chip isn't even asked.
    expect(pickQuality('', 'high', true, () => { throw new Error('asked'); }).name).toBe('high');
    expect(pickQuality('', null, false, () => { throw new Error('asked'); }).name).toBe('high');
  });
});

it('steering sensitivity changes how fast steering builds up', () => {
  const after = (steerRate: number): number => {
    const car = spawn();
    drive(car, { steer: 1, steerRate }, 0.1);
    return car.state.steer;
  };
  expect(after(1.5)).toBeGreaterThan(after(1) * 1.2);
  expect(after(0.5)).toBeLessThan(after(1) * 0.8);
});

it('grid slots match the track path', () => {
  const i = path.wrap(-Math.round((10 * path.count) / path.length));
  const p = path.at(i, 2.7, 0, new Vector3());
  expect(gridSlot(path, 0)).toMatchObject({ x: expect.closeTo(p.x, 4), z: expect.closeTo(p.z, 4) });
});
