import { cleanName, isPaintId, PAINT_IDS, type Profile } from '@/net/protocol';
import type { QualityName } from './config';
import { clamp } from './math';

export interface Settings {
  /** null = not chosen, so the game picks one for the device. */
  quality: QualityName | null;
  ownNametag: boolean;
  showFps: boolean;
  steering: number;
  fov: number;
  /** Gamepad stick, share of its travel. */
  deadzone: number;
  /** Master volume, 0..1. */
  volume: number;
  muted: boolean;
}

export const STEERING_RANGE = { min: 0.5, max: 1.5, step: 0.05 } as const;
export const FOV_RANGE = { min: 55, max: 80, step: 1 } as const;
export const DEADZONE_RANGE = { min: 0, max: 0.4, step: 0.02 } as const;
export const VOLUME_RANGE = { min: 0, max: 1, step: 0.05 } as const;
export const DEFAULT_SETTINGS: Readonly<Settings> = {
  quality: null, ownNametag: true, showFps: true, steering: 1, fov: 55, deadzone: 0.12, volume: 0.8, muted: false,
};

const SETTINGS_KEY = 'apex-rush.settings';
const PROFILE_KEY = 'apex-rush.profile';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Stored data may come from an older version or be edited by hand, so every field is checked. */
const read = (store: Store | null, key: string): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(store?.getItem(key) ?? 'null');
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const write = (store: Store | null, key: string, value: unknown): void => {
  try {
    store?.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or full storage: the choice still applies until the page closes.
  }
};
const within = (v: unknown, { min, max }: { min: number; max: number }, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : fallback;
const flag = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

export const browserStore = (): Store | null => {
  try {
    return window.localStorage;
  } catch {
    return null; // blocked by the browser's privacy settings
  }
};

export const loadSettings = (store: Store | null): Settings => {
  const v = read(store, SETTINGS_KEY);
  const d = DEFAULT_SETTINGS;
  return {
    quality: v.quality === 'high' || v.quality === 'medium' || v.quality === 'low' ? v.quality : d.quality,
    ownNametag: flag(v.ownNametag, d.ownNametag),
    showFps: flag(v.showFps, d.showFps),
    steering: within(v.steering, STEERING_RANGE, d.steering),
    fov: within(v.fov, FOV_RANGE, d.fov),
    deadzone: within(v.deadzone, DEADZONE_RANGE, d.deadzone),
    volume: within(v.volume, VOLUME_RANGE, d.volume),
    muted: flag(v.muted, d.muted),
  };
};
export const saveSettings = (store: Store | null, s: Settings): void => write(store, SETTINGS_KEY, s);

export const loadProfile = (store: Store | null, random: () => number = Math.random): Profile => {
  const v = read(store, PROFILE_KEY);
  return {
    name: cleanName(v.name) || `Racer_${String(1 + Math.floor(random() * 99)).padStart(2, '0')}`,
    paint: isPaintId(v.paint) ? v.paint : PAINT_IDS[Math.floor(random() * PAINT_IDS.length)]!, // so a new group isn't all red
  };
};
export const saveProfile = (store: Store | null, p: Profile): void => write(store, PROFILE_KEY, p);
