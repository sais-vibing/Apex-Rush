import type Jolt from 'jolt-physics/wasm';
import { mirrored, RAIL_FACE, ROAD_PROFILE, sweep, VERGE_PROFILE, type Sweep } from '@/world/surface';
import { TerrainField } from '@/world/TerrainField';
import type { TrackPath } from '@/world/TrackPath';
import type { JoltModule } from './loadJolt';

/** Far taller than the visible beam and deep into the ground, so no hit can go over or under it. */
const WALL = { bottom: -1.5, top: 5 };

export const roadSweep = (path: TrackPath): Sweep => sweep(path, [...mirrored(ROAD_PROFILE.slice(1)), ...ROAD_PROFILE.slice(1)]);
export const vergeSweeps = (path: TrackPath): Sweep[] => [sweep(path, VERGE_PROFILE), sweep(path, mirrored(VERGE_PROFILE))];
/** Bottom to top on the right side faces the road; `mirrored` does the same for the left. */
export const railSweeps = (path: TrackPath): Sweep[] => {
  const right = [{ lateral: RAIL_FACE, y: WALL.bottom }, { lateral: RAIL_FACE, y: WALL.top }];
  return [sweep(path, right), sweep(path, mirrored(right))];
};

/** The caller owns one reference to the returned shape. */
export const meshShape = (J: JoltModule, sweeps: readonly Sweep[]): Jolt.Shape => {
  const vertices = new J.VertexList();
  const triangles = new J.IndexedTriangleList();
  const vertex = new J.Float3(0, 0, 0);
  const triangle = new J.IndexedTriangle(0, 0, 0, 0);
  let base = 0;
  for (const { position, index } of sweeps) {
    for (let i = 0; i < position.length; i += 3) {
      vertex.x = position[i]!;
      vertex.y = position[i + 1]!;
      vertex.z = position[i + 2]!;
      vertices.push_back(vertex);
    }
    for (let i = 0; i < index.length; i += 3) {
      for (let k = 0; k < 3; k++) triangle.set_mIdx(k, base + index[i + k]!);
      triangles.push_back(triangle);
    }
    base += position.length / 3;
  }
  const materials = new J.PhysicsMaterialList();
  const settings = new J.MeshShapeSettings(vertices, triangles, materials);
  // Segments bend by up to 6 degrees in the tightest corner. Joints flatter than this count as smooth,
  // so a car sliding along them is pushed away from the face, never stopped by the edge.
  settings.mActiveEdgeCosThresholdAngle = Math.cos((12 * Math.PI) / 180);
  for (const o of [vertices, triangles, vertex, triangle, materials]) J.destroy(o);
  return finish(J, settings);
};

/** Ground outside the rails. Only there to catch a car if everything else fails. */
export const terrainShape = (J: JoltModule, field: TerrainField): Jolt.Shape => {
  const n = TerrainField.cells + 1;
  const padded = Math.ceil(n / 8) * 8; // Jolt wants whole blocks, so the extra rows are holes
  const settings = new J.HeightFieldShapeSettings();
  const offset = new J.Vec3(TerrainField.minX, 0, TerrainField.minZ);
  const scale = new J.Vec3(TerrainField.cellSize, 1, TerrainField.cellSize);
  settings.mOffset = offset;
  settings.mScale = scale;
  settings.mSampleCount = padded;
  settings.mHeightSamples.resize(padded * padded);
  const at = J.getPointer(settings.mHeightSamples.data()) >> 2;
  const hole = J.HeightFieldShapeConstantValues.prototype.cNoCollisionValue;
  const heap = J.HEAPF32.fill(hole, at, at + padded * padded);
  for (let j = 0; j < n; j++) heap.set(field.heights.subarray(j * n, (j + 1) * n), at + j * padded);
  J.destroy(offset);
  J.destroy(scale);
  return finish(J, settings);
};

/** Builds the shape, takes a reference for the caller and frees the settings. */
export const finish = (J: JoltModule, settings: Jolt.ShapeSettings): Jolt.Shape => {
  const result = settings.Create();
  if (result.HasError()) throw new Error(`Jolt shape: ${result.GetError().c_str()}`);
  const shape = result.Get();
  shape.AddRef();
  result.Clear(); // the result is a shared static that would keep the shape alive
  J.destroy(settings);
  return shape;
};
