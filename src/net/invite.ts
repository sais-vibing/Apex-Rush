import { cleanRoomCode } from './protocol';

interface PageAddress {
  protocol: string;
  hostname: string;
  port: string;
  origin: string;
}

export const isLoopback = (hostname: string): boolean => /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(hostname);

/**
 * The link friends open. "localhost" means nothing on their phone, so the host's Wi-Fi address replaces it.
 * Any other address (LAN IP, tunnel, real domain) already works for them and is kept.
 */
export const inviteUrl = (page: PageAddress, lanIp: string | null, code: string): string => {
  const origin = isLoopback(page.hostname) && lanIp ? `${page.protocol}//${lanIp}${page.port ? `:${page.port}` : ''}` : page.origin;
  return `${origin}/?room=${code}`;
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
