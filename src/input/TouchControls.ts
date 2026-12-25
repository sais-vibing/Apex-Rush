import { h } from '@/ui/dom';
import type { TouchButton } from './InputManager';
import { HeldPads, padAt, type Box } from './pointers';

interface Pad {
  id: string;
  label: string;
  /** For screen readers, when the label doesn't say it all. */
  hint?: string;
  /** What the pad holds down. Nitro also holds the throttle, since one thumb can't press both. */
  presses: readonly TouchButton[];
  icon?: string;
}

const STEER: readonly Pad[] = [
  { id: 'left', label: 'Steer left', presses: ['left'], icon: 'M15 4 6 12l9 8' },
  { id: 'right', label: 'Steer right', presses: ['right'], icon: 'm9 4 9 8-9 8' },
];
const PEDALS: readonly Pad[] = [
  { id: 'drift', label: 'Drift', presses: ['handbrake'] },
  { id: 'nitro', label: 'Nitro', presses: ['nitro', 'throttle'] },
  { id: 'brake', label: 'Brake', hint: 'Brake, then reverse', presses: ['brake'] },
  { id: 'gas', label: 'Gas', presses: ['throttle'] },
];

/**
 * On-screen driving buttons. A thumb may slide from one button to the next without lifting, so each
 * cluster tracks its pointers itself instead of relying on per-button events.
 */
export class TouchControls {
  private readonly fingers = new HeldPads<Pad>();
  private readonly buttons: { pad: Pad; el: HTMLElement }[] = [];

  constructor(root: HTMLElement, private readonly held: Set<TouchButton>) {
    root.append(this.cluster('steer', STEER), this.cluster('pedals', PEDALS));
    // iOS can lose the end of one finger when a system gesture steps in. With no finger left on the glass, nothing is held.
    const last = (e: TouchEvent): void => {
      if (e.touches.length === 0) this.release();
    };
    for (const type of ['touchend', 'touchcancel'] as const) window.addEventListener(type, last, { capture: true, passive: true });
  }

  /** Lets go of everything, for when the lift of a finger can't be seen: a phone call, a hidden page, the pause menu. */
  release(): void {
    this.fingers.clear();
    this.sync();
  }

  private cluster(name: string, pads: readonly Pad[]): HTMLElement {
    const buttons = pads.map((pad) => {
      const el = h('div', { class: `pad pad-${pad.id}`, 'aria-label': pad.hint ?? pad.label, role: 'button' });
      if (pad.icon) el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${pad.icon}"/></svg>`;
      else el.textContent = pad.label;
      this.buttons.push({ pad, el });
      return el;
    });
    const el = h('div', { class: `touch touch-${name}` }, ...buttons);
    let boxes: Box[] = [];

    const track = (e: PointerEvent): void => {
      if (this.fingers.put(e.pointerId, pads[padAt(e.clientX, e.clientY, boxes)] ?? null)) this.sync();
    };
    const end = (e: PointerEvent): void => {
      if (this.fingers.put(e.pointerId, null)) this.sync();
    };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      boxes = buttons.map((b) => b.getBoundingClientRect());
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // The finger is already gone again. Its pointerup or pointercancel still arrives.
      }
      track(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (el.hasPointerCapture(e.pointerId)) track(e);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(type, end);
    el.addEventListener('contextmenu', (e) => e.preventDefault()); // long press
    // iOS starts its text loupe and double-tap zoom from touch events, whatever pointerdown said.
    el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    return el;
  }

  private sync(): void {
    this.held.clear();
    for (const pad of this.fingers.all()) for (const b of pad.presses) this.held.add(b);
    for (const { pad, el } of this.buttons) el.toggleAttribute('data-down', this.fingers.has(pad));
  }
}
