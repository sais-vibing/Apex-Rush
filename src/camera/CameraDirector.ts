import { Euler, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { clamp, damp } from '@/core/math';
import { LAYER } from '@/render/layers';
import { DRIVER_EYE } from '@/vehicle/Cockpit';
import type { VehicleState } from '@/vehicle/types';

export type CameraMode = 'chase' | 'cockpit' | 'orbit';
type DriveMode = Exclude<CameraMode, 'orbit'>;

const CHASE_FOV = 55;

/** A rig writes a full pose into the shared camera each frame. */
interface CameraRig {
  readonly near: number;
  snap(s: VehicleState): void;
  /** `widen` is the player's extra field of view in degrees. */
  update(camera: PerspectiveCamera, s: VehicleState, time: number, dt: number, widen: number): void;
}

/** Cheap band-limited wobble in about -1..1. */
const wobble = (t: number, seed: number): number =>
  Math.sin(t * 31.7 + seed) * 0.5 + Math.sin(t * 47.3 + seed * 2.1) * 0.3 + Math.sin(t * 73.1 + seed * 3.7) * 0.2;

class ChaseRig implements CameraRig {
  readonly near = 0.3;
  private yaw = 0;
  private distance = 0;
  private sway = 0;
  private fov = 0;
  private readonly look = new Vector3();
  private readonly travel = new Vector3();

  snap(s: VehicleState): void {
    this.yaw = s.yaw;
    this.distance = 5.7;
    this.sway = 0;
    this.fov = CHASE_FOV;
  }

  update(camera: PerspectiveCamera, s: VehicleState, time: number, dt: number, widen: number): void {
    const v = Math.abs(s.speed);
    const pace = clamp(v / 85, 0, 1);
    // Lean the view towards where the car is travelling, so drifts show the car's flank.
    const heading = s.yaw - clamp(s.slip, -0.9, 0.9) * 0.55 * clamp(v / 12, 0, 1);
    this.yaw = damp(this.yaw, heading, 7.5, dt);
    this.sway = damp(this.sway, clamp(s.angularVelocity.y * v * 0.012, -0.22, 0.22), 3.2, dt);
    this.distance = damp(this.distance, 5.7 + pace * 0.55 + (s.nitroActive ? 0.55 : 0) - s.brake * 0.3, 3.5, dt);
    this.fov = damp(this.fov, CHASE_FOV + pace * 13 + (s.nitroActive ? 7 : 0), 4, dt);

    const drift = clamp((Math.abs(s.slip) - 0.12) * 2.2, 0, 1) * clamp(v / 20, 0, 1);
    const shake = pace ** 2 * 0.007 + drift * 0.018 + (s.nitroActive ? 0.01 : 0);
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const side = this.sway + wobble(time, 1) * shake;
    camera.position.set(
      s.position.x - fx * this.distance + fz * side,
      s.position.y + 1.62 + wobble(time, 5) * shake,
      s.position.z - fz * this.distance - fx * side,
    );
    this.travel.set(fx, 0, fz);
    this.look.copy(s.position).addScaledVector(this.travel, 5);
    this.look.y += 1.02;
    camera.lookAt(this.look);
    camera.rotateZ(this.sway * 0.05 + wobble(time, 9) * shake * 0.25);
    setFov(camera, this.fov + widen);
  }
}

class CockpitRig implements CameraRig {
  readonly near = 0.04;
  private lastSpeed = 0;
  private surge = 0;
  private lean = 0;
  private glance = 0;
  private readonly offset = new Vector3();
  private readonly head = new Quaternion();
  private readonly euler = new Euler(0, 0, 0, 'YXZ');

  snap(s: VehicleState): void {
    this.lastSpeed = s.speed;
    this.surge = this.lean = this.glance = 0;
  }

  update(camera: PerspectiveCamera, s: VehicleState, time: number, dt: number, widen: number): void {
    const v = Math.abs(s.speed);
    const accel = dt > 0 ? clamp((s.speed - this.lastSpeed) / dt, -16, 16) : 0;
    this.lastSpeed = s.speed;
    this.surge = damp(this.surge, -accel * 0.0024, 6, dt);
    this.lean = damp(this.lean, clamp(-s.angularVelocity.y * v * 0.0016, -0.03, 0.03), 5, dt);
    this.glance = damp(this.glance, -s.steer * 0.13 - clamp(s.slip, -0.5, 0.5) * 0.35, 4, dt);
    const buzz = clamp(v / 85, 0, 1) ** 2 * 0.0011;

    this.offset.copy(DRIVER_EYE);
    this.offset.x += this.lean + wobble(time, 2) * buzz;
    this.offset.y += wobble(time, 6) * buzz;
    this.offset.z += this.surge;
    camera.position.copy(this.offset).applyQuaternion(s.quaternion).add(s.position);
    // Cameras look down -Z and the car faces +Z, hence the half turn.
    this.head.setFromEuler(this.euler.set(-0.175, Math.PI + this.glance, 0));
    camera.quaternion.copy(s.quaternion).multiply(this.head);
    setFov(camera, 64 + clamp(v / 85, 0, 1) * 5 + (s.nitroActive ? 3 : 0) + widen);
  }
}

/** Slow circle around the parked car, behind the menus. Stays inside the guard rails. */
class OrbitRig implements CameraRig {
  readonly near = 0.3;
  private angle = 0;
  private readonly look = new Vector3();

  snap(s: VehicleState): void {
    this.angle = s.yaw + 0.6; // opens on the front three-quarter view
  }

  update(camera: PerspectiveCamera, s: VehicleState, _time: number, dt: number): void {
    this.angle += dt * 0.09;
    const wide = camera.aspect > 1.1;
    const radius = wide ? 5.9 : 6.6;
    const sin = Math.sin(this.angle);
    const cos = Math.cos(this.angle);
    camera.position.set(s.position.x + sin * radius, s.position.y + 1.35 + Math.sin(this.angle * 1.7) * 0.25, s.position.z + cos * radius);
    // Menus cover the left on wide screens and the bottom on tall ones, so frame the car in what's left.
    const shift = wide ? 1.35 : 0;
    this.look.set(s.position.x - cos * shift, s.position.y + (wide ? 0.62 : -0.75), s.position.z + sin * shift);
    camera.lookAt(this.look);
    setFov(camera, 46);
  }
}

const setFov = (camera: PerspectiveCamera, fov: number): void => {
  // Tall phone screens would otherwise crop the road, so keep a minimum horizontal view.
  const wide = camera.aspect < 1.2 ? fov * (1.2 / camera.aspect) ** 0.6 : fov;
  const next = Math.min(wide, 100);
  if (Math.abs(camera.fov - next) < 0.01) return;
  camera.fov = next;
  camera.updateProjectionMatrix();
};

/** One camera, several rigs. Post-processing keeps a single camera reference across view changes. */
export class CameraDirector {
  readonly camera = new PerspectiveCamera(55, 1, 0.3, 2200);
  private readonly rigs: Record<CameraMode, CameraRig> = { chase: new ChaseRig(), cockpit: new CockpitRig(), orbit: new OrbitRig() };
  private current: CameraMode = 'chase';
  private lastDrive: DriveMode = 'chase';
  /** Chase field of view in degrees. The cockpit widens by the same amount. */
  fov = CHASE_FOV;

  constructor(private readonly onMode: (mode: CameraMode) => void) {
    this.camera.layers.enable(LAYER.view);
    this.camera.layers.enable(LAYER.ground);
  }

  get mode(): CameraMode {
    return this.current;
  }

  set(mode: CameraMode, s: VehicleState): void {
    this.current = mode;
    if (mode !== 'orbit') this.lastDrive = mode;
    const rig = this.rigs[mode];
    rig.snap(s);
    this.camera.near = rig.near;
    this.camera.updateProjectionMatrix();
    this.onMode(mode);
  }

  toggle(s: VehicleState): void {
    if (this.current !== 'orbit') this.set(this.current === 'chase' ? 'cockpit' : 'chase', s);
  }

  /** Back to the view the player last drove in. */
  drive(s: VehicleState): void {
    this.set(this.lastDrive, s);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  update(s: VehicleState, time: number, dt: number): void {
    this.rigs[this.current].update(this.camera, s, time, dt, this.fov - CHASE_FOV);
    this.camera.updateMatrixWorld(); // name tags project through it before the renderer would do this
  }
}
