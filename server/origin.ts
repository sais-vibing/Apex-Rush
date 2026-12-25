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
