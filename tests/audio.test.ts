import { Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine, type Hearing } from '@/audio/AudioEngine';
import { cycleHz, EARSHOT, engineMix, hitLevel, masterGain, rivalLevel, squealLevel } from '@/audio/mix';
import { RaceCues } from '@/audio/RaceCues';
import { VoicePicker, type Rival } from '@/audio/Rivals';
import { bakeShot, engineWave, noiseLoop, type Shot } from '@/audio/synth';
import { CAR, TRACK } from '@/core/config';
import { CarEffects, type CarSounds } from '@/fx/CarEffects';
import { gearAt, rpmAt } from '@/vehicle/handling';
import { VehicleState } from '@/vehicle/types';
import { path } from './helpers';

const DT = 1 / 60;

// --- A stand-in for Web Audio that counts what is made and remembers what is set. --------------------

class Param {
  value = 0;
  setTargetAtTime(v: number): void {
    if (!Number.isFinite(v)) throw new TypeError('non-finite');
    this.value = v;
  }
  setValueAtTime(v: number): void {
    this.setTargetAtTime(v);
  }
}

class FakeContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  onstatechange: (() => void) | null = null;
  destination = {};
  made = 0;
  gains: { gain: Param }[] = [];
  shots: { stopped: boolean; onended: (() => void) | null; loop: boolean; disconnected: boolean }[] = [];
  private node(extra: object = {}) {
    this.made++;
    const node = { connect() {}, disconnected: false, disconnect() { node.disconnected = true; }, start() {}, stop() { (node as { stopped?: boolean }).stopped = true; }, ...extra };
    return node;
  }
  createGain() {
    const g = this.node({ gain: new Param() }) as unknown as { gain: Param };
    this.gains.push(g);
    return g;
  }
  createBiquadFilter = () => this.node({ frequency: new Param(), Q: new Param(), gain: new Param() });
  createWaveShaper = () => this.node();
  createStereoPanner = () => this.node({ pan: new Param() });
  createPeriodicWave = () => ({});
  createOscillator = () => this.node({ frequency: new Param(), detune: new Param(), setPeriodicWave() {} });
  createDynamicsCompressor = () => this.node({ threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() });
  sampleRate = 48_000;
  createBuffer = () => ({ copyToChannel() {} });
  createBufferSource() {
    const s = this.node({ playbackRate: new Param(), stopped: false, onended: null, loop: false });
    this.shots.push(s as never);
    return s;
  }
  private become(state: AudioContextState): Promise<void> {
    if (this.state !== state) {
      this.state = state;
      this.onstatechange?.();
    }
    return Promise.resolve();
  }
  resume = () => this.become('running');
  suspend = () => this.become('suspended');
  close = () => this.become('closed');
}

let ctx: FakeContext;
let created = 0;
let page: EventTarget & { hidden: boolean };
let engine: AudioEngine;
const tap = (): void => void window.dispatchEvent(new Event('click'));
const world = (over: Partial<Hearing> = {}): Hearing => {
  const car = new VehicleState();
  car.rpm = 5000;
  car.speed = 40;
  return { car, rivals: new Map(), ear: new Vector3(), right: new Vector3(1, 0, 0), cockpit: false, world: 1, menu: false, ...over };
};
const run = (h: Hearing, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i++) engine.update(h, DT);
};
/** One-off sounds started so far. The first two sources are the noise loop and the silent sample of the unlock. */
const shots = () => ctx.shots.slice(2);

beforeEach(() => {
  created = 0;
  ctx = new FakeContext();
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', {});
  engine = new AudioEngine(() => {
    created++;
    return ctx as unknown as AudioContext;
  });
});
afterEach(() => {
  engine.dispose();
  vi.unstubAllGlobals();
});

