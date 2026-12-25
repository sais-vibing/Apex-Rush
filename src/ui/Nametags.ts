import { Vector3, type PerspectiveCamera } from 'three';
import { clamp, damp } from '@/core/math';
import { h } from './dom';
import { MAX_LIFT, stackBoxes, type Box } from './stacking';

const LIFT = 1.9; // metres above the ground point of the car
const FADE_START = 110;
const FADE_END = 190;

interface Tag extends Box {
  el: HTMLElement;
  rank: HTMLElement;
  shownRank: number;
  opacity: number;
  layer: number;
  touched: boolean;
  /** Size at scale 1, read once: reading it every frame would force a layout. */
  fullWidth: number;
  fullHeight: number;
  scale: number;
  distance: number;
  /** Current move up, on its way to `lift`. */
  raised: number;
  /** Not on screen last frame, so there is nothing to glide from. */
  fresh: boolean;
}

/**
 * Name pills over the cars. They are HTML, moved with `transform` only, so a frame costs no layout and
 * no texture upload. Call `begin`, then `place` for every visible car, then `end`, which keeps them apart:
 * the nearest stays over its car and the ones behind it move up.
 */
export class Nametags {
  private readonly tags = new Map<number, Tag>();
  private readonly p = new Vector3();
  /** This frame's tags, nearest first. Reused. */
  private readonly shown: Tag[] = [];
  private width = 1;
  private height = 1;

  constructor(private readonly root: HTMLElement) {}

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  begin(): void {
    for (const t of this.tags.values()) t.touched = false;
    this.shown.length = 0;
  }

  /** `rank` 0 hides the badge. The camera's world matrix must be current. */
  place(id: number, name: string, rank: number, at: Vector3, camera: PerspectiveCamera): void {
    const p = this.p.copy(at);
    p.y += LIFT;
    p.applyMatrix4(camera.matrixWorldInverse);
    const distance = -p.z;
    if (distance < 1 || distance > FADE_END) return; // behind the camera or too far to read
    p.applyMatrix4(camera.projectionMatrix);
    if (Math.abs(p.x) > 1.2 || Math.abs(p.y) > 1.2) return;

    const tag = this.tags.get(id) ?? this.create(id, name);
    tag.touched = true;
    if (tag.shownRank !== rank) {
      const resized = tag.shownRank < 1 !== rank < 1;
      tag.shownRank = rank;
      tag.rank.textContent = rank ? String(rank) : '';
      if (resized) {
        tag.fullWidth = tag.el.offsetWidth;
        tag.fullHeight = tag.el.offsetHeight;
      }
    }
    tag.x = (p.x * 0.5 + 0.5) * this.width;
    tag.y = (0.5 - p.y * 0.5) * this.height;
    tag.scale = clamp(1.08 - distance / 130, 0.62, 1);
    tag.w = tag.fullWidth * tag.scale;
    tag.h = tag.fullHeight * tag.scale;
    tag.distance = distance;
    const { shown } = this;
    let k = shown.length;
    for (; k > 0 && shown[k - 1]!.distance > distance; k--) shown[k] = shown[k - 1]!;
    shown[k] = tag;
  }

  end(dt: number): void {
    const { shown } = this;
    stackBoxes(shown);
    for (const tag of shown) {
      tag.raised = tag.fresh ? tag.lift : damp(tag.raised, tag.lift, 14, dt);
      tag.fresh = false;
      tag.el.style.transform = `translate3d(${tag.x.toFixed(1)}px,${(tag.y - tag.raised).toFixed(1)}px,0) translate(-50%,-100%) scale(${tag.scale.toFixed(3)})`;
      // Too high above its car to belong to it any more.
      const crowded = tag.lift > MAX_LIFT * tag.h ? 0 : 1;
      this.setOpacity(tag, crowded * clamp((FADE_END - tag.distance) / (FADE_END - FADE_START), 0, 1));
      const layer = 100 - Math.round(tag.distance / 4); // nearer tags on top
      if (tag.layer !== layer) tag.el.style.zIndex = String((tag.layer = layer));
    }
    for (const t of this.tags.values()) {
      if (t.touched) continue;
      t.fresh = true;
      this.setOpacity(t, 0);
    }
  }

  /** Players come and go, and ids are reused between rooms. */
  clear(): void {
    this.root.replaceChildren();
    this.tags.clear();
    this.shown.length = 0;
  }

  private setOpacity(tag: Tag, value: number): void {
    const next = Math.round(value * 20) / 20;
    if (tag.opacity === next) return;
    tag.opacity = next;
    tag.el.style.opacity = String(next);
  }

  private create(id: number, name: string): Tag {
    const rank = h('b');
    const el = h('div', { class: 'tag' }, rank, h('span', {}, name));
    this.root.append(el);
    const tag: Tag = {
      el, rank, shownRank: -1, opacity: -1, layer: -1, touched: true, fullWidth: el.offsetWidth, fullHeight: el.offsetHeight,
      scale: 1, distance: 0, raised: 0, fresh: true, x: 0, y: 0, w: 0, h: 0, lift: 0,
    };
    this.tags.set(id, tag);
    return tag;
  }
}
