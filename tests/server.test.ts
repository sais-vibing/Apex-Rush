import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ServerMessage } from '@/net/protocol';
import { createApp, HEARTBEAT_MS } from '../server/app';
import { MAX_PER_ADDRESS } from '../server/Gate';
import { isLocalVisitor, publicOrigin, secureUrl, visitorAddress } from '../server/origin';

const app = createApp();
let port = 0;
beforeAll(async () => {
  await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
  port = (app.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((done) => {
  app.close(() => done());
  app.closeAllConnections();
}));

const open = async (path = '/ws') => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  const queue: ServerMessage[] = [];
  const wake: (() => void)[] = [];
  ws.on('message', (d) => {
    queue.push(JSON.parse(d.toString()));
    wake.splice(0).forEach((f) => f());
  });
  await new Promise((done, fail) => ws.on('open', done).on('error', fail));
  const next = async (type: ServerMessage['type']): Promise<any> => {
    for (;;) {
      const i = queue.findIndex((m) => m.type === type);
      if (i >= 0) return queue.splice(0, i + 1).at(-1);
      await new Promise<void>((done) => wake.push(done));
    }
  };
  return { ws, next, say: (m: unknown) => ws.send(JSON.stringify(m)) };
};

it('runs a room over real sockets, and notices a closed one', async () => {
  const a = await open();
  a.say({ type: 'create', profile: { name: 'Ann', paint: 'crimson' } });
  const { room } = await a.next('welcome');
  const b = await open();
  b.say({ type: 'join', code: room.code, profile: { name: 'Ben', paint: 'black' } });
  expect((await b.next('welcome')).room.players).toHaveLength(2);
  expect((await a.next('room')).room.players[1]).toMatchObject({ name: 'Ben', paint: 'black' });
  b.ws.close();
  expect((await a.next('room')).room.players).toHaveLength(1);
  a.ws.close();
});

it('drops oversized messages and other paths', async () => {
  const a = await open();
  const closed = new Promise((done) => a.ws.on('close', done).on('error', () => {}));
  a.ws.send('x'.repeat(5000));
  await closed;
  await expect(open('/elsewhere')).rejects.toThrow();
});

type Headers = Record<string, string>;
const ask = async (path: string, headers: Headers = {}, to = port): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> => {
  const { request } = await import('node:http');
  return new Promise((done, fail) => {
    request({ port: to, host: '127.0.0.1', path, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d)).on('end', () => done({ status: res.statusCode!, headers: res.headers, body }));
    }).on('error', fail).end();
  });
};

it('tells only the host machine its LAN address', async () => {
  const ip = async (headers: Headers): Promise<unknown> => JSON.parse((await ask('/api/lan-info', headers)).body).ip;
  expect(await ip({ host: 'race.trycloudflare.com' })).toBeNull();
  // Tunnels that rewrite Host to localhost still mark what they forward.
  for (const mark of ['x-forwarded-for', 'x-forwarded-proto', 'cf-connecting-ip', 'forwarded']) expect(await ip({ host: 'localhost:3000', [mark]: 'https' })).toBeNull();
  const { networkInterfaces } = await import('node:os');
  if (Object.values(networkInterfaces()).flat().some((i) => i && !i.internal && i.family === 'IPv4' && !i.address.startsWith('169.254.'))) {
    expect(await ip({ host: 'localhost:5173' })).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  }
  expect(isLocalVisitor({ host: 'localhost:3000' }, '172.17.0.1')).toBe(false); // from outside a container
  expect(isLocalVisitor({ host: 'localhost:3000' }, '::ffff:127.0.0.1')).toBe(true);
});

