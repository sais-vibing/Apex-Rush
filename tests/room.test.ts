import { beforeEach, describe, expect, it } from 'vitest';
import { COUNTDOWN_MS, FINISH_GRACE_MS, packCar, type ServerMessage } from '@/net/protocol';
import { pickLanAddress } from '../server/lan';
import { SILENT_MS } from '../server/Room';
import { CONNECTS_PER_MINUTE, Gate, MAX_PER_ADDRESS } from '../server/Gate';
import { MAX_ROOMS, RoomHub, ROOMS_PER_ADDRESS, type Peer } from '../server/RoomHub';

class Client implements Peer {
  readonly messages: ServerMessage[] = [];
  readonly cars: number[][] = [];
  slow = false;
  /** False for a locked phone: the connection stays, but no car packets come. */
  awake = true;
  closed = false;
  constructor(readonly hub: RoomHub, readonly address?: string) {
    everyone.push(this);
  }
  close(): void {
    this.closed = true;
  }
  send(text: string): void {
    const m = JSON.parse(text);
    (Array.isArray(m) ? this.cars : this.messages).push(m);
  }
  congested(): boolean {
    return this.slow;
  }
  say(message: unknown): this {
    this.hub.receive(this, JSON.stringify(message), clock);
    return this;
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> {
    return this.messages.filter((m) => m.type === type).at(-1) as Extract<ServerMessage, { type: T }>;
  }
  get room() {
    const m = this.messages.filter((x) => x.type === 'room' || x.type === 'welcome').at(-1);
    return (m as Extract<ServerMessage, { type: 'room' }>).room;
  }
}

let clock = 0;
let hub: RoomHub;
let everyone: Client[] = [];
/** Lets time pass, with every awake player's car sending as it would. */
const wait = (ms: number): void => {
  for (let left = ms; left > 0; left -= 1000) {
    clock += Math.min(left, 1000);
    for (const c of everyone) if (c.awake) c.say(car);
    hub.tick(clock);
  }
};
const host = (name = 'Host'): Client => new Client(hub).say({ type: 'create', profile: { name, paint: 'crimson' } });
const join = (code: string, name = 'Guest'): Client => new Client(hub).say({ type: 'join', code, profile: { name, paint: 'yellow' } });
const car = packCar({ t: 1, x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, speed: 0, steer: 0, braking: false, nitro: false, ghost: false, lap: 1, progress: 0 });

beforeEach(() => {
  clock = 10_000;
  everyone = [];
  hub = new RoomHub(Math.random);
});

describe('lobby', () => {
  it('creates a room that a second player can join by code', () => {
    const a = host();
    const code = a.last('welcome').room.code;
    expect(code).toMatch(/^[A-Z2-9]{5}$/);
    const b = join(code.toLowerCase());
    expect(b.last('welcome').id).not.toBe(a.last('welcome').id);
    expect(a.room.players.map((p) => p.name)).toEqual(['Host', 'Guest']);
    expect(a.room.hostId).toBe(a.last('welcome').id);
  });

  it('refuses unknown rooms and a ninth player', () => {
    expect(join('ZZZZZ').last('error').reason).toBe('not-found');
    const { code } = host().room;
    for (let i = 0; i < 7; i++) join(code, `P${i}`);
    expect(join(code, 'Ninth').last('error').reason).toBe('full');
  });

  it('keeps names unique within the limit', () => {
    const a = host('Racer_01');
    expect(join(a.room.code, 'racer_01').room.players[1]!.name).toBe('racer_01 2');
    expect(join(a.room.code, 'x'.repeat(16)).room.players[2]!.name).toHaveLength(16);
    expect(join(a.room.code, 'x'.repeat(16)).room.players[3]!.name).toBe(`${'x'.repeat(14)} 2`);
  });

  it('lets only the host change laps and start', () => {
    const a = host();
    const b = join(a.room.code);
    b.say({ type: 'laps', laps: 5 }).say({ type: 'start' });
    expect(a.room).toMatchObject({ laps: 3, phase: 'lobby' });
    a.say({ type: 'laps', laps: 1 });
    expect(b.room.laps).toBe(1);
    b.say({ type: 'ready', ready: true });
    expect(a.room.players[1]!.ready).toBe(true);
  });

  it('hands the room to the next player when the host leaves', () => {
    const a = host();
    const b = join(a.room.code);
    hub.disconnect(a, clock);
    expect(b.room.hostId).toBe(b.last('welcome').id);
    expect(b.room.players).toHaveLength(1);
  });

  it('keeps an empty room briefly, so a reload can come back', () => {
    const a = host();
    const { code } = a.room;
    hub.disconnect(a, clock);
    wait(10_000);
    const again = join(code);
    expect(again.room.hostId).toBe(again.last('welcome').id);
    hub.disconnect(again, clock);
    wait(31_000);
    expect(hub.roomCount).toBe(0);
    expect(join(code).last('error').reason).toBe('not-found');
  });
});

describe('race', () => {
  const start = (guests = 1): Client[] => {
    const a = host();
    const all = [a, ...Array.from({ length: guests }, (_, i) => join(a.room.code, `G${i}`))];
    a.say({ type: 'start' });
    return all;
  };

  it('counts everyone down together, then races', () => {
    const [a, b] = start() as [Client, Client];
    expect(a.last('countdown')).toEqual(b.last('countdown'));
    expect(a.last('countdown')).toMatchObject({ ms: COUNTDOWN_MS, laps: 3, grid: [a.last('welcome').id, b.last('welcome').id] });
    expect(a.room.phase).toBe('countdown');
    wait(COUNTDOWN_MS);
    expect(b.room.phase).toBe('racing');
  });

  it('ranks finishers by time and returns to the lobby when all are in', () => {
    const [a, b] = start() as [Client, Client];
    wait(COUNTDOWN_MS);
    wait(60_000);
    b.say({ type: 'finish', race: 1, time: 59.9, best: 19 });
    expect(a.last('results')).toMatchObject({ over: false, rows: [{ name: 'G0', status: 'finished' }, { name: 'Host', status: 'racing' }] });
    wait(2_000);
    a.say({ type: 'finish', race: 1, time: 61.8, best: 20 });
    expect(b.last('results')).toMatchObject({ over: true, rows: [{ name: 'G0', time: 59.9 }, { name: 'Host', time: 61.8 }] });
    expect(a.room.phase).toBe('lobby');
  });

  it("uses its own clock when a reported time can't be true", () => {
    const [a] = start();
    wait(COUNTDOWN_MS);
    wait(60_000);
    a!.say({ type: 'finish', race: 1, time: 3, best: 1 });
    expect(a!.last('results').rows[0]!.time).toBeCloseTo(60);
  });

  it('ends for stragglers a while after the winner, and for players who drop out', () => {
    const [a, b, c] = start(2) as [Client, Client, Client];
    wait(COUNTDOWN_MS);
    wait(60_000);
    a.say({ type: 'finish', race: 1, time: 60, best: 20 });
    hub.disconnect(b, clock);
    expect(a.last('results').rows.find((r) => r.name === 'G0')!.status).toBe('dnf');
    expect(a.last('results').over).toBe(false);
    wait(FINISH_GRACE_MS);
    expect(c.last('results')).toMatchObject({ over: true });
    expect(c.last('results').rows.map((r) => r.status)).toEqual(['finished', 'dnf', 'dnf']);
  });

  it('relays car packets between racing players only', () => {
    const [a, b] = start() as [Client, Client];
    const late = join(a.room.code, 'Late');
    expect(late.room.players[2]!.racing).toBe(false);
    a.say(car);
    late.say(car);
    expect(b.cars).toEqual([[a.last('welcome').id, ...car]]);
    expect(a.cars).toHaveLength(0);
    expect(late.cars).toHaveLength(0);
    b.slow = true;
    a.say(car);
    expect(b.cars).toHaveLength(1);
    b.say({ type: 'lobby' });
    b.slow = false;
    a.say(car);
    expect(b.cars).toHaveLength(1);
  });

  it('drops a player whose phone is locked, so the race can end without them', () => {
    const [a, b] = start() as [Client, Client];
    wait(COUNTDOWN_MS);
    wait(5000);
    b.awake = false;
    wait(SILENT_MS - 2000);
    expect(b.closed).toBe(false);
    wait(3000);
    expect(b.closed).toBe(true);
    expect(a.closed).toBe(false);
    expect(a.room.players.map((p) => p.name)).toEqual(['Host']);
    expect(hub.playerCount).toBe(1);
    a.say({ type: 'finish', race: 1, time: 17, best: 17 });
    expect(a.last('results')).toMatchObject({ over: true, rows: [{ name: 'Host', status: 'finished' }, { name: 'G0', status: 'dnf' }] });
  });

  it('drops a player who was already gone at the start, but nobody who rests in the lobby or has finished', () => {
    const a = host();
    const b = join(a.room.code, 'Sleeper');
    a.awake = b.awake = false;
    wait(120_000);
    expect(a.closed || b.closed).toBe(false);
    const c = join(a.room.code, 'Late');
    a.awake = true;
    a.say({ type: 'start' });
    wait(SILENT_MS + 1000);
    expect([a.closed, b.closed, c.closed]).toEqual([false, true, false]);
    a.say({ type: 'finish', race: 1, time: 9, best: 9 });
    a.awake = false;
    wait(30_000);
    expect(a.closed).toBe(false);
  });

  it('survives garbage and floods', () => {
    const [a, b] = start() as [Client, Client];
    for (const text of ['', '{', 'null', '[]', '{"type":"laps","laps":"3"}', '[1,2]']) hub.receive(a, text, clock);
    clock += 1000;
    for (let i = 0; i < 500; i++) a.say(car);
    expect(b.cars.length).toBeLessThanOrEqual(60);
  });
});

describe('on the open internet', () => {
  const create = { type: 'create', profile: { name: 'A', paint: 'crimson' } };

  it('opens 50 rooms at most, and only some of them for one address', () => {
    const opened = (address: string, n: number): number =>
      Array.from({ length: n }, () => new Client(hub, address).say(create)).filter((c) => c.last('welcome')).length;
    expect(opened('203.0.113.1', 30)).toBe(ROOMS_PER_ADDRESS);
    for (let i = 2; i < 12; i++) opened(`203.0.113.${i}`, 10);
    expect(hub.roomCount).toBe(MAX_ROOMS);
    const refused = new Client(hub, '198.51.100.1').say(create);
    expect(refused.last('error').reason).toBe('busy');
    expect(join(everyone[0]!.room.code).last('welcome')).toBeDefined(); // friends still get in
  });

  it('closes a connection that floods for seconds, but forgives a burst after a stall', () => {
    const a = host();
    const flood = (seconds: number): void => {
      for (let s = 0; s < seconds; s++, clock += 1000) for (let i = 0; i < 200; i++) hub.receive(a, 'x', clock);
    };
    flood(3);
    expect(a.closed).toBe(false);
    clock += 1000;
    flood(4);
    expect(a.closed).toBe(false);
    flood(1);
    expect(a.closed).toBe(true);
  });

  it('tells everyone in the room all delays, without the rest of the room', () => {
    const a = host();
    const b = join(a.room.code);
    hub.tick(clock);
    expect(a.last('pings')).toBeUndefined(); // nothing measured yet
    hub.measured(a, 0.3);
    hub.measured(b, 100);
    const rooms = a.messages.filter((m) => m.type === 'room').length;
    clock += 3000;
    hub.tick(clock);
    const [ia, ib] = [a.last('welcome').id, b.last('welcome').id];
    expect(a.last('pings').pings).toEqual([[ia, 1], [ib, 100]]);
    expect(b.last('pings')).toEqual(a.last('pings'));
    for (const ms of [900, 110, 120]) hub.measured(b, ms);
    for (const lie of [NaN, -5, Infinity]) hub.measured(b, lie);
    hub.tick(clock + 1000); // not yet
    expect(a.last('pings').pings[1]![1]).toBe(100);
    hub.tick(clock + 3000);
    expect(a.last('pings').pings[1]![1]).toBe(110); // one bad moment doesn't show
    expect(a.messages.filter((m) => m.type === 'room')).toHaveLength(rooms);
  });

  it('answering pings does not keep a locked phone in the race', () => {
    const a = host();
    const b = join(a.room.code);
    a.say({ type: 'start' });
    b.awake = false;
    for (let s = 0; s <= SILENT_MS / 1000; s++) {
      hub.measured(b, 50);
      wait(1000);
    }
    expect([a.closed, b.closed]).toEqual([false, true]);
  });

  it('lets a full room behind one address in, but no crowd of connections', () => {
    const gate = new Gate(100);
    const tries = (address: string, n: number, now = 0): number => Array.from({ length: n }, () => gate.enter(address, now)).filter(Boolean).length;
    expect(tries('college', 8)).toBe(8);
    expect(tries('college', 100)).toBe(MAX_PER_ADDRESS - 8);
    expect(tries('other', 8)).toBe(8);
    for (let i = 0; i < 8; i++) gate.leave('college');
    expect(tries('college', 1)).toBe(0); // more than CONNECTS_PER_MINUTE already
    expect(tries('college', 50, 60_000)).toBe(8);
    expect(tries('a', 40) + tries('b', 40)).toBe(52); // 100 for everyone
    expect(CONNECTS_PER_MINUTE).toBeGreaterThanOrEqual(8 * 5);
  });

  it('forgets quiet addresses', () => {
    const gate = new Gate(1000);
    for (let i = 0; i < 500; i++) if (gate.enter(`scan${i}`, 0) && i > 0) gate.leave(`scan${i}`);
    gate.sweep(60_000);
    expect(gate.size).toBe(1); // the one still connected
  });
});

it('picks the Wi-Fi address over virtual adapters', () => {
  const v4 = (name: string, address: string, internal = false) => ({ name, address, internal, family: 'IPv4' });
  expect(pickLanAddress([
    v4('Loopback', '127.0.0.1', true), v4('vEthernet (WSL)', '172.20.0.1'), v4('VirtualBox Host-Only', '192.168.56.1'),
    v4('Ethernet 3', '169.254.8.8'), v4('Wi-Fi', '192.168.1.39'), { name: 'Wi-Fi', address: 'fe80::1', family: 'IPv6', internal: false },
  ])).toBe('192.168.1.39');
  expect(pickLanAddress([])).toBeNull();
});
