import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, DoubleSide, Group, IcosahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial,
  Quaternion, Vector3, type Material, type Object3D,
} from 'three';
import type { Quality } from '@/core/config';
import { mulberry32 } from '@/core/math';
import { LAYER } from '@/render/layers';
import { createLightShafts } from './LightShafts';
import { TerrainField } from './TerrainField';
import { createBoughTexture, createGrassTexture } from './textures';
import { isStand } from './Trackside';
import type { TrackPath } from './TrackPath';

type Rand = () => number;

/** Accumulates textured quads. Normals are supplied so foliage shades as a volume, not as flat cards. */
class QuadBuilder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly uv: number[] = [];
  private readonly index: number[] = [];

  add(corners: readonly Vector3[], normalAt: (p: Vector3) => Vector3): void {
    const base = this.position.length / 3;
    corners.forEach((c, i) => {
      this.position.push(c.x, c.y, c.z);
      const n = normalAt(c);
      this.normal.push(n.x, n.y, n.z);
      this.uv.push(i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0);
    });
    this.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setIndex(this.index);
    return g;
  }
}

const TREE_HEIGHT = 20;

/**
 * Whorls of drooping boughs around a trunk, about 160 triangles, plus a matching set of small opaque
 * triangles for the shadow pass. Alpha-tested cards were most of the shadow cost on integrated GPUs.
 */
const createPineFoliage = (rand: Rand): { cards: BufferGeometry; shadow: BufferGeometry } => {
  const quads = new QuadBuilder();
  const whorls = 13;
  const n = new Vector3();
  const shadow: number[] = [];
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1);
    const y = TREE_HEIGHT * (0.27 + t * 0.7);
    const length = (1 - t) ** 0.8 * 4.1 + 0.75 + (rand() - 0.5) * 0.9;
    const boughs = t > 0.75 ? 5 : 7;
    const turn = rand() * 6.28;
    for (let b = 0; b < boughs; b++) {
      const a = turn + ((b + (rand() - 0.5) * 0.6) / boughs) * Math.PI * 2;
      const out = new Vector3(Math.cos(a), 0, Math.sin(a));
      const side = new Vector3(-out.z, 0, out.x).multiplyScalar(length * 0.5);
      side.y = (rand() - 0.5) * length * 0.35;
      const root = new Vector3(0, y, 0);
      const tip = out.clone().multiplyScalar(length).setY(y - length * (0.42 - t * 0.5) + (rand() - 0.5) * 0.6);
      quads.add(
        [root.clone().sub(side), root.clone().add(side), tip.clone().add(side), tip.clone().sub(side)],
        (p) => n.set(p.x, 1.6 + (p.y - y) * 0.4, p.z).normalize(),
      );
      const near = root.clone().lerp(tip, 0.35);
      for (const p of [near.clone().addScaledVector(side, 0.72), near.clone().addScaledVector(side, -0.72), tip]) shadow.push(p.x, p.y, p.z);
    }
  }
  const caster = new BufferGeometry();
  caster.setAttribute('position', new BufferAttribute(new Float32Array(shadow), 3));
  return { cards: quads.build(), shadow: caster };
};

const createTuft = (): BufferGeometry => {
  const quads = new QuadBuilder();
  const up = new Vector3(0, 1, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    const dx = Math.cos(a) * 0.5;
    const dz = Math.sin(a) * 0.5;
    quads.add([new Vector3(-dx, 0, -dz), new Vector3(dx, 0, dz), new Vector3(dx, 0.8, dz), new Vector3(-dx, 0.8, -dz)], () => up);
  }
  return quads.build();
};

const createRock = (rand: Rand): BufferGeometry => {
  const g = new IcosahedronGeometry(1, 2);
  const pos = g.getAttribute('position');
  const planes = Array.from({ length: 11 }, () => new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize());
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    // Slice with random planes for flat, fractured faces.
    for (const plane of planes) {
      const d = p.dot(plane) - 0.72;
      if (d > 0) p.addScaledVector(plane, -d);
    }
    pos.setXYZ(i, p.x, p.y * 0.75, p.z);
  }
  g.computeVertexNormals(); // non-indexed, so this gives hard facets
  return g;
};

interface Part {
  geometry: BufferGeometry;
  material: Material;
  tinted?: boolean;
  castShadow?: boolean;
  /** Lower draws first. Solid parts go early so they hide the alpha-tested layers behind them. */
  order?: number;
  layer?: number;
}

interface Placement {
  matrix: Matrix4;
  tint: Color;
  x: number;
  z: number;
}

const SECTOR = 130;

/** Splits instances into map sectors so each one can be frustum culled, in the camera and shadow passes. */
const addSectors = (
  parent: Group, placements: readonly Placement[], parts: readonly Part[],
): void => {
  const sectors = new Map<string, Placement[]>();
  for (const p of placements) {
    const key = `${Math.floor(p.x / SECTOR)},${Math.floor(p.z / SECTOR)}`;
    const list = sectors.get(key);
    if (list) list.push(p);
    else sectors.set(key, [p]);
  }
  for (const list of sectors.values()) {
    for (const { geometry, material, tinted, castShadow, order, layer } of parts) {
      const mesh = new InstancedMesh(geometry, material, list.length);
      list.forEach((p, i) => {
        mesh.setMatrixAt(i, p.matrix);
        if (tinted) mesh.setColorAt(i, p.tint);
      });
      mesh.castShadow = castShadow ?? false;
      mesh.renderOrder = order ?? 0;
      mesh.receiveShadow = true;
      mesh.layers.set(layer ?? LAYER.all);
      mesh.computeBoundingSphere();
      parent.add(mesh);
    }
  }
};

