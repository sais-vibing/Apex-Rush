import { Quaternion, Vector3 } from 'three';
import { clamp, lerp } from '@/core/math';
import type { CarPacket } from './protocol';

export const RENDER_DELAY_MS = 100;
const MAX_EXTRAPOLATION_MS = 200;
const CAPACITY = 32;
const RESYNC_MS = 500;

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
 * Turns packets that arrive unevenly into smooth motion by drawing the car about 100 ms in the past.
 *
 * Timing uses the sender's clock plus an estimated offset. Spacing by arrival time would replay every
 * bit of network jitter as speed changes. The offset follows the fastest packets seen, since those were
 * delayed least, and drifts up slowly so that a lasting rise in latency is absorbed too.
 */
export class SnapshotBuffer {
  private readonly packets: CarPacket[] = [];
  private offset = 0;
  private readonly qa = new Quaternion();
  private readonly qb = new Quaternion();

  get empty(): boolean {
    return this.packets.length === 0;
  }

  clear(): void {
    this.packets.length = 0;
  }

  push(p: CarPacket, now: number): void {
    const { packets } = this;
    const last = packets[packets.length - 1];
    const offset = now - p.t;
    if (!last || Math.abs(offset - this.offset) > RESYNC_MS) {
      // First packet, or the sender's tab was asleep and its clock stood still.
      packets.length = 0;
      this.offset = offset;
    } else if (p.t <= last.t) {
      return;
    } else {
      const late = offset - this.offset;
      this.offset += late * (late < 0 ? 0.3 : late > 80 ? 0.12 : 0.02);
    }
    packets.push(p);
    if (packets.length > CAPACITY) packets.shift();
  }

  /** Fills `out` and returns false when nothing has arrived yet. */
  sample(now: number, out: CarSample): boolean {
    const { packets } = this;
    if (packets.length === 0) return false;
    const t = now - this.offset - RENDER_DELAY_MS;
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
