import { clamp } from '@/core/math';
import type { VehicleState } from '@/vehicle/types';
import { cycleHz, engineMix, revs, squealLevel, type EngineMix } from './mix';
import { filter, gain, Glide } from './nodes';
import { driveCurve, engineWave } from './synth';

/** Seconds the engine lets off during an upshift. The pitch drop itself comes with the telemetry. */
const SHIFT_CUT = 0.09;

/** What the tyres and the body are touching this frame, all 0..1. */
export interface Contact {
  /** Rubber sliding on the road. */
  slide: number;
  /** Share of the car rolling on dirt, scaled by speed. */
  verge: number;
  /** Bodywork along a rail or another car, scaled by speed. */
  scrape: number;
}

/** Everything the player's own car sounds like, apart from one-off bangs. A fixed set of nodes for the whole session. */
export class CarVoice {
  private readonly mix: EngineMix = { load: 0, cutoff: 0, level: 0 };
  private readonly set: Record<
    'pitch' | 'pitch2' | 'sub' | 'coast' | 'load' | 'subLevel' | 'intake' | 'intakeHz' | 'drive' | 'cutoff' | 'level'
    | 'squeal' | 'squealHz' | 'squealHz2' | 'verge' | 'vergeHz' | 'scrape' | 'scrapeHz' | 'jet' | 'jetHz' | 'whine' | 'whineHz', Glide>;
  private cut = 0;
  private spool = 0;

  constructor(ctx: BaseAudioContext, out: AudioNode, noise: AudioNode) {
    // Engine: two banks slightly apart in pitch and a deep octave below, into distortion, into a low-pass.
    const level = gain(ctx, out, 0);
    const cutoff = filter(ctx, level, 'lowpass', 600, 0.9);
    const shaper = ctx.createWaveShaper();
    shaper.curve = driveCurve(2.2);
    shaper.oversample = '2x';
    shaper.connect(cutoff);
    const drive = gain(ctx, shaper, 0.4);
    const voice = (wave: PeriodicWave | null, to: AudioNode): [OscillatorNode, GainNode] => {
      const g = gain(ctx, to, 0);
      const osc = ctx.createOscillator();
      if (wave) osc.setPeriodicWave(wave);
      else osc.type = 'triangle';
      osc.connect(g);
      osc.start();
      return [osc, g];
    };
    const wave = (bright: number): PeriodicWave => {
      const { real, imag } = engineWave(bright);
      return ctx.createPeriodicWave(real, imag);
    };
    const [coastOsc, coast] = voice(wave(0), drive);
    const [loadOsc, load] = voice(wave(1), drive);
    loadOsc.detune.value = 9;
    const [subOsc, sub] = voice(null, drive);
    const intake = gain(ctx, cutoff, 0);
    const intakeBand = filter(ctx, intake, 'bandpass', 500, 1.1);
    noise.connect(intakeBand);

    // Tyres: noise through two narrow bands reads as a howl instead of a hiss.
    const squeal = gain(ctx, out, 0);
    const squealBand = filter(ctx, squeal, 'bandpass', 900, 11);
    const squealBand2 = filter(ctx, squeal, 'bandpass', 1500, 14);
    noise.connect(squealBand);
    noise.connect(squealBand2);
    const verge = gain(ctx, out, 0);
    const vergeBand = filter(ctx, verge, 'lowpass', 120, 2.5);
    noise.connect(vergeBand);
    const scrape = gain(ctx, out, 0);
    const scrapeBand = filter(ctx, scrape, 'bandpass', 2300, 2.6);
    noise.connect(scrapeBand);

    // Nitro: a low rush of air and a turbine that spools up over it.
    const jet = gain(ctx, out, 0);
    const jetBand = filter(ctx, jet, 'lowpass', 300, 1.6);
    noise.connect(jetBand);
    const [whineOsc, whine] = voice(null, out);

    const glide = (param: AudioParam, time: number, start = 0): Glide => new Glide(param, ctx, time, start);
    this.set = {
      pitch: glide(coastOsc.frequency, 0.018, 8), pitch2: glide(loadOsc.frequency, 0.018, 8), sub: glide(subOsc.frequency, 0.018, 33),
      coast: glide(coast.gain, 0.04), load: glide(load.gain, 0.03), subLevel: glide(sub.gain, 0.05),
      intake: glide(intake.gain, 0.04), intakeHz: glide(intakeBand.frequency, 0.04, 500),
      drive: glide(drive.gain, 0.03, 0.4), cutoff: glide(cutoff.frequency, 0.03, 600), level: glide(level.gain, 0.03),
      squeal: glide(squeal.gain, 0.05), squealHz: glide(squealBand.frequency, 0.08, 900), squealHz2: glide(squealBand2.frequency, 0.08, 1500),
      verge: glide(verge.gain, 0.06), vergeHz: glide(vergeBand.frequency, 0.1, 120),
      scrape: glide(scrape.gain, 0.03), scrapeHz: glide(scrapeBand.frequency, 0.08, 2300),
      jet: glide(jet.gain, 0.09), jetHz: glide(jetBand.frequency, 0.12, 300),
      whine: glide(whine.gain, 0.1), whineHz: glide(whineOsc.frequency, 0.08, 1500),
    };
  }

  /** The gearbox changed up: a short gap in the pull. */
  shift(): void {
    this.cut = SHIFT_CUT;
  }

  update(s: VehicleState, contact: Readonly<Contact>, dt: number): void {
    const { set, mix } = this;
    this.cut = Math.max(0, this.cut - dt);
    const load = this.cut > 0 ? 0.05 : Math.max(clamp(s.throttle, 0, 1), s.nitroActive ? 1 : 0);
    engineMix(s.rpm, load, mix);
    const hz = cycleHz(s.rpm);
    const r = revs(s.rpm);
    set.pitch.to(hz);
    set.pitch2.to(hz);
    set.sub.to(hz * 4);
    set.coast.to(0.6 - 0.35 * load);
    set.load.to(0.12 + 0.6 * load);
    set.subLevel.to(0.4 - 0.2 * r);
    set.intakeHz.to(350 + 1500 * r);
    set.intake.to((0.05 + 0.5 * load) * (0.2 + 0.8 * r) * 0.5);
    set.drive.to(mix.load);
    set.cutoff.to(mix.cutoff);
    set.level.to(mix.level * 0.4);

    const pace = Math.abs(s.speed);
    const squeal = squealLevel(contact.slide, pace);
    set.squeal.to(squeal * 0.95);
    set.squealHz.to(720 + 260 * squeal + pace * 4);
    set.squealHz2.to(1330 + 380 * squeal + pace * 6);
    set.verge.to(contact.verge * 1.15);
    set.vergeHz.to(70 + Math.min(pace, 60) * 2.2);
    set.scrape.to(contact.scrape * 0.55);
    set.scrapeHz.to(1500 + Math.min(pace, 70) * 26);

    // The turbine takes a second to spool up and less to run down.
    this.spool = clamp(this.spool + (s.nitroActive ? dt * 1.1 : -dt * 2.2), 0, 1);
    set.jet.to(s.nitroActive ? 0.85 : 0);
    set.jetHz.to(260 + 420 * this.spool);
    set.whine.to(this.spool * this.spool * 0.035);
    set.whineHz.to(1500 + 1900 * this.spool);
  }
}
