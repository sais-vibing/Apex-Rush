import { randomInt } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_PLAYERS } from '../src/net/protocol.ts';
import { Gate } from './Gate.ts';
import { pickLanAddress } from './lan.ts';
import { isLocalVisitor, secureUrl, visitorAddress } from './origin.ts';
import { MAX_ROOMS, RoomHub, type Peer } from './RoomHub.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.map': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp',
  '.wasm': 'application/wasm', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary',
};
/** Worth compressing. A first visit is 1.2 MB instead of 3.9. Fonts and pictures are compressed already. */
const PACKED = new Set(['.html', '.js', '.css', '.svg', '.json', '.wasm', '.glb']);
const pack = promisify(gzip);
/** Each file is compressed once and kept, because the build doesn't change while the server runs. */
const packed = new Map<string, { etag: string; body: Promise<Buffer> }>();
const packFile = (path: string, etag: string): Promise<Buffer> => {
  const known = packed.get(path);
  if (known?.etag === etag) return known.body;
  const body = readFile(path).then((raw) => pack(raw));
  packed.set(path, { etag, body });
  body.catch(() => packed.delete(path)); // try again next time
  return body;
};
/**
 * One ping does three jobs. It measures the delay shown in the lobby, it keeps proxies from closing a quiet
 * connection (they wait 60 to 100 s), and after four misses in a row the connection is gone: noticed 12 to 15 s
 * after a phone lost its signal.
 */
export const HEARTBEAT_MS = 3000;
const MISSED_PINGS = 4;
/** The longest real message is about 200 bytes. A bigger one ends the connection. */
const MAX_MESSAGE_BYTES = 2048;
/** The game joins a room at once. A connection that hasn't by now is a scanner, and would only take up a place. */
const JOIN_WITHIN_MS = 10_000;
const SWEEP_MS = 60_000;
const TICK_MS = 50;
const CONGESTED_BYTES = 64 * 1024;

/** The path without the query, or null for an address like `//` that can't be parsed. Never throws: outside a request handler that would end the server and every race. */
const pathOf = (req: IncomingMessage): string | null => {
  try {
    return new URL(`http://x${req.url ?? '/'}`).pathname;
  } catch {
    return null;
  }
};

const lanAddress = (): string | null =>
  pickLanAddress(Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? []).map((i) => ({ name, address: i.address, family: i.family, internal: i.internal }))));

export interface AppOptions {
  /** Folder with the built game. Left out in dev, where Vite serves it. */
  dist?: string;
  /** Send visitors of a public host from http to https. On unless the proxy in front can't do https. */
  forceHttps?: boolean;
  /** Time between pings. Tests shorten it. */
  heartbeatMs?: number;
  /** Tests shorten it. */
  joinWithinMs?: number;
  /** Where the internet reaches this server, as `https://host`. Asked every time, because a tunnel comes later and can change. */
  publicUrl?: () => string | null;
}

