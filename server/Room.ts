import {
  COUNTDOWN_MS, FINISH_GRACE_MS, MAX_PLAYERS, NAME_MAX,
  type ClientMessage, type PlayerView, type Profile, type ResultRow, type RoomPhase, type RoomView, type ServerMessage,
} from '../src/net/protocol.ts';

/** An empty room survives this long, so a host who reloads the page can come straight back. */
const EMPTY_GRACE_MS = 30_000;
/** How far a reported race time may stray from the server's own clock before the server's wins. */
const TIME_TOLERANCE_S = 1.5;
/**
 * A racing car sends 20 packets a second, so this much silence means the phone is locked or the page is hidden.
 * Pings can't tell: the browser answers them for a page that is frozen.
 */
export const SILENT_MS = 12_000;

type Send = (playerId: number, message: ServerMessage) => void;

/** One race room. No sockets and no timers: callers pass the time in, so tests can run it instantly. */
export class Room {
  readonly code: string;
  private readonly send: Send;
  private readonly players = new Map<number, PlayerView>();
  private results: ResultRow[] = [];
  private phase: RoomPhase = 'lobby';
  private laps = 3;
  private hostId = 0;
  private nextId = 1;
  private race = 0;
  private goAt = 0;
  private startedAt = 0;
  /** When each player's car last sent something. */
  private readonly heard = new Map<number, number>();
  private deadline = Infinity;
  private emptySince: number;

  constructor(code: string, send: Send, now: number) {
    this.code = code;
    this.send = send;
    this.emptySince = now;
  }

  get size(): number {
    return this.players.size;
  }

  view(): RoomView {
    return { code: this.code, hostId: this.hostId, laps: this.laps, phase: this.phase, players: [...this.players.values()] };
  }

  expired(now: number): boolean {
    return this.players.size === 0 && now - this.emptySince > EMPTY_GRACE_MS;
  }

  /** Returns the new player's id, or null when the room is full. Joining mid-race means waiting in the lobby. */
  join(profile: Profile): number | null {
    if (this.players.size >= MAX_PLAYERS) return null;
    const id = this.nextId++;
    this.players.set(id, { id, name: this.uniqueName(profile.name), paint: profile.paint, ready: false, racing: false });
    if (this.players.size === 1) this.hostId = id;
    return id;
  }

  /** Separate from `join`, so the caller can register the connection before the first message goes out. */
  welcome(id: number): void {
    this.send(id, { type: 'welcome', id, room: this.view() });
    for (const other of this.players.keys()) if (other !== id) this.send(other, { type: 'room', room: this.view() });
  }

  leave(id: number, now: number): void {
    if (!this.players.delete(id)) return;
    this.heard.delete(id);
    if (this.players.size === 0) {
      this.emptySince = now;
      this.phase = 'lobby';
      this.results = [];
      return;
    }
    if (id === this.hostId) this.hostId = this.players.keys().next().value!; // longest-present player takes over
    this.retire(id);
    this.broadcastRoom();
  }

  handle(id: number, message: ClientMessage, now: number): void {
    const player = this.players.get(id);
    if (!player) return;
    switch (message.type) {
      case 'ready':
        if (player.racing) return;
        player.ready = message.ready;
        return this.broadcastRoom();
      case 'laps':
        if (id !== this.hostId || this.phase !== 'lobby') return;
        this.laps = message.laps;
        return this.broadcastRoom();
      case 'start':
        if (id === this.hostId && this.phase === 'lobby') this.start(now);
        return;
      case 'finish':
        if (message.race === this.race && this.phase === 'racing') this.finish(id, message.time, message.best, now);
        return;
      case 'lobby':
        if (!player.racing) return;
        player.racing = false;
        this.retire(id);
        return this.broadcastRoom();
    }
  }

  /** Ids that should receive this car's packet. Empty when the sender isn't on the track. */
  audience(id: number, now: number): number[] {
    if (!this.players.get(id)?.racing) return [];
    this.heard.set(id, now);
    const out: number[] = [];
    for (const p of this.players.values()) if (p.racing && p.id !== id) out.push(p.id);
    return out;
  }

  /** Players who should be driving but have gone quiet. Whoever has finished, or waits in the lobby, may rest. */
  silent(now: number): number[] {
    if (this.phase === 'lobby') return [];
    return this.results
      .filter(({ id, status }) => status === 'racing' && this.players.has(id) && now - Math.max(this.heard.get(id) ?? 0, this.startedAt) > SILENT_MS)
      .map(({ id }) => id);
  }

  /** Call a few times a second. */
  tick(now: number): void {
    if (this.phase === 'countdown' && now >= this.goAt) {
      this.phase = 'racing';
      this.broadcastRoom();
    } else if (this.phase === 'racing' && now >= this.deadline) {
      for (const r of this.results) if (r.status === 'racing') r.status = 'dnf';
      this.settle();
    }
  }

  private start(now: number): void {
    this.phase = 'countdown';
    this.race++;
    this.startedAt = now;
    this.goAt = now + COUNTDOWN_MS;
    this.deadline = Infinity;
    this.results = [];
    for (const p of this.players.values()) {
      p.ready = false;
      p.racing = true;
      this.results.push({ id: p.id, name: p.name, paint: p.paint, status: 'racing', time: null, best: null });
    }
    this.broadcastRoom();
    this.broadcast({ type: 'countdown', race: this.race, ms: COUNTDOWN_MS, laps: this.laps, grid: [...this.players.keys()] });
  }

  private finish(id: number, time: number, best: number | null, now: number): void {
    const row = this.results.find((r) => r.id === id);
    if (row?.status !== 'racing') return;
    const measured = (now - this.goAt) / 1000;
    row.status = 'finished';
    row.time = Math.abs(time - measured) <= TIME_TOLERANCE_S ? time : measured;
    row.best = best;
    if (this.deadline === Infinity) this.deadline = now + FINISH_GRACE_MS;
    this.settle();
  }

  /** Someone left the track early. */
  private retire(id: number): void {
    const row = this.results.find((r) => r.id === id);
    if (this.phase === 'lobby' || row?.status !== 'racing') return;
    row.status = 'dnf';
    this.settle();
  }

  private settle(): void {
    const order = { finished: 0, racing: 1, dnf: 2 };
    this.results.sort((a, b) => order[a.status] - order[b.status] || (a.time ?? 0) - (b.time ?? 0));
    const over = this.results.every((r) => r.status !== 'racing');
    this.broadcast({ type: 'results', race: this.race, over, rows: this.results });
    if (over) {
      this.phase = 'lobby';
      this.broadcastRoom();
    }
  }

  private uniqueName(name: string): string {
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`;
      const next = [...name].slice(0, NAME_MAX - suffix.length).join('') + suffix;
      if (!taken.has(next.toLowerCase())) return next;
    }
  }

  private broadcastRoom(): void {
    this.broadcast({ type: 'room', room: this.view() });
  }

  private broadcast(message: ServerMessage): void {
    for (const id of this.players.keys()) this.send(id, message);
  }
}
