import {
  BoxGeometry, CapsuleGeometry, CircleGeometry, CylinderGeometry, ExtrudeGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Shape, ShapeGeometry,
  SphereGeometry, TorusGeometry, Vector3, type BufferGeometry, type CanvasTexture, type Material, type MeshStandardMaterialParameters, type Object3D, type Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { CAR, MPS_TO_MPH } from '@/core/config';
import { clamp, lerp } from '@/core/math';
import { gearLabel } from '@/ui/format';
import { canvasTexture } from '@/world/textures';
import { GlyphReadout } from './GlyphReadout';
import { bakeTree, cabinOcclusion } from './occlusion';
import type { VehicleState } from './types';

/** Driver's eye in chassis space. +X is the car's left, so this is left-hand drive. */
export const DRIVER_EYE = new Vector3(0.36, 1.05, -0.3);

const SWEEP = Math.PI * 0.75; // dials run from -135 to +135 degrees
const Y_AXIS = new Vector3(0, 1, 0);

/** Interior seen only in first person: dash, live gauges, wheel with gloved hands, mirror. */
export class Cockpit {
  readonly root = new Group();
  private readonly wheel = new Group();
  private readonly needles: Record<'rpm' | 'speed' | 'nitro', Object3D>;
  private readonly shiftLights: MeshStandardMaterial[] = [];
  private readonly arms: { hand: Vector3; elbow: Vector3; mesh: Mesh }[] = [];
  /** Gear, a gap, then three digits of speed. */
  private readonly readout = new GlyphReadout(5, 0.0095, 0.021, '#ffd34a', '#120f06');
  private readonly tmp = new Vector3();
  private readonly mirrors: Mesh<BufferGeometry, Material>[] = [];
  private readonly live = new MeshBasicMaterial({ color: 0xcfd6da, fog: false });
  private readonly still = new MeshStandardMaterial({ color: 0xb9c2c9, metalness: 1, roughness: 0.04 });

  constructor() {
    this.root.name = 'cockpit';
    this.root.visible = false;
    const leather = shaded({ color: 0x34363b, roughness: 0.72, envMapIntensity: 0.9 });
    const suede = shaded({ color: 0x25272b, roughness: 0.95, envMapIntensity: 0.8 });
    const satin = shaded({ color: 0x6a6f77, roughness: 0.36, metalness: 0.8, envMapIntensity: 0.9 });
    const stitch = new MeshStandardMaterial({ color: 0xa3161c, roughness: 0.7 });
    const add = (parent: Object3D, g: BufferGeometry, m: Material, x = 0, y = 0, z = 0): Mesh => {
      const mesh = new Mesh(g, m);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    /** A box stretched between two points, for pillars and rails. */
    const beam = (a: Vector3, b: Vector3, w: number, d: number, m: Material): void => {
      const mesh = add(this.root, new RoundedBoxGeometry(w, a.distanceTo(b), d, 3, Math.min(w, d) * 0.35), m);
      mesh.position.lerpVectors(a, b, 0.5);
      mesh.quaternion.setFromUnitVectors(Y_AXIS, b.clone().sub(a).normalize());
    };

    // --- Dash: a (z, y) profile extruded across the car.
    const dash = new Shape();
    dash.moveTo(1.0, 0.77);
    dash.bezierCurveTo(0.86, 0.835, 0.72, 0.855, 0.6, 0.852);
    dash.bezierCurveTo(0.5, 0.848, 0.47, 0.82, 0.52, 0.77);
    dash.bezierCurveTo(0.58, 0.71, 0.5, 0.68, 0.5, 0.63);
    dash.lineTo(0.62, 0.42);
    dash.lineTo(1.0, 0.42);
    const across = (shape: Shape, width: number): BufferGeometry =>
      new ExtrudeGeometry(shape, { depth: width, bevelEnabled: false, curveSegments: 14 }).rotateY(-Math.PI / 2).translate(width / 2, 0, 0);
    add(this.root, across(dash, 1.66), leather);
    add(this.root, new BoxGeometry(1.66, 0.004, 0.005), stitch, 0, 0.838, 0.499);
    add(this.root, new RoundedBoxGeometry(0.4, 0.035, 0.03, 3, 0.012), satin, -0.42, 0.765, 0.505);
    for (const x of [0.72, 0.03, -0.13, -0.7]) this.addVent(add, x, satin, suede);

    // Centre console with toggles.
    const console = add(this.root, new RoundedBoxGeometry(0.26, 0.1, 0.95, 4, 0.03), leather, 0, 0.5, 0.12);
    console.rotation.x = -0.12;
    add(this.root, new RoundedBoxGeometry(0.24, 0.13, 0.03, 3, 0.012), satin, -0.05, 0.6, 0.53).rotation.x = -0.25;
    for (let i = 0; i < 3; i++) {
      add(this.root, new CylinderGeometry(0.02, 0.022, 0.03, 20).rotateX(Math.PI / 2 - 0.25), suede, 0.02 - i * 0.07, 0.6, 0.507);
    }

    // --- Tub: floor, footwell bulkhead and the panel behind the seats. Without it the road shows through.
    add(this.root, new BoxGeometry(1.7, 0.04, 2.1), suede, 0, 0.2, 0);
    add(this.root, new BoxGeometry(1.7, 0.5, 0.04), suede, 0, 0.42, 0.97);
    add(this.root, new BoxGeometry(1.7, 0.95, 0.04), suede, 0, 0.68, -1.02);
    for (const x of [0.44, 0.32]) add(this.root, new RoundedBoxGeometry(0.06, 0.1, 0.014, 3, 0.006), satin, x, 0.36, 0.82).rotation.x = 0.45;

    // --- Shell: pillars, roof, doors.
    for (const s of [-1, 1]) {
      beam(new Vector3(s * 0.775, 0.8, 0.98), new Vector3(s * 0.6, 1.2, 0.12), 0.075, 0.06, suede);
      beam(new Vector3(s * 0.6, 1.2, 0.14), new Vector3(s * 0.62, 1.18, -0.9), 0.07, 0.06, suede);
      add(this.root, new RoundedBoxGeometry(0.1, 0.66, 2.1, 4, 0.04), leather, s * 0.83, 0.5, 0);
      add(this.root, new RoundedBoxGeometry(0.03, 0.06, 0.62, 3, 0.012), satin, s * 0.775, 0.69, 0.1);
      add(this.root, new BoxGeometry(0.004, 0.004, 1.6), stitch, s * 0.782, 0.8, 0.05);
      // The outer third of the rear view on that side.
      this.addMirror(this.root, new CircleGeometry(1, 40).scale(0.1, 0.057, 1), s > 0 ? [0, 0.34] : [0.66, 1], [0.18, 0.84]).position.set(s * 1.06, 0.985, 0.446);
    }
    add(this.root, new RoundedBoxGeometry(1.26, 0.035, 1.2, 3, 0.015), suede, 0, 1.225, -0.44);
    add(this.root, new RoundedBoxGeometry(1.2, 0.05, 0.1, 3, 0.02), suede, 0, 1.2, 0.13);

    // --- Rear-view mirror, up and to the driver's right.
    const mirror = new Group();
    mirror.position.set(0.0, 1.135, 0.24);
    mirror.rotation.set(0.12, 0.3, 0);
    add(mirror, new RoundedBoxGeometry(0.25, 0.068, 0.024, 4, 0.011), suede);
    this.addMirror(mirror, new ShapeGeometry(roundedRect(0.234, 0.055, 0.012), 8), [0.21, 0.79], [0.22, 0.77]).position.z = -0.0135;
    add(mirror, new CylinderGeometry(0.009, 0.012, 0.07, 8), suede, 0, 0.055, 0.012);
    this.root.add(mirror);

    // --- Gauge binnacle. In these groups +X is the driver's right and +Z points at the driver.
    const facing = (x: number, y: number, z: number, tilt: number): Group => {
      const g = new Group();
      g.position.set(x, y, z);
      g.rotation.set(-tilt, Math.PI, 0, 'YXZ');
      this.root.add(g);
      return g;
    };
    const cluster = facing(DRIVER_EYE.x, 0.8, 0.47, 0.28);
    const hood = new Shape().absellipse(0, 0, 0.235, 0.098, 0, Math.PI, false, 0);
    hood.lineTo(-0.235, -0.05);
    hood.lineTo(-0.222, -0.05);
    hood.lineTo(-0.222, 0);
    hood.absellipse(0, 0, 0.222, 0.086, Math.PI, 0, true, 0);
    hood.lineTo(0.222, -0.05);
    hood.lineTo(0.235, -0.05);
    add(cluster, new ExtrudeGeometry(hood, { depth: 0.17, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.006, bevelSegments: 2, curveSegments: 28 }), suede, 0, -0.012, -0.12);
    add(cluster, new PlaneGeometry(0.45, 0.15), new MeshStandardMaterial({ color: 0x050607, roughness: 0.5 }), 0, -0.012, -0.012);

    const dial = (x: number, r: number, draw: DialSpec): Object3D => {
      const face = new Mesh(new PlaneGeometry(r * 2, r * 2), new MeshBasicMaterial({ map: dialTexture(draw), transparent: true }));
      face.position.set(x, 0, 0);
      const needle = new Mesh(new BoxGeometry(r * 0.035, r * 0.8, 0.002).translate(0, r * 0.32, 0), new MeshBasicMaterial({ color: 0xff3a24 }));
      needle.position.set(x, 0, 0.004);
      const hub = new Mesh(new CylinderGeometry(r * 0.1, r * 0.1, 0.006, 20).rotateX(Math.PI / 2), new MeshBasicMaterial({ color: 0x0a0a0a }));
      hub.position.set(x, 0, 0.005);
      cluster.add(face, needle, hub);
      return needle;
    };
    this.needles = {
      rpm: dial(0, 0.066, { max: 10, step: 1, red: 8.5, label: 'RPM x1000', face: '#d9a514', ink: '#16130a' }),
      speed: dial(-0.142, 0.05, { max: 240, step: 40, red: Infinity, label: 'MPH', face: '#0d1013', ink: '#eef1f3' }),
      nitro: dial(0.142, 0.05, { max: 100, step: 25, red: Infinity, label: 'NITRO %', face: '#0d1013', ink: '#eef1f3' }),
    };
    this.readout.mesh.position.set(0, -0.034, 0.003);
    cluster.add(this.readout.mesh);

    // --- Steering wheel.
    const column = facing(DRIVER_EYE.x, 0.745, 0.2, 0.34);
    column.add(this.wheel);
    this.buildWheel(add, leather, suede, satin, stitch);
    add(column, new CylinderGeometry(0.035, 0.05, 0.24, 20).rotateX(Math.PI / 2), suede, 0, 0, -0.14);
    const sleeve = new MeshStandardMaterial({ color: 0x2f3238, roughness: 0.9 });
    for (const s of [-1, 1]) {
      const mesh = add(column, new CylinderGeometry(0.05, 0.034, 0.34, 18), sleeve);
      this.arms.push({ hand: new Vector3(s * 0.172, -0.035, 0.05), elbow: new Vector3(s * 0.27, -0.3, 0.36), mesh });
    }
    bakeTree(this.root, cabinOcclusion);
  }

  /** The picture of what is behind the car, or null to reflect the sky. */
  setMirror(texture: Texture | null): void {
    if (texture) this.live.map = texture;
    for (const glass of this.mirrors) glass.material = texture ? this.live : this.still;
  }

  setVisible(on: boolean): void {
    this.root.visible = on;
  }

  /** `s` is already interpolated. The root is parented to the car, so only moving parts change here. */
  update(s: VehicleState): void {
    if (!this.root.visible) return;
    const turn = -s.steer * (CAR.steeringWheelLock / (1 + Math.abs(s.speed) * 0.05));
    this.wheel.rotation.z = turn;
    for (const { hand, elbow, mesh } of this.arms) {
      // Forearms run from the moving hand to a fixed elbow, so they swing as the wheel turns.
      const h = this.tmp.copy(hand).applyAxisAngle(Z_AXIS, turn);
      mesh.position.lerpVectors(h, elbow, 0.5);
      mesh.quaternion.setFromUnitVectors(Y_AXIS, h.sub(elbow).negate().normalize());
    }

    const angle = (t: number): number => SWEEP - clamp(t, 0, 1) * SWEEP * 2;
    const mph = Math.abs(s.speed) * MPS_TO_MPH;
    this.needles.rpm.rotation.z = angle(s.rpm / 10000);
    this.needles.speed.rotation.z = angle(mph / 240);
    this.needles.nitro.rotation.z = angle(s.nitro);

    const lit = clamp((s.rpm / CAR.redlineRpm - 0.72) / 0.26, 0, 1) * this.shiftLights.length;
    this.shiftLights.forEach((m, i) => (m.emissiveIntensity = i < lit ? 5 : 0.04));

    this.readout.set(`${gearLabel(s.gear)} ${String(Math.round(mph)).padStart(3)}`);
  }

  /**
   * Flat glass facing the driver, showing the part of the rear view between `u` and `v`. The rear camera
   * looks backwards, so its picture is flipped: what is on the car's left must be on the left in here.
   */
  private addMirror(parent: Object3D, glass: BufferGeometry, u: readonly [number, number], v: readonly [number, number]): Mesh {
    glass.computeBoundingBox();
    const { min, max } = glass.boundingBox!;
    const position = glass.getAttribute('position');
    const uv = glass.getAttribute('uv');
    for (let i = 0; i < position.count; i++) {
      const across = (position.getX(i) - min.x) / (max.x - min.x);
      const up = (position.getY(i) - min.y) / (max.y - min.y);
      uv.setXY(i, 1 - lerp(u[0], u[1], across), lerp(v[0], v[1], up));
    }
    // Shapes face +Z. Turned round, their +X points to the driver's right.
    const mesh = new Mesh<BufferGeometry, Material>(glass.rotateY(Math.PI), this.still);
    parent.add(mesh);
    this.mirrors.push(mesh);
    return mesh;
  }

  private addVent(add: AddPart, x: number, ring: Material, dark: Material): void {
    add(this.root, new TorusGeometry(0.042, 0.007, 10, 28), ring, x, 0.765, 0.497).rotation.x = 0.5;
    add(this.root, new CylinderGeometry(0.041, 0.041, 0.012, 24).rotateX(Math.PI / 2 + 0.5), dark, x, 0.765, 0.504);
    for (let i = -1; i <= 1; i++) add(this.root, new BoxGeometry(0.07, 0.003, 0.012), ring, x, 0.765 + i * 0.02, 0.496 + i * 0.01);
  }

  private buildWheel(add: AddPart, leather: Material, suede: Material, satin: Material, stitch: Material): void {
    const { wheel } = this;
    const R = 0.17;
    const rim = new TorusGeometry(R, 0.0165, 16, 72);
    // Flatten the bottom of the rim.
    const pos = rim.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < -0.115) pos.setY(i, -0.115 + (y + 0.115) * 0.42);
    }
    rim.computeVertexNormals();
    add(wheel, rim, suede);
    add(wheel, new RoundedBoxGeometry(0.125, 0.105, 0.045, 5, 0.022), leather, 0, -0.008, 0.012);
    for (const s of [-1, 1]) {
      add(wheel, new RoundedBoxGeometry(0.115, 0.034, 0.016, 3, 0.007), satin, s * 0.108, 0.006, 0.002).rotation.z = s * 0.06;
      add(wheel, new RoundedBoxGeometry(0.026, 0.1, 0.014, 3, 0.006), satin, s * 0.034, -0.09, 0).rotation.z = s * 0.18;
      add(wheel, new RoundedBoxGeometry(0.035, 0.1, 0.006, 3, 0.003), satin, s * 0.118, 0.045, -0.035); // shift paddle
    }
    // Badge: the game's chevron.
    const badge = canvasTexture(128, 128, (g) => {
      g.fillStyle = '#0c0d0f';
      g.beginPath();
      g.arc(64, 64, 62, 0, 7);
      g.fill();
      g.fillStyle = '#ff3b30';
      g.beginPath();
      [[22, 92], [64, 24], [106, 92], [84, 92], [64, 58], [44, 92]].forEach(([x, y], i) => (i ? g.lineTo(x!, y!) : g.moveTo(x!, y!)));
      g.fill();
    });
    add(wheel, new PlaneGeometry(0.044, 0.044), new MeshStandardMaterial({ map: badge, transparent: true, roughness: 0.4 }), 0, 0.002, 0.0355);
    add(wheel, new CylinderGeometry(0.009, 0.009, 0.01, 18).rotateX(Math.PI / 2), stitch, -0.042, -0.04, 0.034);
    add(wheel, new CylinderGeometry(0.009, 0.009, 0.01, 18).rotateX(Math.PI / 2), satin, 0.042, -0.04, 0.034);

    // Shift lights along the top of the rim, green to red.
    const led = new BoxGeometry(0.009, 0.004, 0.004);
    for (let i = 0; i < 9; i++) {
      const color = i < 3 ? 0x22ff55 : i < 6 ? 0xffb020 : 0xff2418;
      const m = new MeshStandardMaterial({ color: 0x0a0a0a, emissive: color, emissiveIntensity: 0.04 });
      this.shiftLights.push(m);
      const a = Math.PI / 2 + (4 - i) * 0.075;
      add(wheel, led, m, Math.cos(a) * R, Math.sin(a) * R, 0.0165).rotation.z = a - Math.PI / 2;
    }

    // Gloved hands at nine and three.
    const glove = new MeshStandardMaterial({ color: 0x2c2e33, roughness: 0.95 });
    const accent = new MeshStandardMaterial({ color: 0x8f1218, roughness: 0.85 });
    for (const s of [-1, 1]) {
      const hand = new Group();
      hand.position.set(s * R, 0.0, 0);
      add(hand, new SphereGeometry(1, 20, 14).scale(0.03, 0.047, 0.026), glove, s * 0.012, -0.012, 0.026).rotation.z = s * 0.15;
      add(hand, new SphereGeometry(1, 16, 10).scale(0.021, 0.026, 0.01), accent, s * 0.016, -0.012, 0.047);
      for (let f = 0; f < 4; f++) {
        // Each finger is a partial torus curling round the rim.
        const finger = add(hand, new TorusGeometry(0.0265, 0.0098, 10, 18, Math.PI * 1.25), glove, 0, 0.026 - f * 0.0205, 0);
        finger.rotation.set(Math.PI / 2, 0, s > 0 ? -1.5 : 1.0);
      }
      const thumb = add(hand, new CapsuleGeometry(0.0115, 0.036, 5, 12), glove, s * -0.013, 0.03, 0.024);
      thumb.rotation.set(-0.2, 0, s * 0.55);
      const cuff = add(hand, new CylinderGeometry(0.031, 0.036, 0.04, 18), accent, s * 0.02, -0.052, 0.062);
      cuff.rotation.set(-0.9, 0, s * 0.35);
      wheel.add(hand);
    }
  }
}

