import type { RemoteCars } from '@/net/RemoteCars';
import { RoomClient } from '@/net/RoomClient';
import {
  COUNTDOWN_MS, type CarPacket, type ClientMessage, type JoinError, type Profile, type ResultRow, type RoomView, type ServerMessage,
} from '@/net/protocol';
import { gridSlot, type GridSlot } from '@/world/grid';
import type { TrackPath } from '@/world/TrackPath';
import { canEnter, isDriving, type Phase } from './phase';

export type FailReason = JoinError | 'unreachable' | 'lost';

export interface SessionEvents {
  /** Phase, room or results changed. */
  changed(): void;
  /** New delays in `pings`. Separate from `changed`, which redraws the lobby and the cars. */
  pinged(): void;
  /** Put the local car on the grid, with fresh laps. */
  placed(slot: GridSlot): void;
  notice(text: string): void;
  /** Thrown back to the menu. `code` is the room to offer again, if any. */
  failed(reason: FailReason, code: string | null): void;
}

/** One visit to a room or a solo run: phases, countdown clock, results. No rendering and no DOM. */
export class Session {
  phase: Phase = 'menu';
  room: RoomView | null = null;
  results: { rows: readonly ResultRow[]; over: boolean } = { rows: [], over: false };
  myId = 0;
  /** Delay to the server and back for everyone in the room, ms by player id. */
  pings: ReadonlyMap<number, number> = new Map();
  /** null = solo practice, which has no last lap. */
  laps: number | null = null;
  connecting = false;
  /** `performance.now()` at GO. */
  goAt = 0;
  finishTime = Infinity;
  private race = 0;
  private grid: readonly number[] = [];
  private client: RoomClient | null = null;

  constructor(private readonly path: TrackPath, private readonly remotes: RemoteCars, private readonly events: SessionEvents) {}

  get solo(): boolean {
    return this.room === null;
  }

  get isHost(): boolean {
    return this.room?.hostId === this.myId;
  }

  get myName(): string | null {
    return this.room?.players.find((p) => p.id === this.myId)?.name ?? null;
  }

  /** `code` null opens a new room. */
  connect(code: string | null, profile: Profile): void {
    if (this.phase !== 'menu' || this.connecting) return;
    this.connecting = true;
    this.client = new RoomClient({ code, profile }, {
      message: (m) => this.onMessage(m),
      car: (id, packet) => this.remotes.receive(id, packet),
      failed: (reason) => {
        const again = this.room?.code ?? code;
        this.leave();
        this.events.failed(reason, reason === 'not-found' ? null : again);
      },
    });
    this.events.changed();
  }

  startSolo(): void {
    if (this.connecting || !canEnter(this.phase, 'countdown')) return;
    this.laps = null;
    this.begin(performance.now() + COUNTDOWN_MS - 900, gridSlot(this.path, 0));
  }

  /** Closes the connection and returns to the menu from anywhere. */
  leave(): void {
    this.client?.close();
    this.client = null;
    this.connecting = false;
    this.room = null;
    this.pings = new Map();
    this.results = { rows: [], over: false };
    this.remotes.clear();
    if (this.phase !== 'menu') {
      this.phase = 'menu';
      this.events.placed(gridSlot(this.path, 0));
    }
    this.events.changed();
  }

  backToLobby(): void {
    if (!this.room || !canEnter(this.phase, 'lobby')) return;
    this.send({ type: 'lobby' });
    this.remotes.clear();
    this.phase = 'lobby';
    this.events.placed(gridSlot(this.path, 0));
    this.events.changed();
  }

  send(message: ClientMessage): void {
    this.client?.send(message);
  }

  sendCar(packet: CarPacket): void {
    this.client?.sendCar(packet);
  }

  /** The solo clock stands still while paused. */
  shiftClock(ms: number): void {
    this.goAt += ms;
  }

  /** Call every frame. Each client counts down on its own clock from when the message arrived. */
  tick(now: number): void {
    if (this.phase === 'countdown' && now >= this.goAt) {
      this.phase = 'racing';
      this.events.changed();
    }
  }

  finish(now: number, best: number | null): void {
    if (this.phase !== 'racing') return;
    this.finishTime = (now - this.goAt) / 1000;
    this.phase = 'finished';
    this.send({ type: 'finish', race: this.race, time: this.finishTime, best });
    this.events.changed();
  }

  private begin(goAt: number, slot: GridSlot): void {
    this.goAt = goAt;
    this.finishTime = Infinity;
    this.results = { rows: [], over: false };
    this.phase = 'countdown';
    this.events.placed(slot);
    this.events.changed();
  }

  private readonly slotOf = (id: number): GridSlot => gridSlot(this.path, Math.max(0, this.grid.indexOf(id)));

  private onMessage(m: Exclude<ServerMessage, { type: 'error' }>): void {
    const arrived = performance.now(); // before building cars, which would delay GO on slow devices
    switch (m.type) {
      case 'pings':
        this.pings = new Map(m.pings);
        return this.events.pinged();
      case 'welcome':
        this.connecting = false;
        this.myId = m.id;
        this.room = m.room;
        this.phase = 'lobby';
        break;
      case 'room':
        this.announce(m.room);
        this.room = m.room;
        if (isDriving(this.phase) || this.phase === 'finished') this.syncCars();
        break;
      case 'countdown':
        if (!canEnter(this.phase, 'countdown')) return;
        this.race = m.race;
        this.laps = m.laps;
        this.grid = m.grid;
        this.remotes.clear();
        this.syncCars();
        return this.begin(arrived + m.ms, this.slotOf(this.myId));
      case 'results':
        if (m.race !== this.race) return;
        this.results = { rows: m.rows, over: m.over };
        for (const row of m.rows) {
          const car = this.remotes.cars.get(row.id);
          if (car && row.time !== null) car.finishTime = row.time;
        }
        // The server closed the race while this player was still driving.
        if (m.over && this.phase === 'racing') this.phase = 'finished';
        break;
    }
    this.events.changed();
  }

  private syncCars(): void {
    const others = this.room!.players.filter((p) => p.racing && p.id !== this.myId);
    this.remotes.sync(others, this.slotOf);
  }

  private announce(next: RoomView): void {
    const before = this.room;
    if (!before || !isDriving(this.phase)) return; // the lobby shows its own list
    for (const p of next.players) if (!before.players.some((q) => q.id === p.id)) this.events.notice(`${p.name} joined the room`);
    for (const p of before.players) if (!next.players.some((q) => q.id === p.id)) this.events.notice(`${p.name} left the room`);
    if (next.hostId !== before.hostId && next.hostId === this.myId) this.events.notice('You are the host now');
  }
}
