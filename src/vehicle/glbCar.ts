import { Matrix4, Mesh, MeshBasicMaterial, Vector3, type BufferGeometry, type Material, type MeshPhysicalMaterial, type MeshStandardMaterial, type Object3D } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CAR } from '@/core/config';
import { compact, type CarPart, type CarParts } from './carParts';

/** Turns a Blender car into the same `CarParts` the built-in one is made of. The rules for the file are in docs/blender-export.md. */

const CORNERS = ['FL', 'FR', 'RL', 'RR'] as const;
const PAINT = /^BodyPaint(\.\d+)?$/i;
const TAIL_LIGHT = /^TailLight(\.\d+)?$/i;
const TRIANGLE_BUDGET = 60_000;

type Place = 'root' | 'exterior' | `Wheel_${(typeof CORNERS)[number]}` | `Caliper_${(typeof CORNERS)[number]}`;

const hubOf = (i: number): Vector3 => new Vector3(CAR.wheels[i]!.x, i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear, CAR.wheels[i]!.z);

/** Which moving part a mesh belongs to, by the names of its parents. */
const placeOf = (mesh: Object3D): Place => {
  for (let o: Object3D | null = mesh; o; o = o.parent) {
    const wheel = /^(Wheel|Caliper)_(FL|FR|RL|RR)(_?\d+)?$/i.exec(o.name);
    if (wheel) return `${wheel[1]!.toLowerCase() === 'wheel' ? 'Wheel' : 'Caliper'}_${wheel[2]!.toUpperCase() as (typeof CORNERS)[number]}`;
    if (/^Hood/i.test(o.name)) return 'root';
  }
  return 'exterior';
};

const metres = (v: Vector3): string => `(${v.toArray().map((n) => n.toFixed(2)).join(', ')})`;

/** Throws when the car can't be driven, warns about what will only look wrong. */
export const convertGlb = (scene: Object3D, warn: (text: string) => void = () => {}): CarParts => {
  scene.updateMatrixWorld(true);
  const hubs = CORNERS.map((corner, i) => {
    const node = scene.getObjectByName(`Wheel_${corner}`);
    if (!node) throw new Error(`The model has no node called "Wheel_${corner}"`);
    const at = new Vector3().setFromMatrixPosition(node.matrixWorld);
    const wanted = hubOf(i);
    const off = at.distanceTo(wanted);
    // Far off means the car is backwards, on its side or in the wrong unit. The wheels are drawn where the physics has them.
    if (off > 0.6) throw new Error(`"Wheel_${corner}" is at ${metres(at)} and should be at ${metres(wanted)}. Check that the car faces +Z, is in metres, and that wheel origins are at the hubs`);
    if (off > 0.04) warn(`"Wheel_${corner}" is at ${metres(at)}, and is moved to ${metres(wanted)}`);
    return at;
  });

  const pieces = new Map<Place, Map<Material, BufferGeometry[]>>();
  const flip = new Matrix4();
  scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const { geometry } = o as Mesh<BufferGeometry>;
    const materials: Material[] = Array.isArray(o.material) ? o.material : [o.material];
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const place = placeOf(o);
    const corner = CORNERS.indexOf(place.slice(-2) as (typeof CORNERS)[number]);
    const matrix = flip.copy(o.matrixWorld);
    if (corner >= 0) matrix.premultiply(new Matrix4().makeTranslation(hubs[corner]!.clone().negate()));
    const count = geometry.getIndex()?.count ?? geometry.getAttribute('position').count;
    const index = geometry.getIndex()?.array ?? Uint32Array.from({ length: count }, (_, i) => i);
    const slices = geometry.groups.length > 0 && Array.isArray(o.material) ? geometry.groups : [{ start: 0, count, materialIndex: 0 }];
    for (const slice of slices) {
      const material = simplify(materials[slice.materialIndex ?? 0]!);
      const order = Array.from(index.slice(slice.start, slice.start + slice.count));
      // A mirrored object turns its triangles inside out.
      if (matrix.determinant() < 0) for (let i = 0; i + 2 < order.length; i += 3) [order[i + 1], order[i + 2]] = [order[i + 2]!, order[i + 1]!];
      const piece = compact(geometry, order, isTextured(material)).applyMatrix4(matrix);
      const byMaterial = pieces.get(place) ?? new Map<Material, BufferGeometry[]>();
      pieces.set(place, byMaterial);
      byMaterial.set(material, [...(byMaterial.get(material) ?? []), piece]);
    }
  });

  let triangles = 0;
  let painted = false;
  const caster = new MeshBasicMaterial();
  const partsOf = (place: Place): CarPart[] => {
    const parts: CarPart[] = [];
    const casters: BufferGeometry[] = [];
    for (const [material, list] of pieces.get(place) ?? []) {
      const geometry = mergeGeometries(list)!;
      triangles += geometry.getIndex()!.count / 3;
      painted ||= PAINT.test(material.name);
      // Shadow casters must not have a texture (see "Rendering rules" in CLAUDE.md), so textured parts get a plain twin.
      const textured = isTextured(material) && !PAINT.test(material.name) && !TAIL_LIGHT.test(material.name);
      if (textured) casters.push(compact(geometry, Array.from(geometry.getIndex()!.array), false));
      parts.push({
        geometry, material: PAINT.test(material.name) ? 'paint' : TAIL_LIGHT.test(material.name) ? 'tailLight' : material, detail: false,
        ...(textured ? { shadow: 'none' as const } : {}),
      });
    }
    if (casters.length) parts.push({ geometry: mergeGeometries(casters)!, material: caster, detail: false, shadow: 'only' });
    return parts;
  };
  const plate = scene.getObjectByName('Plate');
  const out: CarParts = {
    root: partsOf('root'), exterior: partsOf('exterior'),
    pivots: CORNERS.map((c) => partsOf(`Caliper_${c}`)), spinners: CORNERS.map((c) => partsOf(`Wheel_${c}`)),
    ...(plate ? { plate: new Vector3().setFromMatrixPosition(plate.matrixWorld) } : {}),
  };
  if (out.root.length + out.exterior.length === 0) throw new Error('The model has wheels but no body');
  if (!painted) warn('No material is called "BodyPaint", so the colour picker does nothing');
  if (triangles > TRIANGLE_BUDGET) warn(`${Math.round(triangles)} triangles. Eight cars are drawn at once, so stay under ${TRIANGLE_BUDGET}`);
  return out;
};

const isTextured = (m: Material): boolean => {
  const s = m as Partial<MeshStandardMaterial>;
  return [s.map, s.normalMap, s.roughnessMap, s.metalnessMap, s.emissiveMap, s.aoMap, s.alphaMap].some((t) => t != null);
};

/** Drops what this renderer can't afford: real glass transmission draws the whole scene once more. */
const simplify = (material: Material): Material => {
  const m = material as MeshPhysicalMaterial;
  if (m.transmission > 0) {
    m.transmission = 0;
    m.transparent = true;
    m.opacity = Math.min(m.opacity, 0.45);
  }
  m.vertexColors = false; // `compact` leaves the colours out
  return m;
};

/** Downloads and decodes the model. The loader is its own chunk, so nobody pays for it without a model. */
export const loadGlbCar = async (url: string): Promise<CarParts> => {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'), import('three/addons/libs/meshopt_decoder.module.js'),
  ]);
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);
  return convertGlb(scene, (text) => console.warn(`${url}: ${text}`));
};
