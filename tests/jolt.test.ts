import { Scene, Vector3 } from 'three';
import init from 'jolt-physics/wasm';
import type Jolt from 'jolt-physics/wasm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAR, FIXED_DT, GHOST_SECONDS, TRACK } from '@/core/config';
import type { CarPacket, PlayerView } from '@/net/protocol';
import { RemoteCars } from '@/net/RemoteCars';
import { JoltVehicleController } from '@/vehicle/JoltVehicleController';
import type { CarPose } from '@/vehicle/types';
import { gridSlot } from '@/world/grid';
import { LapTimer } from '@/world/LapTimer';
import { TerrainField } from '@/world/TerrainField';
import { Autopilot, drive, path } from './helpers';

// The visible model needs a canvas. Everything else here is the real thing.
vi.mock('@/vehicle/CarModel', () => ({
  CarModel: class {
    addTo(): void {}
    update(): void {}
    dispose(): void {}
  },
}));

const J = await init();
const terrain = new TerrainField(path);
const car = new JoltVehicleController(J, path, terrain);
const empty = car.world.bodyCount;
const s = car.state;
const up = new Vector3();
const tilt = (): number => Math.acos(Math.min(1, up.set(0, 1, 0).applyQuaternion(s.quaternion).y));
const lateral = (): number => path.nearest(s.position.x, s.position.z).lateral;
const pose = (x: number, z: number, speed = 0, yaw = 0): CarPose => ({
  position: new Vector3(x, 0, z), quaternion: s.quaternion.clone().set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)), speed,
});
/** Starts at a point on the centre line, already moving. */
const launch = (index: number, turn: number, speed: number): void => {
  const yaw = path.yawAt(index) + turn;
  car.reset(path.x[index]!, path.z[index]!, yaw);
  const { body, wheels } = car as unknown as { body: Jolt.Body; wheels: Jolt.WheelWV[] };
  const v = new J.Vec3(Math.sin(yaw) * speed, 0, Math.cos(yaw) * speed);
  wheels.forEach((w, i) => w.SetAngularVelocity(speed / (i < 2 ? CAR.wheelRadiusFront : CAR.wheelRadiusRear))); // or it starts with a skid
  body.SetLinearVelocity(v);
  J.destroy(v);
};

beforeEach(() => car.reset(0, 10, 0));
afterAll(() => car.dispose());

describe('directions', () => {
  it('drives along +Z, and steers right towards -X with the front wheels turned right', () => {
    drive(car, { throttle: 1 }, 1.5);
    expect(s.position.z).toBeGreaterThan(15);
    expect(Math.abs(s.position.x)).toBeLessThan(0.05);
    expect(s.wheels.every((w) => w.spin > 10)).toBe(true);
    drive(car, { throttle: 0.5, steer: 1 }, 0.5);
    expect(s.position.x).toBeLessThan(-0.1);
    expect(s.yaw).toBeLessThan(0);
    expect(s.wheels[0].steer).toBeGreaterThan(0);
    expect(s.wheels[2].steer).toBe(0);
    car.reset(0, 10, 0);
    drive(car, { throttle: 1 }, 1.5);
    drive(car, { throttle: 0.5, steer: -1 }, 0.5);
    expect(s.position.x).toBeGreaterThan(0.1);
    expect(s.yaw).toBeGreaterThan(0);
  });

  it('squats, dives and leans outwards, and the wheels follow', () => {
    const nose = (): number => new Vector3(0, 0, 1).applyQuaternion(s.quaternion).y;
    const rightSide = (): number => new Vector3(-1, 0, 0).applyQuaternion(s.quaternion).y;
    drive(car, { throttle: 1 }, 0.6);
    expect(nose()).toBeGreaterThan(0.003);
    expect(s.wheels[2].offsetY).toBeGreaterThan(s.wheels[0].offsetY);
    drive(car, { throttle: 1 }, 2);
    drive(car, { brake: 1 }, 0.4);
    expect(nose()).toBeLessThan(-0.003);
    expect(s.wheels[0].offsetY).toBeGreaterThan(s.wheels[2].offsetY);
    drive(car, { throttle: 0.5, steer: -1 }, 0.6);
    expect(rightSide()).toBeLessThan(-0.01); // turning left, so the right side goes down
  });

  it('stands exactly still on the grid', () => {
    drive(car, {}, 2);
    expect(s.position.distanceTo(new Vector3(0, 0, 10))).toBeLessThan(0.01);
    expect(s.groundedWheels).toBe(4);
  });
});

