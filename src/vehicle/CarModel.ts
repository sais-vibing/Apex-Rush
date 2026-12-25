import {
  Color, ConeGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, type BufferGeometry, type CanvasTexture, type Material, type Object3D,
} from 'three';
import { CAR } from '@/core/config';
import { damp } from '@/core/math';
import type { PaintId } from '@/net/protocol';
import { LAYER } from '@/render/layers';
import { canvasTexture } from '@/world/textures';
import { carParts, createPaintMaterial, createTailLightMaterial, TAIL_Z, type CarPart } from './carParts';
import { PAINTS } from './paints';
import type { VehicleState } from './types';

const PLATE_WIDTH = 0.46;
const PLATE_HEIGHT = 0.115;

/** Geometry and materials that are the same on every car. Created with the first one and kept. */
const createShared = () => ({
  flame: new ConeGeometry(0.05, 0.62, 14, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -0.31),
  flameMaterial: new MeshBasicMaterial({ color: new Color(1.6, 3.4, 9), transparent: true, opacity: 0.85, depthWrite: false }),
  plate: new PlaneGeometry(PLATE_WIDTH, PLATE_HEIGHT).rotateY(Math.PI), // faces backwards
  contact: new PlaneGeometry(2.7, 5.3).rotateX(-Math.PI / 2),
  contactMaterial: new MeshBasicMaterial({
    map: contactTexture(), transparent: true, depthWrite: false, color: 0x000000, polygonOffset: true, polygonOffsetFactor: -4,
  }),
});
let shared: ReturnType<typeof createShared> | null = null;

const GHOST_OPACITY = 0.5;
/** See-through twins of the shared materials. Kept, like the originals. */
const sharedGhosts = new Map<Material, Material>();

/** A twin instead of a flag on the material: most materials belong to every car, and only one of them may be a ghost. */
const ghostOf = (material: Material, cache: Map<Material, Material>): Material => {
  let ghost = cache.get(material);
  if (!ghost) {
    ghost = material.clone();
    ghost.transparent = true;
    ghost.opacity = GHOST_OPACITY;
    cache.set(material, ghost);
  }
  return ghost;
};

/** Original, unbranded mid-engine supercar built entirely from code, or a Blender model in the same parts (see `glbCar.ts`). */
export class CarModel {
  /** Follows the chassis: position, heading, pitch and roll. */
  readonly root = new Group();
  private readonly exteriorOnly = new Group();
  private readonly wheelPivots: Group[] = [];
  private readonly wheelSpinners: Group[] = [];
  private readonly paint = createPaintMaterial();
  private readonly tailLight = createTailLightMaterial();
  /** Meshes that fade, with their normal material. */
  private readonly body: { mesh: Mesh<BufferGeometry, Material>; solid: Material }[] = [];
  private readonly ghosts = new Map<Material, Material>();
  private ghost = false;
  private readonly flames: Mesh[] = [];
  /** Occlusion under the car. The sun shadow alone leaves it floating. */
  private readonly contact: Mesh;
  private readonly plate: Mesh<BufferGeometry, MeshStandardMaterial>;
  private plateText = '';
  private brakeGlow = 0;

  constructor(paint: PaintId, name: string) {
    const parts = carParts();
    const common = (shared ??= createShared());
    this.root.name = 'car';
    this.root.add(this.exteriorOnly);
    this.attach(this.root, parts.root, true);
    this.attach(this.exteriorOnly, parts.exterior, true);
    CAR.wheels.forEach((hub, i) => {
      const pivot = new Group();
      const spinner = new Group();
      pivot.position.set(hub.x, i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear, hub.z);
      pivot.add(spinner);
      this.root.add(pivot);
      this.attach(pivot, parts.pivots[i]!, false);
      this.attach(spinner, parts.spinners[i]!, true);
      this.wheelPivots.push(pivot);
      this.wheelSpinners.push(spinner);
    });
    for (const side of [-1, 1]) {
      const flame = new Mesh(common.flame, common.flameMaterial);
      flame.position.set(side * 0.17, 0.575, TAIL_Z - 0.08);
      flame.visible = false;
      this.exteriorOnly.add(flame);
      this.flames.push(flame);
    }
    this.plate = new Mesh(common.plate, new MeshStandardMaterial({ roughness: 0.55 }));
    if (parts.plate) this.plate.position.copy(parts.plate);
    else this.plate.position.set(0, 0.739, TAIL_Z - 0.03);
    this.plate.receiveShadow = true;
    this.exteriorOnly.add(this.plate);

    this.contact = new Mesh(common.contact, common.contactMaterial);
    this.contact.renderOrder = 2;
    this.contact.layers.set(LAYER.ground);
    this.setIdentity(paint, name);
  }

  addTo(parent: Object3D): void {
    parent.add(this.root, this.contact);
  }

