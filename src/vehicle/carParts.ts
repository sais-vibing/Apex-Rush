import {
  BackSide, BoxGeometry, BufferAttribute, BufferGeometry, CapsuleGeometry, CircleGeometry, Color, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh,
  MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, SphereGeometry, Vector2, type Material, type Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CAR } from '@/core/config';
import { createTreadNormals } from '@/world/textures';
import { ARCH_RADIUS, bodyHalfWidth, createBodyGeometry, createCabinGeometry, deckHeight } from './carBody';
import { bakeOcclusion, bodyOcclusion } from './occlusion';

export const TAIL_Z = -2.25;

/** Switches on features of `render/shaders.ts`. */
const withDefines = <T extends MeshStandardMaterial>(material: T, defines: Record<string, string>): T => {
  material.defines = { ...material.defines, ...defines };
  return material;
};

export const createPaintMaterial = (): MeshPhysicalMaterial =>
  withDefines(new MeshPhysicalMaterial({ metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 0.5 }), { VERTEX_AO: '', RIM_LIGHT: 'vec3( 0.09, 0.115, 0.15 )' });
export const createTailLightMaterial = (): MeshStandardMaterial =>
  new MeshStandardMaterial({ color: 0x2a0202, roughness: 0.25, emissive: new Color(1, 0.035, 0.02), emissiveIntensity: 1 });

/** One mesh worth of geometry. Paint and tail lights differ per car, everything else is one shared material. */
export interface CarPart {
  readonly geometry: BufferGeometry;
  readonly material: Material | 'paint' | 'tailLight';
  /** Too small to notice in a mirror or a puddle, so those skip it. */
  readonly detail: boolean;
  /** 'none' casts no shadow, 'only' is nothing but a shadow. Left out: casts like the rest of its group. */
  readonly shadow?: 'none' | 'only';
}

export interface CarParts {
  /** Visible in every view. */
  readonly root: readonly CarPart[];
  /** Hidden in the cockpit view. */
  readonly exterior: readonly CarPart[];
  /** Per wheel (FL, FR, RL, RR): steers but doesn't spin. */
  readonly pivots: readonly (readonly CarPart[])[];
  readonly spinners: readonly (readonly CarPart[])[];
  /** Middle of the number plate, when it isn't where the built-in car has it. */
  readonly plate?: Vector3;
}

let cached: CarParts | null = null;

/** Built once and shared by every car, so a full grid costs little more memory than one. Never dispose these. */
export const carParts = (): CarParts => (cached ??= build());

/** Every car from now on is made of these instead. Call before the first car exists. */
export const installCarParts = (parts: CarParts): void => {
  cached = parts;
};

/** Joins the meshes in a group into one per material: about 35 draw calls a car instead of 90. */
const flatten = (group: Group, paint: Material, tailLight: Material, details: ReadonlySet<Material>, occlusion?: typeof bodyOcclusion): CarPart[] => {
  const buckets = new Map<Material, BufferGeometry[]>();
  for (const child of group.children) {
    const mesh = child as Mesh<BufferGeometry, Material | Material[]>;
    mesh.updateMatrix();
    const { geometry, material, matrix } = mesh;
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex()?.array ?? Uint32Array.from({ length: position.count }, (_, i) => i);
    const slices = Array.isArray(material)
      ? geometry.groups.map((g) => ({ material: material[g.materialIndex!]!, start: g.start, count: g.count }))
      : [{ material, start: 0, count: index.length }];
    for (const slice of slices) {
      if (slice.count === 0) continue;
      const textured = (slice.material as MeshStandardMaterial).normalMap != null;
      const piece = compact(geometry, Array.from(index.slice(slice.start, slice.start + slice.count)), textured).applyMatrix4(matrix);
      if (occlusion) bakeOcclusion(piece, occlusion);
      const list = buckets.get(slice.material);
      if (list) list.push(piece);
      else buckets.set(slice.material, [piece]);
    }
  }
  return [...buckets].map(([material, pieces]) => ({
    geometry: mergeGeometries(pieces)!,
    material: material === paint ? 'paint' : material === tailLight ? 'tailLight' : material,
    detail: details.has(material),
  }));
};

/** Keeps only the vertices the index uses, and texture coordinates only where a texture needs them. */
export const compact = (source: BufferGeometry, index: readonly number[], textured: boolean): BufferGeometry => {
  const remap = new Map<number, number>();
  const next = index.map((i) => {
    let to = remap.get(i);
    if (to === undefined) remap.set(i, (to = remap.size));
    return to;
  });
  const out = new BufferGeometry();
  for (const name of textured ? ['position', 'normal', 'uv'] : ['position', 'normal']) {
    const from = source.getAttribute(name);
    if (!from) { // a textured material on a mesh that was never unwrapped
      out.setAttribute(name, new BufferAttribute(new Float32Array(remap.size * 2), 2));
      continue;
    }
    const { itemSize } = from;
    const data = new Float32Array(remap.size * itemSize);
    for (const [i, to] of remap) for (let k = 0; k < itemSize; k++) data[to * itemSize + k] = from.getComponent(i, k);
    out.setAttribute(name, new BufferAttribute(data, itemSize));
  }
  out.setIndex(next);
  return out;
};

