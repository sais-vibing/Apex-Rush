import { FIXED_DT } from '@/core/config';
import { angleDelta, clamp } from '@/core/math';
import { MockVehicleController } from '@/vehicle/MockVehicleController';
import { neutralInput, type IVehicleController, type VehicleInput, type VehicleState } from '@/vehicle/types';
import { TrackPath } from '@/world/TrackPath';

export const path = new TrackPath();

export const spawn = (): MockVehicleController => {
  const car = new MockVehicleController(path);
  car.reset(0, 10, 0);
  return car;
};

export const drive = (car: IVehicleController, input: Partial<VehicleInput>, seconds: number, each?: () => void): void => {
  const full = { ...neutralInput(), ...input };
  for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
    car.step(full, FIXED_DT);
    each?.();
  }
};

/** Drives the circuit the way a careful player would, so handling can be tested without one. */
export class Autopilot {
  readonly input = neutralInput();
  private index = -1;

  constructor(private readonly topSpeed: number, private readonly cornering: number) {}

  /** Returns the place on the track, for the lap timer. */
  look(s: VehicleState): { s: number; lateral: number } {
    const hit = path.nearest(s.position.x, s.position.z, this.index);
    this.index = hit.index;
    const ahead = path.wrap(hit.index + 6 + Math.round(s.speed * 0.35));
    const wanted = Math.atan2(path.x[ahead]! - s.position.x, path.z[ahead]! - s.position.z);
    let bend = 1e-4;
    for (let k = 0; k < 60; k++) bend = Math.max(bend, Math.abs(path.curvature[path.wrap(hit.index + k)]!));
    const limit = Math.min(this.topSpeed, Math.sqrt(this.cornering / bend));
    this.input.steer = clamp(-angleDelta(s.yaw, wanted) * 4, -1, 1);
    this.input.throttle = s.speed < limit ? 1 : 0;
    this.input.brake = s.speed > limit + 3 ? 1 : 0;
    return hit;
  }
}
