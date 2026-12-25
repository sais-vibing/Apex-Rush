import type { Object3D } from 'three';

/**
 * Which passes draw an object. Everything, lights included, starts on `all`; only exceptions move.
 * A light missing from one camera would change the light count and compile every shader again.
 */
export const LAYER = {
  all: 0,
  /** Player's view only: small parts, grass, particles, the cockpit. */
  view: 1,
  /** Player's view and mirrors, not puddles: the ground itself. */
  ground: 2,
  /** Shadow maps only. */
  shadow: 3,
} as const;

export const setLayer = <T extends Object3D>(root: T, layer: number): T => {
  root.traverse((o) => o.layers.set(layer));
  return root;
};