export interface Scenery {
  readonly group: Group;
  /** Can be switched off with the quality setting. */
  readonly shafts: Object3D;
}

export const createScenery = (path: TrackPath, terrain: TerrainField, quality: Quality): Scenery => {
  const group = new Group();
  group.name = 'scenery';
  const rand = mulberry32(2024);
  const up = new Vector3(0, 1, 0);
  const place = (x: number, z: number, sink: number, sx: number, sy: number, tint: Color, tilt = 0): Placement => {
    const q = new Quaternion().setFromAxisAngle(up, rand() * 6.28);
    if (tilt) q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (rand() - 0.5) * tilt));
    return { x, z, tint, matrix: new Matrix4().compose(new Vector3(x, terrain.heightAt(x, z) - sink, z), q, new Vector3(sx, sy, sx)) };
  };

  // --- Pines: a dense forest edge near the road, thinning out with distance.
  const trees: Placement[] = [];
  const { minX, minZ, size } = TerrainField;
  const wanted = Math.round(2300 * quality.sceneryDensity);
  for (let tries = 0; trees.length < wanted && tries < wanted * 30; tries++) {
    const x = minX + rand() * size;
    const z = minZ + rand() * size;
    const d = terrain.distanceToTrack(x, z);
    if (d < 14 || d > 190 || terrain.heightAt(x, z) < -2.5) continue;
    if (rand() > (d < 45 ? 0.8 : 0.42)) continue;
    const s = 0.72 + rand() * 0.62;
    trees.push(place(x, z, 0.4, s, s * (0.9 + rand() * 0.3), new Color().setHSL(0.2 + rand() * 0.07, 0.12 + rand() * 0.2, 0.62 + rand() * 0.3), 0.07));
  }
  const bough = createBoughTexture();
  const foliage = new MeshStandardMaterial({ map: bough, alphaTest: 0.34, side: DoubleSide, roughness: 0.9, envMapIntensity: 0.9 });
  foliage.defines = { ...foliage.defines, FOLIAGE: '0.9' };
  const trunk = new ConeGeometry(0.36, TREE_HEIGHT, 7, 1, true).translate(0, TREE_HEIGHT / 2, 0);
  const bark = new MeshStandardMaterial({ color: 0x5b4030, roughness: 1 });
  const pine = createPineFoliage(rand);
  const core = new ConeGeometry(1.05, TREE_HEIGHT * 0.62, 7, 1, true).translate(0, TREE_HEIGHT * 0.63, 0);
  addSectors(group, trees, [
    { geometry: trunk, material: bark, castShadow: true, order: -2 },
    { geometry: core, material: new MeshStandardMaterial({ color: 0x35451f, roughness: 1, envMapIntensity: 0.8 }), order: -2 },
    { geometry: pine.cards, material: foliage, tinted: true },
    { geometry: pine.shadow, material: new MeshBasicMaterial({ side: DoubleSide }), castShadow: true, layer: LAYER.shadow },
  ]);

  // --- Boulders on the slopes.
  const rocks: Placement[] = [];
  for (let i = 0; i < 420 * quality.sceneryDensity; i++) {
    const p = path.at(Math.floor(rand() * path.count), (rand() < 0.5 ? -1 : 1) * (11.5 + rand() ** 2 * 45), 0, new Vector3());
    if (terrain.distanceToTrack(p.x, p.z) < 11.5) continue;
    const s = 0.4 + rand() ** 3 * 3.6;
    if (terrain.distanceToTrack(p.x, p.z) - s < 9.6) continue;
    if (isStand(path, p.x, p.z)) continue;
    const l = 0.75 + rand() * 0.35;
    rocks.push(place(p.x, p.z, s * 0.25, s, s * (0.7 + rand() * 0.6), new Color(l, l * 0.97, l * 0.92), 0.5));
  }
  addSectors(group, rocks, [{ geometry: createRock(rand), material: new MeshStandardMaterial({ color: 0x8a8378, roughness: 0.95 }), tinted: true, castShadow: true }]);

  // --- Grass behind and under the rails. Too small to be worth a shadow pass.
  const grass: Placement[] = [];
  for (let i = 0; i < 15000 * quality.sceneryDensity; i++) {
    const p = path.at(Math.floor(rand() * path.count), (rand() < 0.5 ? -1 : 1) * (8.7 + rand() ** 1.8 * 13), 0, new Vector3());
    p.x += (rand() - 0.5) * 1.6;
    p.z += (rand() - 0.5) * 1.6;
    if (terrain.distanceToTrack(p.x, p.z) < 8.6) continue;
    const s = 0.4 + rand() * 0.6;
    grass.push(place(p.x, p.z, 0.04, s * 1.5, s, new Color().setHSL(0.14 + rand() * 0.1, 0.25 + rand() * 0.2, 0.48 + rand() * 0.28)));
  }
  const blades = new MeshStandardMaterial({ map: createGrassTexture(), alphaTest: 0.4, side: DoubleSide, roughness: 1, envMapIntensity: 0.7 });
  blades.defines = { ...blades.defines, FOLIAGE: '0.7' };
  addSectors(group, grass, [{ geometry: createTuft(), material: blades, tinted: true, layer: LAYER.view }]);

  const shafts = createLightShafts(path, terrain, trees);
  group.add(shafts);
  return { group, shafts };
};
