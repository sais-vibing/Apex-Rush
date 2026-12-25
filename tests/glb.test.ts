import { BoxGeometry, Group, InterleavedBuffer, InterleavedBufferAttribute, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, Texture, Vector3, type BufferGeometry } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CAR } from '@/core/config';
import { convertGlb } from '@/vehicle/glbCar';

const named = <T extends Object3D>(o: T, name: string): T => Object.assign(o, { name });
const material = (name: string, over: object = {}): MeshStandardMaterial => Object.assign(new MeshStandardMaterial(), { name }, over);

/** A car made of boxes with the names from docs/blender-export.md. */
const model = (): Group => {
  const scene = new Group();
  const paint = material('BodyPaint');
  scene.add(named(new Mesh(new BoxGeometry(1.9, 0.5, 2.6).translate(0, 0.5, -0.9), paint), 'Body'));
  scene.add(named(new Mesh(new BoxGeometry(1.8, 0.4, 1.6).translate(0, 0.5, 1.4), paint), 'Hood'));
  scene.add(named(new Mesh(new BoxGeometry(1.4, 0.05, 0.05).translate(0, 0.8, -2.25), material('TailLight')), 'Lights'));
  const tyre = material('Tyre', { map: new Texture() });
  ['FL', 'FR', 'RL', 'RR'].forEach((corner, i) => {
    const r = i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear;
    const wheel = named(new Mesh(new BoxGeometry(0.25, r * 2, r * 2), tyre), `Wheel_${corner}`);
    wheel.position.set(CAR.wheels[i]!.x, r, CAR.wheels[i]!.z);
    scene.add(wheel);
  });
  return scene;
};
const bounds = (g: BufferGeometry) => {
  g.computeBoundingBox();
  return g.boundingBox!;
};
/** Signed volume: positive when the triangles face outwards. */
const volume = (g: BufferGeometry): number => {
  const p = g.getAttribute('position');
  const at = (i: number): Vector3 => new Vector3().fromBufferAttribute(p, g.getIndex()!.getX(i));
  let sum = 0;
  for (let i = 0; i < g.getIndex()!.count; i += 3) sum += at(i).dot(at(i + 1).cross(at(i + 2))) / 6;
  return sum;
};

describe('a Blender car', () => {
  it('sorts body, bonnet, lights and wheels into the same parts as the built-in car', () => {
    const warn = vi.fn();
    const parts = convertGlb(model(), warn);
    expect(warn).not.toHaveBeenCalled();
    expect(parts.root.map((p) => p.material)).toEqual(['paint']); // the bonnet stays visible from the cockpit
    expect(parts.exterior.map((p) => p.material).sort()).toEqual(['paint', 'tailLight']);
    expect(parts.spinners.map((w) => w.length)).toEqual([2, 2, 2, 2]);
    // Wheels turn about their own hub, so their geometry sits around the origin.
    expect(bounds(parts.spinners[2]![0]!.geometry).getCenter(new Vector3()).length()).toBeLessThan(1e-5);
  });

  it('casts shadows of textured parts through a plain twin', () => {
    const [tyre, twin] = convertGlb(model()).spinners[0]!;
    expect(tyre!.shadow).toBe('none');
    expect(twin!.shadow).toBe('only');
    expect((twin!.material as MeshStandardMaterial).map ?? null).toBeNull();
    expect(twin!.geometry.getAttribute('uv')).toBeUndefined();
  });

  it('refuses a car that is backwards, in centimetres, or has no wheels, and says why', () => {
    const backwards = new Group().add(model());
    backwards.rotation.y = Math.PI;
    expect(() => convertGlb(backwards)).toThrow(/faces \+Z/);
    const huge = new Group().add(model());
    huge.scale.setScalar(100);
    expect(() => convertGlb(huge)).toThrow(/metres/);
    const bare = model();
    bare.remove(bare.getObjectByName('Wheel_RL')!);
    expect(() => convertGlb(bare)).toThrow(/Wheel_RL/);
  });

  it('warns about a missing paint material', () => {
    const scene = model();
    scene.traverse((o) => { if (o instanceof Mesh && o.material.name === 'BodyPaint') o.material = material('Red'); });
    const warn = vi.fn();
    convertGlb(scene, warn);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('BodyPaint'));
  });

  it('keeps mirrored halves facing outwards', () => {
    const scene = model();
    scene.getObjectByName('Body')!.scale.x = -1;
    expect(volume(convertGlb(scene).exterior.find((p) => p.material === 'paint')!.geometry)).toBeGreaterThan(2);
  });

  it('reads packed positions, and mixes meshes with and without texture coordinates', () => {
    const scene = model();
    const wheel = scene.getObjectByName('Wheel_FL') as Mesh<BufferGeometry>;
    const from = wheel.geometry.getAttribute('position');
    const packed = new InterleavedBuffer(new Int16Array(from.count * 4), 4); // what gltfpack makes
    const attribute = new InterleavedBufferAttribute(packed, 3, 0, true);
    for (let i = 0; i < from.count; i++) attribute.setXYZ(i, from.getX(i), from.getY(i), from.getZ(i));
    wheel.geometry.setAttribute('position', attribute);
    wheel.geometry.deleteAttribute('uv');
    const extra = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), wheel.material);
    wheel.add(extra);
    const [tyre] = convertGlb(scene).spinners[0]!;
    expect(bounds(tyre!.geometry).max.y).toBeCloseTo(CAR.wheelRadiusFront, 3);
    expect(tyre!.geometry.getAttribute('uv').count).toBe(tyre!.geometry.getAttribute('position').count);
  });

  it('turns costly glass into plain see-through glass, and finds the plate', () => {
    const scene = model();
    const glass = Object.assign(new MeshPhysicalMaterial({ transmission: 1 }), { name: 'Glass' });
    scene.add(new Mesh(new BoxGeometry(1, 0.3, 1).translate(0, 1, 0), glass));
    const plate = named(new Object3D(), 'Plate');
    plate.position.set(0, 0.5, -2.3);
    scene.add(plate);
    const parts = convertGlb(scene);
    expect(glass.transmission).toBe(0);
    expect(glass.transparent).toBe(true);
    expect(parts.plate!.z).toBeCloseTo(-2.3);
  });
});
