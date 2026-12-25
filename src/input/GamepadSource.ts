import { clamp } from '@/core/math';
import type { InputAction } from './InputManager';

/** Button numbers of the W3C "standard" layout, Xbox names. */
const BUTTON = { a: 0, b: 1, x: 2, y: 3, rb: 5, lt: 6, rt: 7, back: 8, start: 9 } as const;
const ACTIONS: readonly (readonly [number, InputAction])[] = [[BUTTON.y, 'toggleCamera'], [BUTTON.back, 'reset'], [BUTTON.start, 'pause']];
const TRIGGER_DEADZONE = 0.04; // worn triggers rest slightly pressed

/** Removes the dead centre and rescales the rest, so steering starts from zero instead of jumping. */
export const deadzone = (value: number, zone: number): number =>
  Math.sign(value) * clamp((Math.abs(value) - zone) / (1 - zone), 0, 1);

/** Small stick movements steer finely, full deflection still gives full lock. */
const soften = (v: number): number => v * (0.55 + 0.45 * Math.abs(v));

export type PadReading = Pick<Gamepad, 'mapping' | 'connected' | 'axes'> & { readonly buttons: readonly Pick<GamepadButton, 'pressed' | 'value'>[] };

/** All connected gamepads as one. Poll it once per frame: browsers send no events for sticks and buttons. */
export class GamepadSource {
  steer = 0;
  throttle = 0;
  brake = 0;
  handbrake = false;
  nitro = false;
  private held = 0;
  private primed = false;

  poll(pads: readonly (PadReading | null)[], zone: number, act: (action: InputAction) => void): void {
    this.steer = this.throttle = this.brake = 0;
    this.handbrake = this.nitro = false;
    let held = 0;
    let found = false;
    for (const pad of pads) {
      // Other layouts put triggers on axes that rest at -1, which would read as full throttle or full lock.
      if (!pad?.connected || pad.mapping !== 'standard') continue;
      found = true;
      const down = (i: number): boolean => pad.buttons[i]?.pressed ?? false;
      const steer = soften(deadzone(pad.axes[0] ?? 0, zone));
      if (Math.abs(steer) > Math.abs(this.steer)) this.steer = steer;
      this.throttle = Math.max(this.throttle, deadzone(pad.buttons[BUTTON.rt]?.value ?? 0, TRIGGER_DEADZONE));
      this.brake = Math.max(this.brake, deadzone(pad.buttons[BUTTON.lt]?.value ?? 0, TRIGGER_DEADZONE));
      this.handbrake ||= down(BUTTON.a) || down(BUTTON.x);
      this.nitro ||= down(BUTTON.b) || down(BUTTON.rb);
      for (const [i] of ACTIONS) if (down(i)) held |= 1 << i;
    }
    // A button that is already down when a pad first shows up is not a press.
    const pressed = this.primed ? held & ~this.held : 0;
    this.primed = found;
    this.held = held;
    for (const [i, action] of ACTIONS) if (pressed & (1 << i)) act(action);
  }
}
