import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Resolver } from 'node:dns/promises';
import { get } from 'node:https';
import { delimiter } from 'node:path';

/**
 * The address in cloudflared's output, or null. Its error messages mention `api.trycloudflare.com`, which is
 * Cloudflare's own.
 */
export const tunnelUrl = (output: string): string | null =>
  /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com(?![\w.-])/i.exec(output)?.[0].toLowerCase() ?? null;

/** Where to find cloudflared: installed by the user, or downloaded into node_modules, where it needs no admin rights. */
export const findCloudflared = async (say: (text: string) => void): Promise<string> => {
  if (!process.env.CLOUDFLARED_BIN) {
    // npm puts node_modules/.bin on the PATH, and the `cloudflared` there is only a wrapper.
    const PATH = (process.env.PATH ?? '').split(delimiter).filter((dir) => !dir.includes('node_modules')).join(delimiter);
    if (spawnSync('cloudflared', ['--version'], { env: { ...process.env, PATH }, windowsHide: true, timeout: 5000 }).status === 0) return 'cloudflared';
  }
  const { bin, install } = await import('cloudflared');
  if (!existsSync(bin)) {
    say('First time only: downloading cloudflared from github.com/cloudflare (about 60 MB) ...');
    await install(bin);
  }
  return bin;
};

/**
 * Asks the game for its health through the tunnel. Looks the name up at a public DNS server, not through the
 * system: asked too early, a router remembers "no such address" for many minutes, and the host couldn't open
 * their own link.
 */
export const reachable = async (url: string): Promise<boolean> => {
  const dns = new Resolver({ timeout: 2000, tries: 1 });
  dns.setServers(['1.1.1.1', '8.8.8.8']);
  const [address] = await dns.resolve4(new URL(url).hostname).catch(() => []);
  if (!address) return false;
  return new Promise((done) => {
    get(`${url}/api/health`, {
      timeout: 5000,
      lookup: (_name, options, found) => (options.all ? found(null, [{ address, family: 4 }]) : found(null, address, 4)),
    }, (res) => {
      res.resume();
      done(res.statusCode === 200);
    }).on('timeout', function (this: { destroy(): void }) {
      this.destroy();
    }).on('error', () => done(false));
  });
};

export interface TunnelEvents {
  /** The address exists. It takes a moment longer until it works. */
  url(url: string): void;
  /** Gone, with the last lines cloudflared wrote. Not called after `stop`. */
  closed(log: string): void;
}

/** One free Cloudflare Quick Tunnel to a local port. No account, and a new address every time. */
export class Tunnel {
  private readonly process: ChildProcess;
  private log = '';
  private found = false;
  private stopped = false;

  constructor(bin: string, port: number, events: TunnelEvents) {
    // 127.0.0.1, because "localhost" may mean ::1, where the game doesn't listen.
    this.process = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const read = (chunk: Buffer): void => {
      this.log = (this.log + chunk.toString()).slice(-4000);
      const url = this.found ? null : tunnelUrl(this.log);
      if (!url) return;
      this.found = true;
      events.url(url);
    };
    this.process.stdout!.on('data', read);
    this.process.stderr!.on('data', read);
    const closed = (): void => {
      if (!this.stopped) events.closed(this.log);
      this.stopped = true;
    };
    this.process.on('error', (error) => {
      this.log += error.message;
      closed();
    }).on('exit', closed);
  }

  stop(): void {
    this.stopped = true;
    this.process.kill();
  }
}
