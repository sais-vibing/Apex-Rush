import { describe, expect, it } from 'vitest';
import { inTime } from '@/core/async';
import { HeldPads, padAt, type Box } from '@/input/pointers';

/** The two pads left and the four on the right, as on a phone held sideways. */
const box = (left: number, top: number, size: number): Box => ({ left, top, right: left + size, bottom: top + size });
const boxes = [box(18, 280, 88), box(118, 280, 88)];

describe('padAt', () => {
  it('finds the pad under the thumb, and keeps it a little way outside', () => {
    expect(padAt(60, 320, boxes)).toBe(0);
    expect(padAt(160, 320, boxes)).toBe(1);
    expect(padAt(60, 262, boxes)).toBe(0); // 18 px above
    expect(padAt(60, 200, boxes)).toBe(-1);
  });

  it('gives the gap between two pads to the nearer one, so steering never drops out on the way', () => {
    expect(padAt(110, 320, boxes)).toBe(0);
    expect(padAt(114, 320, boxes)).toBe(1);
  });
});

describe('HeldPads', () => {
  it('holds as many pads as there are fingers', () => {
    const pads = new HeldPads<string>();
    pads.put(11, 'left');
    pads.put(12, 'gas');
    pads.put(13, 'drift');
    pads.put(14, 'nitro');
    expect([...pads.all()].sort()).toEqual(['drift', 'gas', 'left', 'nitro']);
    pads.put(13, null);
    expect(pads.has('drift')).toBe(false);
    expect(['left', 'gas', 'nitro'].every((p) => pads.has(p))).toBe(true);
  });

  it('follows one finger sliding while the others stay', () => {
    const pads = new HeldPads<string>();
    pads.put(1, 'gas');
    pads.put(2, 'left');
    expect(pads.put(2, 'right')).toBe(true);
    expect(pads.put(2, 'right')).toBe(false); // nothing new, nothing to redraw
    expect([...pads.all()].sort()).toEqual(['gas', 'right']);
  });

  it('keeps a pad down until its last finger leaves', () => {
    const pads = new HeldPads<string>();
    pads.put(1, 'gas');
    pads.put(2, 'gas');
    pads.put(1, null);
    expect(pads.has('gas')).toBe(true);
    pads.put(2, null);
    expect(pads.has('gas')).toBe(false);
  });

  it('forgets a finger whose lift was never seen', () => {
    const pads = new HeldPads<string>();
    pads.put(1, 'gas'); // then a phone call comes in
    pads.clear();
    pads.put(2, 'left');
    expect([...pads.all()]).toEqual(['left']);
    expect(pads.put(1, null)).toBe(false); // the late lift changes nothing
  });
});

describe('inTime', () => {
  it('passes results and errors on, and gives up on a download that hangs', async () => {
    await expect(inTime(Promise.resolve(7), 1000)).resolves.toBe(7);
    await expect(inTime(Promise.reject(new Error('out of memory')), 1000)).rejects.toThrow('out of memory');
    await expect(inTime(new Promise(() => {}), 10)).rejects.toThrow('Gave up');
  });
});
