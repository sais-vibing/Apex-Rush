import type { Vector3 } from 'three';
import type { CarSounds } from '@/fx/CarEffects';
import type { VehicleState } from '@/vehicle/types';
import { CarVoice, type Contact } from './CarVoice';
import { hitLevel, masterGain } from './mix';
import { buffer, filter, gain, Glide } from './nodes';
import type { Cue } from './RaceCues';
import { Rivals, type Rival } from './Rivals';
import { Shots } from './Shots';
import { BAKE_RATE, noiseLoop } from './synth';

const RIVAL_VOICES = 3;
/** Muted or in the menu for this long, every fade has ended and one-off sounds can be cut. */
const FADED_AFTER_S = 0.7;
/** Waking up takes a moment. Only silence longer than this is worth telling the player about. */
const BLOCKED_AFTER_S = 0.5;
/** Hits closer together than this are one crash. */
const HIT_GAP_S = 0.07;
/** A start beep may come this late, because waking the audio thread takes a moment. */
const LATE_CUE_S = 0.4;
/** Every way to touch the page. On a phone the start of a touch is not yet a permission, but its end is. */
const GESTURES = ['pointerdown', 'mousedown', 'touchstart', 'touchend', 'pointerup', 'click', 'keydown'] as const;

/** How the world should sound this frame. */
export interface Hearing {
  readonly car: VehicleState;
  /** By player id. */
  readonly rivals: ReadonlyMap<number, Rival>;
  /** The camera's position and unit vector to its right. */
  readonly ear: Vector3;
  readonly right: Vector3;
  readonly cockpit: boolean;
  /** 0 in menus and while the world stands still, 1 while driving. */
  readonly world: number;
  /** In the main menu nothing sounds at all. In a lobby the finish chord may ring out. */
  readonly menu: boolean;
}

/** Everything that exists only once sound has been allowed. */
interface Graph {
  readonly ctx: AudioContext;
  readonly master: Glide;
  readonly world: Glide;
  readonly cues: Glide;
  readonly cabin: Glide;
  readonly car: CarVoice;
  readonly bangs: Shots;
  readonly cueShots: Shots;
  readonly rivals: Rivals;
}

/**
 * All sound, synthesised. The graph is fixed: a few dozen nodes built on the first tap and steered from then on.
 * Sound runs on its own thread, so the game only pays for moving some targets each frame.
 */
export class AudioEngine implements CarSounds {
  private graph: Graph | null = null;
  private broken = false;
  /** Has run at least once. */
  private opened = false;
  private volume = 1;
  private muted = false;
  private menu = true;
  /** Seconds since there was last something to hear. */
  private quietFor = 0;
  private blockedFor = 0;
  private sinceHit = 1;
  private late: { cue: Cue; age: number } | null = null;
  private readonly contact: Contact = { slide: 0, verge: 0, scrape: 0 };
  private readonly abort = new AbortController();

  constructor(private readonly create: () => AudioContext = () => new AudioContext({ latencyHint: 'interactive' })) {
    // Kept for good: iOS stops the sound for a phone call and wants another tap afterwards.
    const { signal } = this.abort;
    for (const type of GESTURES) window.addEventListener(type, this.onGesture, { signal, capture: true, passive: true });
    document.addEventListener('visibilitychange', this.sync, { signal });
    window.addEventListener('pageshow', this.sync, { signal }); // back from Safari's page cache
  }

  get state(): AudioContextState | 'locked' {
    return this.graph?.ctx.state ?? 'locked';
  }

  setVolume(volume: number, muted: boolean): void {
    this.volume = volume;
    this.muted = muted;
    this.level();
  }

  /** A race is on and should be heard, but the browser is holding the sound back until the next tap. */
  get blocked(): boolean {
    return this.blockedFor > BLOCKED_AFTER_S;
  }

  /** Once per frame, in every phase. */
  update(h: Hearing, dt: number): void {
    const { graph } = this;
    this.menu = h.menu;
    this.sinceHit += dt;
    this.blockedFor = h.world > 0 && !this.silent && !this.broken && this.state !== 'running' ? this.blockedFor + dt : 0;
    if (!graph) return;
    this.level();
    const before = this.quietFor;
    this.quietFor = this.silent ? before + dt : 0;
    if (before <= FADED_AFTER_S && this.quietFor > FADED_AFTER_S) {
      graph.bangs.stop();
      graph.cueShots.stop();
    }
    if (this.late && (this.late.age += dt) > LATE_CUE_S) this.late = null;
    if (graph.ctx.state !== 'running') return; // its clock stands still, so targets would only pile up
    graph.world.to(h.world);
    graph.cues.to(h.menu ? 0 : 1);
    if (this.late) {
      this.playCue(this.late.cue);
      this.late = null;
    }
    graph.cabin.to(h.cockpit ? -11 : 0);
    if (h.world > 0) {
      graph.car.update(h.car, this.contact, dt);
      graph.rivals.update(h.rivals, h.ear, h.right, h.car.linearVelocity, dt);
    } else {
      // The car is no longer read, so forget what it was touching: the next start must not begin with a screech.
      this.touch(0, 0, 0);
      graph.car.update(h.car, this.contact, dt);
      graph.rivals.silence();
    }
  }

  cue(cue: Cue): void {
    if (this.graph && this.graph.ctx.state !== 'running') this.late = { cue, age: 0 };
    else this.playCue(cue);
  }

  /** A new start or a reset: nothing from before may be heard. */
  reset(): void {
    this.touch(0, 0, 0);
    this.graph?.bangs.stop();
  }

  // --- CarSounds: called by CarEffects for the player's car, so flames and bangs come together --------

