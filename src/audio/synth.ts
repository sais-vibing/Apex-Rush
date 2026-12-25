import { mulberry32 } from '@/core/math';

/**
 * Every sound as numbers: engine waveforms and short recordings, computed once on the first tap. No files and no
 * Web Audio in here, so tests can look at them.
 */
export const BAKE_RATE = 24_000; // the browser resamples; plenty for bangs and beeps

export type Shot = 'pop' | 'thud' | 'crunch' | 'count' | 'go' | 'lap' | 'finish';

const TAU = Math.PI * 2;
const HARMONICS = 96;

/**
 * One turn of the oscillator is one full engine cycle: two turns of the crank, eight cylinders. So harmonic 8 is
 * the firing note, 4 is one bank against the other, and the weak ones between them make it growl instead of hum.
 * `bright` 0 is the engine coasting, 1 is full load.
 */
export const engineWave = (bright: number): { real: Float32Array<ArrayBuffer>; imag: Float32Array<ArrayBuffer> } => {
  const real = new Float32Array(HARMONICS + 1);
  const imag = new Float32Array(HARMONICS + 1);
  const random = mulberry32(8600); // scattered phases, or all harmonics peak together once per cycle
  const falloff = 1.05 - bright * 0.5;
  for (let h = 1; h <= HARMONICS; h++) {
    const kind = h % 8 === 0 ? 1 : h % 4 === 0 ? 0.42 : h % 2 === 0 ? 0.17 : 0.06 + bright * 0.03;
    const level = (kind / (h / 8) ** falloff) * (h < 8 ? (h / 8) ** 1.4 : 1);
    const phase = random() * TAU;
    real[h] = Math.cos(phase) * level;
    imag[h] = Math.sin(phase) * level;
  }
  return { real, imag };
};

/** Soft clipping: adds overtones the harder the engine is pushed into it. */
export const driveCurve = (amount: number): Float32Array<ArrayBuffer> => {
  const curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / 512) - 1) * amount) / Math.tanh(amount);
  return curve;
};

/** Two seconds of noise that loops without a seam: the end is blended into what came before the start. */
export const noiseLoop = (rate = BAKE_RATE): Float32Array<ArrayBuffer> => {
  const n = rate * 2;
  const blend = Math.round(rate * 0.05);
  const random = mulberry32(77);
  const raw = Float32Array.from({ length: n + blend }, () => random() * 2 - 1);
  const out = raw.slice(blend);
  for (let i = 0; i < blend; i++) {
    const t = (i + 1) / blend;
    const at = n - blend + i;
    out[at] = out[at]! * Math.cos((t * Math.PI) / 2) + raw[i]! * Math.sin((t * Math.PI) / 2);
  }
  return out;
};

/** Always as loud as fits, so loudness is decided where a sound is played. */
const bake = (seconds: number, wave: (t: number) => number, rate = BAKE_RATE): Float32Array<ArrayBuffer> => {
  const out = new Float32Array(Math.round(seconds * rate));
  const fade = rate * 0.006;
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = wave(i / rate) * Math.min(1, i / 24, (out.length - 1 - i) / fade); // no clicks at the ends
    peak = Math.max(peak, Math.abs(out[i]!));
  }
  return out.map((v) => (v / peak) * 0.95);
};

/** Noise with the top taken off, `keep` 0..1 of it. */
const softNoise = (seed: number, keep: number): (() => number) => {
  const random = mulberry32(seed);
  let last = 0;
  return () => (last += (random() * 2 - 1 - last) * keep);
};

/** A struck note: quick attack, a few overtones that die sooner than the note itself. */
const note = (t: number, start: number, hz: number, decay: number): number => {
  const at = t - start;
  if (at < 0) return 0;
  const attack = Math.min(1, at / 0.004);
  return attack * (Math.sin(TAU * hz * at) * Math.exp(-at * decay) + 0.35 * Math.sin(TAU * hz * 2 * at) * Math.exp(-at * decay * 1.8) + 0.12 * Math.sin(TAU * hz * 3.01 * at) * Math.exp(-at * decay * 3));
};

/** A flat tone with a clear end, as on start lights. */
const tone = (t: number, hz: number, length: number): number =>
  (Math.sin(TAU * hz * t) + 0.22 * Math.sin(TAU * hz * 3 * t)) * Math.min(1, t / 0.004, Math.max(0, (length - t) / 0.05)) * 0.6;

const FINISH = [[0, 392], [0.13, 523.25], [0.26, 659.25], [0.42, 783.99], [0.42, 1046.5], [0.42, 523.25], [0.42, 261.63]] as const;

export const bakeShot = (shot: Shot): Float32Array<ArrayBuffer> => {
  switch (shot) {
    case 'pop': {
      const rough = softNoise(1, 0.55);
      return bake(0.16, (t) => (rough() * 1.5 * Math.exp(-t * 42) + Math.sin(TAU * (150 - t * 420) * t) * Math.exp(-t * 34)) * 0.9);
    }
    case 'thud': {
      const rough = softNoise(2, 0.12);
      return bake(0.42, (t) => Math.sin(TAU * (62 + 58 * Math.exp(-t * 24)) * t) * Math.exp(-t * 11) * 0.95 + rough() * 1.6 * Math.exp(-t * 17));
    }
    case 'crunch': {
      // Bent metal: overtones that don't fit together, under a burst of noise that crackles as it ends.
      const rough = softNoise(3, 0.8);
      const random = mulberry32(4);
      let grain = 1;
      return bake(0.5, (t) => {
        if (random() < 0.012) grain = 0.25 + random();
        const metal = Math.sin(TAU * 417 * t) + Math.sin(TAU * 893 * t) * 0.8 + Math.sin(TAU * 1531 * t) * 0.6 + Math.sin(TAU * 2467 * t) * 0.4;
        return metal * 0.12 * Math.exp(-t * 15) + rough() * 0.8 * grain * Math.exp(-t * 12);
      });
    }
    case 'count':
      return bake(0.2, (t) => tone(t, 440, 0.18));
    case 'go':
      return bake(0.62, (t) => tone(t, 880, 0.6));
    case 'lap':
      return bake(0.9, (t) => (note(t, 0, 987.77, 6) + note(t, 0.1, 1318.5, 5)) * 0.42);
    case 'finish':
      return bake(2.4, (t) => FINISH.reduce((sum, [start, hz]) => sum + note(t, start, hz, 1.9), 0) * 0.19 * Math.min(1, (2.4 - t) / 0.4));
  }
};
