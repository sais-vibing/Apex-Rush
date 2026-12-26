import { expect, it } from 'vitest';
import { Tunnel, tunnelUrl } from '../scripts/tunnel';

it("finds the tunnel's address, and never Cloudflare's own", () => {
  const box = '2026-12-26T05:20:11Z INF |  https://min-phil-remaining-predict.trycloudflare.com      |\n';
  expect(tunnelUrl(box)).toBe('https://min-phil-remaining-predict.trycloudflare.com');
  expect(tunnelUrl('ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: lookup failed')).toBeNull();
  expect(tunnelUrl('https://api.trycloudflare.com/tunnel then https://fast-car.trycloudflare.com')).toBe('https://fast-car.trycloudflare.com');
  expect(tunnelUrl('https://fast-car.trycloudflare.com.evil.example')).toBeNull();
  expect(tunnelUrl('https://fast-car.trycloudfl')).toBeNull(); // the rest is still on its way
  expect(tunnelUrl('Thank you for trying Cloudflare Tunnel. https://developers.cloudflare.com/')).toBeNull();
});

it('reports a tunnel that can not start, instead of ending the game', async () => {
  const log = await new Promise<string>((done) => new Tunnel('no-such-program-here', 1, { url: () => {}, closed: done }));
  expect(log).toContain('ENOENT');
});
