import { BufferAttribute, BufferGeometry } from 'three';
import { CAR } from '@/core/config';
import { curve } from '@/core/math';

type Keys = readonly (readonly [number, number])[];

/*
 * The body is lofted: cross-sections along Z, each a superellipse from sill to deck.
 * All shape decisions live in these tables ([z, value], rear to front, metres).
 */
const HALF_WIDTH: Keys = [[-2.24, 0.86], [-2.05, 0.94], [-1.3, 1.0], [-0.5, 0.945], [0.3, 0.94], [1.35, 0.985], [1.85, 0.94], [2.12, 0.82], [2.3, 0.56]];
const DECK: Keys = [[-2.24, 0.96], [-2.1, 0.975], [-1.75, 0.92], [-1.2, 0.93], [-0.5, 0.92], [0.5, 0.87], [1.05, 0.79], [1.6, 0.69], [2.0, 0.57], [2.18, 0.49], [2.3, 0.4]];
const SILL: Keys = [[-2.24, 0.44], [-2.0, 0.32], [-1.7, 0.2], [-1.0, 0.16], [1.0, 0.15], [2.0, 0.15], [2.3, 0.2]];
const CABIN_WIDTH: Keys = [[-1.8, 0.4], [-1.25, 0.62], [-0.5, 0.79], [0.45, 0.8], [1.08, 0.66]];
const CABIN_TOP: Keys = [[-1.8, 0.93], [-1.05, 1.085], [-0.4, 1.185], [0.08, 1.19], [0.5, 1.07], [1.08, 0.8]];

export const ARCH_RADIUS = 0.395;
const REAR = -2.24;
const NOSE = 2.3;
/** Body ahead of this line stays visible from the driver's seat. */
const HOOD_START = 0.98;

export const bodyHalfWidth = (z: number): number => curve(HALF_WIDTH, z);
export const deckHeight = (z: number): number => curve(DECK, z);

/** Rounding can push cos() just below zero at the centre line, and a negative base gives NaN. */
const superellipse = (a: number, n: number): [number, number] => {
  const c = Math.cos(a);
  return [c < 1e-9 ? 0 : c ** (2 / n), Math.sin(a) ** (2 / n)];
};

const bodyPoint = (z: number, a: number): [number, number] => {
  const w = bodyHalfWidth(z);
  const sill = curve(SILL, z);
  const [cx, cy] = superellipse(a, 4.4);
  // Below the shoulder the flanks tuck in towards the sill.
  const x = w * cx * (1 - 0.07 * Math.max(0, 1 - cy * 1.9) ** 1.5);
  let y = sill + (deckHeight(z) - sill) * cy;
  const front = CAR.wheels[0].z;
  const rear = CAR.wheels[2].z;
  const crest = Math.exp(-(((cx - 0.84) / 0.2) ** 2)) * cy;
  y += (0.165 * Math.exp(-(((z - front) / 0.5) ** 2)) + 0.07 * Math.exp(-(((z - rear) / 0.55) ** 2))) * crest;
  // Wheel arches: lift the lower edge over each wheel.
  if (cx > 0.72) {
    for (const [wz, wy] of [[front, CAR.wheelRadiusFront], [rear, CAR.wheelRadiusRear]] as const) {
      const dz = Math.abs(z - wz);
      if (dz < ARCH_RADIUS) y = Math.max(y, wy + Math.sqrt(ARCH_RADIUS ** 2 - dz * dz));
    }
  }
  return [x, y];
};

const cabinPoint = (z: number, a: number): [number, number] => {
  const base = deckHeight(z) - 0.06;
  const [cx, cy] = superellipse(a, 2.7);
  return [curve(CABIN_WIDTH, z) * cx, base + (curve(CABIN_TOP, z) - base) * cy];
};

interface Loft {
  geometry: BufferGeometry;
  stations: number[];
  cols: number;
}