describe('handling', () => {
  it('has supercar pace, brakes to a stop and reverses', () => {
    drive(car, { throttle: 1 }, 3.4);
    expect(s.speed).toBeGreaterThan(26.8); // 60 mph
    drive(car, { brake: 1 }, 2.2);
    expect(s.speed).toBeLessThan(0.5);
    drive(car, { brake: 1 }, 2);
    expect(s.speed).toBeLessThan(-2);
    expect(s.gear).toBe(-1);
  });

  it('gas while rolling backwards brakes to a stop and then drives forward', () => {
    drive(car, { brake: 1 }, 6);
    expect(s.speed).toBeLessThan(-9.5);
    expect(s.gear).toBe(-1);
    let last = s.speed;
    drive(car, { throttle: 1 }, 3, () => {
      expect(s.speed).toBeGreaterThan(last - 0.02);
      if (last < -0.6) expect([s.throttle, s.brake]).toEqual([0, 1]); // brakes and brake lights, no power
      last = s.speed;
    });
    expect(s.speed).toBeGreaterThan(5);
    expect(s.gear).toBeGreaterThan(0);
  });

  it('brake at speed only brakes, and reverses after a short hold at standstill', () => {
    drive(car, { throttle: 1 }, 2.6);
    expect(s.speed).toBeGreaterThan(20);
    let stood = 0;
    let last = s.speed;
    drive(car, { brake: 1 }, 6, () => {
      if (s.speed > 0.5) {
        expect(s.speed).toBeLessThan(last);
        expect(s.gear).not.toBe(-1);
        expect(s.brake).toBe(1);
      } else if (s.brake === 1) stood += FIXED_DT;
      last = s.speed;
    });
    expect(stood).toBeGreaterThan(0.12);
    expect(stood).toBeLessThan(0.3);
    expect(s.speed).toBeLessThan(-5);
    expect(s.gear).toBe(-1);
  });

  it('a tap on the brake that stops the car leaves it standing', () => {
    drive(car, { throttle: 1 }, 1);
    for (let i = 0; i < 300 && s.speed > 0.3; i++) drive(car, { brake: 1 }, FIXED_DT);
    drive(car, { brake: 1 }, 0.08);
    drive(car, {}, 1);
    expect(Math.abs(s.speed)).toBeLessThan(0.35);
  });

  it('drifts on the handbrake at a steady angle and straightens when let go', () => {
    drive(car, { throttle: 1 }, 2.5);
    drive(car, { throttle: 1, steer: 0.7, handbrake: true }, 0.7);
    expect(Math.abs(s.slip)).toBeGreaterThan(0.25);
    expect(Math.abs(s.slip)).toBeLessThan(1.1);
    expect(s.isDrifting).toBe(true);
    expect(s.driftIntensity).toBeGreaterThan(0.2);
    drive(car, {}, 1);
    expect(Math.abs(s.slip)).toBeLessThan(0.08);
    expect(s.isDrifting).toBe(false);
  });

  it('nitro pushes, drains and refills', () => {
    drive(car, { throttle: 1 }, 3);
    const before = s.speed;
    drive(car, { throttle: 1, nitro: true }, 1);
    const boosted = s.speed - before;
    const left = s.nitro;
    expect(left).toBeLessThan(0.8);
    car.reset(0, 10, 0);
    drive(car, { throttle: 1 }, 4);
    expect(boosted).toBeGreaterThan(s.speed - before + 3);
    drive(car, { throttle: 1, nitro: true }, 1);
    drive(car, {}, 2);
    expect(s.nitro).toBeGreaterThan(left);
  });
});

