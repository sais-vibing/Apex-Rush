import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ServerMessage } from '@/net/protocol';
import { createApp } from '../server/app';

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

it('tells only the host machine its LAN address', async () => {
  const ask = async (host: string): Promise<{ ip: string | null }> => {
    const { request } = await import('node:http');
    return new Promise((done, fail) => {
      request({ port, host: '127.0.0.1', path: '/api/lan-info', headers: { host } }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d)).on('end', () => done(JSON.parse(body)));
      }).on('error', fail).end();
    });
  };
  expect(await ask('race.trycloudflare.com')).toEqual({ ip: null });
  expect(await ask('localhost:5173')).toHaveProperty('ip');
});
