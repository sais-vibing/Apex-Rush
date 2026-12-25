import {
  parseClientMessage, ROOM_ALPHABET, ROOM_CODE_LENGTH, unpackCar, type JoinError, type ServerMessage,
} from '../src/net/protocol.ts';
import { Room } from './Room.ts';

const MAX_ROOMS = 500;
/** 20 car packets a second plus some clicks. Anything above this is dropped. */
const MESSAGES_PER_SECOND = 60;

/** What the hub needs from a connection. The real one wraps a WebSocket, tests use a plain object. */
export interface Peer {
  send(text: string): void;
  /** True while the peer's outgoing queue is backed up; car packets are skipped then. */
  congested(): boolean;
  /** Drops the connection. */
  close(): void;
}

interface Seat {
  room: Room;
  id: number;
}

export class RoomHub {
  private readonly rooms = new Map<string, { room: Room; peers: Map<number, Peer> }>();
  private readonly seats = new Map<Peer, Seat>();
  private readonly budget = new Map<Peer, { second: number; used: number }>();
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
    const entry = message.type === 'create' ? this.open(now) : this.rooms.get(message.code);
    if (!entry) return this.refuse(peer, message.type === 'create' ? 'busy' : 'not-found');
    const id = entry.room.join(message.profile);
    if (id === null) return this.refuse(peer, 'full');
    entry.peers.set(id, peer);
    this.seats.set(peer, { room: entry.room, id });
    entry.room.welcome(id);
  }

  disconnect(peer: Peer, now: number): void {
    const seat = this.seats.get(peer);
    this.seats.delete(peer);
    this.budget.delete(peer);
    if (!seat) return;
    this.rooms.get(seat.room.code)?.peers.delete(seat.id);
    seat.room.leave(seat.id, now);
  }

  tick(now: number): void {
    for (const [code, { room, peers }] of this.rooms) {
      room.tick(now);
      for (const id of room.silent(now)) {
        const peer = peers.get(id)!;
        this.disconnect(peer, now);
        peer.close();
      }
      if (room.expired(now)) this.rooms.delete(code);
    }
  }

  private open(now: number): { room: Room; peers: Map<number, Peer> } | null {
    if (this.rooms.size >= MAX_ROOMS) return null;
    let code: string;
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_ALPHABET[Math.floor(this.random() * ROOM_ALPHABET.length)]!).join('');
    } while (this.rooms.has(code));
    const peers = new Map<number, Peer>();
    const send = (id: number, message: ServerMessage): void => peers.get(id)?.send(JSON.stringify(message));
    const entry = { room: new Room(code, send, now), peers };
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
      this.budget.set(peer, { second, used: 1 });
      return false;
    }
    return ++b.used > MESSAGES_PER_SECOND;
  }
}
