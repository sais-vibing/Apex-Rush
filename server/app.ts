import { randomInt } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { pickLanAddress } from './lan.ts';
import { RoomHub, type Peer } from './RoomHub.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.map': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp',
  '.wasm': 'application/wasm', '.ico': 'image/x-icon',
};
const HEARTBEAT_MS = 10_000;
const TICK_MS = 50;
const CONGESTED_BYTES = 64 * 1024;

const lanAddress = (): string | null =>
  pickLanAddress(Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? []).map((i) => ({ name, address: i.address, family: i.family, internal: i.internal }))));

const isLoopbackHost = (host: string | undefined): boolean => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? '');

/** Rooms on `/ws`, LAN address on `/api/lan-info`, and the built game when `dist` is given. */
export const createApp = (options: { dist?: string } = {}): Server => {
  const hub = new RoomHub(() => randomInt(2 ** 32) / 2 ** 32);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
  const alive = new WeakSet<WebSocket>();

  const server = createServer((req, res) => {
    void respond(req, res, options.dist).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws') return void socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => {
    const peer: Peer = {
      send: (text) => {
        if (ws.readyState === ws.OPEN) ws.send(text);
      },
      congested: () => ws.bufferedAmount > CONGESTED_BYTES,
    };
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('message', (data, isBinary) => {
      if (!isBinary) hub.receive(peer, data.toString(), performance.now());
    });
    ws.on('error', () => ws.terminate()); // oversized or malformed frame; 'close' does the cleanup
    ws.on('close', () => hub.disconnect(peer, performance.now()));
  });

  const ticker = setInterval(() => hub.tick(performance.now()), TICK_MS);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, HEARTBEAT_MS);
  server.on('close', () => {
    clearInterval(ticker);
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
  });
  return server;
};

const respond = async (req: IncomingMessage, res: ServerResponse, dist?: string): Promise<void> => {
  const { pathname } = new URL(req.url ?? '/', 'http://x');
  if (pathname === '/api/lan-info') {
    // Only the host's own browser needs this. Visitors through a public tunnel shouldn't learn a private address.
    const ip = isLoopbackHost(req.headers.host) ? lanAddress() : null;
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ip }));
    return;
  }
  if (!dist || (req.method !== 'GET' && req.method !== 'HEAD')) return void res.writeHead(404).end();

  let path: string;
  try {
    path = normalize(join(dist, decodeURIComponent(pathname)));
  } catch {
    return void res.writeHead(400).end();
  }
  if (path !== normalize(dist) && !path.startsWith(normalize(dist + sep))) return void res.writeHead(403).end();
  if (pathname.endsWith('/')) path = join(path, 'index.html');
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  res.writeHead(200, {
    'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'content-length': info.size,
    'x-content-type-options': 'nosniff',
    // Vite puts a content hash in every file name under /assets.
    'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return void res.end();
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
};
