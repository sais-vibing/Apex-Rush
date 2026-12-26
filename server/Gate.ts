/** A whole college or phone network can share one address, so this has to leave room for several full rooms. */
export const MAX_PER_ADDRESS = 40;
/** Connections one address may open in a minute. A full room that reloads together needs 8. */
export const CONNECTS_PER_MINUTE = 80;
const MINUTE_MS = 60_000;

interface Visitor {
  open: number;
  since: number;
  recent: number;
}

/** Decides who may open another connection. Knows no sockets and no clock, so tests can run it instantly. */
export class Gate {
  private readonly visitors = new Map<string, Visitor>();
  private readonly capacity: number;
  private total = 0;

  /** `capacity`: connections from everyone together. It also holds when someone fakes their address. */
  constructor(capacity: number) {
    this.capacity = capacity;
  }

  /** Every `true` needs one `leave` later. */
  enter(address: string, now: number): boolean {
    let v = this.visitors.get(address);
    if (!v) this.visitors.set(address, (v = { open: 0, since: now, recent: 0 }));
    if (now - v.since >= MINUTE_MS) {
      v.since = now;
      v.recent = 0;
    }
    if (++v.recent > CONNECTS_PER_MINUTE || v.open >= MAX_PER_ADDRESS || this.total >= this.capacity) return false;
    v.open++;
    this.total++;
    return true;
  }

  leave(address: string): void {
    const v = this.visitors.get(address);
    if (!v || v.open === 0) return;
    v.open--;
    this.total--;
  }

  /** Forgets addresses that have been quiet, or a scan would fill the memory. */
  sweep(now: number): void {
    for (const [address, v] of this.visitors) if (v.open === 0 && now - v.since >= MINUTE_MS) this.visitors.delete(address);
  }

  get size(): number {
    return this.visitors.size;
  }
}
