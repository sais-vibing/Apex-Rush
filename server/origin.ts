import { isIP } from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';

/** Every proxy and tunnel adds at least one of these. Vite's dev proxy adds none. */
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'cf-connecting-ip', 'cf-ray', 'fly-client-ip', 'via'];
const LOCAL_SUFFIX = /(^|\.)(localhost|local|lan|home|internal|test)$/i;

/** Proxies chain values with commas. The first one is the visitor's. */
const first = (value: string | string[] | undefined): string => (Array.isArray(value) ? value[0] : value)?.split(',')[0]?.trim() ?? '';

const isLoopbackHost = (host: string | undefined): boolean => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? '');
const isLoopbackAddress = (address: string | undefined): boolean => /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/i.test(address ?? '');

/**
 * True only for a browser on this very machine. Only that one may learn the LAN address: a visitor through a
 * tunnel also arrives from 127.0.0.1, and some tunnels rewrite the Host header to localhost.
 */
export const isLocalVisitor = (headers: IncomingHttpHeaders, remoteAddress: string | undefined): boolean =>
  isLoopbackHost(headers.host) && isLoopbackAddress(remoteAddress) && PROXY_HEADERS.every((name) => headers[name] === undefined);

/**
 * Where to send a visitor who reached a public host over plain http, or null to serve the page as it is.
 * Invite links and QR codes copy the page's own address, so this is what makes them https.
 * Wi-Fi addresses have no certificate and stay on http.
 */
export const secureUrl = (headers: IncomingHttpHeaders, path: string): string | null => {
  if (first(headers['x-forwarded-proto']).toLowerCase() !== 'http') return null;
  const host = first(headers['x-forwarded-host']) || (headers.host ?? '');
  const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?$/i.exec(host);
  if (!match || isIP(match[1]!) || LOCAL_SUFFIX.test(match[1]!)) return null;
  return `https://${match[1]}${path.startsWith('/') && !path.startsWith('//') ? path : '/'}`;
};

/** `https://host` from an address someone typed or a tunnel printed, or null when it can't be a public invite link. */
export const publicOrigin = (raw: string | undefined): string | null => {
  try {
    const url = new URL(raw?.trim() ?? '');
    return url.protocol === 'https:' && !isLoopbackHost(url.host) ? url.origin : null;
  } catch {
    return null;
  }
};

const PRIVATE_ADDRESS = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/i;
const plain = (address: string): string => address.replace(/^::ffff:(?=\d+\.)/i, '');

/** Phones and homes get a whole IPv6 /64 each, so the last half says nothing about who it is. */
const network = (address: string): string => {
  if (isIP(address) !== 6) return address;
  const [head = '', tail] = address.toLowerCase().split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
};

/**
 * Who is behind a connection, for the limits. Tunnels and hosts connect from their own private address and name
 * the visitor in a header. Anyone else could write that header themselves, so theirs is ignored.
 */
export const visitorAddress = (headers: IncomingHttpHeaders, remoteAddress: string | undefined): string => {
  const direct = plain(remoteAddress ?? '');
  if (PRIVATE_ADDRESS.test(direct)) {
    for (const name of ['cf-connecting-ip', 'fly-client-ip', 'x-real-ip', 'x-forwarded-for']) {
      const address = plain(first(headers[name]));
      if (isIP(address)) return network(address);
    }
  }
  return network(direct);
};
