export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export const smoothstep = (lo: number, hi: number, v: number): number => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Frame-rate independent exponential approach. `rate` is roughly 1/seconds. */
export const damp = (current: number, target: number, rate: number, dt: number): number =>
  lerp(current, target, 1 - Math.exp(-rate * dt));

/** Move towards a target at a constant rate. */
export const approach = (current: number, target: number, maxStep: number): number =>
  current < target ? Math.min(current + maxStep, target) : Math.max(current - maxStep, target);

/** Shortest signed difference b - a between two angles. */
export const angleDelta = (a: number, b: number): number => {
  const d = (b - a) % (Math.PI * 2);
  return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
};

/** Piecewise curve through sorted [x, y] keys, eased so there are no hard kinks. */
export const curve = (keys: readonly (readonly [number, number])[], x: number): number => {
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  let i = 1;
  while (keys[i]![0] < x) i++;
  const k1 = keys[i - 1]!;
  const k2 = keys[i]!;
  const k0 = keys[i - 2] ?? k1;
  const k3 = keys[i + 1] ?? k2;
  const span = k2[0] - k1[0];
  const t = (x - k1[0]) / span;
  const m1 = k0 === k1 ? 0 : ((k2[1] - k0[1]) / (k2[0] - k0[0])) * span;
  const m2 = k3 === k2 ? 0 : ((k3[1] - k1[1]) / (k3[0] - k1[0])) * span;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * k1[1] + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * k2[1] + (t3 - t2) * m2;
};

/** Small deterministic PRNG, so every client in a room scatters identical scenery. */
export const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
