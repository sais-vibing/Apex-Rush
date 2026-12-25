import {
  BoxGeometry, BufferAttribute, Color, CylinderGeometry, DoubleSide, Group, InstancedMesh, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, type BufferGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TRACK, type Quality } from '@/core/config';
import { mulberry32 } from '@/core/math';
import { LAYER } from '@/render/layers';
import type { TerrainField } from './TerrainField';
import { canvasTexture } from './textures';
import type { TrackPath } from './TrackPath';

const { railOffset, roadHalfWidth } = TRACK;

/** Where people stand: a stretch of the lap in metres, and which side (+1 = right, 0 = both). */
interface Stand {
  from: number;
  to: number;
  side: -1 | 0 | 1;
  people: number;
}

/** The start straight, and the outside of the tightest corners. */
const STANDS: readonly Stand[] = [
  { from: -66, to: 84, side: 0, people: 230 },
  { from: 822, to: 858, side: 1, people: 42 },
  { from: 1094, to: 1128, side: -1, people: 42 },
  { from: 1396, to: 1430, side: -1, people: 42 },
  { from: 1518, to: 1552, side: 1, people: 42 },
  { from: 1630, to: 1666, side: -1, people: 42 },
];
/** Quarter points of the lap. Glowing flags only: the lap timer doesn't need checkpoints. */
const CHECKPOINTS = [0.25, 0.5, 0.75];
const FLAG_ROW = railOffset + 1.5;
const FRONT_ROW = railOffset + 2.2;
const BACK_ROW = railOffset + 4.8;

const indexAt = (path: TrackPath, s: number): number => Math.round((s / path.length) * path.count);

/** Keeps boulders out of the crowd. */
export const isStand = (path: TrackPath, x: number, z: number): boolean => {
  const { s, lateral } = path.nearest(x, z);
  if (Math.abs(lateral) > BACK_ROW + 3) return false;
  return STANDS.some(({ from, to, side }) => {
    if (side !== 0 && Math.sign(lateral) !== side) return false;
    const along = s > path.length + from - 4 ? s - path.length : s;
    return along > from - 4 && along < to + 4;
  });
};

export const createTrackside = (path: TrackPath, terrain: TerrainField, quality: Quality): Group => {
  const group = new Group();
  group.name = 'trackside';
  group.add(createGantry(path), ...createFlags(path, terrain), createCrowd(path, terrain, quality.sceneryDensity));
  return group;
};

// --- Start and finish ------------------------------------------------------------------------------

const createGantry = (path: TrackPath): Group => {
  const g = new Group();
  g.name = 'gantry';
  const half = railOffset + 0.9;
  const parts: BufferGeometry[] = [];
  const bar = (w: number, h: number, d: number, x: number, y: number, z: number, tilt = 0): void => {
    parts.push(new BoxGeometry(w, h, d).rotateZ(tilt).translate(x, y, z));
  };
  // Lattice towers and a box beam between them.
  for (const side of [-1, 1]) {
    for (const dx of [-0.32, 0.32]) for (const dz of [-0.32, 0.32]) bar(0.09, 8.2, 0.09, side * half + dx, 4, dz);
    for (let k = 0; k < 8; k++) for (const dz of [-0.32, 0.32]) bar(0.05, 1.18, 0.05, side * half, 0.6 + k, dz, k % 2 ? 0.58 : -0.58);
    bar(1.1, 0.3, 1.1, side * half, 0.02, 0);
  }
  for (const y of [5.15, 7.75]) for (const z of [-0.32, 0.32]) bar(half * 2, 0.1, 0.1, 0, y, z);
  const metal = new Mesh(mergeGeometries(parts), new MeshStandardMaterial({ color: 0x565c63, metalness: 0.6, roughness: 0.48 }));
  metal.castShadow = metal.receiveShadow = true;

  const map = canvasTexture(2048, 256, (c) => {
    c.fillStyle = '#eceef0';
    c.fillRect(0, 0, 2048, 256);
    for (let x = 0; x < 7; x++) for (let y = 0; y < 4; y++) {
      if ((x + y) % 2) continue;
      c.fillStyle = '#111416';
      c.fillRect(x * 64, y * 64, 64, 64);
      c.fillRect(2048 - (x + 1) * 64, y * 64, 64, 64);
    }
    c.fillStyle = '#c8141c';
    c.fillRect(448, 0, 1152, 14);
    c.fillRect(448, 242, 1152, 14);
    c.fillStyle = '#111416';
    c.font = 'italic 700 186px "Barlow Condensed", sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('MULTIPLAYER GP', 1024, 138, 1100);
  }, 8);
  // Printed cloth on both sides. A little light of its own keeps it readable with the sun behind it.
  const cloth = new MeshStandardMaterial({ map, roughness: 0.85, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.12 });
  const sheet = new PlaneGeometry(half * 2 - 0.8, 2.4);
  const front = new Mesh(sheet, cloth);
  front.rotation.y = Math.PI; // faces cars arriving along +Z
  front.position.set(0, 6.45, -0.4);
  const back = new Mesh(sheet, cloth);
  back.position.set(0, 6.45, 0.4);
  // Untextured caster, see the chevron boards in Track.ts.
  const caster = new Mesh(sheet, new MeshBasicMaterial({ side: DoubleSide }));
  caster.position.y = 6.45;
  caster.castShadow = true;
  caster.layers.set(LAYER.shadow);

  const line = canvasTexture(1024, 64, (c) => {
    for (let x = 0; x < 32; x++) for (let y = 0; y < 2; y++) {
      c.fillStyle = (x + y) % 2 ? '#16181a' : '#d9dbdc';
      c.fillRect(x * 32, y * 32, 32, 32);
    }
  });
  const chequers = new Mesh(
    new PlaneGeometry(roadHalfWidth * 1.8, 0.68).rotateX(-Math.PI / 2),
    new MeshStandardMaterial({ map: line, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2 }),
  );
  chequers.position.y = 0.006;
  chequers.receiveShadow = true;
  chequers.layers.set(LAYER.ground);
  g.add(metal, front, back, caster, chequers);
  path.at(0, 0, 0, g.position);
  g.rotation.y = path.yawAt(0);
  return g;
};

