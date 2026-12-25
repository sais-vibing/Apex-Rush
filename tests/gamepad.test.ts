import { describe, expect, it } from 'vitest';
import { deadzone, GamepadSource, type PadReading } from '@/input/GamepadSource';
import type { InputAction } from '@/input/InputManager';

const pad = (axis = 0, buttons: Record<number, number> = {}, mapping: GamepadMappingType = 'standard'): PadReading => ({
  mapping, connected: true, axes: [axis, 0, 0, 0],
  buttons: Array.from({ length: 17 }, (_, i) => ({ value: buttons[i] ?? 0, pressed: (buttons[i] ?? 0) > 0.5 })),
});

describe('gamepad', () => {
  it('ignores the middle of the stick and still reaches full lock', () => {
    expect(deadzone(0.11, 0.12)).toBe(0);
    expect(Math.abs(deadzone(-0.12, 0.12))).toBe(0);
    expect(deadzone(0.13, 0.12)).toBeLessThan(0.02);
    expect(deadzone(-1, 0.12)).toBe(-1);
  });

  it('maps stick, triggers and buttons', () => {
    const g = new GamepadSource();
    g.poll([null, pad(1, { 7: 0.5, 6: 1, 0: 1, 5: 1 })], 0.12, () => {});
    expect(g.steer).toBe(1); // right
    expect(g.throttle).toBeCloseTo(0.48, 2);
    expect(g.brake).toBe(1);
    expect([g.handbrake, g.nitro]).toEqual([true, true]);
    g.poll([pad(-0.5)], 0.12, () => {});
    expect(g.steer).toBeLessThan(0);
    expect(g.steer).toBeGreaterThan(-0.5);
    expect([g.throttle, g.handbrake, g.nitro]).toEqual([0, false, false]);
  });

  it('reports each press once, and not the one that wakes the pad', () => {
    const g = new GamepadSource();
    const seen: InputAction[] = [];
    const poll = (buttons: Record<number, number>): void => g.poll([pad(0, buttons)], 0.12, (a) => seen.push(a));
    poll({ 9: 1 });
    poll({ 9: 1 });
    expect(seen).toEqual([]);
    poll({});
    poll({ 9: 1 });
    poll({ 9: 1 });
    poll({ 3: 1 });
    poll({ 8: 1 });
    expect(seen).toEqual(['pause', 'toggleCamera', 'reset']);
  });

  it('lets go when unplugged and skips layouts it cannot read', () => {
    const g = new GamepadSource();
    g.poll([pad(1, { 7: 1 })], 0.12, () => {});
    g.poll([null], 0.12, () => {});
    expect([g.steer, g.throttle]).toEqual([0, 0]);
    g.poll([pad(-1, { 7: 1 }, '')], 0.12, () => {});
    expect([g.steer, g.throttle]).toEqual([0, 0]);
  });
});
