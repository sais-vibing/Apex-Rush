import {
  parseClientMessage, ROOM_ALPHABET, ROOM_CODE_LENGTH, unpackCar, type JoinError, type ServerMessage,
} from '../src/net/protocol.ts';
import { Room } from './Room.ts';

/** Also bounds the memory, whoever finds the address. */
export const MAX_ROOMS = 50;
/** Rooms opened from one address. A whole college can share an address, so not just one. */
export const ROOMS_PER_ADDRESS = 10;
/** 20 car packets a second plus some clicks. Anything above this is dropped. */
const MESSAGES_PER_SECOND = 60;
/** Too much for this many seconds in a row closes the connection. After a stall, an honest phone sends one burst. */
const FLOOD_SECONDS = 5;
/** How often a room hears everyone's delay. */
const PINGS_MS = 3000;
/** The delay shown is the middle one of this many. */
const TRIPS = 5;

/** What the hub needs from a connection. The real one wraps a WebSocket, tests use a plain object. */
export interface Peer {
  send(text: string): void;
  /** True while the peer's outgoing queue is backed up; car packets are skipped then. */
  congested(): boolean;
  /** Drops the connection. */
  close(): void;
  /** Who is behind it, see `visitorAddress`. */
  readonly address?: string;
}

interface Entry {
  room: Room;
  peers: Map<number, Peer>;
  opener: string | undefined;
  nextPings: number;
}

interface Seat {
  room: Room;
  id: number;
}

export class RoomHub {
  private readonly rooms = new Map<string, Entry>();
  private readonly seats = new Map<Peer, Seat>();
  private readonly budget = new Map<Peer, { second: number; used: number; floods: number }>();
  /** The last few round trips of each connection, ms. */
  private readonly delays = new Map<Peer, number[]>();
  private readonly random: () => number;

  constructor(random: () => number) {
    this.random = random;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  get playerCount(): number {
    return this.seats.size;
  }

  seated(peer: Peer): boolean {
    return this.seats.has(peer);
  }

  /** One measured round trip. */
  measured(peer: Peer, ms: number): void {
    if (!(ms >= 0 && ms < 60_000)) return; // the value travels through the browser and back
    const last = this.delays.get(peer) ?? [];
    this.delays.set(peer, [...last.slice(1 - TRIPS), ms]);
  }

  receive(peer: Peer, text: string, now: number): void {
    if (this.overBudget(peer, now)) return;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    const seat = this.seats.get(peer);
    if (Array.isArray(data)) {
      if (!seat || !unpackCar(data)) return;
      const peers = this.rooms.get(seat.room.code)!.peers;
      const out = JSON.stringify([seat.id, ...data]);
      for (const id of seat.room.audience(seat.id, now)) {
        const target = peers.get(id);
        if (target && !target.congested()) target.send(out);
      }
      return;
    }
    const message = parseClientMessage(data);
    if (!message) {
      if (!seat) this.refuse(peer, 'bad-request');
      return;
    }
    if (message.type !== 'create' && message.type !== 'join') {
      seat?.room.handle(seat.id, message, now);
      return;
    }
    if (seat) return; // one room per connection
    const entry = message.type === 'create' ? this.open(peer.address, now) : this.rooms.get(message.code);
    if (!entry) return this.refuse(peer, message.type === 'create' ? 'busy' : 'not-found');
    const id = entry.room.join(message.profile);
    if (id === null) return this.refuse(peer, 'full');
    entry.peers.set(id, peer);
    this.seats.set(peer, { room: entry.room, id });
    entry.room.welcome(id);
    entry.nextPings = now;
  }

  disconnect(peer: Peer, now: number): void {
    const seat = this.seats.get(peer);
    this.seats.delete(peer);
    this.budget.delete(peer);
    this.delays.delete(peer);
    if (!seat) return;
    this.rooms.get(seat.room.code)?.peers.delete(seat.id);
    seat.room.leave(seat.id, now);
  }

  tick(now: number): void {
    for (const [code, entry] of this.rooms) {
      const { room, peers } = entry;
      room.tick(now);
      for (const id of room.silent(now)) {
        const peer = peers.get(id)!;
        this.disconnect(peer, now);
        peer.close();
      }
      if (now >= entry.nextPings) this.tellPings(entry, now);
      if (room.expired(now)) this.rooms.delete(code);
    }
  }

  private tellPings(entry: Entry, now: number): void {
    entry.nextPings = now + PINGS_MS;
    const pings: [number, number][] = [];
    for (const [id, peer] of entry.peers) {
      // The middle one: a phone's radio that had dozed off answers one ping far too late.
      const sorted = this.delays.get(peer)?.slice().sort((a, b) => a - b);
      if (sorted) pings.push([id, Math.max(1, Math.round(sorted[(sorted.length - 1) >> 1]!))]);
    }
    if (pings.length === 0) return;
    const text = JSON.stringify({ type: 'pings', pings } satisfies ServerMessage);
    for (const peer of entry.peers.values()) if (!peer.congested()) peer.send(text);
  }

  private open(opener: string | undefined, now: number): Entry | null {
    if (this.rooms.size >= MAX_ROOMS) return null;
    if (opener !== undefined && [...this.rooms.values()].filter((r) => r.opener === opener).length >= ROOMS_PER_ADDRESS) return null;
    let code: string;
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_ALPHABET[Math.floor(this.random() * ROOM_ALPHABET.length)]!).join('');
    } while (this.rooms.has(code));
    const peers = new Map<number, Peer>();
    const send = (id: number, message: ServerMessage): void => peers.get(id)?.send(JSON.stringify(message));
    const entry: Entry = { room: new Room(code, send, now), peers, opener, nextPings: now };
    this.rooms.set(code, entry);
    return entry;
  }

  private refuse(peer: Peer, reason: JoinError): void {
    peer.send(JSON.stringify({ type: 'error', reason } satisfies ServerMessage));
  }

  private overBudget(peer: Peer, now: number): boolean {
    const second = Math.floor(now / 1000);
    const b = this.budget.get(peer);
    if (!b || b.second !== second) {
      const flooded = b !== undefined && b.second === second - 1 && b.used > MESSAGES_PER_SECOND;
      this.budget.set(peer, { second, used: 1, floods: flooded ? b.floods + 1 : 0 });
      return false;
    }
    if (++b.used <= MESSAGES_PER_SECOND) return false;
    if (b.floods >= FLOOD_SECONDS - 1) peer.close();
    return true;
  }
}