// --- Feather flags ---------------------------------------------------------------------------------

const FLAG_COLORS = [0xd3121b, 0xf4f4f0, 0xff7a12, 0x1c58d8, 0xffc21a];
const CLOTH_WIDTH = 0.95;
const CLOTH_HEIGHT = 3.5;

/** Held along the pole at x = 0 and rounded off at the top. */
const clothGeometry = (): BufferGeometry => {
  const g = new PlaneGeometry(CLOTH_WIDTH, CLOTH_HEIGHT, 6, 12).translate(CLOTH_WIDTH / 2, CLOTH_HEIGHT / 2 + 1.15, 0);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const up = (p.getY(i) - 1.15) / CLOTH_HEIGHT;
    const wide = up > 0.6 ? Math.sqrt(Math.max(0.02, 1 - ((up - 0.6) / 0.4) ** 2)) : 1;
    p.setX(i, p.getX(i) * wide);
  }
  return g;
};

const createFlags = (path: TrackPath, terrain: TerrainField): Object3D[] => {
  const slots: { s: number; side: number; color: number; glow: boolean }[] = [];
  let n = 0;
  const add = (s: number, side: number, glow = false): void => {
    slots.push({ s, side, glow, color: glow ? 0xff9a1f : FLAG_COLORS[n++ % FLAG_COLORS.length]! });
  };
  for (const { from, to, side } of STANDS) {
    for (let s = from; s <= to; s += side ? 7 : 12.5) for (const k of side ? [side] : [-1, 1]) if (Math.abs(s) > 3) add(s, k);
  }
  for (const part of CHECKPOINTS) for (let i = 0; i < 3; i++) for (const k of [-1, 1]) add(path.length * part + i * 3.2, k, true);

  const map = canvasTexture(128, 512, (c) => {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, 128, 512);
    c.fillStyle = 'rgba(12,14,18,0.9)';
    for (let y = 0; y < 3; y++) for (let x = 0; x < 6; x++) if ((x + y) % 2) c.fillRect(x * 21.4, 446 + y * 22, 21.4, 22);
    c.translate(66, 250);
    c.rotate(-Math.PI / 2);
    c.font = 'italic 700 92px "Barlow Condensed", sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('APEX RUSH', 0, 4, 340);
  }, 4);
  const material = (glow: boolean): MeshStandardMaterial => {
    const m = new MeshStandardMaterial({ map, side: DoubleSide, roughness: 0.8 });
    if (glow) m.setValues({ emissive: 0xff7a10, emissiveMap: map, emissiveIntensity: 0.55 });
    m.defines = { ...m.defines, SWAY: '', FOLIAGE: '1.1' }; // thin cloth: the sun shines through it
    return m;
  };

  const o = new Object3D();
  const cloth = clothGeometry();
  const place = (list: typeof slots, meshes: readonly InstancedMesh[], colored: InstancedMesh | null): void => {
    list.forEach(({ s, side, color }, k) => {
      const i = indexAt(path, s);
      path.at(i, side * FLAG_ROW, 0, o.position);
      o.position.y = terrain.heightAt(o.position.x, o.position.z) - 0.1;
      // One wind for all, blowing to the right, so drivers read the print on both sides.
      o.rotation.set(0, path.yawAt(i) + Math.PI + 0.3, 0);
      o.updateMatrix();
      for (const m of meshes) m.setMatrixAt(k, o.matrix);
      colored?.setColorAt(k, new Color(color));
    });
    for (const m of meshes) m.computeBoundingSphere();
  };
  const out: Object3D[] = [];
  for (const glow of [false, true]) {
    const list = slots.filter((f) => f.glow === glow);
    const flags = new InstancedMesh(cloth, material(glow), list.length);
    flags.receiveShadow = true;
    place(list, [flags], flags);
    out.push(flags);
  }
  const poles = new InstancedMesh(new CylinderGeometry(0.02, 0.035, 4.8, 6).translate(0, 2.4, 0), new MeshStandardMaterial({ color: 0xc8ccd0, metalness: 0.4, roughness: 0.4 }), slots.length);
  const casters = new InstancedMesh(cloth, new MeshBasicMaterial({ side: DoubleSide }), slots.length);
  casters.castShadow = true;
  casters.layers.set(LAYER.shadow);
  place(slots, [poles, casters], null);
  out.push(poles, casters);
  return out;
};

