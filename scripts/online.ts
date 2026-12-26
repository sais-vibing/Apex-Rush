import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { findCloudflared, reachable, Tunnel } from './tunnel.ts';

/**
 * `npm run online`: the game on this PC, open to the whole internet through a free Cloudflare Quick Tunnel.
 * PORT picks the port. Without it, 3000 or the next free one.
 */
const root = join(import.meta.dirname, '..');
const dist = join(root, 'dist');
const PORTS_TO_TRY = 10;
const NO_ADDRESS_AFTER_MS = 40_000;
const CHECK_FOR_MS = 45_000;
const RETRY_MS = [3000, 10_000, 30_000, 60_000];

const say = (text = ''): void => console.log(text ? `  ${text}` : '');
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const newest = (path: string): number => {
  if (!existsSync(path)) return 0;
  const info = statSync(path);
  return info.isDirectory() ? Math.max(0, ...readdirSync(path).map((name) => newest(join(path, name)))) : info.mtimeMs;
};

/** Friends would otherwise get yesterday's game. */
const buildIfNeeded = (): void => {
  const built = newest(join(dist, 'index.html'));
  const changed = Math.max(...['src', 'public', 'index.html', 'vite.config.ts', 'package-lock.json'].map((name) => newest(join(root, name))));
  if (built > changed) return;
  say(built ? 'The game has changed. Building it again ...' : 'Building the game ...');
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: root, encoding: 'utf8' });
  if (status === 0) return;
  console.error(stdout, stderr);
  say('The build failed. Fix the error above and try again.');
  process.exit(1);
};

/** The tunnel may only start once this port is ours, or it would put another program on the internet. */
const listen = (app: Server, port: number): Promise<boolean> =>
  new Promise((done, fail) => {
    const refused = (error: NodeJS.ErrnoException): void => (error.code === 'EADDRINUSE' ? done(false) : fail(error));
    app.once('error', refused).listen(port, '0.0.0.0', () => {
      app.off('error', refused);
      done(true);
    });
  });

let publicUrl: string | null = null;
let tunnel: Tunnel | null = null;

const stop = (): void => {
  tunnel?.stop();
  process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.once(signal, stop);
process.once('exit', () => tunnel?.stop()); // a crash must not leave the tunnel open

buildIfNeeded();
const app = createApp({ dist, publicUrl: () => publicUrl });
const wanted = Number(process.env.PORT) || 3000;
let port = wanted;
while (!(await listen(app, port))) {
  if (process.env.PORT || port - wanted >= PORTS_TO_TRY) {
    say(`Port ${port} is already in use. Close the other copy of the game and try again.`);
    process.exit(1);
  }
  port++;
}
if (port !== wanted) say(`Port ${wanted} is used by another program, probably another copy of the game. Using ${port}.`);

const announce = (url: string, checked: boolean): void => {
  say();
  say('Apex Rush is online. Anyone can join from any internet connection.');
  say();
  say(`For friends:  ${url}`);
  say(`For you:      http://localhost:${port}`);
  say();
  say('Host a room at either address. Its QR code and link work everywhere.');
  if (!checked) say("The address couldn't be checked from here. If it doesn't open, wait a minute.");
  say('Keep this window open. Ctrl+C ends the game for everyone.');
  say();
};

/** Runs one tunnel until it closes. Returns true if it ever had an address. */
const open = (bin: string): Promise<boolean> =>
  new Promise((done) => {
    let url: string | null = null;
    const current: Tunnel = new Tunnel(bin, port, {
      url: async (found) => {
        url = found;
        clearTimeout(silent);
        const until = Date.now() + CHECK_FOR_MS;
        let works = false;
        while (tunnel === current && !(works = await reachable(found)) && Date.now() < until) await sleep(1000);
        if (tunnel !== current) return;
        publicUrl = found;
        announce(found, works);
      },
      closed: (log) => finish(log),
    });
    tunnel = current;
    const finish = (log: string): void => {
      if (tunnel !== current) return;
      clearTimeout(silent);
      tunnel = publicUrl = null;
      say(url ? 'The tunnel closed. The old address no longer works.' : 'No public address. This network may block tunnels. A phone hotspot usually works.');
      const reason = log.split(/\r?\n/).filter((line) => /\bERR\b|error|failed/i.test(line)).at(-1);
      if (reason) say(`cloudflared says: ${reason.trim()}`);
      done(url !== null);
    };
    const silent = setTimeout(() => {
      current.stop();
      finish('');
    }, NO_ADDRESS_AFTER_MS);
  });

say(`The game runs at http://localhost:${port}. Getting a public address ...`);
let bin = '';
for (let failures = 0; ; ) {
  try {
    bin ||= await findCloudflared(say);
    failures = (await open(bin)) ? 0 : failures + 1;
  } catch (error) {
    failures++;
    say(`Couldn't get cloudflared: ${error instanceof Error ? error.message : String(error)}`);
  }
  const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]!;
  say(`Friends on your Wi-Fi can still join. Trying again in ${wait / 1000} s ...`);
  await sleep(wait);
}
