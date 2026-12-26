import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { publicOrigin } from './origin.ts';

/**
 * `node server/index.ts`          rooms only, on 127.0.0.1:5174. Vite proxies /ws and /api here.
 * `node server/index.ts --serve`  production: the built game, rooms and API on one public port.
 * PORT picks the port. PUBLIC_URL=https://... goes into invites when the game is opened at another address.
 * FORCE_HTTPS=0 is for a proxy that only speaks http.
 */
const serve = process.argv.includes('--serve');
const dist = join(import.meta.dirname, '..', 'dist');
if (serve && !existsSync(join(dist, 'index.html'))) {
  console.error('No build found. Run "npm run build" first, then "npm run start".');
  process.exit(1);
}
const port = Number(process.env.PORT) || (serve ? 3000 : 5174);
const publicUrl = publicOrigin(process.env.PUBLIC_URL);
if (process.env.PUBLIC_URL && !publicUrl) console.warn('PUBLIC_URL is ignored. It has to look like https://race.example.com');
const app = createApp({ publicUrl: () => publicUrl, ...(serve && { dist, forceHttps: process.env.FORCE_HTTPS !== '0' }) });
app.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Close the other copy of the game and try again.` : error);
  process.exit(1);
});
app.listen(port, serve ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(serve ? `Apex Rush is running at http://localhost:${port}` : `Room server ready on port ${port}`);
});

// Hosts stop a container with SIGTERM. Node ignores it as process 1, and the host would wait 10 s and kill it.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => process.exit(0));
