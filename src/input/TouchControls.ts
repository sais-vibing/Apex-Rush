import { h } from '@/ui/dom';
import type { TouchButton } from './InputManager';

interface Pad {
  id: string;
  label: string;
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
  { id: 'brake', label: 'Brake', presses: ['brake'] },
  { id: 'gas', label: 'Gas', presses: ['throttle'] },
];

/**
 * On-screen driving buttons. A thumb may slide from one button to the next without lifting, so each
 * cluster tracks its pointers itself instead of relying on per-button events.
 */
export class TouchControls {
  private readonly pointers = new Map<number, Pad>();

  constructor(root: HTMLElement, private readonly held: Set<TouchButton>) {
    root.append(this.cluster('steer', STEER), this.cluster('pedals', PEDALS));
  }

  private cluster(name: string, pads: readonly Pad[]): HTMLElement {
    const buttons = pads.map((pad) => {
      const el = h('div', { class: `pad pad-${pad.id}`, 'aria-label': pad.label, role: 'button' });
      if (pad.icon) el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${pad.icon}"/></svg>`;
      else el.textContent = pad.label;
      return el;
    });
    const el = h('div', { class: `touch touch-${name}` }, ...buttons);
    let rects: DOMRect[] = [];

    const track = (e: PointerEvent): void => {
      const hit = rects.findIndex((r) => e.clientX >= r.left - 6 && e.clientX <= r.right + 6 && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6);
      const pad = pads[hit];
      if (pad === this.pointers.get(e.pointerId)) return;
      if (pad) this.pointers.set(e.pointerId, pad);
      else this.pointers.delete(e.pointerId);
      this.sync(pads, buttons);
    };
    const end = (e: PointerEvent): void => {
      if (this.pointers.delete(e.pointerId)) this.sync(pads, buttons);
    };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      rects = buttons.map((b) => b.getBoundingClientRect());
      track(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (el.hasPointerCapture(e.pointerId)) track(e);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(type, end);
    el.addEventListener('contextmenu', (e) => e.preventDefault()); // long press
    return el;
  }

  private sync(pads: readonly Pad[], buttons: readonly HTMLElement[]): void {
    const pressed = [...this.pointers.values()];
    this.held.clear();
    for (const pad of pressed) for (const b of pad.presses) this.held.add(b);
    pads.forEach((pad, i) => buttons[i]!.toggleAttribute('data-down', pressed.includes(pad)));
  }
}