it('reports its health', async () => {
  const before = JSON.parse((await ask('/api/health')).body);
  expect(before.ok).toBe(true);
  const a = await open();
  a.say({ type: 'create', profile: { name: 'Ann', paint: 'crimson' } });
  await a.next('welcome');
  const during = await ask('/api/health');
  expect(during).toMatchObject({ status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  expect(JSON.parse(during.body)).toEqual({ ok: true, rooms: before.rooms + 1, players: before.players + 1 });
  a.ws.close();
});

it('drops a connection that stops answering pings, and keeps one that answers', async () => {
  const quick = createApp({ heartbeatMs: 30 });
  await new Promise<void>((done) => quick.listen(0, '127.0.0.1', done));
  const url = `ws://127.0.0.1:${(quick.address() as AddressInfo).port}/ws`;
  const create = JSON.stringify({ type: 'create', profile: { name: 'Ann', paint: 'crimson' } });
  const connect = async (autoPong: boolean): Promise<WebSocket> => {
    const ws = new WebSocket(url, { autoPong });
    await new Promise((done) => ws.on('open', done));
    ws.send(create);
    return ws;
  };
  const healthy = await connect(true);
  const dead = await connect(false);
  const started = performance.now();
  await new Promise((done) => dead.on('close', done));
  expect(performance.now() - started).toBeGreaterThan(30); // not at the first missed ping
  await new Promise((done) => setTimeout(done, 200));
  expect(healthy.readyState).toBe(WebSocket.OPEN);
  expect(JSON.parse((await ask('/api/health', {}, (quick.address() as AddressInfo).port)).body).players).toBe(1);
  healthy.terminate();
  await new Promise<void>((done) => {
    quick.close(() => done());
    quick.closeAllConnections();
  });
});

/** A server of its own, closed at the end. */
const withApp = async (options: Parameters<typeof createApp>[0], use: (port: number) => Promise<void>): Promise<void> => {
  const own = createApp(options);
  await new Promise<void>((done) => own.listen(0, '127.0.0.1', done));
  try {
    await use((own.address() as AddressInfo).port);
  } finally {
    await new Promise<void>((done) => {
      own.close(() => done());
      own.closeAllConnections();
    });
  }
};

it('pings a quiet connection often enough for any proxy, and shows the measured delay', async () => {
  expect(HEARTBEAT_MS).toBeLessThanOrEqual(25_000);
  const a = await open();
  a.say({ type: 'create', profile: { name: 'Ann', paint: 'crimson' } });
  const { id } = await a.next('welcome');
  const { pings } = await a.next('pings');
  expect(pings).toEqual([[id, expect.any(Number)]]);
  expect(pings[0][1]).toBeLessThan(500);
  a.ws.close();
  await withApp({ heartbeatMs: 20 }, async (at) => {
    const ws = new WebSocket(`ws://127.0.0.1:${at}/ws`);
    let seen = 0;
    await new Promise<void>((done) => ws.on('ping', () => ++seen === 5 && done()));
    ws.terminate();
  });
});

it('drops whoever connects without joining a room', async () => {
  await withApp({ joinWithinMs: 60 }, async (at) => {
    const player = new WebSocket(`ws://127.0.0.1:${at}/ws`);
    player.on('open', () => player.send(JSON.stringify({ type: 'create', profile: { name: 'Ann', paint: 'crimson' } })));
    const scanner = new WebSocket(`ws://127.0.0.1:${at}/ws`);
    await new Promise((done) => scanner.on('close', done));
    await new Promise((done) => setTimeout(done, 60));
    expect(player.readyState).toBe(WebSocket.OPEN);
    player.terminate();
  });
});

it('limits connections per visitor, not per tunnel', async () => {
  await withApp({}, async (at) => {
    const all: WebSocket[] = []; // an open one would keep the server from closing
    const connect = (ip: string): Promise<WebSocket | number> => new Promise((done) => {
      const ws = new WebSocket(`ws://127.0.0.1:${at}/ws`, { headers: { 'cf-connecting-ip': ip } });
      all.push(ws);
      ws.on('open', () => done(ws)).on('error', () => {}).on('unexpected-response', (_, res) => done(res.statusCode!));
    });
    const crowd = await Promise.all(Array.from({ length: MAX_PER_ADDRESS + 5 }, () => connect('203.0.113.7')));
    expect(crowd.filter((c) => c === 429)).toHaveLength(5);
    const friend = await connect('203.0.113.8');
    expect(friend).toBeInstanceOf(WebSocket);
    (crowd.find((c) => typeof c !== 'number') as WebSocket).terminate();
    await new Promise((done) => setTimeout(done, 50));
    expect(await connect('203.0.113.7')).toBeInstanceOf(WebSocket); // a place is free again
    all.forEach((ws) => ws.on('error', () => {}).terminate());
  });
});

it('finds out who is behind a proxy, and believes nobody else', () => {
  expect(visitorAddress({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' }, '127.0.0.1')).toBe('203.0.113.7');
  expect(visitorAddress({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }, '::ffff:10.1.2.3')).toBe('203.0.113.7');
  expect(visitorAddress({ 'cf-connecting-ip': '203.0.113.7' }, '198.51.100.9')).toBe('198.51.100.9');
  expect(visitorAddress({ 'cf-connecting-ip': 'x' }, '127.0.0.1')).toBe('127.0.0.1');
  expect(visitorAddress({}, undefined)).toBe('');
  const v6 = (ip: string): string => visitorAddress({ 'cf-connecting-ip': ip }, '127.0.0.1');
  expect(v6('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
  expect(v6('2001:DB8:0001:2::9')).toBe('2001:db8:1:2::/64');
  expect(v6('2001:db8::1')).toBe('2001:db8:0:0::/64');
});

it('tells the public address once there is one', async () => {
  let url: string | null = null;
  await withApp({ publicUrl: () => url }, async (at) => {
    const asked = async (): Promise<unknown> => JSON.parse((await ask('/api/public-origin', {}, at)).body);
    expect(await asked()).toEqual({ url: null });
    url = 'https://fast-car.trycloudflare.com';
    expect(await asked()).toEqual({ url });
  });
  expect(JSON.parse((await ask('/api/public-origin')).body)).toEqual({ url: null });
  expect(publicOrigin(' https://race.example.com/path ')).toBe('https://race.example.com');
  for (const bad of [undefined, '', 'race.example.com', 'http://race.example.com', 'https://localhost:3000', 'ftp://x']) expect(publicOrigin(bad)).toBeNull();
});

it('survives addresses that can not be parsed', async () => {
  const { connect } = await import('node:net');
  const upgrade = 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n';
  const targets = ['//', '//[', '/%', 'http://[', '*', ':99999'];
  for (const target of targets) for (const extra of ['', upgrade]) {
    await new Promise<void>((done) => {
      const socket = connect(port, '127.0.0.1', () => socket.end(`GET ${target} HTTP/1.1\r\nHost: x\r\n${extra || 'Connection: close\r\n'}\r\n`));
      socket.on('error', () => {}).on('close', () => done()).resume();
    });
  }
  expect((await ask('/api/health')).status).toBe(200);
});

describe('the built game', () => {
  let site: ReturnType<typeof createApp>;
  let at = 0;
  let dist = '';
  beforeAll(async () => {
    dist = await mkdtemp(join(tmpdir(), 'apex-dist-'));
    await mkdir(join(dist, 'assets'));
    await writeFile(join(dist, 'index.html'), '<!doctype html>');
    await writeFile(join(dist, 'assets', 'jolt-abc123.wasm'), 'wasm');
    await writeFile(join(dist, 'assets', 'index-abc123.js'), 'js');
    site = createApp({ dist });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    at = (site.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((done) => {
      site.close(() => done());
      site.closeAllConnections();
    });
    await rm(dist, { recursive: true, force: true });
  });

  it('caches hashed files for good and checks the page every time', async () => {
    const forever = 'public, max-age=31536000, immutable';
    expect((await ask('/assets/jolt-abc123.wasm', {}, at)).headers).toMatchObject({ 'content-type': 'application/wasm', 'cache-control': forever });
    expect((await ask('/assets/index-abc123.js', {}, at)).headers).toMatchObject({ 'content-type': 'text/javascript; charset=utf-8', 'cache-control': forever });
    const page = await ask('/?room=ABC23', {}, at);
    expect(page).toMatchObject({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
    expect((await ask('/', { 'if-none-match': page.headers.etag as string }, at)).status).toBe(304);
    // A missing file must not stay cached, or a phone would keep the error after the next deploy.
    expect(await ask('/assets/gone.js', {}, at)).toMatchObject({ status: 404, headers: { 'cache-control': 'no-store' } });
    expect((await ask('/..%2f..%2fpackage.json', {}, at)).status).toBe(403);
  });

  it('compresses for browsers that can unpack it, and only then', async () => {
    const get = (encoding: string) => fetch(`http://127.0.0.1:${at}/assets/jolt-abc123.wasm`, { headers: { 'accept-encoding': encoding } });
    const packed = await get('gzip, deflate, br');
    expect(packed.headers.get('content-encoding')).toBe('gzip');
    expect(packed.headers.get('content-type')).toBe('application/wasm');
    expect(packed.headers.get('vary')).toBe('accept-encoding');
    expect(await packed.text()).toBe('wasm'); // fetch unpacks it
    const plain = await get('identity');
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await plain.text()).toBe('wasm');
  });

  it('moves visitors of a public host to https, keeping the room', async () => {
    const via = (host: string, proto: string, path = '/?room=ABC23') => ask(path, { host, 'x-forwarded-proto': proto }, at);
    expect(await via('race.trycloudflare.com', 'http')).toMatchObject({ status: 307, headers: { location: 'https://race.trycloudflare.com/?room=ABC23' } });
    expect((await via('race.trycloudflare.com', 'https')).status).toBe(200);
    expect((await via('192.168.1.39:3000', 'http')).status).toBe(200); // no certificate on the Wi-Fi
    expect((await via('localhost:3000', 'http')).status).toBe(200);
    expect((await via('race.example.com', 'http', '/api/health')).status).toBe(200); // hosts probe this over http
    expect(secureUrl({ host: 'localhost:3000', 'x-forwarded-proto': 'http', 'x-forwarded-host': 'race.fly.dev' }, '/')).toBe('https://race.fly.dev/');
    expect(secureUrl({ host: 'evil.com/x', 'x-forwarded-proto': 'http' }, '/')).toBeNull();
    expect(secureUrl({ host: 'race.fly.dev', 'x-forwarded-proto': 'http' }, '//evil.com')).toBe('https://race.fly.dev/');
  });
});
