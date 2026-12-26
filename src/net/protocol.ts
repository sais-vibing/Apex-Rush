/**
 * Wire format shared by the browser and the Node server. Node runs this file directly, so it must stay
 * free of imports and use erasable TypeScript only (no enums, no constructor parameter properties).
 */
export const MAX_PLAYERS = 8;
export const NAME_MAX = 16;
export const SEND_EVERY_STEPS = 3; // 60 Hz simulation / 3 = 20 packets a second
export const COUNTDOWN_MS = 3900;
/** Everyone still driving this long after the winner is marked as not finished. */
export const FINISH_GRACE_MS = 60_000;
export const LAP_CHOICES = [1, 3, 5] as const;
export const PAINT_IDS = ['crimson', 'yellow', 'sapphire', 'black', 'pearl', 'emerald', 'orange'] as const;
export type PaintId = (typeof PAINT_IDS)[number];

/** No I, L, O, 0 or 1: codes get read out loud and typed on phones. */
export const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;

export interface Profile {
  name: string;
  paint: PaintId;
}

export type RoomPhase = 'lobby' | 'countdown' | 'racing';

export interface PlayerView extends Profile {
  id: number;
  ready: boolean;
  /** On the track: in the current race and not back in the lobby yet. */
  racing: boolean;
}

export interface RoomView {
  code: string;
  hostId: number;
  laps: number;
  phase: RoomPhase;
  players: PlayerView[];
}

export interface ResultRow extends Profile {
  id: number;
  status: 'racing' | 'finished' | 'dnf';
  /** Seconds from GO. */
  time: number | null;
  best: number | null;
}

export type JoinError = 'not-found' | 'full' | 'bad-request' | 'busy';

export type ClientMessage =
  | { type: 'create'; profile: Profile }
  | { type: 'join'; code: string; profile: Profile }
  | { type: 'ready'; ready: boolean }
  | { type: 'laps'; laps: number }
  | { type: 'start' }
  | { type: 'finish'; race: number; time: number; best: number | null }
  | { type: 'lobby' };

export type ServerMessage =
  | { type: 'welcome'; id: number; room: RoomView }
  | { type: 'error'; reason: JoinError }
  | { type: 'room'; room: RoomView }
  /** A duration, not a clock time: phone clocks can be seconds apart. `grid` lists player ids from pole back. */
  | { type: 'countdown'; race: number; ms: number; laps: number; grid: number[] }
  | { type: 'results'; race: number; over: boolean; rows: ResultRow[] }
  /** Delay to the server and back, ms, as `[player id, ms]`. Every 3 s, apart from `room`, so nothing else is redrawn. */
  | { type: 'pings'; pings: [number, number][] };

// --- Car state: a bare number array, sent 20 times a second per car. ----------------------------

export interface CarPacket {
  /** Sender's simulation clock, ms. */
  t: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  speed: number;
  steer: number;
  braking: boolean;
  nitro: boolean;
  /** Just reset: nobody may collide with this car. */
  ghost: boolean;
  lap: number;
  /** Unwrapped metres since the start line; negative on the grid. */
  progress: number;
}

const FIELDS = 13;
const round = (v: number, scale: number): number => Math.round(v * scale) / scale;

export const packCar = (p: CarPacket): number[] => [
  Math.round(p.t), round(p.x, 1000), round(p.y, 1000), round(p.z, 1000),
  round(p.qx, 1e5), round(p.qy, 1e5), round(p.qz, 1e5), round(p.qw, 1e5),
  round(p.speed, 100), round(p.steer, 1000), (p.braking ? 1 : 0) | (p.nitro ? 2 : 0) | (p.ghost ? 4 : 0), p.lap, round(p.progress, 100),
];

/** `offset` skips the player id the server puts in front. Returns null for anything malformed. */
export const unpackCar = (a: unknown, offset = 0): CarPacket | null => {
  if (!Array.isArray(a) || a.length !== FIELDS + offset) return null;
  for (const v of a) if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e10) return null;
  const n = a as number[];
  const at = (i: number): number => n[i + offset]!;
  const len = Math.hypot(at(4), at(5), at(6), at(7));
  if (len < 0.5 || len > 1.5) return null; // not a rotation
  const flags = at(10);
  return {
    t: at(0), x: at(1), y: at(2), z: at(3), qx: at(4) / len, qy: at(5) / len, qz: at(6) / len, qw: at(7) / len,
    speed: at(8), steer: at(9), braking: (flags & 1) !== 0, nitro: (flags & 2) !== 0, ghost: (flags & 4) !== 0, lap: at(11), progress: at(12),
  };
};

// --- Validation. The server trusts nothing it receives. ------------------------------------------

/** Drops control, zero-width and text-direction characters, which could hide or reorder other names. */
export const cleanName = (raw: unknown): string => {
  if (typeof raw !== 'string') return '';
  const text = raw.slice(0, 200).normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, NAME_MAX).join('').trim();
};

export const isPaintId = (v: unknown): v is PaintId => (PAINT_IDS as readonly unknown[]).includes(v);

export const cleanRoomCode = (raw: unknown): string =>
  typeof raw === 'string' ? raw.slice(0, 40).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) : '';

const profileFrom = (v: unknown): Profile | null => {
  const p = v as Partial<Profile> | null;
  if (typeof p !== 'object' || p === null || !isPaintId(p.paint)) return null;
  const name = cleanName(p.name);
  return name ? { name, paint: p.paint } : null;
};

const seconds = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 36_000;

export const parseClientMessage = (v: unknown): ClientMessage | null => {
  if (typeof v !== 'object' || v === null) return null;
  const m = v as Record<string, unknown>;
  switch (m.type) {
    case 'create':
    case 'join': {
      const profile = profileFrom(m.profile);
      if (!profile) return null;
      return m.type === 'create' ? { type: 'create', profile } : { type: 'join', code: cleanRoomCode(m.code), profile };
    }
    case 'ready':
      return typeof m.ready === 'boolean' ? { type: 'ready', ready: m.ready } : null;
    case 'laps':
      return (LAP_CHOICES as readonly unknown[]).includes(m.laps) ? { type: 'laps', laps: m.laps as number } : null;
    case 'finish':
      if (typeof m.race !== 'number' || !seconds(m.time)) return null;
      return { type: 'finish', race: m.race, time: m.time, best: seconds(m.best) ? m.best : null };
    case 'start':
    case 'lobby':
      return { type: m.type };
    default:
      return null;
  }
};
