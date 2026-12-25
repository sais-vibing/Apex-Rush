export interface Interface {
  name: string;
  address: string;
  family: string | number;
  internal: boolean;
}

const VIRTUAL = /virtual|vmware|vbox|vethernet|wsl|hyper-v|docker|bridge|loopback|bluetooth|tailscale|zerotier|vpn|wireguard|\btap\b|\btun\d*\b|utun/i;

/** The address phones on the same Wi-Fi can most likely reach, or null when there is none. */
export const pickLanAddress = (interfaces: readonly Interface[]): string | null => {
  const score = ({ name, address }: Interface): number => {
    let s = address.startsWith('192.168.') ? 30 : address.startsWith('10.') ? 20 : /^172\.(1[6-9]|2\d|3[01])\./.test(address) ? 10 : 0;
    if (VIRTUAL.test(name)) s -= 100;
    if (/wi-?fi|wlan|wireless|ethernet|^en\d|^eth\d/i.test(name)) s += 5;
    return s;
  };
  const usable = interfaces.filter((i) => !i.internal && (i.family === 'IPv4' || i.family === 4) && !i.address.startsWith('169.254.'));
  return usable.sort((a, b) => score(b) - score(a))[0]?.address ?? null;
};
