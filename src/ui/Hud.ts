import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600-italic.css';
import '@fontsource/barlow-condensed/latin-700-italic.css';
import './hud.css';
import type { CameraMode } from '@/camera/CameraDirector';
import { CAR, MPS_TO_MPH } from '@/core/config';
import { clamp } from '@/core/math';
import { MAX_PLAYERS } from '@/net/protocol';
import type { VehicleState } from '@/vehicle/types';
import type { LapTimer } from '@/world/LapTimer';
import type { TrackPath } from '@/world/TrackPath';
import { formatTime, gearLabel, pingLevel } from './format';

const SWEEP = 135;

const polar = (deg: number, r: number): string => {
  const a = ((deg - 90) * Math.PI) / 180;
  return `${(100 + Math.cos(a) * r).toFixed(2)} ${(100 + Math.sin(a) * r).toFixed(2)}`;
};
const arc = (from: number, to: number, r: number): string =>
  `M${polar(from, r)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${polar(to, r)}`;

export interface HudActions {
  pause(): void;
  camera(): void;
  mute(): void;
  invite(): void;
}

export interface RaceInfo {
  /** null = no last lap. */
  laps: number | null;
  position: number;
  cars: number;
  label: string;
}

/** DOM overlay. Every write goes through a cache, so an unchanged value costs no layout or paint. */
export class Hud {
  private readonly cache = new Map<string, string>();
  private readonly el: Record<string, HTMLElement | SVGElement> = {};
  private frames = 0;
  private fpsClock = 0;
  fps = 0;
  private soundBlocked = false;

  constructor(private readonly root: HTMLElement, path: TrackPath, actions: HudActions) {
    root.innerHTML = template(path);
    for (const node of root.querySelectorAll<HTMLElement | SVGElement>('[data-id]')) this.el[node.dataset.id!] = node;
    // The tap that lets the sound start must not mute it as well, and by the time of the click it is already running.
    let starting = false;
    this.el['btn-mute']!.addEventListener('pointerdown', () => (starting = this.soundBlocked));
    for (const id of ['pause', 'camera', 'mute', 'invite'] as const) {
      this.el[`btn-${id}`]!.addEventListener('click', (e) => {
        (e.currentTarget as HTMLElement).blur(); // or Space would press it again while driving
        if (id === 'mute' && starting) return;
        actions[id]();
      });
    }
  }

  setShowFps(on: boolean): void {
    this.el.stats!.toggleAttribute('hidden', !on);
  }

  /** Room shown on the invite badge; null hides the badge and the position. */
  setRoom(code: string | null, qr: string | null): void {
    this.root.toggleAttribute('data-room', code !== null);
    this.text('code', code ?? '');
    if (qr !== null) this.el.qr!.innerHTML = qr;
  }

  /** Own delay to the server, next to the frame rate. Null while alone. */
  setPing(ms: number | null): void {
    this.text('ping', ms === null ? '' : `${ms} ms`);
    this.attr('ping', 'data-level', ms === null ? '' : pingLevel(ms));
  }

  setMuted(on: boolean): void {
    this.attr('btn-mute', 'aria-pressed', String(on));
  }

  /** The browser waits for a tap before it lets the race be heard. */
  setSoundBlocked(on: boolean): void {
    this.soundBlocked = on;
    this.attr('btn-mute', 'data-blocked', String(on));
    this.attr('btn-mute', 'aria-label', on ? 'Tap to turn the sound on' : 'Mute sound');
  }

  /** Opponent on the map, by slot 0..6. Pass null to hide the slot. */
  rival(slot: number, at: { x: number; z: number } | null, color: string): void {
    const id = `rival${slot}`;
    this.attr(id, 'display', at ? 'inline' : 'none'); // not `visibility`, which would show through a hidden HUD
    if (!at) return;
    this.attr(id, 'transform', `translate(${(-at.x).toFixed(0)} ${(-at.z).toFixed(0)})`);
    this.attr(id, 'fill', color);
  }

  setMode(mode: CameraMode): void {
    document.documentElement.dataset.view = mode;
  }

  update(s: VehicleState, laps: LapTimer, race: RaceInfo, dt: number): void {
    this.text('lap', String(race.laps === null ? laps.lap : Math.min(laps.lap, race.laps)));
    this.text('laps', race.laps === null ? '' : `/${race.laps}`);
    this.text('position', String(race.position));
    this.text('cars', `/${race.cars}`);
    this.text('lights', race.label);
    this.attr('lights', 'data-go', String(race.label === 'GO'));
    this.attr('lights', 'data-long', String(race.label.length > 2));
    this.text('time', formatTime(laps.lapTime));
    this.text('best', formatTime(laps.best));
    this.text('speed', String(Math.round(Math.abs(s.speed) * MPS_TO_MPH)));
    this.text('gear', gearLabel(s.gear));
    const rpm = clamp(s.rpm / 10000, 0, 1);
    this.attr('needle', 'transform', `rotate(${(-SWEEP + rpm * SWEEP * 2).toFixed(1)} 100 100)`);
    this.attr('gear', 'data-hot', String(s.rpm > CAR.redlineRpm * 0.94));
    this.attr('nitro', 'stroke-dashoffset', (100 - s.nitro * 100).toFixed(1));
    this.attr('nitro', 'data-on', String(s.nitroActive));
    this.attr('car', 'transform', `translate(${(-s.position.x).toFixed(1)} ${(-s.position.z).toFixed(1)}) rotate(${((-s.yaw * 180) / Math.PI).toFixed(1)})`);

    this.frames++;
    this.fpsClock += dt;
    if (this.fpsClock >= 0.5) {
      this.fps = Math.round(this.frames / this.fpsClock);
      this.text('fps', `${this.fps} FPS`);
      this.frames = this.fpsClock = 0;
    }
  }