/** Mirrors `half(z, a)` about x = 0 and assigns every quad to a material group. */
const loft = (
  stations: number[], angles: number[], half: (z: number, a: number) => [number, number], groupOf: (z: number, a: number) => number, groups: number,
): Loft => {
  // Columns run from the left sill (+X) over the top to the right sill (-X).
  const columns = [...angles.map((a) => ({ a, side: 1 })), ...angles.slice(0, -1).reverse().map((a) => ({ a, side: -1 }))];
  const cols = columns.length;
  const position = new Float32Array(stations.length * cols * 3);
  stations.forEach((z, r) => columns.forEach(({ a, side }, c) => {
    const [x, y] = half(z, a);
    position.set([x * side, y, z], (r * cols + c) * 3);
  }));
  const buckets: number[][] = Array.from({ length: groups }, () => []);
  for (let r = 0; r < stations.length - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const zMid = (stations[r]! + stations[r + 1]!) / 2;
      const aMid = (columns[c]!.a + columns[c + 1]!.a) / 2;
      const k = r * cols + c;
      buckets[groupOf(zMid, aMid)]!.push(k, k + 1, k + cols, k + 1, k + cols + 1, k + cols);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(buckets.flat());
  let start = 0;
  buckets.forEach((b, i) => {
    geometry.addGroup(start, b.length, i);
    start += b.length;
  });
  geometry.computeVertexNormals();
  return { geometry, stations, cols };
};

const range = (from: number, to: number, steps: number): number[] => Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps);

/** Closes an open end of a loft with a flat fan. */
const cap = (l: Loft, row: number, facing: 1 | -1): BufferGeometry => {
  const src = l.geometry.getAttribute('position');
  const pts: number[] = [0, 0, l.stations[row]!];
  let low = Infinity;
  let high = -Infinity;
  for (let c = 0; c < l.cols; c++) {
    const k = row * l.cols + c;
    pts.push(src.getX(k), src.getY(k), src.getZ(k));
    low = Math.min(low, src.getY(k));
    high = Math.max(high, src.getY(k));
  }
  pts[1] = (low + high) / 2;
  const index: number[] = [];
  for (let c = 1; c <= l.cols; c++) {
    const next = c === l.cols ? 1 : c + 1;
    // Columns run +X to -X over the top, which is counter-clockwise seen from +Z.
    if (facing > 0) index.push(0, c, next);
    else index.push(0, next, c);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
};

/** Hood and rear are separate meshes so the cockpit view can hide everything behind the windscreen. */
export const createBodyGeometry = (): { hood: BufferGeometry; rear: BufferGeometry; noseCap: BufferGeometry; tailCap: BufferGeometry } => {
  const angles = range(0, Math.PI / 2, 30);
  // One loft for matching normals across the seam, then split by index group.
  const stations = [...range(REAR, HOOD_START, 100), ...range(HOOD_START, NOSE, 48).slice(1)];
  const full = loft(stations, angles, bodyPoint, (z) => (z > HOOD_START ? 1 : 0), 2);
  const split = (group: number): BufferGeometry => {
    const g = full.geometry.clone();
    const { start, count } = full.geometry.groups[group]!;
    g.clearGroups();
    g.setIndex(Array.from(full.geometry.getIndex()!.array.slice(start, start + count)));
    return g;
  };
  return { rear: split(0), hood: split(1), noseCap: cap(full, stations.length - 1, 1), tailCap: cap(full, 0, -1) };
};

/** Material groups: 0 = glass, 1 = paint (roof, pillars, buttresses), 2 = black trim. */
export const createCabinGeometry = (): BufferGeometry => {
  const angles = range(0, Math.PI / 2, 26);
  const pick = (z: number, a: number): number => {
    const t = a / (Math.PI / 2);
    if (z > -0.5 && z < 0.1 && t > 0.42) return 1; // roof
    if (z >= 0.1 && t > 0.3 && t < 0.42) return 2; // A-pillars
    if (z > -0.62 && z <= -0.5) return 1; // B-pillar hoop
    if (z <= -0.62 && t < 0.52) return 1; // buttresses
    return 0;
  };
  return loft(range(-1.8, 1.08, 72), angles, cabinPoint, pick, 3).geometry;
};
