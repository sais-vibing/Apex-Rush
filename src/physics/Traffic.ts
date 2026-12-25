import { Vector3 } from 'three';
import type Jolt from 'jolt-physics/wasm';
import type { CarPose, ITraffic } from '@/vehicle/types';
import { carHull } from './carHull';
import { LAYER, type PhysicsWorld } from './PhysicsWorld';

/** Half length and half width used for "are these two still inside each other", with a little air around them. */
const HALF_LENGTH = 2.45;
const HALF_WIDTH = 1.1;
/** Further in one step than any car drives, on top of its own speed: it was moved, not driven. m/s */
const TELEPORT_SPEED = 45;

interface Obstacle {
  body: Jolt.Body;
  readonly position: Vector3;
  forwardX: number;
  forwardZ: number;
  solid: boolean;
}

/** Other players' cars as kinematic bodies: they push the player's car, and nothing here can push them. */
export class Traffic implements ITraffic {
  /** The player's own car is a ghost, so nobody is solid. */
  passThrough = false;
  private readonly cars = new Map<number, Obstacle>();
  private readonly shape: Jolt.Shape;
  private readonly position: Jolt.RVec3;
  private readonly rotation: Jolt.Quat;
  private readonly still: Jolt.Vec3;
  private readonly forward = new Vector3();

  constructor(private readonly world: PhysicsWorld, private readonly player: CarPose) {
    const { J } = world;
    this.shape = carHull(J);
    this.position = new J.RVec3(0, 0, 0);
    this.rotation = new J.Quat(0, 0, 0, 1);
    this.still = new J.Vec3(0, 0, 0);
  }

  get size(): number {
    return this.cars.size;
  }

  move(id: number, pose: CarPose, ghost: boolean, dt: number): void {
    const { J, bodies } = this.world;
    let car = this.cars.get(id);
    const isNew = !car;
    if (!car) {
      this.shape.AddRef(); // createBody takes one over
      const body = this.world.createBody(this.shape, J.EMotionType_Kinematic, LAYER.ghost, (s) => {
        s.mFriction = 0.2;
        s.mAllowSleeping = false;
      });
      car = { body, position: new Vector3(), forwardX: 0, forwardZ: 1, solid: false };
      this.cars.set(id, car);
    }
    const p = pose.position;
    const q = pose.quaternion;
    this.position.Set(p.x, p.y, p.z);
    this.rotation.Set(q.x, q.y, q.z, q.w);
    const bodyId = car.body.GetID();
    const jumped = isNew || car.position.distanceTo(p) > (Math.abs(pose.speed) + TELEPORT_SPEED) * dt;
    if (jumped) {
      // MoveKinematic would cross the gap in one step and hit everything on the way at thousands of m/s.
      bodies.SetPositionAndRotation(bodyId, this.position, this.rotation, J.EActivation_Activate);
      bodies.SetLinearAndAngularVelocity(bodyId, this.still, this.still);
    } else {
      bodies.MoveKinematic(bodyId, this.position, this.rotation, dt);
    }
    car.position.copy(p);
    this.forward.set(0, 0, 1).applyQuaternion(q);
    car.forwardX = this.forward.x;
    car.forwardZ = this.forward.z;

    // A car that turns solid while it is inside ours would throw it, so it waits until the two are apart.
    const wanted = !ghost && !this.passThrough;
    const solid = wanted && ((car.solid && !jumped) || !this.touches(car, this.player));
    if (solid === car.solid) return;
    car.solid = solid;
    bodies.SetObjectLayer(bodyId, solid ? LAYER.remote : LAYER.ghost);
  }

  remove(id: number): void {
    const car = this.cars.get(id);
    if (!car) return;
    this.world.destroyBody(car.body);
    this.cars.delete(id);
  }

  /** Is the player's car inside any other? */
  overlaps(): boolean {
    for (const car of this.cars.values()) if (this.touches(car, this.player)) return true;
    return false;
  }

  dispose(): void {
    for (const id of [...this.cars.keys()]) this.remove(id);
    this.shape.Release();
    const { J } = this.world;
    for (const o of [this.position, this.rotation, this.still]) J.destroy(o);
  }

  private touches(car: Obstacle, player: CarPose): boolean {
    this.forward.set(0, 0, 1).applyQuaternion(player.quaternion);
    return footprintsOverlap(car.position, car.forwardX, car.forwardZ, player.position, this.forward.x, this.forward.z);
  }
}

/** Two car outlines seen from above, by the separating axis test. Forward vectors are roughly unit length. */
export const footprintsOverlap = (
  a: { x: number; z: number }, afx: number, afz: number, b: { x: number; z: number }, bfx: number, bfz: number,
): boolean => {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const cos = Math.abs(afx * bfx + afz * bfz);
  const sin = Math.abs(afx * bfz - afz * bfx);
  const alongReach = HALF_LENGTH + HALF_LENGTH * cos + HALF_WIDTH * sin;
  const sideReach = HALF_WIDTH + HALF_LENGTH * sin + HALF_WIDTH * cos;
  for (const [fx, fz] of [[afx, afz], [bfx, bfz]] as const) {
    if (Math.abs(dx * fx + dz * fz) > alongReach || Math.abs(dx * fz - dz * fx) > sideReach) return false;
  }
  return true;
};