const build = (): CarParts => {
  const paint = createPaintMaterial();
  const tailLight = createTailLightMaterial();
  const trim = withDefines(new MeshStandardMaterial({ color: 0x0b0c0d, roughness: 0.55, metalness: 0.2 }), { VERTEX_AO: '', RIM_LIGHT: 'vec3( 0.03, 0.036, 0.045 )' });
  const gloss = withDefines(new MeshPhysicalMaterial({ color: 0x050607, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.12 }), { VERTEX_AO: '' });
  // Any smoother and the sun's reflection in the rear window blinds the driver behind it.
  const glass = withDefines(new MeshPhysicalMaterial({ color: 0x07090b, roughness: 0.3, metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.24 }), { VERTEX_AO: '', RIM_LIGHT: 'vec3( 0.05, 0.065, 0.085 )' });
  const metal = new MeshStandardMaterial({ color: 0x9a9da1, metalness: 1, roughness: 0.28, side: DoubleSide });
  const black = new MeshBasicMaterial({ color: 0x020202 });
  const root = new Group();
  const ext = new Group();
  const wheelParents: { pivot: Group; spinner: Group }[] = [];
  const add = (parent: Group, geometry: BufferGeometry, material: Material | Material[], x = 0, y = 0, z = 0): Mesh => {
    const m = new Mesh(geometry, material);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };

  const body = createBodyGeometry();
  add(root, body.hood, paint);
  add(root, body.noseCap, trim);
  add(ext, body.rear, paint);
  add(ext, body.tailCap, trim);
  add(ext, createCabinGeometry(), [glass, paint, trim]);

  // Underbody, plus liners so you can't see through the wheel arches.
  add(ext, new BoxGeometry(1.24, 0.42, 3.9), trim, 0, 0.36, 0);
  add(ext, new BoxGeometry(1.86, 0.05, 1.7), trim, 0, 0.17, 0.02);
  const liner = new CylinderGeometry(ARCH_RADIUS, ARCH_RADIUS, 0.4, 28, 1, true).rotateZ(Math.PI / 2);
  const linerMaterial = new MeshStandardMaterial({ color: 0x050505, roughness: 1, side: BackSide });
  CAR.wheels.forEach((w, i) => add(root, liner, linerMaterial, Math.sign(w.x) * 0.77, i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear, w.z));

  // Front: splitter, intakes, headlights.
  add(root, new BoxGeometry(1.5, 0.03, 0.34), trim, 0, 0.13, 2.14);
  const lamp = new MeshStandardMaterial({ color: 0x111111, emissive: 0xdfeaff, emissiveIntensity: 1.6 });
  for (const side of [-1, 1]) {
    const intake = add(root, new BoxGeometry(0.42, 0.15, 0.12), gloss, side * 0.56, 0.32, 2.17);
    intake.rotation.y = side * 0.42;
    const strip = add(root, new CapsuleGeometry(0.016, 0.36, 3, 8).rotateX(Math.PI / 2), lamp, side * 0.735, 0.655, 1.83);
    strip.rotation.set(0.42, side * -0.3, 0);
  }

  // Flanks: intake and mirror.
  for (const side of [-1, 1]) {
    const scoop = add(ext, new SphereGeometry(1, 20, 12).scale(0.05, 0.13, 0.27), gloss, side * (bodyHalfWidth(-0.68) - 0.012), 0.63, -0.68);
    scoop.rotation.x = 0.35;
    add(ext, new BoxGeometry(0.07, 0.06, 1.72), trim, side * 0.9, 0.17, 0.02);
    add(root, new SphereGeometry(1, 20, 14).scale(0.115, 0.07, 0.07), paint, side * 1.06, 0.985, 0.52);
    const stalk = add(root, new CylinderGeometry(0.014, 0.02, 0.24, 8), trim, side * 0.93, 0.935, 0.55);
    stalk.rotation.z = side * -1.1;
  }

  // Tail: lights, exhausts, vents, diffuser.
  const z = TAIL_Z;
  add(ext, new BoxGeometry(1.52, 0.17, 0.05), gloss, 0, 0.77, z);
  // A full-width light bar with a downward hook at each end.
  add(ext, new BoxGeometry(1.42, 0.02, 0.03), tailLight, 0, 0.815, z - 0.022);
  for (const side of [-1, 1]) {
    const hook = add(ext, new BoxGeometry(0.02, 0.13, 0.03), tailLight, side * 0.71, 0.757, z - 0.022);
    hook.rotation.z = side * -0.25;
    add(ext, new BoxGeometry(0.17, 0.02, 0.03), tailLight, side * 0.61, 0.7, z - 0.022);
    add(ext, new CylinderGeometry(0.062, 0.058, 0.22, 24, 1, true).rotateX(Math.PI / 2), metal, side * 0.17, 0.575, z);
    add(ext, new CircleGeometry(0.056, 20).rotateY(Math.PI), black, side * 0.17, 0.575, z - 0.03);
  }
  const vent = new BoxGeometry(0.36, 0.012, 0.03);
  for (const side of [-1, 1]) for (let i = 0; i < 4; i++) add(ext, vent, gloss, side * 0.52, 0.52 + i * 0.035, z - 0.01);
  // Diffuser with strakes.
  const tray = add(ext, new BoxGeometry(1.24, 0.03, 0.55), trim, 0, 0.3, -2.02);
  tray.rotation.x = 0.3;
  for (let i = -3; i <= 3; i++) add(ext, new BoxGeometry(0.016, 0.12, 0.42), trim, i * 0.18, 0.315, -2.02);
  add(ext, new BoxGeometry(0.1, 0.045, 0.02), tailLight, 0, 0.39, -2.27);
  // Ducktail lip.
  const lip = add(ext, new BoxGeometry(1.24, 0.018, 0.17), trim, 0, deckHeight(-2.2) + 0.012, -2.2);
  lip.rotation.x = 0.22;

  // Wheels.
  const rubber = new MeshStandardMaterial({ color: 0x1f1f20, roughness: 0.9, normalMap: createTreadNormals(), normalScale: new Vector2(1.4, 1.4) });
  const rimMaterial = new MeshStandardMaterial({ color: 0x24262a, metalness: 0.85, roughness: 0.32 });
  const barrelMaterial = new MeshStandardMaterial({ color: 0x0d0e0f, roughness: 0.6, side: DoubleSide });
  const caliper = new MeshStandardMaterial({ color: 0xc99a10, roughness: 0.4 });
  CAR.wheels.forEach((hub, i) => {
    const r = i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear;
    const half = i < 2 ? 0.125 : 0.155;
    const side = Math.sign(hub.x);
    const pivot = new Group();
    const spinner = new Group();
    wheelParents.push({ pivot, spinner });

    // Lathes spin about Y, so lay them over onto the axle.
    const rim = r * 0.735;
    const profile = [[rim, -half * 0.92], [r * 0.93, -half], [r, -half * 0.8], [r, half * 0.8], [r * 0.93, half], [rim, half * 0.92]];
    add(spinner, new LatheGeometry(profile.map(([x, y]) => new Vector2(x, y)), 48).rotateZ(Math.PI / 2), rubber);
    const barrel = new CylinderGeometry(rim, rim * 0.94, half * 1.8, 40, 1, true).rotateZ(Math.PI / 2);
    const spokes: BufferGeometry[] = [];
    for (let k = 0; k < 10; k++) {
      // Paired spokes that lean into five Y shapes.
      const spoke = new BoxGeometry(0.03, rim * 0.96, 0.028).translate(0, rim * 0.5, 0);
      spoke.rotateX((k % 2 ? 0.16 : -0.16)).rotateX((Math.floor(k / 2) / 5) * Math.PI * 2);
      spokes.push(spoke.translate(side * half * 0.62, 0, 0));
    }
    spokes.push(new CylinderGeometry(0.045, 0.05, 0.05, 18).rotateZ(Math.PI / 2).translate(side * half * 0.66, 0, 0));
    const lipRing = new LatheGeometry([new Vector2(rim * 0.94, -0.012), new Vector2(rim * 1.02, 0), new Vector2(rim * 0.94, 0.012)], 48)
      .rotateZ(Math.PI / 2).translate(side * half * 0.86, 0, 0);
    add(spinner, mergeGeometries([...spokes, lipRing])!, rimMaterial);
    add(spinner, barrel, barrelMaterial);
    add(spinner, new CylinderGeometry(rim * 0.8, rim * 0.8, 0.028, 36).rotateZ(Math.PI / 2), metal, side * half * 0.12);
    add(pivot, new BoxGeometry(0.07, 0.16, 0.09), caliper, side * half * 0.2, 0.06, -rim * 0.66);
  });

  const details = new Set<Material>([metal, black, linerMaterial, barrelMaterial, caliper]);
  const bake = (g: Group, occlusion?: typeof bodyOcclusion): CarPart[] => flatten(g, paint, tailLight, details, occlusion);
  return { root: bake(root, bodyOcclusion), exterior: bake(ext, bodyOcclusion), pivots: wheelParents.map((w) => bake(w.pivot)), spinners: wheelParents.map((w) => bake(w.spinner)) };
};
