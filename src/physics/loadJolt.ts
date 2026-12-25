import type Jolt from 'jolt-physics/wasm';
import { inTime } from '@/core/async';

/** The initialised WASM module. Everything in `physics/` takes it as an argument, so tests can load it their own way. */
export type JoltModule = typeof Jolt;

/** A download that hangs would keep the menu locked for good. */
const PATIENCE_MS = 45_000;

let pending: Promise<JoltModule> | null = null;

/**
 * Browser only. Downloads and compiles the engine once, in its own chunk, without holding up the first frame.
 * Rejects when the download fails or hangs, and when a phone can't spare the memory.
 */
export const loadJolt = (): Promise<JoltModule> => (pending ??= inTime(load(), PATIENCE_MS));

const load = async (): Promise<JoltModule> => {
  const [{ default: init }, { default: url }] = await Promise.all([import('jolt-physics/wasm'), import('jolt-physics/jolt-physics.wasm.wasm?url')]);
  return init({ locateFile: () => url });
};
