import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { pickQuality, TRACK } from '@/core/config';
import { DEFAULT_SETTINGS, loadProfile, loadSettings, saveProfile, saveSettings } from '@/core/settings';
import { inviteUrl, publicOriginFrom, reachOf, roomFromSearch } from '@/net/invite';
import { MAX_PLAYERS, type CarPacket } from '@/net/protocol';
import { socketUrl } from '@/net/RoomClient';
import { CarSample, MAX_DELAY_MS, RENDER_DELAY_MS, SnapshotBuffer } from '@/net/SnapshotBuffer';
import { countdownLabel } from '@/race/countdown';
import { canEnter } from '@/race/phase';
import { positionOf } from '@/race/ranking';
import { pingLevel } from '@/ui/format';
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
    for (let i = 0; i < 80; i++) b.push(at(100 + i * 50, 5 + i * 2.5), 9000 + i * 50);
    b.sample(12_950, out);
    expect(out.position.z).toBeCloseTo(5 + 79 * 2.5 - RENDER_DELAY_MS * 0.05);
    b.push(at(0, 1000), 13_000); // its clock went back to zero
    b.sample(13_100, out);
    expect(out.position.z).toBe(1000);
  });
});

describe('SnapshotBuffer on a real connection', () => {
  const SPEED = 50;
  /** Swings left and right, because a car on a straight line would look right even when it is only guessed. */
  const side = (t: number): number => 6 * Math.sin(t / 450);
  /** Seconds of driving through a connection. `lateBy` gives each packet's delay. TCP keeps the order, so one late packet holds up the rest. */
  const race = (seconds: number, lateBy: (i: number) => number, from = 1) => {
    const b = new SnapshotBuffer();
    const out = new CarSample();
    let due = 0;
    const inbox = Array.from({ length: seconds * 20 }, (_, i) => {
      due = Math.max(due, i * 50 + lateBy(i));
      return { p: at(i * 50, (i * 50 * SPEED) / 1000, { x: side(i * 50) }), due };
    });
    const r = { backwards: 0, uneven: 0, offLine: 0, late: 0, guessed: 0, delays: [] as number[] };
    let next = 0;
    let last = -1;
    for (let now = 0; now < seconds * 1000 - 300; now += 1000 / 60) {
      while (inbox[next] && inbox[next]!.due <= now) b.push(inbox[next++]!.p, now);
      if (now < from * 1000) continue;
      b.sample(now + 12, new CarSample()); // the physics asks for another moment in between
      b.sample(now, out);
      const { x, z } = out.position;
      if (last >= 0) {
        r.backwards = Math.max(r.backwards, last - z);
        r.uneven = Math.max(r.uneven, Math.abs(z - last - SPEED / 60));
      }
      r.offLine = Math.max(r.offLine, Math.abs(x - side((z / SPEED) * 1000)));
      r.late = Math.max(r.late, now - (z / SPEED) * 1000);
      if (z > inbox[next - 1]!.p.z) r.guessed++; // drawn past the newest packet
      r.delays.push(b.delay);
      last = z;
    }
    return r;
  };
  /** The same "random" numbers every time. */
  const noise = (seed: number) => (i: number): number => {
    const v = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };

  it('stays at 100 ms on Wi-Fi, and on a distant but steady line', () => {
    for (const base of [2, 150]) {
      const r = race(20, (i) => base + noise(1)(i) * 15);
      expect(Math.max(...r.delays)).toBe(RENDER_DELAY_MS);
      expect(r.uneven).toBeLessThan(0.15);
    }
  });

  it('widens for 100 ms latency with 40 ms jitter either way, and stays smooth', () => {
    const r = race(40, (i) => 100 + (noise(2)(i) * 2 - 1) * 40, 5);
    expect([...r.delays].sort((a, c) => a - c)[r.delays.length >> 1]).toBeGreaterThan(108);
    expect(Math.max(...r.delays)).toBeLessThan(150);
    expect(r.guessed / r.delays.length).toBeLessThan(0.003); // a fixed 100 ms guesses in 1 frame of 100
    expect(r.backwards).toBe(0);
    expect(r.uneven).toBeLessThan(0.15); // of 0.83 m a frame
    expect(r.offLine).toBeLessThan(0.25);
    expect(r.late).toBeLessThan(100 + 40 + MAX_DELAY_MS);
  });

  it('rides out the short stalls of a phone network', () => {
    // One packet in 20 is 150 ms late and holds up the ones behind it. A fixed 100 ms guesses in 7 frames of 100.
    const r = race(60, (i) => 60 + (noise(4)(i) < 0.05 ? 150 : noise(5)(i) * 20), 10);
    expect(r.guessed / r.delays.length).toBeLessThan(0.035);
    expect(Math.max(...r.delays)).toBeGreaterThan(150);
    expect(Math.max(...r.delays)).toBeLessThanOrEqual(MAX_DELAY_MS);
    expect(r.backwards).toBe(0);
    expect(r.uneven).toBeLessThan(0.2);
  });

  it('narrows again gently once the line has calmed down', () => {
    const r = race(50, (i) => 60 + (i > 200 && i < 400 ? noise(3)(i) * 110 : noise(3)(i) * 10));
    const second = (s: number): number => r.delays[Math.round((s - 1) * 60)]!;
    expect(second(9)).toBe(RENDER_DELAY_MS);
    expect(second(19)).toBeGreaterThan(112);
    expect(second(22)).toBeGreaterThan(106); // not at once: the next bad patch is likely near
    expect(second(45)).toBe(RENDER_DELAY_MS);
    expect(r.backwards).toBe(0);
    expect(r.uneven).toBeLessThan(0.45);
  });

  it('gets over long stalls without ever driving backwards', () => {
    expect(race(20, (i) => (i === 200 ? 700 : 60)).backwards).toBe(0);
    // Seen on a real tunnel: everything 0.7 s late for a second, then all at once.
    const r = race(20, (i) => (i >= 200 && i < 222 ? 700 : 60));
    expect(r.backwards).toBe(0);
    expect(r.delays.at(-1)).toBeLessThan(MAX_DELAY_MS);
  });

  it('follows a line that becomes slower for good', () => {
    const b = new SnapshotBuffer();
    const out = new CarSample();
    for (let i = 0; i < 400; i++) b.push(at(i * 50, i * 2.5), i * 50 + (i < 100 ? 40 : 240));
    b.sample(399 * 50 + 240, out);
    const behind = 399 * 50 - out.position.z / 0.05;
    expect(behind).toBeGreaterThan(60); // on real packets, not on guesses
    expect(behind).toBeLessThan(MAX_DELAY_MS);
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
  it('puts the public address first, even for a host on localhost or the Wi-Fi', () => {
    const tunnel = 'https://fast-car.trycloudflare.com';
    for (const from of ['http://localhost:3000/', 'http://192.168.1.39:3000/', 'https://fast-car.trycloudflare.com/']) {
      expect(inviteUrl(page(from), '192.168.1.39', 'ABC23', tunnel)).toBe(`${tunnel}/?room=ABC23`);
    }
    expect(inviteUrl(page('http://localhost:3000/'), '192.168.1.39', 'ABC23', null)).toBe('http://192.168.1.39:3000/?room=ABC23');
  });
  it('accepts only an internet address from the server', () => {
    expect(publicOriginFrom({ url: 'https://fast-car.trycloudflare.com/x?y' })).toBe('https://fast-car.trycloudflare.com');
    for (const url of [null, undefined, 5, '', 'nonsense', 'http://race.example.com', 'https://localhost', 'https://192.168.1.39', 'javascript:alert(1)']) expect(publicOriginFrom({ url })).toBeNull();
    expect(publicOriginFrom(null)).toBeNull();
  });
  it('knows who can open a link, for the badge', () => {
    for (const url of ['https://fast-car.trycloudflare.com/?room=ABC23', 'https://apex-rush.onrender.com', 'https://192.com']) expect(reachOf(url)).toBe('internet');
    for (const url of ['http://192.168.1.39:3000/?room=ABC23', 'https://192.168.1.39', 'http://race.example.com', 'https://gaming-pc.local', 'https://gaming-pc']) expect(reachOf(url)).toBe('wifi');
    for (const url of ['http://localhost:3000/?room=ABC23', 'http://127.0.0.1:3000', 'http://[::1]:3000']) expect(reachOf(url)).toBe('device');
  });
  it('encrypts the race connection whenever the page is encrypted', () => {
    expect(socketUrl(page('https://fast-car.trycloudflare.com/?room=ABC23'))).toBe('wss://fast-car.trycloudflare.com/ws');
    expect(socketUrl(page('http://localhost:3000/'))).toBe('ws://localhost:3000/ws');
  });
  it('rates a delay', () => {
    expect([1, 79, 80, 199, 200, 900].map(pingLevel)).toEqual(['good', 'good', 'fair', 'fair', 'poor', 'poor']);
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
