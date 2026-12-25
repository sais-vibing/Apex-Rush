import {
  CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat,
  SRGBColorSpace, type Texture,
} from 'three';
import { clamp, mulberry32, smoothstep } from '@/core/math';

/** Tileable fractal value noise in 0..1. FastNoise is not tileable, which textures need. */
export const tileNoise = (w: number, h: number, cellsX: number, cellsY: number, octaves: number, seed: number): Float32Array => {
  const out = new Float32Array(w * h);
  const rand = mulberry32(seed);
  let amp = 0.5;
  let total = 0;
  for (let o = 0; o < octaves; o++, cellsX *= 2, cellsY *= 2, amp *= 0.5) {
    if (cellsX > w || cellsY > h) break;
    total += amp;
    const lattice = Float32Array.from({ length: cellsX * cellsY }, rand);
    const x0 = new Int32Array(w);
    const x1 = new Int32Array(w);
    const fx = new Float32Array(w);
    for (let x = 0; x < w; x++) {
      const u = (x / w) * cellsX;
      x0[x] = Math.floor(u);
      x1[x] = (x0[x]! + 1) % cellsX;
      fx[x] = smoothstep(0, 1, u - x0[x]!);
    }
    for (let y = 0; y < h; y++) {
      const v = (y / h) * cellsY;
      const y0 = Math.floor(v);
      const fy = smoothstep(0, 1, v - y0);
      const r0 = y0 * cellsX;
      const r1 = ((y0 + 1) % cellsY) * cellsX;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const a = x0[x]!;
        const b = x1[x]!;
        const t = fx[x]!;
        const top = lattice[r0 + a]! * (1 - t) + lattice[r0 + b]! * t;
        const bottom = lattice[r1 + a]! * (1 - t) + lattice[r1 + b]! * t;
        out[row + x]! += (top * (1 - fy) + bottom * fy) * amp;
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i]! /= total;
  return out;
};

const tiled = <T extends Texture>(t: T, anisotropy: number, srgb: boolean): T => {
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
};

const dataTexture = (data: Uint8Array<ArrayBuffer>, w: number, h: number, anisotropy: number, srgb: boolean): DataTexture =>
  tiled(new DataTexture(data, w, h, RGBAFormat), anisotropy, srgb);

export const heightToNormal = (height: Float32Array, w: number, h: number, strength: number, anisotropy: number): DataTexture => {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const up = ((y + 1) % h) * w;
    const dn = ((y - 1 + h) % h) * w;
    for (let x = 0; x < w; x++) {
      const nx = (height[y * w + ((x - 1 + w) % w)]! - height[y * w + ((x + 1) % w)]!) * strength;
      const ny = (height[dn + x]! - height[up + x]!) * strength;
      const inv = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      const i = (y * w + x) * 4;
      data[i] = 127.5 + nx * inv;
      data[i + 1] = 127.5 + ny * inv;
      data[i + 2] = 127.5 + inv;
      data[i + 3] = 255;
    }
  }
  return dataTexture(data, w, h, anisotropy, false);
};

export interface SurfaceMaps {
  map: Texture;
  normalMap: Texture;
  roughnessMap: Texture;
}

export const ROAD_TILE_LENGTH = 24;

