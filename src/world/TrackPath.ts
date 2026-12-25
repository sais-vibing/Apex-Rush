import { CatmullRomCurve3, Vector3 } from 'three';

/** Closed circuit, driven in array order. First point is the start/finish line, heading +Z. */
const CONTROL_POINTS: readonly (readonly [number, number])[] = [
  [0, 0], [0, 180], [-40, 330], [-150, 400], [-270, 350], [-300, 230], [-250, 120],
  [-300, 0], [-400, -90], [-390, -230], [-270, -300], [-150, -250], [-60, -290], [0, -160],
];
const SPACING = 1.5;

export interface PathHit {
  index: number;
  /** Distance along the lap from the start line, metres. */
  s: number;
  /** Signed offset from the centre line, + = right of travel. */
  lateral: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
}

/** Track centre line. Pure maths with no meshes, so physics, AI and a server can share it. */
export class TrackPath {
  readonly count: number;
  readonly length: number;
  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly tx: Float32Array;
  readonly tz: Float32Array;
  /** Signed curvature in 1/m, + = bends right. Smoothed over about 15 m. */
  readonly curvature: Float32Array;
  private readonly hit: PathHit = { index: 0, s: 0, lateral: 0, tx: 0, tz: 1, rx: -1, rz: 0 };

  constructor() {
    const curve = new CatmullRomCurve3(CONTROL_POINTS.map(([x, z]) => new Vector3(x, 0, z)), true, 'centripetal');
    curve.arcLengthDivisions = 4000;
    this.length = curve.getLength();
    const n = (this.count = Math.round(this.length / SPACING));
    const points = curve.getSpacedPoints(n);
    this.x = Float32Array.from({ length: n }, (_, i) => points[i]!.x);
    this.z = Float32Array.from({ length: n }, (_, i) => points[i]!.z);
    this.tx = new Float32Array(n);
    this.tz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = this.wrap(i - 1);
      const b = this.wrap(i + 1);
      const dx = this.x[b]! - this.x[a]!;
      const dz = this.z[b]! - this.z[a]!;
      const len = Math.hypot(dx, dz);
      this.tx[i] = dx / len;
      this.tz[i] = dz / len;
    }
    this.curvature = new Float32Array(n);
    const reach = 5;
    for (let i = 0; i < n; i++) {
      const a = this.wrap(i - reach);
      const b = this.wrap(i + reach);
      // right = (-tz, tx): positive when the later tangent leans towards the right.
      const turn = -this.tz[a]! * this.tx[b]! + this.tx[a]! * this.tz[b]!;
      this.curvature[i] = Math.asin(Math.max(-1, Math.min(1, turn))) / ((2 * reach * this.length) / n);
    }
  }

  wrap(i: number): number {
    return ((i % this.count) + this.count) % this.count;
  }

  /** World position at sample `i`, offset sideways (+ = right). */
  at(i: number, lateral: number, y: number, out: Vector3): Vector3 {
    const k = this.wrap(i);
    return out.set(this.x[k]! - this.tz[k]! * lateral, y, this.z[k]! + this.tx[k]! * lateral);
  }

  yawAt(i: number): number {
    const k = this.wrap(i);
    return Math.atan2(this.tx[k]!, this.tz[k]!);
  }

  /** Closest point on the centre line. Pass the previous index to search locally. Result object is reused. */
  nearest(px: number, pz: number, hint = -1): Readonly<PathHit> {
    let best = -1;
    let bestD = Infinity;
    const consider = (i: number): void => {
      const d = (this.x[i]! - px) ** 2 + (this.z[i]! - pz) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    };
    if (hint >= 0) for (let o = -12; o <= 12; o++) consider(this.wrap(hint + o));
    if (best < 0 || bestD > 40 * 40) for (let i = 0; i < this.count; i++) consider(i);

    const h = this.hit;
    h.index = best;
    h.tx = this.tx[best]!;
    h.tz = this.tz[best]!;
    h.rx = -h.tz;
    h.rz = h.tx;
    const dx = px - this.x[best]!;
    const dz = pz - this.z[best]!;
    h.lateral = dx * h.rx + dz * h.rz;
    const step = this.length / this.count;
    h.s = (best * step + dx * h.tx + dz * h.tz + this.length) % this.length;
    return h;
  }

  /** Coarse distance to the centre line, for terrain generation. */
  distance(px: number, pz: number): number {
    let best = Infinity;
    for (let i = 0; i < this.count; i += 4) {
      const d = (this.x[i]! - px) ** 2 + (this.z[i]! - pz) ** 2;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }
}