  private text(id: string, value: string): void {
    if (this.cache.get(id) === value) return;
    this.cache.set(id, value);
    this.el[id]!.textContent = value;
  }

  private attr(id: string, name: string, value: string): void {
    const key = `${id}.${name}`;
    if (this.cache.get(key) === value) return;
    this.cache.set(key, value);
    this.el[id]!.setAttribute(name, value);
  }
}

const template = (path: TrackPath): string => {
  // Map is drawn with travel along the grid pointing up: screen x = -world x, screen y = -world z.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let d = '';
  for (let i = 0; i < path.count; i += 6) {
    const x = -path.x[i]!;
    const y = -path.z[i]!;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    d += `${i ? 'L' : 'M'}${x.toFixed(0)} ${y.toFixed(0)}`;
  }
  d += 'Z';
  const pad = 45;
  const box = `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`;

  let ticks = '';
  for (let v = 0; v <= 40; v++) {
    const major = v % 4 === 0;
    const deg = -SWEEP + (v / 40) * SWEEP * 2;
    const hot = v >= 34 ? ' class="hot"' : '';
    ticks += `<path${hot} stroke-width="${major ? 2.2 : 1}" d="M${polar(deg, 91)}L${polar(deg, major ? 81 : 86)}"/>`;
    if (major) {
      const [x, y] = polar(deg, 70).split(' ');
      ticks += `<text${hot} x="${x}" y="${y}">${v / 4}</text>`;
    }
  }

  return `
    <section class="panel laps">
      <div class="lap"><span>Lap</span><b data-id="lap">1</b><i data-id="laps"></i></div>
      <dl><dt>Time</dt><dd data-id="time"></dd><dt>Best</dt><dd data-id="best"></dd></dl>
    </section>
    <svg class="map" viewBox="${box}" aria-hidden="true">
      <path class="edge" d="${d}"/><path class="lane" d="${d}"/>
      <path class="line" d="M-14 0H14"/>
      ${Array.from({ length: MAX_PLAYERS - 1 }, (_, i) => `<circle data-id="rival${i}" class="rival" r="15" display="none"/>`).join('')}
      <path data-id="car" class="car" d="M0-30L20 24L0 12L-20 24Z"/>
    </svg>
    <svg class="tach" viewBox="0 0 200 200" aria-hidden="true">
      <circle class="dish" cx="100" cy="100" r="98"/>
      <path class="ring" d="${arc(-SWEEP, SWEEP * 0.7, 92)}"/><path class="ring hot" d="${arc(SWEEP * 0.7, SWEEP, 92)}"/>
      <g class="ticks">${ticks}</g>
      <path class="boost-bed" pathLength="100" d="${arc(-SWEEP, SWEEP, 97)}"/>
      <path data-id="nitro" class="boost" pathLength="100" stroke-dasharray="100" d="${arc(-SWEEP, SWEEP, 97)}"/>
      <path data-id="needle" class="needle" d="M98.6 60L100 14L101.4 60Z"/>
      <text class="gear" data-id="gear" x="100" y="86">N</text>
      <text class="speed" data-id="speed" x="100" y="134">0</text>
      <text class="unit" x="100" y="160">MPH</text>
    </svg>
    <p class="keys"><kbd>WASD</kbd> drive <kbd>Space</kbd> drift <kbd>Shift</kbd> nitro <kbd>C</kbd> view <kbd>R</kbd> reset <kbd>M</kbd> mute <kbd>Esc</kbd> pause</p>
    <section class="corner">
      <div class="corner-top">
        <div class="position"><span>Pos</span><b data-id="position">1</b><i data-id="cars"></i></div>
        <button type="button" class="icon camera" data-id="btn-camera" aria-label="Change camera" tabindex="-1">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
        </button>
        <button type="button" class="icon mute" data-id="btn-mute" aria-label="Mute sound" aria-pressed="false" tabindex="-1">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path class="on" d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.7a7.5 7.5 0 0 1 0 10.6"/><path class="off" d="m16 9.5 5 5m0-5-5 5"/></svg>
        </button>
        <button type="button" class="icon" data-id="btn-pause" aria-label="Pause" tabindex="-1">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>
        </button>
      </div>
      <button type="button" class="invite" data-id="btn-invite" tabindex="-1">
        <span class="mini-qr" data-id="qr"></span><span>Room <b data-id="code"></b><small>Invite friends</small></span>
      </button>
      <div class="stats" data-id="stats"><span class="ping" data-id="ping"></span><output data-id="fps"></output></div>
    </section>
    <p class="lights" data-id="lights" role="status"></p>`;
};
