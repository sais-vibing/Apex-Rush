import { Quaternion, Vector3 } from 'three';
import { clamp, lerp } from '@/core/math';
import type { CarPacket } from './protocol';

/** How far in the past cars are drawn on a steady connection. */
export const RENDER_DELAY_MS = 100;
/** The most it grows to on a shaky one. Every ms of it is a ms the opponent is really further ahead. */
export const MAX_DELAY_MS = 200;
/** Packets are this far apart, so the next one is needed this much before the last one runs out. */
const SPACING_MS = 50;
const MAX_EXTRAPOLATION_MS = 200;
const CAPACITY = 32;
const RESYNC_MS = 500;
/** This many packets in a row that far off are more than a hiccup. */
const STRAYS = 8;

/** Where to draw a remote car right now. Reused between frames. */
export class CarSample {
  readonly position = new Vector3();
  readonly quaternion = new Quaternion();
  speed = 0;
  steer = 0;
  braking = false;
  nitro = false;
  ghost = false;
  lap = 0;
  progress = 0;
}

/**
 * Turns packets that arrive unevenly into smooth motion by drawing the car 100 to 200 ms in the past,
 * depending on how unevenly they arrive.
 *
 * Timing uses the sender's clock plus an estimated offset. Spacing by arrival time would replay every
 * bit of network jitter as speed changes. The offset follows the fastest packets seen, since those were
 * delayed least, and drifts up slowly so that a lasting rise in latency is absorbed too.
 *
 * Changes never jump. The car's clock runs a little slower or faster until it is where it should be. That is
 * worked out from the time asked for alone, because physics and drawing ask for different times in one frame.
 */
export class SnapshotBuffer {
  private readonly packets: CarPacket[] = [];
  private offset = 0;
  /** How late packets arrive compared to the fast ones, ms. Rises within a few packets, falls over about 10 s. */
  private jitter = 0;
  private strays = 0;
  /** The car is drawn `now - lag` on the sender's clock. Moves from `lagFrom` to `lagTo`, starting at `lagSince`. */
  private lagFrom = 0;
  private lagTo = 0;
  private lagSince = 0;
  private readonly qa = new Quaternion();
  private readonly qb = new Quaternion();

  get empty(): boolean {
    return this.packets.length === 0;
  }

  /** What the connection needs right now, ms. */
  get delay(): number {
    return clamp(SPACING_MS + this.jitter * 1.1, RENDER_DELAY_MS, MAX_DELAY_MS);
  }

  clear(): void {
    this.packets.length = 0;
    this.jitter = 0;
  }

  push(p: CarPacket, now: number): void {
    const { packets } = this;
    const last = packets[packets.length - 1];
    const offset = now - p.t;
    const late = offset - this.offset;
    if (last && p.t <= last.t && last.t - p.t < RESYNC_MS) return; // a repeat
    if (!last || p.t <= last.t) {
      packets.length = 0;
      this.offset = offset;
      this.lagFrom = this.lagTo = offset + this.delay;
      this.lagSince = now;
    } else if (Math.abs(late) <= RESYNC_MS) {
      this.strays = 0;
      this.offset += late * (late < 0 ? 0.3 : late > 80 ? 0.12 : 0.02);
      const over = clamp(offset - this.offset, 0, MAX_DELAY_MS);
      this.jitter += (over - this.jitter) * (over > this.jitter ? 0.5 : 0.005);
      this.lagFrom = this.lagAt(now);
      this.lagTo = this.offset + this.delay;
      this.lagSince = now;
    } else if (late < 0 || ++this.strays >= STRAYS) {
      // A stall that lasts, or the sender's tab was asleep and its clock stood still. Go on from the spot where the
      // car is seen now, at half speed until it fits again. A jump back would be many metres.
      this.strays = 0;
      this.offset = offset;
      this.lagFrom = now - Math.min(now - this.lagAt(now), last.t + MAX_EXTRAPOLATION_MS);
      this.lagTo = offset + this.delay;
      this.lagSince = now;
    }
    packets.push(p);
    if (packets.length > CAPACITY) packets.shift();
  }

  /** Steady enough that nobody sees it: 3% faster to catch up, 10% slower to fall back, more only when far off. */
  private lagAt(now: number): number {
    const gap = this.lagTo - this.lagFrom;
    const rate = gap > 0 ? clamp(gap / 400, 0.1, 0.5) : clamp(-gap / 1000, 0.03, 0.5);
    const moved = Math.max(0, now - this.lagSince) * rate;
    return this.lagFrom + clamp(gap, -moved, moved);
  }

  /** Fills `out` and returns false when nothing has arrived yet. */
  sample(now: number, out: CarSample): boolean {
    const { packets } = this;
    if (packets.length === 0) return false;
    const t = now - this.lagAt(now);
    let i = packets.length - 1;
    while (i > 0 && packets[i]!.t > t) i--;
    const a = packets[i]!;
    const b = packets[i + 1];
    if (b && t >= a.t) this.blend(a, b, (t - a.t) / (b.t - a.t), out);
    else if (t <= a.t) this.blend(a, a, 0, out);
    else {
      // The next packet is late. Coast along the last known motion for a moment, then wait.
      const before = packets[i - 1];
      if (before && !jumped(before, a)) this.blend(before, a, 1 + Math.min(t - a.t, MAX_EXTRAPOLATION_MS) / (a.t - before.t), out);
      else this.blend(a, a, 0, out);
    }
    return true;
  }

  private blend(a: CarPacket, b: CarPacket, k: number, out: CarSample): void {
    const u = a !== b && jumped(a, b) ? 0 : k; // hold still, then appear at the new place
    const inside = Math.min(u, 1); // position may run past b, everything else stops there
    out.position.set(lerp(a.x, b.x, u), lerp(a.y, b.y, u), lerp(a.z, b.z, u));
    out.quaternion.slerpQuaternions(this.qa.set(a.qx, a.qy, a.qz, a.qw), this.qb.set(b.qx, b.qy, b.qz, b.qw), inside);
    out.speed = lerp(a.speed, b.speed, inside);
    out.steer = clamp(lerp(a.steer, b.steer, inside), -1, 1);
    out.progress = lerp(a.progress, b.progress, inside);
    const flags = u >= 0.5 ? b : a;
    out.braking = flags.braking;
    out.nitro = flags.nitro;
    out.ghost = flags.ghost;
    out.lap = flags.lap;
  }
}

/** Further than the car could have driven: it was reset or put on the grid. */
const jumped = (a: CarPacket, b: CarPacket): boolean => {
  const reach = 6 + (Math.max(Math.abs(a.speed), Math.abs(b.speed)) * 1.5 * (b.t - a.t)) / 1000;
  return Math.hypot(b.x - a.x, b.z - a.z) > reach;
};
