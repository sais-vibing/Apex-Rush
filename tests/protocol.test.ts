import { describe, expect, it } from 'vitest';
import { cleanName, cleanRoomCode, packCar, parseClientMessage, unpackCar, type CarPacket } from '@/net/protocol';

const packet: CarPacket = { t: 1234, x: 1.5, y: 0, z: -20.25, qx: 0, qy: 0.6, qz: 0, qw: 0.8, speed: 42.5, steer: -0.5, braking: true, nitro: false, ghost: false, lap: 2, progress: 1500.25 };

describe('car packets', () => {
  it('survive a round trip through JSON', () => {
    expect(unpackCar(JSON.parse(JSON.stringify(packCar(packet))))).toEqual(packet);
    expect(unpackCar([7, ...packCar(packet)], 1)).toEqual(packet);
  });

  it.each([
    ['wrong length', [1, 2, 3]],
    ['text', packCar(packet).map(String)],
    ['null from NaN', JSON.parse(JSON.stringify([...packCar(packet).slice(0, 12), NaN]))],
    ['no rotation', packCar({ ...packet, qy: 0, qw: 0 })],
    ['not an array', { length: 13 }],
  ])('rejects %s', (_, bad) => expect(unpackCar(bad)).toBeNull());
});

describe('names and codes', () => {
  it('trims, collapses and limits names', () => {
    expect(cleanName('  Max   Speed ')).toBe('Max Speed');
    expect(cleanName('x'.repeat(40))).toHaveLength(16);
    expect(cleanName('नरसिम्हा')).toBe('नरसिम्हा');
  });
  it('drops characters that could hide or reorder text', () => {
    expect(cleanName('a\u202Eb\u200Bc\n')).toBe('abc');
    expect(cleanName(' \u200B ')).toBe('');
    expect(cleanName(42)).toBe('');
  });
  it('normalises room codes', () => {
    expect(cleanRoomCode(' ab-c 23 ')).toBe('ABC23');
    expect(cleanRoomCode(null)).toBe('');
  });
});

describe('client messages', () => {
  it('accepts valid ones and strips extras', () => {
    expect(parseClientMessage({ type: 'join', code: 'abc23', profile: { name: 'Ann', paint: 'pearl', admin: true } }))
      .toEqual({ type: 'join', code: 'ABC23', profile: { name: 'Ann', paint: 'pearl' } });
  });
  it.each([null, 'start', { type: 'nope' }, { type: 'laps', laps: 99 }, { type: 'create', profile: { name: '', paint: 'pearl' } },
    { type: 'create', profile: { name: 'A', paint: 'gold' } }, { type: 'finish', race: 1, time: -5 }, { type: 'ready', ready: 1 }])('rejects %j', (bad) => {
    expect(parseClientMessage(bad)).toBeNull();
  });
});
