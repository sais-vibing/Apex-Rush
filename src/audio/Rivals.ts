import type { Vector3 } from 'three';
import { clamp, damp } from '@/core/math';
import type { VehicleState } from '@/vehicle/types';
import { cycleHz, doppler, EARSHOT, revs, rivalLevel } from './mix';
import { filter, gain, Glide } from './nodes';
import { engineWave } from './synth';

export interface Rival {
  readonly state: VehicleState;
}

const NOBODY = -1;
/** A voice fades out for this long before it moves to another car, or its pitch would jump. */
const SWITCH_S = 0.12;

/**
 * Gives a few voices to the closest cars. A car keeps its voice until another is clearly closer, so two cars
 * side by side don't swap every frame.
 */
export class VoicePicker {
  /** Car id per voice, or -1. */
  readonly ids: number[];

  constructor(count: number) {
    this.ids = Array<number>(count).fill(NOBODY);
  }

  /** `distanceOf` is Infinity for a car that has left. */
  update(cars: ReadonlyMap<number, Rival>, distanceOf: (id: number) => number): void {
    const { ids } = this;
    for (let v = 0; v < ids.length; v++) if (ids[v] !== NOBODY && distanceOf(ids[v]!) > EARSHOT * 1.1) ids[v] = NOBODY;
    for (const id of cars.keys()) {
      const d = distanceOf(id);
      if (d > EARSHOT || ids.includes(id)) continue;
      let worst = 0;
      for (let v = 0; v < ids.length; v++) if (this.held(v, distanceOf) > this.held(worst, distanceOf)) worst = v;
      if (d < this.held(worst, distanceOf) * 0.8) ids[worst] = id;
    }
  }

  clear(): void {
    this.ids.fill(NOBODY);
  }

  private held(voice: number, distanceOf: (id: number) => number): number {
    const id = this.ids[voice]!;
    return id === NOBODY ? Infinity : distanceOf(id);
  }
}

interface Voice {
  readonly pitch: Glide;
  readonly cutoff: Glide;
  readonly level: Glide;
  readonly pan: Glide;
  id: number;
  wait: number;
  /** Smoothed speed at which the car moves away, m/s. */
  apart: number;
}

/** The engines of the closest opponents, panned and fading with distance. */
export class Rivals {
  private readonly picker: VoicePicker;
  private readonly voices: Voice[];
  private readonly distances = new Map<number, number>();
  private readonly distanceOf = (id: number): number => this.distances.get(id) ?? Infinity;

  constructor(ctx: BaseAudioContext, out: AudioNode, count: number) {
    this.picker = new VoicePicker(count);
    const { real, imag } = engineWave(0.55);
    const wave = ctx.createPeriodicWave(real, imag);
    this.voices = Array.from({ length: count }, (_, i) => {
      const pan = ctx.createStereoPanner();
      pan.connect(out);
      const level = gain(ctx, pan, 0);
      const cutoff = filter(ctx, level, 'lowpass', 900);
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(wave);
      osc.detune.value = i * 14 - 14; // no two cars exactly alike
      osc.connect(cutoff);
      osc.start();
      return {
        pitch: new Glide(osc.frequency, ctx, 0.035, 8), cutoff: new Glide(cutoff.frequency, ctx, 0.05, 900),
        level: new Glide(level.gain, ctx, 0.04), pan: new Glide(pan.pan, ctx, 0.05), id: NOBODY, wait: 0, apart: 0,
      };
    });
  }

  /** `ear` is the camera, `right` its unit vector to the right, `motion` how fast it moves. */
  update(cars: ReadonlyMap<number, Rival>, ear: Vector3, right: Vector3, motion: Vector3, dt: number): void {
    this.distances.clear();
    for (const [id, { state }] of cars) this.distances.set(id, state.position.distanceTo(ear));
    this.picker.update(cars, this.distanceOf);
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i]!;
      const wanted = this.picker.ids[i]!;
      if (v.id !== wanted) {
        v.id = wanted;
        v.wait = SWITCH_S;
        v.apart = 0;
      }
      v.wait = Math.max(0, v.wait - dt);
      const s = cars.get(v.id)?.state;
      if (!s || v.wait > 0) {
        v.level.to(0);
        continue;
      }
      const d = Math.max(this.distanceOf(v.id), 1);
      const x = (s.position.x - ear.x) / d;
      const z = (s.position.z - ear.z) / d;
      v.apart = damp(v.apart, (s.linearVelocity.x - motion.x) * x + (s.linearVelocity.z - motion.z) * z, 8, dt);
      const r = revs(s.rpm);
      v.pitch.to(cycleHz(s.rpm) * doppler(v.apart));
      v.cutoff.to((500 + 1900 * r) * clamp(1.15 - d / EARSHOT, 0.25, 1));
      v.pan.to(clamp((x * right.x + z * right.z) * 0.8 * clamp(d / 5, 0, 1), -0.8, 0.8));
      v.level.to(rivalLevel(d) * (0.35 + 0.45 * r) * 0.5);
    }
  }

  silence(): void {
    this.picker.clear();
    for (const v of this.voices) {
      v.id = NOBODY;
      v.level.to(0);
    }
  }
}
