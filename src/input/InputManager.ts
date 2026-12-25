import { neutralInput, type VehicleInput } from '@/vehicle/types';
import { GamepadSource } from './GamepadSource';

export type InputAction = 'toggleCamera' | 'reset' | 'pause' | 'mute';
export type TouchButton = 'left' | 'right' | 'throttle' | 'brake' | 'handbrake' | 'nitro';

const HELD = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  nitro: ['ShiftLeft', 'ShiftRight'],
} as const satisfies Record<TouchButton, readonly string[]>;
const PRESSED: Record<string, InputAction> = { KeyC: 'toggleCamera', KeyR: 'reset' };
const GAME_KEYS = new Set<string>([...Object.values(HELD).flat(), ...Object.keys(PRESSED)]);

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches('input:not([type=radio], [type=checkbox], [type=range]), textarea, select'));

/**
 * Turns keyboard, touch and gamepad into one VehicleInput. They blend instead of taking turns: pedals use
 * whichever is pressed furthest, steering uses whichever is turned furthest, so an idle device never gets in the way.
 */
export class InputManager {
  /** Written by TouchControls. */
  readonly touch = new Set<TouchButton>();
  /** Called when everything held is let go, so the on-screen pads forget their fingers too. */
  onRelease: () => void = () => {};
  steerRate = 1;
  /** Share of the stick's travel around the centre that is ignored. */
  stickDeadzone = 0.12;
  private readonly pad = new GamepadSource();
  private padSeen = false;
  private readonly down = new Set<string>();
  private readonly input = neutralInput();
  private readonly abort = new AbortController();
  private active = false;

  constructor(private readonly onAction: (action: InputAction) => void, target: Window = window) {
    const { signal } = this.abort;
    target.addEventListener('keydown', this.onKeyDown, { signal });
    target.addEventListener('keyup', (e) => this.down.delete(e.code), { signal });
    // A key released while the tab is unfocused never sends keyup, which would jam the throttle.
    target.addEventListener('blur', () => this.release(), { signal });
    document.addEventListener('visibilitychange', () => this.release(), { signal });
    target.addEventListener('gamepadconnected', () => (this.padSeen = true), { signal });
  }

  /** Off in menus, where W, A, S, D, C, R and Space have to type and click as usual. */
  setActive(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    this.release();
  }

  /** Once per frame, also in menus and while paused, or Start could never resume. */
  poll(): void {
    if (!this.padSeen) return;
    // Two windows on one PC both see the gamepad. Only the one in front may listen.
    this.pad.poll(document.hasFocus() ? navigator.getGamepads() : [], this.stickDeadzone, this.onPadAction);
  }

  private readonly onPadAction = (action: InputAction): void => {
    if (this.active || action === 'pause') this.onAction(action);
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Escape') {
      if (!e.repeat) this.onAction('pause');
      return;
    }
    if (e.code === 'KeyM' && !isTextField(e.target)) { // in menus too
      if (!e.repeat) this.onAction('mute');
      return;
    }
    if (!this.active || !GAME_KEYS.has(e.code) || isTextField(e.target)) return;
    e.preventDefault(); // Space and arrows would scroll the page
    this.down.add(e.code);
    const action = PRESSED[e.code];
    if (action && !e.repeat) this.onAction(action);
  };

  private release(): void {
    this.down.clear();
    this.touch.clear();
    this.onRelease();
  }

  private held(button: TouchButton): boolean {
    return this.touch.has(button) || HELD[button].some((k) => this.down.has(k));
  }

  sample(): Readonly<VehicleInput> {
    const i = this.input;
    const { pad } = this;
    const keys = (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0);
    i.throttle = this.held('throttle') ? 1 : pad.throttle;
    i.brake = this.held('brake') ? 1 : pad.brake;
    i.analog = Math.abs(pad.steer) > Math.abs(keys);
    i.steer = i.analog ? pad.steer : keys;
    i.handbrake = this.held('handbrake') || pad.handbrake;
    i.nitro = this.held('nitro') || pad.nitro;
    i.steerRate = this.steerRate;
    return i;
  }

  dispose(): void {
    this.abort.abort();
  }
}
