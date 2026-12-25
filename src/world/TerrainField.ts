import FastNoiseLite from 'fastnoise-lite';
import { lerp, smoothstep } from '@/core/math';
import type { TrackPath } from './TrackPath';

const SIZE = 1300;
const CENTER_X = -170;
const CENTER_Z = 45;
const CELLS = 260;

/** Terrain heights without any meshes, so physics and tests can use them: flat along the circuit, wooded hills inland, sea at +X. */
export class TerrainField {
  static readonly cells = CELLS;
  static readonly cellSize = SIZE / CELLS;
  static readonly minX = CENTER_X - SIZE / 2;
  static readonly minZ = CENTER_Z - SIZE / 2;
  static readonly size = SIZE;
  /** (cells + 1)^2 values, row by row: x runs fastest, then z. */
  readonly heights = new Float32Array((CELLS + 1) ** 2);
  readonly distances = new Float32Array((CELLS + 1) ** 2);

  constructor(path: TrackPath) {
    const hills = new FastNoiseLite(1337);
    hills.SetNoiseType(FastNoiseLite.NoiseType.OpenSimplex2);
    hills.SetFractalType(FastNoiseLite.FractalType.FBm);
    hills.SetFractalOctaves(5);
    hills.SetFrequency(0.0055);
    const n = CELLS + 1;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = TerrainField.minX + i * TerrainField.cellSize;
        const z = TerrainField.minZ + j * TerrainField.cellSize;
        const d = path.distance(x, z);
        const h = hills.GetNoise(x, z);
        const inland =
          smoothstep(13, 150, d) ** 0.8 * (24 + 34 * (h * 0.5 + 0.5)) + smoothstep(12, 34, d) * (3.5 + h * 7);
        const coastal = -smoothstep(11, 58, d) * (17 + h * 5);
        this.heights[j * n + i] = lerp(inland, coastal, smoothstep(4, 62, x)) - 0.07;
        this.distances[j * n + i] = d;
      }
    }
  }

  heightAt(x: number, z: number): number {
    return this.sample(this.heights, x, z);
  }

  distanceToTrack(x: number, z: number): number {
    return this.sample(this.distances, x, z);
  }

  private sample(field: Float32Array, x: number, z: number): number {
    const u = ((x - CENTER_X) / SIZE + 0.5) * CELLS;
    const v = ((z - CENTER_Z) / SIZE + 0.5) * CELLS;
    const i = Math.min(CELLS - 1, Math.max(0, Math.floor(u)));
    const j = Math.min(CELLS - 1, Math.max(0, Math.floor(v)));
    const fu = Math.min(1, Math.max(0, u - i));
    const fv = Math.min(1, Math.max(0, v - j));
    const n = CELLS + 1;
    const k = j * n + i;
    return lerp(lerp(field[k]!, field[k + 1]!, fu), lerp(field[k + n]!, field[k + n + 1]!, fu), fv);
  }
}
