import type Jolt from 'jolt-physics/wasm';

/** The initialised WASM module. Everything in `physics/` takes it as an argument, so tests can load it their own way. */
export type JoltModule = typeof Jolt;

let pending: Promise<JoltModule> | null = null;

/** Browser only. Downloads and compiles the engine once, in its own chunk, without holding up the first frame. */
export const loadJolt = (): Promise<JoltModule> =>
  (pending ??= Promise.all([import('jolt-physics/wasm'), import('jolt-physics/jolt-physics.wasm.wasm?url')])
    .then(([{ default: init }, { default: url }]) => init({ locateFile: () => url })));