/** Rooms on `/ws`, `/api/health`, addresses for invites on `/api/lan-info` and `/api/public-origin`, and the built game when `dist` is given. */
export const createApp = (options: AppOptions = {}): Server => {
  const hub = new RoomHub(() => randomInt(2 ** 32) / 2 ** 32);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  const gate = new Gate(MAX_ROOMS * MAX_PLAYERS + 50);
  /** Pings sent since the connection was last heard from. */
  const unanswered = new WeakMap<WebSocket, number>();

  const server = createServer((req, res) => {
    void respond(req, res, options, hub).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  server.on('upgrade', (req, socket, head) => {
    if (pathOf(req) !== '/ws') return void socket.destroy();
    const address = visitorAddress(req.headers, req.socket.remoteAddress);
    if (!gate.enter(address, performance.now())) {
      socket.on('error', () => socket.destroy());
      return void socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
    }
    socket.once('close', () => gate.leave(address)); // also when the handshake fails
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const ping = (ws: WebSocket): void => {
    unanswered.set(ws, (unanswered.get(ws) ?? 0) + 1);
    ws.ping(String(performance.now())); // comes back with the answer
  };

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const peer: Peer = {
      address: visitorAddress(req.headers, req.socket.remoteAddress),
      send: (text) => {
        if (ws.readyState === ws.OPEN) ws.send(text);
      },
      congested: () => ws.bufferedAmount > CONGESTED_BYTES,
      close: () => ws.terminate(),
    };
    const late = setTimeout(() => {
      if (!hub.seated(peer)) ws.terminate();
    }, options.joinWithinMs ?? JOIN_WITHIN_MS);
    ws.on('pong', (sent) => {
      unanswered.delete(ws);
      hub.measured(peer, performance.now() - Number(sent.toString()));
    });
    ws.on('message', (data, isBinary) => {
      unanswered.delete(ws);
      if (!isBinary) hub.receive(peer, data.toString(), performance.now());
    });
    ws.on('error', () => ws.terminate()); // oversized or malformed frame; 'close' does the cleanup
    ws.on('close', () => {
      clearTimeout(late);
      hub.disconnect(peer, performance.now());
    });
    ping(ws);
  });

  const ticker = setInterval(() => hub.tick(performance.now()), TICK_MS);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if ((unanswered.get(ws) ?? 0) >= MISSED_PINGS) ws.terminate();
      else ping(ws);
    }
  }, options.heartbeatMs ?? HEARTBEAT_MS);
  const sweeper = setInterval(() => gate.sweep(performance.now()), SWEEP_MS);
  server.on('close', () => {
    clearInterval(ticker);
    clearInterval(heartbeat);
    clearInterval(sweeper);
    for (const ws of wss.clients) ws.terminate();
  });
  return server;
};

const respond = async (req: IncomingMessage, res: ServerResponse, { dist, forceHttps = true, publicUrl }: AppOptions, hub: RoomHub): Promise<void> => {
  const pathname = pathOf(req);
  if (pathname === null) return void res.writeHead(400).end();
  const json = (body: unknown): void => void res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  if (pathname === '/api/health') return json({ ok: true, rooms: hub.roomCount, players: hub.playerCount });
  if (pathname === '/api/lan-info') return json({ ip: isLocalVisitor(req.headers, req.socket.remoteAddress) ? lanAddress() : null });
  if (pathname === '/api/public-origin') return json({ url: publicUrl?.() ?? null });
  if (!dist || (req.method !== 'GET' && req.method !== 'HEAD')) return void res.writeHead(404).end();

  let path: string;
  try {
    path = normalize(join(dist, decodeURIComponent(pathname)));
  } catch {
    return void res.writeHead(400).end();
  }
  if (path !== normalize(dist) && !path.startsWith(normalize(dist + sep))) return void res.writeHead(403).end();
  if (pathname.endsWith('/')) path = join(path, 'index.html');
  const type = extname(path).toLowerCase();
  const secure = forceHttps && type === '.html' ? secureUrl(req.headers, req.url ?? '/') : null;
  if (secure) return void res.writeHead(307, { location: secure, 'cache-control': 'no-store' }).end();
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return void res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('Not found');
  const headers = {
    // Vite puts a content hash in every file name under /assets. Everything else is checked again on each visit.
    'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    // Weak, because it is the same for the compressed and the plain file.
    etag: `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`,
    vary: 'accept-encoding',
    'x-content-type-options': 'nosniff',
  };
  if (req.headers['if-none-match'] === headers.etag) return void res.writeHead(304, headers).end();
  const contentType = TYPES[type] ?? 'application/octet-stream';
  if (PACKED.has(type) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    const body = await packFile(path, headers.etag);
    return void res.writeHead(200, { ...headers, 'content-type': contentType, 'content-encoding': 'gzip', 'content-length': body.length }).end(req.method === 'HEAD' ? undefined : body);
  }
  res.writeHead(200, { ...headers, 'content-type': contentType, 'content-length': info.size });
  if (req.method === 'HEAD') return void res.end();
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
};