/** Reads the baked occlusion, see `cabinOcclusion`. */
const shaded = (parameters: MeshStandardMaterialParameters): MeshStandardMaterial => {
  const m = new MeshStandardMaterial(parameters);
  m.defines = { ...m.defines, VERTEX_AO: '' };
  return m;
};

type AddPart = (parent: Object3D, g: BufferGeometry, m: Material, x?: number, y?: number, z?: number) => Mesh;
const Z_AXIS = new Vector3(0, 0, 1);

const roundedRect = (w: number, h: number, r: number): Shape => {
  const [x, y] = [w / 2, h / 2];
  const s = new Shape().moveTo(-x + r, -y).lineTo(x - r, -y);
  s.absarc(x - r, -y + r, r, -Math.PI / 2, 0).absarc(x - r, y - r, r, 0, Math.PI / 2);
  return s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI).absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
};

interface DialSpec {
  max: number;
  step: number;
  red: number;
  label: string;
  face: string;
  ink: string;
}

const dialTexture = ({ max, step, red, label, face, ink }: DialSpec): CanvasTexture =>
  canvasTexture(512, 512, (g) => {
    g.translate(256, 256);
    g.fillStyle = '#08090a';
    g.beginPath();
    g.arc(0, 0, 254, 0, 7);
    g.fill();
    g.fillStyle = face;
    g.beginPath();
    g.arc(0, 0, 234, 0, 7);
    g.fill();
    g.strokeStyle = '#8d9296';
    g.lineWidth = 7;
    g.stroke();
    const at = (v: number): number => -Math.PI / 2 - SWEEP + (v / max) * SWEEP * 2;
    if (red < max) {
      g.strokeStyle = '#d3121b';
      g.lineWidth = 20;
      g.beginPath();
      g.arc(0, 0, 210, at(red), at(max));
      g.stroke();
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let v = 0; v <= max; v += step / 4) {
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      const a = at(v);
      g.strokeStyle = v >= red ? '#d3121b' : ink;
      g.lineWidth = major ? 9 : 4;
      g.beginPath();
      g.moveTo(Math.cos(a) * 222, Math.sin(a) * 222);
      g.lineTo(Math.cos(a) * (major ? 188 : 204), Math.sin(a) * (major ? 188 : 204));
      g.stroke();
      if (major) {
        g.fillStyle = ink;
        g.font = `600 ${max > 99 ? 50 : 58}px "Barlow Condensed", sans-serif`;
        g.fillText(String(v), Math.cos(a) * 152, Math.sin(a) * 152);
      }
    }
    g.fillStyle = ink;
    g.font = '500 32px "Barlow Condensed", sans-serif';
    g.fillText(label, 0, 66);
  });
