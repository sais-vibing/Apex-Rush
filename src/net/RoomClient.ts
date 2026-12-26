import {
  packCar, unpackCar, type CarPacket, type ClientMessage, type JoinError, type Profile, type ServerMessage,
} from './protocol';

export interface RoomEvents {
  message(message: Exclude<ServerMessage, { type: 'error' }>): void;
  car(id: number, packet: CarPacket): void;
  /** Couldn't get in, or the connection dropped. Never called after `close()`. */
  failed(reason: JoinError | 'unreachable' | 'lost'): void;
}

const CONNECT_TIMEOUT_MS = 8000;

/** Encrypted whenever the page is. Browsers block anything else, and so do some phone networks. */
export const socketUrl = ({ protocol, host }: { protocol: string; host: string }): string => `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/ws`;

/** One connection to one room. Make a new one for every room. */
export class RoomClient {
  private readonly socket: WebSocket;
  private readonly timeout: number;
  private joined = false;
  private done = false;

  constructor(entry: { code: string | null; profile: Profile }, private readonly events: RoomEvents) {
    this.socket = new WebSocket(socketUrl(window.location));
    this.timeout = window.setTimeout(() => this.fail('unreachable'), CONNECT_TIMEOUT_MS);
    this.socket.onopen = () => {
      const { code, profile } = entry;
      this.send(code === null ? { type: 'create', profile } : { type: 'join', code, profile });
    };
    this.socket.onmessage = (e: MessageEvent<string>) => this.receive(JSON.parse(e.data));
    this.socket.onclose = () => this.fail(this.joined ? 'lost' : 'unreachable');
  }

  send(message: ClientMessage): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  sendCar(packet: CarPacket): void {
    // A backed-up connection would only deliver stale positions, so skip instead of queueing.
    if (this.socket.readyState === WebSocket.OPEN && this.socket.bufferedAmount < 4096) this.socket.send(JSON.stringify(packCar(packet)));
  }

  close(): void {
    this.done = true;
    window.clearTimeout(this.timeout);
    this.socket.close();
  }

  private receive(data: unknown): void {
    if (this.done) return;
    if (Array.isArray(data)) {
      const packet = unpackCar(data, 1);
      if (packet) this.events.car(data[0] as number, packet);
      return;
    }
    const message = data as ServerMessage;
    if (message.type === 'error') return this.fail(message.reason);
    if (message.type === 'welcome') {
      this.joined = true;
      window.clearTimeout(this.timeout);
    }
    this.events.message(message);
  }

  private fail(reason: JoinError | 'unreachable' | 'lost'): void {
    if (this.done) return;
    this.close();
    this.events.failed(reason);
  }
}