  /** Paint and number plate. Uploads a texture, so call it from menus or when a car spawns, never while driving. */
  setIdentity(paint: PaintId, name: string): void {
    const p = PAINTS[paint];
    this.paint.color.set(p.color);
    this.paint.roughness = p.roughness;
    this.paint.specularIntensity = p.specular;
    this.paint.clearcoat = p.clearcoat;
    if (name === this.plateText) return;
    this.plateText = name;
    const { material } = this.plate;
    material.map?.dispose();
    material.map = plateTexture(name);
    material.needsUpdate = true;
  }

  /** Cockpit view hides everything behind the windscreen; the cockpit model stands in for it. */
  setCockpitView(on: boolean): void {
    this.exteriorOnly.visible = !on;
  }

  update(s: VehicleState, time: number, dt: number): void {
    this.root.position.copy(s.position);
    this.root.quaternion.copy(s.quaternion);
    this.contact.position.set(s.position.x, s.groundY + 0.012, s.position.z);
    this.contact.rotation.y = s.yaw;
    for (let i = 0; i < 4; i++) {
      const w = s.wheels[i]!;
      const pivot = this.wheelPivots[i]!;
      pivot.position.y = (i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear) + w.offsetY;
      pivot.rotation.y = -w.steer;
      this.wheelSpinners[i]!.rotation.x = w.spin;
    }
    // Running lights sit just under the bloom threshold, braking pushes them well over it.
    this.brakeGlow = damp(this.brakeGlow, s.brake > 0.05 || s.handbrake ? 1 : 0, 22, dt);
    if (s.ghost !== this.ghost) this.setGhost(s.ghost);
    const tail = this.ghost ? (this.ghosts.get(this.tailLight) as MeshStandardMaterial) : this.tailLight;
    tail.emissiveIntensity = 1.1 + this.brakeGlow * 9;
    for (let i = 0; i < this.flames.length; i++) {
      const flame = this.flames[i]!;
      flame.visible = s.nitroActive;
      flame.scale.z = 0.8 + 0.3 * Math.sin(time * 71 + i * 2) + 0.2 * Math.sin(time * 113 + i);
    }
  }

  /** Half see-through while nothing can hit it. */
  private setGhost(on: boolean): void {
    this.ghost = on;
    if (on) for (const own of [this.paint, this.tailLight]) ghostOf(own, this.ghosts).copy(own).setValues({ transparent: true, opacity: GHOST_OPACITY });
    for (const { mesh, solid } of this.body) mesh.material = on ? ghostOf(solid, this.ghosts.has(solid) ? this.ghosts : sharedGhosts) : solid;
  }

  /** Frees what belongs to this car only. Shared geometry stays for the others. */
  dispose(): void {
    this.root.removeFromParent();
    this.contact.removeFromParent();
    for (const ghost of this.ghosts.values()) ghost.dispose();
    this.paint.dispose();
    this.tailLight.dispose();
    this.plate.material.map?.dispose();
    this.plate.material.dispose();
  }

  private attach(parent: Group, parts: readonly CarPart[], castShadow: boolean): void {
    for (const { geometry, material, detail, shadow } of parts) {
      const m: Mesh<BufferGeometry, Material> = new Mesh(geometry, material === 'paint' ? this.paint : material === 'tailLight' ? this.tailLight : material);
      m.castShadow = castShadow && shadow !== 'none';
      if (shadow === 'only') {
        m.layers.set(LAYER.shadow);
        parent.add(m);
        continue;
      }
      if (detail) m.layers.set(LAYER.view);
      m.receiveShadow = true;
      this.body.push({ mesh: m, solid: m.material });
      parent.add(m);
    }
  }
}

/** The driver's name as a number plate, shrunk to fit. Drawn once per name. */
const plateTexture = (name: string): CanvasTexture =>
  canvasTexture(256, 64, (g) => {
    g.fillStyle = '#e9ebe6';
    g.fillRect(0, 0, 256, 64);
    g.strokeStyle = '#15181a';
    g.lineWidth = 4;
    g.strokeRect(4, 4, 248, 56);
    g.fillStyle = '#15181a';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    let size = 50;
    do g.font = `700 ${size}px "Barlow Condensed", sans-serif`;
    while (g.measureText(name).width > 228 && (size -= 2) > 20);
    g.fillText(name, 128, 34, 228);
  }, 16);

const contactTexture = (): CanvasTexture =>
  canvasTexture(128, 256, (g) => {
    // 47 pixels a metre. Soft under the body, then dark and tight where each tyre meets the road.
    g.filter = 'blur(12px)';
    g.fillStyle = 'rgba(0,0,0,0.86)';
    g.fillRect(25, 28, 78, 200);
    g.filter = 'blur(4px)';
    g.fillStyle = 'rgba(0,0,0,0.9)';
    for (const { x, z } of CAR.wheels) g.fillRect(64 + x * 47 - 8, 128 - z * 48 - 11, 16, 22);
  });
