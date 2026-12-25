import type { PaintId } from '@/net/protocol';

interface Paint {
  label: string;
  /** Car paint, tuned for the lighting in the scene. */
  color: number;
  /** Brighter version for dots and swatches in the UI. */
  swatch: string;
  roughness: number;
  specular: number;
  /** Never 0: three.js would compile a separate shader for paint without clearcoat. */
  clearcoat: number;
}

const gloss = { roughness: 0.5, specular: 0.3, clearcoat: 1 };

export const PAINTS: Record<PaintId, Paint> = {
  crimson: { label: 'Crimson Red', color: 0xa00208, swatch: '#d0141c', ...gloss },
  yellow: { label: 'Racing Yellow', color: 0xf0a800, swatch: '#ffc400', ...gloss },
  sapphire: { label: 'Sapphire Blue', color: 0x0739a6, swatch: '#1f63e0', ...gloss },
  black: { label: 'Matte Black', color: 0x141517, swatch: '#2b2d31', roughness: 0.62, specular: 0.6, clearcoat: 0.02 },
  pearl: { label: 'Pearl White', color: 0xd9d6cc, swatch: '#f3f0e6', ...gloss },
  emerald: { label: 'Emerald', color: 0x02562f, swatch: '#0c9a58', ...gloss },
  orange: { label: 'Sunset Orange', color: 0xd63a02, swatch: '#ff6a1a', ...gloss },
};