/** One 12 m x 24 m strip of cracked two-lane tarmac, markings included. */
export const createRoadMaps = (w: number, anisotropy: number): SurfaceMaps => {
  const h = w * 2;
  const rand = mulberry32(77);
  const broad = tileNoise(w, h, 4, 8, 4, 11);
  const grain = tileNoise(w, h, w / 8, h / 8, 3, 12);

  // Cracks are random walks, drawn at every wrap offset so the strip tiles.
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.strokeStyle = '#fff';
  g.lineJoin = 'round';
  const walk = (x: number, y: number, dir: number, steps: number, width: number): void => {
    const pts: [number, number][] = [[x, y]];
    for (let i = 0; i < steps; i++) {
      dir += (rand() - 0.5) * 1.1;
      x += (Math.cos(dir) * w) / 90;
      y += (Math.sin(dir) * w) / 90;
      pts.push([x, y]);
      if (width > 0.8 && rand() < 0.07) walk(x, y, dir + (rand() < 0.5 ? 1.1 : -1.1), Math.floor(steps * 0.4), width * 0.6);
    }
    g.lineWidth = (width * w) / 1024;
    for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
      g.beginPath();
      pts.forEach(([px, py], i) => (i ? g.lineTo(px + ox, py + oy) : g.moveTo(px + ox, py + oy)));
      g.stroke();
    }
  };
  for (let i = 0; i < 9; i++) walk(rand() * w, rand() * h, rand() * 6.28, 24 + rand() * 34, 1 + rand() * 1.2);
  const cracks = g.getImageData(0, 0, w, h).data;

  // Repairs: poured tar along old cracks, two joints across the road and one along it. Smooth and slightly raised.
  g.clearRect(0, 0, w, h);
  g.lineCap = 'round';
  for (let i = 0; i < 3; i++) walk(rand() * w, rand() * h, rand() * 6.28, 20 + rand() * 22, 4.5);
  g.lineWidth = w / 190;
  for (const y of [0.21, 0.73]) {
    g.beginPath();
    for (let i = 0; i <= 40; i++) g.lineTo((i / 40) * w, y * h + (rand() - 0.5) * w * 0.004);
    g.stroke();
  }
  g.beginPath();
  for (let i = 0; i <= 80; i++) g.lineTo(w * 0.285 + Math.sin((i / 80) * Math.PI * 2) * w * 0.004, (i / 80) * h);
  g.stroke();
  const tar = g.getImageData(0, 0, w, h).data;

  const color = new Uint8Array(w * h * 4);
  const rough = new Uint8Array(w * h * 4);
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const m = (x / w - 0.5) * 12; // metres from the centre line
      const am = Math.abs(m);
      const seal = tar[i * 4 + 3]! / 255;
      const crack = (cracks[i * 4 + 3]! / 255) * (1 - seal);
      const b = broad[i]!;
      const gr = grain[i]!;
      // Two darker, smoother rubbered-in wheel tracks per lane.
      const track = Math.exp(-(((am - 2) / 0.45) ** 2)) + Math.exp(-(((am - 3.9) / 0.45) ** 2));
      const chip = rand();
      let base = 98 + (b - 0.5) * 60 + (gr - 0.5) * 46 + (chip > 0.965 ? 34 : 0) - track * 11;
      base *= 1 - crack * 0.78;
      base += (34 - base) * seal * 0.8;
      let r = base * 1.0;
      let gg = base * 0.985;
      let bb = base * 0.965;
      const worn = smoothstep(0.24, 0.46, b * 0.55 + gr * 0.45) * (1 - crack * 0.8) * (1 - seal * 0.7);
      const yellow = am > 0.1 && am < 0.23 ? worn : 0;
      const white = am > 5.42 && am < 5.56 ? worn : 0;
      r += (208 - r) * yellow * 0.9 + (214 - r) * white * 0.9;
      gg += (150 - gg) * yellow * 0.9 + (212 - gg) * white * 0.9;
      bb += (38 - bb) * yellow * 0.9 + (204 - bb) * white * 0.9;
      color[i * 4] = clamp(r, 0, 255);
      color[i * 4 + 1] = clamp(gg, 0, 255);
      color[i * 4 + 2] = clamp(bb, 0, 255);
      color[i * 4 + 3] = 255;
      const paint = Math.max(yellow, white);
      rough[i * 4 + 1] = clamp(222 - track * 34 - paint * 60 + crack * 30 - seal * 45 + (b - 0.5) * 60, 0, 255);
      rough[i * 4 + 3] = 255;
      height[i] = (gr * 0.55 + chip * 0.26) * (1 - seal * 0.8) + b * 0.8 - crack * 2.6 + seal * 0.7 + paint * 0.12;
    }
  }
  return {
    map: dataTexture(color, w, h, anisotropy, true),
    normalMap: heightToNormal(height, w, h, 1.35, anisotropy),
    roughnessMap: dataTexture(rough, w, h, anisotropy, false),
  };
};

