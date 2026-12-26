import { cleanRoomCode } from './protocol';

interface PageAddress {
  protocol: string;
  hostname: string;
  port: string;
  origin: string;
}

export const isLoopback = (hostname: string): boolean => /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(hostname);

const PRIVATE_HOST = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[|.*\.(local|lan|home|internal|localhost|test)$)/i;

/** Who can open a link: anyone, people on the same Wi-Fi, or only this computer. */
export type Reach = 'internet' | 'wifi' | 'device';

export const reachOf = (link: string): Reach => {
  const { protocol, hostname } = new URL(link);
  if (isLoopback(hostname)) return 'device';
  return protocol === 'https:' && hostname.includes('.') && !PRIVATE_HOST.test(hostname) ? 'internet' : 'wifi';
};

/**
 * The link friends open. The server's public address comes first, wherever the host opened the game.
 * Without one, "localhost" means nothing on a friend's phone, so the host's Wi-Fi address replaces it.
 * Any other address (LAN IP, tunnel, real domain) already works for them and is kept.
 */
export const inviteUrl = (page: PageAddress, lanIp: string | null, code: string, publicUrl: string | null = null): string => {
  const wifi = isLoopback(page.hostname) && lanIp ? `${page.protocol}//${lanIp}${page.port ? `:${page.port}` : ''}` : page.origin;
  return `${publicUrl ?? wifi}/?room=${code}`;
};

export const roomFromSearch = (search: string): string => cleanRoomCode(new URLSearchParams(search).get('room'));

let lanIp: Promise<string | null> | null = null;

export const fetchLanIp = (): Promise<string | null> =>
  (lanIp ??= fetch('/api/lan-info', { signal: AbortSignal.timeout(4000) })
    .then((r) => r.json() as Promise<{ ip: string | null }>)
    .then((r) => (typeof r.ip === 'string' ? r.ip : null))
    .catch(() => {
      lanIp = null; // try again next time
      return null;
    }));

/** What `/api/public-origin` says, or null when it isn't an internet address. */
export const publicOriginFrom = (answer: unknown): string | null => {
  const url = (answer as { url?: unknown } | null)?.url;
  try {
    return typeof url === 'string' && reachOf(url) === 'internet' ? new URL(url).origin : null;
  } catch {
    return null;
  }
};

let publicOrigin: string | null = null;

/** Asked again and again, because a tunnel may open after the room, or come back with another address. */
export const fetchPublicOrigin = async (): Promise<string | null> => {
  try {
    const r = await fetch('/api/public-origin', { signal: AbortSignal.timeout(4000) });
    publicOrigin = r.ok ? publicOriginFrom(await r.json()) : null;
  } catch {
    // Keep the last answer: one lost request must not swap the QR code.
  }
  return publicOrigin;
};

/** Works on plain http:// LAN pages too, where `navigator.clipboard` doesn't exist. */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;opacity:0;font-size:16px;user-select:text;-webkit-user-select:text';
    document.body.append(field);
    field.select();
    field.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    field.remove();
    return ok;
  }
};
