import FastNoiseLite from 'fastnoise-lite';
import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial, PlaneGeometry, Vector2, type Object3D } from 'three';
import type { Quality } from '@/core/config';
import { lerp, smoothstep } from '@/core/math';
import { LAYER } from '@/render/layers';
import { TerrainField } from './TerrainField';
import { createGroundMaps, heightToNormal, tileNoise } from './textures';

const CELLS = TerrainField.cells;
const SEA_LEVEL = -7;

/** The visible ground and sea for a TerrainField. */
export class Terrain {
  constructor(parent: Object3D, readonly field: TerrainField, quality: Quality) {
    const n = CELLS + 1;
    const tint = new FastNoiseLite(99);
    tint.SetNoiseType(FastNoiseLite.NoiseType.OpenSimplex2);
    tint.SetFractalType(FastNoiseLite.FractalType.FBm);
    tint.SetFractalOctaves(3);
    tint.SetFrequency(0.03);

    const position = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const x = TerrainField.minX + i * TerrainField.cellSize;
        const z = TerrainField.minZ + j * TerrainField.cellSize;
        const y = field.heights[k]!;
        position.set([x, y, z], k * 3);
        uv.set([x / 9, z / 9], k * 2);
      }
    }

    const index = new Uint32Array(CELLS * CELLS * 6);
    for (let j = 0, p = 0; j < CELLS; j++) {
      for (let i = 0; i < CELLS; i++) {
        const a = j * n + i;
        index.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], p);
        p += 6;
      }
    }

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setAttribute('uv', new BufferAttribute(uv, 2));
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.computeVertexNormals();

    // Grass on the flat, rock on the steep, noise breaking up the boundary.
    const normal = geometry.getAttribute('normal');
    const color = new Float32Array(n * n * 3);
    for (let k = 0; k < n * n; k++) {
      const t = tint.GetNoise(position[k * 3]!, position[k * 3 + 2]!);
      const rock = smoothstep(0.9, 0.76, normal.getY(k) + t * 0.09);
      const dry = smoothstep(-0.25, 0.5, t);
      const beach = smoothstep(-3.5, -6, field.heights[k]!);
      const mix = (green: number, straw: number, stone: number, sand: number): number =>
        lerp(lerp(lerp(green, straw, dry), stone, rock), sand, beach);
      color[k * 3] = mix(0.105, 0.225, 0.33, 0.52);
      color[k * 3 + 1] = mix(0.145, 0.195, 0.3, 0.43);
      color[k * 3 + 2] = mix(0.045, 0.085, 0.26, 0.29);
    }
    geometry.setAttribute('color', new BufferAttribute(color, 3));

    const maps = createGroundMaps(512, quality.anisotropy);
    const ground = new Mesh(
      geometry,
      new MeshStandardMaterial({ ...maps, normalScale: new Vector2(1.1, 1.1), vertexColors: true, roughness: 0.96 }),
    );
    ground.name = 'terrain';
    ground.receiveShadow = true;
    ground.layers.set(LAYER.ground);
    parent.add(ground);

    const ripples = tileNoise(256, 256, 8, 8, 4, 41).map((v) => v * 7);
    const waves = heightToNormal(ripples, 256, 256, 1.4, quality.anisotropy);
    waves.repeat.set(90, 90);
    const sea = new Mesh(
      new PlaneGeometry(1800, 1800).rotateX(-Math.PI / 2),
      new MeshStandardMaterial({ color: 0x0c4653, roughness: 0.16, metalness: 0.1, normalMap: waves, normalScale: new Vector2(0.35, 0.35) }),
    );
    sea.name = 'sea';
    sea.position.set(900, SEA_LEVEL, 0);
    parent.add(sea);
  }
}