/** One pitch of tyre tread. U runs round the tyre, V from one bead to the other; the contact patch is the middle fifth. */
export const createTreadNormals = (): DataTexture => {
  const [w, h] = [64, 256];
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const v = y / h;
    const across = (v - 0.5) / 0.1; // -1..1 over the contact patch
    for (let x = 0; x < w; x++) {
      const u = x / w;
      let z = 1;
      if (Math.abs(across) < 1) {
        for (const groove of [-0.55, 0, 0.55]) if (Math.abs(across - groove) < 0.075) z = 0; // rings
        const cut = (u + Math.abs(across) * 0.55) % 1; // slanted cuts that meet in a V
        if (cut < 0.13) z = 0;
      } else if (Math.abs(Math.abs(v - 0.5) - 0.3) < 0.008) z = 1.5; // rib on the sidewall
      height[y * w + x] = z;
    }
  }
  const t = heightToNormal(height, w, h, 1.1, 8);
  t.repeat.set(34, 1);
  return t;
};

/** Neutral dirt/rock detail that gets tinted by vertex colour. */
export const createGroundMaps = (size: number, anisotropy: number): Omit<SurfaceMaps, 'roughnessMap'> => {
  const broad = tileNoise(size, size, 5, 5, 6, 31);
  const fine = tileNoise(size, size, size / 8, size / 8, 3, 32);
  const color = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);
  for (let i = 0; i < height.length; i++) {
    const v = clamp(208 + (broad[i]! - 0.5) * 210 + (fine[i]! - 0.5) * 120, 0, 255);
    color[i * 4] = color[i * 4 + 1] = color[i * 4 + 2] = v;
    color[i * 4 + 3] = 255;
    height[i] = broad[i]! * 5 + fine[i]! * 0.9;
  }
  return { map: dataTexture(color, size, size, anisotropy, true), normalMap: heightToNormal(height, size, size, 2.2, anisotropy) };
};

/** Canvas drawing helper for signs, foliage and gauges. */
export const canvasTexture = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, anisotropy = 4): CanvasTexture => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
};

/** A pine bough seen from above: stem along +V, needles both sides, transparent elsewhere. */
export const createBoughTexture = (): CanvasTexture =>
  canvasTexture(256, 256, (g) => {
    const rand = mulberry32(5);
    // Fill with needle colour at zero alpha so mipmaps don't bleed black into the edges.
    g.fillStyle = 'rgba(52,74,34,0.004)';
    g.fillRect(0, 0, 256, 256);
    const needles = (x: number, y: number, dx: number, dy: number, len: number, n: number): void => {
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const px = x + dx * t;
        const py = y + dy * t;
        const base = Math.atan2(dy, dx);
        for (const side of [-1, 1]) {
          const a = base + side * (0.55 + rand() * 0.55);
          const l = len * (0.6 + rand() * 0.6) * (1 - t * 0.45);
          const light = rand();
          g.strokeStyle = `rgb(${48 + light * 50},${72 + light * 54},${30 + light * 24})`;
          g.lineWidth = 1.5 + rand() * 1.3;
          g.beginPath();
          g.moveTo(px, py);
          g.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
          g.stroke();
        }
      }
    };
    g.strokeStyle = '#4a3a28';
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(128, 254);
    g.lineTo(128, 40);
    g.stroke();
    for (let i = 0; i < 10; i++) {
      const y = 236 - i * 21;
      const reach = (1 - Math.abs(i / 9 - 0.35)) * 92;
      for (const side of [-1, 1]) needles(128, y, side * reach, -reach * 0.55 - rand() * 12, 22, 15);
    }
    needles(128, 90, 0, -76, 28, 26);
  });

export const createGrassTexture = (): CanvasTexture =>
  canvasTexture(128, 128, (g) => {
    const rand = mulberry32(9);
    g.fillStyle = 'rgba(110,112,58,0.004)';
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 90; i++) {
      const x = 22 + rand() * 84;
      const lean = (x - 64) * 0.55 + (rand() - 0.5) * 34;
      const tall = 40 + rand() * 76;
      const l = rand();
      g.strokeStyle = `rgb(${88 + l * 84},${98 + l * 68},${44 + l * 34})`;
      g.lineWidth = 1.4 + rand() * 1.8;
      g.beginPath();
      g.moveTo(x, 128);
      g.quadraticCurveTo(x + lean * 0.25, 128 - tall * 0.6, x + lean, 128 - tall);
      g.stroke();
    }
  });
