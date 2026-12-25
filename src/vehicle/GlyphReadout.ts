import { BufferAttribute, Mesh, MeshBasicMaterial, PlaneGeometry, type BufferGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTexture } from '@/world/textures';

const GLYPHS = '0123456789NR ';

/**
 * Fixed-width text from an atlas baked once. Redrawing a canvas and re-uploading it while driving
 * stalled frames for up to 390 ms on an integrated GPU; changing a few UVs costs nothing.
 */
export class GlyphReadout {
  readonly mesh: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly uv: BufferAttribute;
  private shown = '';

  constructor(private readonly length: number, charWidth: number, height: number, ink: string, paper: string) {
    const map = canvasTexture(GLYPHS.length * 32, 64, (g) => {
      g.fillStyle = paper;
      g.fillRect(0, 0, GLYPHS.length * 32, 64);
      g.fillStyle = ink;
      g.font = '700 54px "Barlow Condensed", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      [...GLYPHS].forEach((c, i) => g.fillText(c, i * 32 + 16, 35));
    });
    const cells = Array.from({ length }, (_, i) =>
      new PlaneGeometry(charWidth, height).translate((i - (length - 1) / 2) * charWidth, 0, 0));
    const geometry = mergeGeometries(cells)!;
    this.uv = geometry.getAttribute('uv') as BufferAttribute;
    this.mesh = new Mesh(geometry, new MeshBasicMaterial({ map }));
    this.set('');
  }

  /** Characters outside the atlas show as blanks. Text is cut or padded to the fixed length. */
  set(text: string): void {
    const next = text.slice(0, this.length).padEnd(this.length);
    if (next === this.shown) return;
    this.shown = next;
    for (let i = 0; i < this.length; i++) {
      const found = GLYPHS.indexOf(next[i]!);
      const left = (found < 0 ? GLYPHS.length - 1 : found) / GLYPHS.length;
      const right = left + 1 / GLYPHS.length;
      // PlaneGeometry vertex order: top left, top right, bottom left, bottom right.
      this.uv.setX(i * 4, left);
      this.uv.setX(i * 4 + 1, right);
      this.uv.setX(i * 4 + 2, left);
      this.uv.setX(i * 4 + 3, right);
    }
    this.uv.needsUpdate = true;
  }
}
