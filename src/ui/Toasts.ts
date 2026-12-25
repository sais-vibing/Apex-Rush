import { h } from './dom';

/** Short messages at the top of the screen. Outside the HUD, so they also show over the menus. */
export class Toasts {
  constructor(private readonly root: HTMLElement) {}

  show(text: string, ms = 4000): void {
    const line = h('p', {}, text);
    this.root.append(line);
    while (this.root.childElementCount > 3) this.root.firstElementChild!.remove();
    window.setTimeout(() => line.remove(), ms);
  }
}