describe('AudioEngine life cycle', () => {
  it('makes no context before the first tap, and only one ever', () => {
    run(world(), 1);
    expect([created, engine.state]).toEqual([0, 'locked']);
    tap();
    tap();
    expect([created, engine.state]).toEqual([1, 'running']);
  });

  it('ignores events the browser does not count as a gesture', () => {
    vi.stubGlobal('navigator', { userActivation: { isActive: false } });
    tap();
    expect(created).toBe(0);
  });

  it('races on silently when the browser has no sound', () => {
    const quiet = new AudioEngine(() => { throw new Error('no device'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    tap();
    tap();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(() => { quiet.update(world(), DT); quiet.hit(9000); quiet.cue('go'); }).not.toThrow();
    warn.mockRestore();
    quiet.dispose();
  });

  it('sleeps while the page is hidden and wakes with it', () => {
    tap();
    run(world(), 1);
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(ctx.state).toBe('suspended');
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(ctx.state).toBe('running');
  });

  it('comes back with the next tap after a phone call took the sound away', () => {
    tap();
    run(world(), 1);
    const { resume } = ctx;
    ctx.resume = () => Promise.reject(new Error('needs a tap')) as never;
    ctx.state = 'interrupted' as AudioContextState;
    ctx.onstatechange?.();
    run(world(), 1);
    expect(ctx.state).toBe('interrupted');
    ctx.resume = resume;
    tap();
    expect(ctx.state).toBe('running');
  });

  it('turns down in the menu but keeps running, so the next race needs no tap', () => {
    tap();
    run(world(), 1);
    const [master, worldGain] = [ctx.gains[0]!.gain, ctx.gains[1]!.gain];
    expect([master.value, worldGain.value]).toEqual([1, 1]);
    engine.pop(1);
    run(world({ world: 0, menu: true }), 0.1);
    expect([master.value, worldGain.value, engine.report.shots]).toEqual([0, 0, 1]); // still fading
    run(world({ world: 0, menu: true }), 30);
    expect([ctx.state, engine.report.shots]).toEqual(['running', 0]);
    ctx.resume = () => Promise.reject(new Error('needs a tap')) as never; // a race started by the server, not by a finger
    run(world({ world: 0 }), 5); // lobby
    run(world(), 0.1);
    expect([master.value, worldGain.value, ctx.state]).toEqual([1, 1, 'running']);
  });

  it('plays a start beep that came while the sound was still held back', () => {
    tap();
    ctx.state = 'suspended';
    engine.update(world(), DT);
    engine.cue('count');
    expect(shots()).toHaveLength(0);
    ctx.resume();
    engine.update(world(), DT);
    expect(shots()).toHaveLength(1);
  });

  it('mutes by turning down, plays nothing meanwhile, and follows the volume', () => {
    tap();
    const master = ctx.gains[0]!.gain;
    engine.update(world(), DT);
    engine.setVolume(0.5, false);
    expect(master.value).toBeCloseTo(0.25);
    engine.setVolume(0.5, true);
    expect(master.value).toBe(0);
    run(world(), 5);
    engine.hit(9000);
    engine.cue('go');
    expect(ctx.state).toBe('running');
    expect(shots()).toHaveLength(0);
    engine.setVolume(0.5, false);
    expect(master.value).toBe(0.25);
  });

  it('closes for good', () => {
    tap();
    engine.dispose();
    expect(ctx.state).toBe('closed');
    tap();
    expect(created).toBe(1);
  });
});

describe('sound on a phone', () => {
  /** Like iOS: the sound starts only inside an event the phone accepts. */
  const locked = (accepts: readonly string[]): string[] => {
    const tried: string[] = [];
    const { resume } = ctx;
    ctx.state = 'suspended';
    ctx.resume = () => {
      tried.push(event);
      return accepts.includes(event) ? resume() : Promise.reject(new Error('not allowed')) as never;
    };
    return tried;
  };
  let event = '';
  const fire = (type: string): void => {
    event = type;
    window.dispatchEvent(new Event(type));
    event = '';
  };

  it.each(['touchstart', 'touchend', 'pointerdown', 'pointerup', 'click', 'keydown'])('opens inside %s', (type) => {
    locked([type]);
    fire(type);
    expect([created, engine.state]).toEqual([1, 'running']);
  });

  it('keeps asking with every touch until the phone agrees, also when a finger lands on a pedal', () => {
    const tried = locked(['touchend']);
    for (const type of ['touchstart', 'pointerdown', 'pointerup']) fire(type);
    expect([created, engine.state]).toEqual([1, 'suspended']);
    const nudges = ctx.shots.length;
    fire('touchend');
    expect(ctx.shots.length).toBe(nudges + 1); // the silent sample has to play inside the touch that counts
    expect(engine.state).toBe('running');
    const { length } = tried;
    fire('touchstart');
    expect(tried).toHaveLength(length); // running: nothing left to ask
  });

  it('counts "interrupted" as not running, and recovers on return to the page or the next touch', () => {
    fire('touchend');
    run(world(), 1);
    const call = (): void => {
      ctx.state = 'interrupted' as AudioContextState;
    };
    call();
    page.dispatchEvent(new Event('visibilitychange'));
    expect(engine.state).toBe('running');
    call();
    fire('touchstart');
    expect(engine.state).toBe('running');
  });

  it('asks for a tap only while a race should be heard and is not', () => {
    const shown = (over: Partial<Hearing> = {}): boolean => {
      run(world(over), 1);
      return engine.blocked;
    };
    expect(shown({ world: 0, menu: true })).toBe(false);
    expect(shown({ world: 0 })).toBe(false); // lobby
    expect(shown()).toBe(true); // no tap yet at all
    engine.setVolume(1, true);
    expect(shown()).toBe(false);
    engine.setVolume(1, false);
    locked(['touchend']);
    fire('touchstart');
    expect(shown()).toBe(true);
    fire('touchend');
    engine.update(world(), DT);
    expect(engine.blocked).toBe(false);
    ctx.state = 'suspended';
    engine.update(world(), DT);
    expect(engine.blocked).toBe(false); // the moment it takes to wake up is no reason to alarm anyone
  });

  it('asks to play like a video, so the ringer switch does not silence it, before the context exists', () => {
    const audioSession = { type: 'auto' };
    vi.stubGlobal('navigator', { audioSession });
    let atCreation = '';
    const e = new AudioEngine(() => {
      atCreation = audioSession.type;
      return new FakeContext() as unknown as AudioContext;
    });
    expect(audioSession.type).toBe('auto'); // nothing before the first tap
    tap();
    expect(atCreation).toBe('playback');
    e.dispose();
  });

  it('starts without an audio session, and with one that refuses', () => {
    vi.stubGlobal('navigator', { audioSession: Object.defineProperty({}, 'type', { set() { throw new Error('denied'); } }) });
    expect(tap).not.toThrow();
    expect(engine.state).toBe('running');
  });

  it('adds no nodes over a hundred interruptions, mutes and races', () => {
    fire('touchend');
    run(world(), 0.1);
    const before = [ctx.made, created];
    for (let i = 0; i < 100; i++) {
      ctx.state = 'interrupted' as AudioContextState;
      for (const type of ['touchstart', 'pointerdown', 'pointerup', 'touchend', 'click']) fire(type);
      engine.setVolume(1, i % 2 === 0);
      run(world({ world: 0, menu: true }), 0.1);
      run(world(), 0.1);
    }
    expect([ctx.made, created]).toEqual(before);
  });
});

describe('AudioEngine nodes', () => {
  it('makes none while driving, and never keeps more than its channels of one-off sounds', () => {
    tap();
    const rivals = new Map<number, Rival>(Array.from({ length: 7 }, (_, i) => {
      const state = new VehicleState();
      state.position.set(i * 9, 0, 5);
      return [i + 2, { state }];
    }));
    const h = world({ rivals });
    engine.update(h, DT);
    const before = ctx.made;
    for (let f = 0; f < 6000; f++) {
      h.car.rpm = 2000 + (f % 600) * 11;
      h.car.nitroActive = f % 300 > 200;
      engine.touch(Math.random(), Math.random(), Math.random());
      for (const [id, r] of rivals) r.state.position.z = Math.sin(f / 50 + id) * 60;
      engine.update(h, DT);
    }
    expect(ctx.made).toBe(before);
    for (let i = 0; i < 200; i++) engine.pop(1);
    expect(engine.report.shots).toBe(8);
    expect(shots().filter((s) => s.stopped && s.disconnected)).toHaveLength(192);
    for (const s of shots()) s.onended?.();
    expect(engine.report.shots).toBe(0);
    expect(shots().every((s) => s.disconnected)).toBe(true);
  });

  it('survives broken telemetry', () => {
    tap();
    const h = world();
    h.car.rpm = h.car.speed = NaN;
    expect(() => run(h, 0.1)).not.toThrow();
  });
});

describe('sound from CarEffects', () => {
  class Ear implements CarSounds {
    hits: number[] = [];
    pops = 0;
    shifts = 0;
    contact = [0, 0, 0];
    touch(...c: [number, number, number]): void { this.contact = c; }
    hit(impulse: number): void { this.hits.push(impulse); }
    pop(): void { this.pops++; }
    shift(): void { this.shifts++; }
  }
  const car = (lateral = 0): VehicleState => {
    const s = new VehicleState();
    path.at(30, lateral, 0, s.position);
    s.yaw = path.yawAt(30);
    s.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), s.yaw);
    s.speed = 40;
    s.gear = 3;
    s.throttle = 1;
    return s;
  };
  const none = { spawn() {} };
  const drive = (fx: CarEffects, s: VehicleState, ear: Ear, frames = 30): void => {
    for (let i = 0; i < frames; i++) fx.update(s, path, s.position, DT, none, ear);
  };

  it('hears each hit once, and never the count falling back to 0 on a reset', () => {
    const fx = new CarEffects();
    const ear = new Ear();
    const s = car();
    s.impactPoint.copy(s.position);
    s.impactImpulse = 8000;
    s.impactCount = 3;
    drive(fx, s, ear);
    expect(ear.hits).toEqual([8000]);
    s.impactCount = 0; // R
    drive(fx, s, ear);
    expect(ear.hits).toHaveLength(1);
    s.impactCount = 1;
    drive(fx, s, ear);
    expect(ear.hits).toHaveLength(2);
  });

  it('bangs with the flames: on an upshift, on nitro, not on a downshift', () => {
    const fx = new CarEffects();
    const ear = new Ear();
    const s = car();
    drive(fx, s, ear);
    s.gear = 4;
    drive(fx, s, ear);
    expect([ear.pops, ear.shifts]).toEqual([1, 1]);
    s.gear = 3;
    drive(fx, s, ear);
    s.nitroActive = true;
    drive(fx, s, ear);
    expect([ear.pops, ear.shifts]).toEqual([2, 1]);
  });

  it('tells sliding, dirt and scraping apart', () => {
    const ear = new Ear();
    const s = car();
    drive(new CarEffects(), s, ear);
    expect(ear.contact).toEqual([0, 0, 0]);
    s.wheels[2].slip = 0.9;
    drive(new CarEffects(), s, ear);
    expect(ear.contact[0]).toBeGreaterThan(0.8);
    for (const w of s.wheels) w.grounded = false;
    drive(new CarEffects(), s, ear);
    expect(ear.contact).toEqual([0, 0, 0]);
    const edge = car(TRACK.carLimit);
    drive(new CarEffects(), edge, ear);
    expect(ear.contact[1]).toBeGreaterThan(0.4);
    expect(ear.contact[2]).toBeGreaterThan(0.5);
  });
});

describe('RaceCues', () => {
  it('counts 3, 2, 1, go, each once', () => {
    const cues = new RaceCues();
    const heard = ['Get ready', '3', '3', '2', '1', '1', 'GO', 'GO', '', ''].map((l) => cues.update(l, 0, 'countdown'));
    expect(heard.filter(Boolean)).toEqual(['count', 'count', 'count', 'go']);
  });
  it('beeps again when a start is broken off and repeated at the same number', () => {
    const cues = new RaceCues();
    cues.update('3', 0, 'countdown');
    cues.reset();
    expect(cues.update('3', 0, 'countdown')).toBe('count');
  });
  it('chimes for a lap, plays the chord for the last, and nothing when laps fall back or the server ends the race', () => {
    const cues = new RaceCues();
    expect(cues.update('', 1, 'racing')).toBe('lap');
    expect(cues.update('', 2, 'racing')).toBe('lap');
    expect(cues.update('', 3, 'finished')).toBe('finish');
    expect(cues.update('', 0, 'racing')).toBeNull();
    expect(cues.update('', 1, 'racing')).toBe('lap');
    expect(cues.update('', 1, 'finished')).toBeNull();
  });
});

describe('VoicePicker', () => {
  const cars = (n: number) => new Map<number, Rival>(Array.from({ length: n }, (_, i) => [i + 1, { state: new VehicleState() }]));
  it('gives the voices to the closest cars and takes them back out of earshot', () => {
    const d: Record<number, number> = { 1: 50, 2: 10, 3: 80, 4: 20, 5: 30 };
    const p = new VoicePicker(3);
    p.update(cars(5), (id) => d[id]!);
    expect([...p.ids].sort()).toEqual([2, 4, 5]);
    d[2] = EARSHOT * 2;
    p.update(cars(5), (id) => d[id] ?? Infinity);
    p.update(cars(5), (id) => d[id] ?? Infinity);
    expect([...p.ids].sort()).toEqual([1, 4, 5]);
  });
  it('does not swap back and forth between two cars side by side', () => {
    const p = new VoicePicker(1);
    let swaps = 0;
    let last = -2;
    for (let f = 0; f < 200; f++) {
      p.update(cars(2), (id) => 20 + Math.sin(f * 0.7 + id * 3) * 1.5);
      if (p.ids[0] !== last) swaps++;
      last = p.ids[0]!;
    }
    expect(swaps).toBeLessThanOrEqual(1);
  });
});

describe('mix', () => {
  it('raises pitch, brightness and level with revs and load', () => {
    expect(cycleHz(8600) * 8).toBeCloseTo(573, 0); // eight cylinders at the limiter
    const at = (rpm: number, load: number) => engineMix(rpm, load, { load: 0, cutoff: 0, level: 0 });
    expect(at(8000, 1).cutoff).toBeGreaterThan(at(3000, 1).cutoff * 2);
    expect(at(8000, 1).level).toBeGreaterThan(at(8000, 0).level);
  });
  it('drops the pitch with every upshift, also for cars that send no revs', () => {
    let gear = 1;
    let drops = 0;
    let rpm = 0;
    for (let v = 5; v < 90; v += 0.25) {
      const next = gearAt(v, gear);
      const now = rpmAt(v, next);
      if (next > gear) {
        expect(now).toBeLessThan(rpm * 0.9);
        drops++;
      } else expect(now).toBeGreaterThanOrEqual(rpm);
      gear = next;
      rpm = now;
    }
    expect(drops).toBeGreaterThan(4);
    expect(rpmAt(0, 0)).toBe(CAR.idleRpm);
  });
  it('is quiet when it should be', () => {
    expect([squealLevel(0, 50), squealLevel(1, 1), hitLevel(200), rivalLevel(EARSHOT), masterGain(1, true), masterGain(0, false)]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(rivalLevel(5)).toBeGreaterThan(rivalLevel(30) * 2);
  });
});

describe('baked sounds', () => {
  it('stay in range, begin and end at silence, and hold no NaN', () => {
    for (const shot of ['pop', 'thud', 'crunch', 'count', 'go', 'lap', 'finish'] as const satisfies readonly Shot[]) {
      const data = bakeShot(shot);
      const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      expect(peak, shot).toBeCloseTo(0.95);
      expect(Math.abs(data[0]!) + Math.abs(data.at(-1)!), shot).toBeLessThan(0.01);
    }
  });
  it('loops noise without a step, and gives the engine a firing note', () => {
    const n = noiseLoop();
    expect(n.every(Number.isFinite)).toBe(true);
    const { real, imag } = engineWave(1);
    const level = (h: number): number => Math.hypot(real[h]!, imag[h]!);
    expect(level(8)).toBeGreaterThan(level(7) * 4);
  });
});