describe('staying on the circuit', () => {
  it.each([[60, 9], [90, 13]])('an autopilot finishes 2 laps at up to %i m/s without flipping or leaving the road', (top, cornering) => {
    const pilot = new Autopilot(top, cornering);
    const laps = new LapTimer(path);
    laps.reset(10);
    let widest = 0;
    let lean = 0;
    for (let n = 0; n < 200 * 60 && laps.completed < 2; n++) {
      const hit = pilot.look(s);
      laps.update(hit.s, FIXED_DT);
      car.step(pilot.input, FIXED_DT);
      widest = Math.max(widest, Math.abs(hit.lateral));
      lean = Math.max(lean, tilt());
      if (car.lost) break;
    }
    expect(laps.completed).toBe(2);
    expect(widest).toBeLessThan(6);
    expect(lean).toBeLessThan(0.15);
  });

  it('rails stop the car at any speed and angle', () => {
    for (const speed of [30, 60, 95]) for (const degrees of [5, 30, 90]) for (const side of [1, -1]) {
      launch(40, (side * degrees * Math.PI) / 180, speed);
      const hits = s.impactCount;
      let worst = 0;
      let lean = 0;
      drive(car, { throttle: 1 }, 3.5, () => {
        worst = Math.max(worst, Math.abs(lateral()));
        lean = Math.max(lean, tilt());
        expect(car.lost).toBe(false);
      });
      expect(worst, `${speed} m/s at ${degrees} degrees`).toBeLessThan(TRACK.railOffset - 0.5);
      expect(lean).toBeLessThan(0.2);
      if (degrees >= 30) expect(s.impactCount).toBeGreaterThan(hits); // at 5 the road can bend away first
    }
  }, 20_000);

  it('a brief touch at a shallow angle costs a little speed, not all of it', () => {
    launch(20, (-8 * Math.PI) / 180, 60); // into the right-hand rail
    for (let n = 0; n < 180 && s.impactCount === 0; n++) drive(car, { throttle: 1 }, FIXED_DT);
    expect(s.impactCount).toBe(1);
    drive(car, { throttle: 1, steer: -0.4 }, 0.5); // the driver steers away
    expect(s.speed).toBeGreaterThan(60 * 0.8);
    expect(s.speed).toBeLessThan(60);
    drive(car, { throttle: 1, steer: -0.4 }, 0.3);
    expect(s.scraping).toBe(false);
  });

  it('knows when it is lost, and a reset cures it', () => {
    const { body, world } = car as unknown as { body: Jolt.Body; world: JoltVehicleController['world'] };
    const under = new J.RVec3(0, -20, 20);
    world.bodies.SetPosition(body.GetID(), under, J.EActivation_Activate);
    J.destroy(under);
    drive(car, {}, 0.05);
    expect(car.lost).toBe(true);
    car.reset(0, 10, 0);
    drive(car, {}, 0.5);
    expect(car.lost).toBe(false);
    expect(s.groundedWheels).toBe(4);
  });
});

describe('other cars', () => {
  it('rear-ending one slows the car down instead of driving through or taking off', () => {
    launch(20, 0, 40);
    const other = pose(s.position.x, s.position.z + 20, 15, s.yaw);
    car.traffic.move(9, other, false, FIXED_DT);
    let gap = Infinity;
    let height = 0;
    drive(car, {}, 2, () => {
      other.position.z += 15 * FIXED_DT;
      car.traffic.move(9, other, false, FIXED_DT);
      gap = Math.min(gap, other.position.z - s.position.z);
      height = Math.max(height, s.position.y);
    });
    expect(gap).toBeGreaterThan(4);
    expect(height).toBeLessThan(0.4);
    expect(s.impactImpulse + s.impactCount).toBeGreaterThan(0);
    car.traffic.remove(9);
  });

  it('a hit from the side moves the car but does not launch or flip it', () => {
    launch(20, 0, 0);
    const other = pose(s.position.x + 8, s.position.z, 25, -Math.PI / 2);
    let fastest = 0;
    drive(car, {}, 1, () => {
      other.position.x -= 25 * FIXED_DT;
      car.traffic.move(9, other, false, FIXED_DT);
      fastest = Math.max(fastest, s.linearVelocity.length());
    });
    expect(fastest).toBeGreaterThan(3);
    expect(fastest).toBeLessThan(40);
    expect(tilt()).toBeLessThan(0.4);
    car.traffic.remove(9);
  });

  it('passes through others while either one is a ghost, and stays one until they are apart', () => {
    car.reset(0, 10, 0, GHOST_SECONDS);
    const other = pose(0.3, 11);
    drive(car, {}, GHOST_SECONDS + 0.5, () => car.traffic.move(1, other, false, FIXED_DT));
    expect(s.ghost).toBe(true);
    expect(s.linearVelocity.length()).toBeLessThan(0.05);
    other.position.z = 40;
    drive(car, {}, 0.1, () => car.traffic.move(1, other, false, FIXED_DT));
    expect(s.ghost).toBe(false);
    other.position.z = 11; // the other one resets onto us
    drive(car, {}, 0.5, () => car.traffic.move(1, other, true, FIXED_DT));
    expect(s.linearVelocity.length()).toBeLessThan(0.05);
    car.traffic.remove(1);
  });
});

