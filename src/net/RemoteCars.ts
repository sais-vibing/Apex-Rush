import type { Object3D } from 'three';
import { CAR } from '@/core/config';
import { CarEffects } from '@/fx/CarEffects';
import { clamp, damp } from '@/core/math';
import type { Runner } from '@/race/ranking';
import { CarModel } from '@/vehicle/CarModel';
import { driftIntensity, gearAt, rpmAt } from '@/vehicle/handling';
import { VehicleState, type ITraffic } from '@/vehicle/types';
import type { GridSlot } from '@/world/grid';
import { surfaceHeight } from '@/world/surface';
import type { TrackPath } from '@/world/TrackPath';
import type { CarPacket, PaintId, PlayerView } from './protocol';
import { CarSample, SnapshotBuffer } from './SnapshotBuffer';

/** Another player's car: buffered packets in, a VehicleState and a visible model out. */
export class RemoteCar implements Runner {
  /** What is drawn this frame. */
  readonly state = new VehicleState();
  /** Where the car is at the end of the physics step being prepared. Never the drawn state, which only moves once per frame. */
  readonly body = new CarSample();
  readonly buffer = new SnapshotBuffer();
  /** Smoke, dust, sparks and exhaust pops of this car. */
  readonly effects = new CarEffects();
  finishTime = Infinity;
  progress = 0;
  private readonly model: CarModel;
  private readonly sample = new CarSample();
  private pathIndex = -1;

  constructor(readonly id: number, readonly name: string, readonly paint: PaintId, parent: Object3D, private readonly path: TrackPath) {
    this.model = new CarModel(paint, name);
    this.model.addTo(parent);
  }

  /** Waits on its grid slot until the first packet arrives. */
  place(slot: GridSlot): void {
    const s = this.state;
    s.copy(new VehicleState());
    s.position.set(slot.x, 0, slot.z);
    s.yaw = slot.yaw;
    s.quaternion.set(0, Math.sin(slot.yaw / 2), 0, Math.cos(slot.yaw / 2));
    this.body.position.copy(s.position);
    this.body.quaternion.copy(s.quaternion);
    this.body.speed = 0;
    this.body.ghost = false;
    this.progress = slot.s - this.path.length;
    this.finishTime = Infinity;
    this.pathIndex = -1;
    this.effects.reset();
    this.buffer.clear();
  }

  update(now: number, time: number, dt: number): void {
    if (this.buffer.sample(now, this.sample)) this.apply(this.sample, dt);
    this.model.update(this.state, time, dt);
  }

  dispose(): void {
    this.model.dispose();
  }

  /** The wire carries only what can't be worked out here: wheels, slide and ground height follow from the rest. */
  private apply(p: CarSample, dt: number): void {
    const s = this.state;
    const dx = p.position.x - s.position.x;
    const dz = p.position.z - s.position.z;
    s.position.copy(p.position);
    s.quaternion.copy(p.quaternion);
    s.speed = p.speed;
    s.steer = p.steer;
    s.brake = p.braking ? 1 : 0;
    s.nitroActive = p.nitro;
    s.ghost = p.ghost;
    this.progress = p.progress;
    const { x, y, z, w } = p.quaternion;
    s.yaw = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));

    if (dt > 0 && Math.hypot(dx, dz) < 130 * dt) {
      s.linearVelocity.set(dx / dt, 0, dz / dt);
      const sideways = dz * Math.sin(s.yaw) - dx * Math.cos(s.yaw); // + = right
      s.slip = damp(s.slip, Math.abs(p.speed) > 3 ? Math.atan2(sideways / dt, Math.abs(p.speed)) : 0, 12, dt);
    } else s.slip = 0;
    s.driftIntensity = driftIntensity(s.slip, s.speed);
    s.isDrifting = s.driftIntensity > 0.1;
    s.gear = gearAt(p.speed, s.gear);
    s.rpm = rpmAt(p.speed, s.gear);

    const hit = this.path.nearest(p.position.x, p.position.z, this.pathIndex);
    this.pathIndex = hit.index;
    s.groundY = surfaceHeight(hit.lateral);
    const wheelAngle = p.steer * CAR.steerLock(p.speed);
    for (let i = 0; i < 4; i++) {
      const hub = CAR.wheels[i]!;
      const wheel = s.wheels[i]!;
      wheel.spin += (p.speed / (i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear)) * dt;
      wheel.steer = i < 2 ? wheelAngle : 0;
      wheel.slip = i < 2 ? s.driftIntensity * 0.3 : s.driftIntensity;
      // The tyre stays on the road while the body above it dips and leans.
      const corner = p.position.y + hub.x * 2 * (x * y + w * z) + hub.z * 2 * (y * z - w * x);
      wheel.offsetY = clamp(s.groundY - corner, -CAR.suspension.down, CAR.suspension.up);
    }
  }
}

/** Keeps one RemoteCar per opponent on the track, and its obstacle in the physics. */
export class RemoteCars {
  readonly cars = new Map<number, RemoteCar>();
  /** Obstacles live and die with the cars. Set again whenever the physics changes. */
  traffic: ITraffic | null = null;

  constructor(private readonly parent: Object3D, private readonly path: TrackPath) {}

  /** Adds and removes cars to match the list. `slotOf` gives the start position of a new one. */
  sync(players: readonly PlayerView[], slotOf: (id: number) => GridSlot): void {
    const wanted = new Set(players.map((p) => p.id));
    for (const id of [...this.cars.keys()]) if (!wanted.has(id)) this.remove(id);
    for (const p of players) {
      if (this.cars.has(p.id)) continue;
      const car = new RemoteCar(p.id, p.name, p.paint, this.parent, this.path);
      car.place(slotOf(p.id));
      this.cars.set(p.id, car);
    }
  }

  receive(id: number, packet: CarPacket): void {
    this.cars.get(id)?.buffer.push(packet, performance.now());
  }

  /** Before each physics step. `at` is when that step's result is shown. */
  simulate(at: number, dt: number): void {
    if (!this.traffic) return;
    for (const { id, buffer, body } of this.cars.values()) {
      buffer.sample(at, body); // leaves the grid position in place until the first packet
      this.traffic.move(id, body, body.ghost, dt);
    }
  }

  update(now: number, time: number, dt: number): void {
    for (const car of this.cars.values()) car.update(now, time, dt);
  }

  clear(): void {
    for (const id of [...this.cars.keys()]) this.remove(id);
  }

  private remove(id: number): void {
    this.cars.get(id)?.dispose();
    this.cars.delete(id);
    this.traffic?.remove(id);
  }
}