  touch(slide: number, verge: number, scrape: number): void {
    const c = this.contact;
    c.slide = slide;
    c.verge = verge;
    c.scrape = scrape;
  }

  shift(): void {
    this.graph?.car.shift();
  }

  pop(power: number): void {
    this.shoot('bangs', 'pop', 0.3 * power, 0.85 + Math.random() * 0.4);
  }

  hit(impulse: number): void {
    const level = hitLevel(impulse);
    if (level === 0 || this.sinceHit < HIT_GAP_S) return;
    this.sinceHit = 0;
    const pitch = 0.9 + Math.random() * 0.2;
    this.shoot('bangs', 'thud', level, pitch);
    if (level > 0.3) this.shoot('bangs', 'crunch', (level - 0.2) * 0.8, pitch);
  }

  dispose(): void {
    this.abort.abort();
    const { graph } = this;
    this.graph = null;
    if (graph) {
      graph.ctx.onstatechange = null;
      void graph.ctx.close().catch(() => {});
    }
  }

  // --- Life cycle ---------------------------------------------------------------------------------

  /** Nothing would be heard whatever happens. */
  private get silent(): boolean {
    return this.muted || this.volume === 0 || this.menu;
  }

  /** Runs inside the event itself: a phone allows sound only there. Costs nothing once it is running. */
  private readonly onGesture = (e: Event): void => {
    if (this.graph?.ctx.state === 'running') return;
    // Asking before the page was ever touched is refused, with a warning in the console. The end of a touch
    // always gets to ask, whatever the browser says about its own state.
    const { userActivation: touched } = navigator;
    if (touched && !touched.isActive && !touched.hasBeenActive && !(e.isTrusted && (e.type === 'touchend' || e.type === 'click'))) return;
    if (!this.graph && !this.broken) {
      try {
        claimPlayback(); // before the context, which starts in whatever session is set
        this.graph = this.build();
      } catch (error) {
        this.broken = true; // no sound device, or the browser has run out of contexts: race on without
        console.warn('No sound:', error);
      }
    }
    if (this.graph && !this.opened) nudge(this.graph.ctx);
    this.sync();
  };

  /** Menus and mute turn the sound down instead of stopping it: a phone may refuse to start it again without a tap. */
  private level(): void {
    this.graph?.master.to(masterGain(this.volume, this.muted || this.menu));
  }

  /**
   * Keeps the audio thread running for as long as the page can be seen. Also runs whenever its state changes:
   * iOS has a state of its own, "interrupted", for phone calls and Siri, so only "running" counts as running.
   */
  private readonly sync = (): void => {
    const { graph } = this;
    if (!graph) return;
    const { ctx } = graph;
    if (ctx.state === 'closed') return;
    if (ctx.state === 'running') this.opened = true;
    if (document.hidden) {
      if (ctx.state === 'running') void ctx.suspend().catch(() => {});
    } else if (ctx.state !== 'running') void ctx.resume().catch(() => {}); // refused: the next tap tries again
  };

  private playCue(cue: Cue): void {
    this.shoot('cueShots', cue, cue === 'finish' ? 0.75 : 0.5);
  }

  private shoot(on: 'bangs' | 'cueShots', shot: Parameters<Shots['play']>[0], level: number, pitch = 1): void {
    const { graph } = this;
    // While the sound is held back they would wait and all go off together.
    if (graph?.ctx.state === 'running' && !this.silent) graph[on].play(shot, level, pitch);
  }

  private build(): Graph {
    const ctx = this.create();
    ctx.onstatechange = this.sync;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 8;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.16;
    limiter.connect(ctx.destination);
    const master = gain(ctx, limiter);
    // The cabin takes the edge off everything outside. Start lights and chimes stay clear.
    const cabin = filter(ctx, master, 'highshelf', 1500);
    // Nobody hears below this, small speakers least of all, but it would eat the headroom.
    const world = gain(ctx, filter(ctx, cabin, 'highpass', 48));
    const cues = gain(ctx, master);
    const noise = ctx.createBufferSource();
    noise.buffer = buffer(ctx, noiseLoop(), BAKE_RATE);
    noise.loop = true;
    noise.start();
    return {
      ctx,
      master: new Glide(master.gain, ctx, 0.03, masterGain(this.volume, this.muted || this.menu)),
      world: new Glide(world.gain, ctx, 0.08),
      cues: new Glide(cues.gain, ctx, 0.015),
      cabin: new Glide(cabin.gain, ctx, 0.06),
      car: new CarVoice(ctx, world, noise),
      bangs: new Shots(ctx, world),
      cueShots: new Shots(ctx, cues),
      rivals: new Rivals(ctx, world, RIVAL_VOICES),
    };
  }

  /** For checks: how the graph is doing. */
  get report(): { state: string; shots: number; time: number } {
    const g = this.graph;
    return { state: this.state, shots: g ? g.bangs.playing + g.cueShots.playing : 0, time: g?.ctx.currentTime ?? 0 };
  }
}

/**
 * iPhones silence web sound with the ringer switch unless the page says it is a player, like a video. Safari 17
 * and later only. While the game sounds, music from other apps stops.
 */
const claimPlayback = (): void => {
  try {
    const { audioSession } = navigator as Navigator & { audioSession?: { type: string } };
    if (audioSession) audioSession.type = 'playback';
  } catch {
    // Not allowed here. The game still sounds with the ringer on.
  }
};

/** One silent sample. Older iPhones open up only when something is played inside the tap. */
const nudge = (ctx: AudioContext): void => {
  const source = ctx.createBufferSource();
  source.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
  source.connect(ctx.destination);
  source.onended = () => source.disconnect();
  source.start();
};