describe('remote bodies', () => {
  const view = (id: number): PlayerView => ({ id, name: `P${id}`, paint: 'sapphire', ready: true, racing: true });
  const packet = (t: number, x: number, z: number): CarPacket =>
    ({ t, x, y: 0, z, qx: 0, qy: 0, qz: 0, qw: 1, speed: 20, steer: 0, braking: false, nitro: false, ghost: false, lap: 1, progress: 0 });

  it('come and go with the players', () => {
    const remotes = new RemoteCars(new Scene(), path);
    remotes.traffic = car.traffic;
    const slot = (id: number) => gridSlot(path, id);
    remotes.sync([view(1), view(2), view(3)], slot);
    remotes.simulate(0, FIXED_DT);
    expect(car.world.bodyCount).toBe(empty + 3);
    remotes.sync([view(1), view(3)], slot); // 2 left the room
    expect(car.world.bodyCount).toBe(empty + 2);
    remotes.clear(); // exit to the menu, where the world no longer steps
    expect(car.world.bodyCount).toBe(empty);
    expect(car.traffic.size).toBe(0);
  });

  it('follow the packets, and hit where the car is drawn', () => {
    const remotes = new RemoteCars(new Scene(), path);
    remotes.traffic = car.traffic;
    remotes.sync([view(1)], (id) => gridSlot(path, id));
    const now = performance.now();
    for (let k = 0; k <= 20; k++) remotes.cars.get(1)!.buffer.push(packet(k * 50, 0, 30 + k), now + k * 50);
    remotes.simulate(now + 700, FIXED_DT);
    remotes.update(now + 700, 0, FIXED_DT);
    const { body, state } = remotes.cars.get(1)!;
    expect(body.position.z).toBeCloseTo(42, 1); // 100 ms ago
    expect(state.position.distanceTo(body.position)).toBeLessThan(1e-6);
    remotes.clear();
  });

  it('leak no WASM memory', () => {
    const free = (): number => (J.JoltInterface.prototype as Jolt.JoltInterface).sGetFreeMemory();
    const churn = (): void => {
      for (let id = 1; id <= 7; id++) car.traffic.move(id, pose(0, 100 + id * 8, 10), false, FIXED_DT);
      drive(car, { throttle: 1 }, 0.1);
      for (let id = 1; id <= 7; id++) car.traffic.remove(id);
    };
    const wholeWorld = (): void => {
      const c = new JoltVehicleController(J, path, terrain);
      c.traffic.move(1, pose(0, 40), false, FIXED_DT);
      drive(c, { throttle: 1 }, 0.1);
      c.dispose();
    };
    for (let i = 0; i < 5; i++) churn(); // pools reach their size
    wholeWorld();
    const before = free();
    for (let i = 0; i < 60; i++) churn();
    expect(before - free()).toBeLessThan(2048);
    for (let i = 0; i < 4; i++) wholeWorld();
    expect(before - free()).toBeLessThan(2048);
    expect(car.world.bodyCount).toBe(empty);
  });
});

it('the wheels stay inside the arches', () => {
  drive(car, { throttle: 1, steer: 0.6 }, 4, () => {
    for (const w of s.wheels) {
      expect(w.offsetY).toBeGreaterThanOrEqual(-CAR.suspension.down);
      expect(w.offsetY).toBeLessThanOrEqual(CAR.suspension.up);
    }
  });
});