// --- Spectators ------------------------------------------------------------------------------------

/**
 * About 90 triangles. Vertex colour alpha 1 marks the shirt, which takes the instance colour.
 * uv.x marks the arms, which wave. Both are read by the CROWD patch in render/shaders.ts.
 */
const personGeometry = (): BufferGeometry => {
  const paint = (g: BufferGeometry, color: number, shirt: boolean, arm = 0): BufferGeometry => {
    const c = new Color(color);
    const n = g.getAttribute('position').count;
    const colors = new Float32Array(n * 4);
    const uv = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      colors.set([c.r, c.g, c.b, shirt ? 1 : 0], i * 4);
      uv[i * 2] = arm;
    }
    g.setAttribute('color', new BufferAttribute(colors, 4));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    return g;
  };
  const SKIN = 0xb98463;
  const parts = [
    paint(new BoxGeometry(0.15, 0.82, 0.18).translate(-0.1, 0.41, 0), 0x2b3446, false),
    paint(new BoxGeometry(0.15, 0.82, 0.18).translate(0.1, 0.41, 0), 0x2b3446, false),
    paint(new CylinderGeometry(0.23, 0.18, 0.6, 7).scale(1, 1, 0.66).translate(0, 1.1, 0), 0xffffff, true),
    paint(new CylinderGeometry(0.1, 0.12, 0.26, 7).translate(0, 1.6, 0), SKIN, false),
    paint(new CylinderGeometry(0.06, 0.125, 0.1, 7).translate(0, 1.76, -0.01), 0x2a1c12, false),
  ];
  for (const side of [-1, 1]) {
    // Raised, hands above the head.
    parts.push(paint(new BoxGeometry(0.09, 0.34, 0.1).translate(0, 0.17, 0).rotateZ(-side * 0.75).translate(side * 0.23, 1.34, 0), 0xffffff, true, 0.5));
    parts.push(paint(new BoxGeometry(0.075, 0.32, 0.08).translate(0, 0.16, 0).rotateZ(-side * 0.15).translate(side * 0.45, 1.57, 0), SKIN, false, 1));
  }
  return mergeGeometries(parts);
};

const SHIRTS = [0xd3121b, 0xf2f2ee, 0xff7a12, 0x1c58d8, 0xffc21a, 0x23262c, 0x1f8f5a, 0x8d9aa8, 0x6a2fa0];

/** Everyone around the circuit in one draw call. */
const createCrowd = (path: TrackPath, terrain: TerrainField, density: number): InstancedMesh => {
  const rand = mulberry32(8086);
  const total = STANDS.reduce((sum, s) => sum + Math.round(s.people * density), 0);
  const material = new MeshStandardMaterial({ roughness: 0.9, vertexColors: true });
  material.defines = { ...material.defines, CROWD: '' };
  const crowd = new InstancedMesh(personGeometry(), material, total);
  crowd.name = 'crowd';
  crowd.castShadow = crowd.receiveShadow = true;
  crowd.layers.set(LAYER.ground); // too small to miss in a puddle
  const o = new Object3D();
  let k = 0;
  for (const { from, to, side, people } of STANDS) {
    for (let n = Math.round(people * density); n > 0; n--) {
      const i = indexAt(path, from + rand() * (to - from));
      const where = side || (rand() < 0.5 ? -1 : 1);
      path.at(i, where * (FRONT_ROW + rand() ** 1.6 * (BACK_ROW - FRONT_ROW)), 0, o.position);
      o.position.x += (rand() - 0.5) * 1.2;
      o.position.z += (rand() - 0.5) * 1.2;
      o.position.y = terrain.heightAt(o.position.x, o.position.z) - 0.04;
      // Facing the road: +Z turned to the left of travel for people on the right, and the other way round.
      o.rotation.set(0, path.yawAt(i) + (where * Math.PI) / 2 + (rand() - 0.5) * 0.9, 0);
      o.scale.setScalar(0.92 + rand() * 0.18);
      o.updateMatrix();
      crowd.setMatrixAt(k, o.matrix);
      crowd.setColorAt(k++, new Color(SHIRTS[Math.floor(rand() * SHIRTS.length)]!));
    }
  }
  crowd.computeBoundingSphere();
  return crowd;
};
