import { Vector3 } from 'three';
import type Jolt from 'jolt-physics/wasm';
import { CAR, TRACK } from '@/core/config';
import { angleDelta, approach, clamp, damp, lerp, smoothstep } from '@/core/math';
import { carHull } from '@/physics/carHull';
import type { JoltModule } from '@/physics/loadJolt';
import { LAYER, PhysicsWorld, type CarContactHandler } from '@/physics/PhysicsWorld';
import { Traffic } from '@/physics/Traffic';
import { surfaceHeight } from '@/world/surface';
import type { TerrainField } from '@/world/TerrainField';
import type { TrackPath } from '@/world/TrackPath';
import { counterSteer, driftIntensity, gearRatios, HANDLING as H, nextNitro, nextRearGrip, steerAngle, wantedYawRate } from './handling';
import { VehicleState, type IVehicleController, type VehicleInput } from './types';

/** Hits above this closing speed count as a new impact, m/s. */
const IMPACT_SPEED = 1.2;
/** No single step may change the car's speed by more than this through contact with other cars, m/s. */
const MAX_CAR_KICK = 14;
const MAX_LIFT = 1.2;
const MAX_TUMBLE = 1.1;
const MAX_SPIN = 2.4;

/** The player's car on Jolt's WheeledVehicleController, plus the arcade assists around it. */
export class JoltVehicleController implements IVehicleController {
  readonly state = new VehicleState();
  readonly traffic: Traffic;
  readonly world: PhysicsWorld;
  private readonly body: Jolt.Body;
  private readonly constraint: Jolt.VehicleConstraint;
  private readonly controller: Jolt.WheeledVehicleController;
  private readonly wheels: Jolt.WheelWV[] = [];
  private readonly listener: Jolt.VehicleConstraintStepListener;
  private readonly tires: Jolt.WheeledVehicleControllerCallbacksJS;
  private readonly restLength: number;
  private readonly yawInertia: number;
  // Scratch objects live in WASM memory and are never freed by the garbage collector, so they are made once.
  private readonly v: Jolt.Vec3;
  private readonly r: Jolt.RVec3;
  private readonly q: Jolt.Quat;

  private readonly forward = new Vector3();
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly before = new Vector3();
  private readonly spinBefore = new Vector3();
  private readonly delta = new Vector3();
  private steering = 0;
  private rearGrip = 1;
  private course = 0;
  private courseRate = 0;
  private lean = 0;
  private gear = 1;
  private shiftTime = 0;
  private ghostTime = 0;
  private lostTime = 0;
  private pathIndex = -1;
  private carHit = false;
  private hitSpeed = 0;
  private touching = false;
  private railHit = false;
  /** Seconds of nearly unbroken contact with a rail. */
  private railTime = 0;

  constructor(private readonly J: JoltModule, private readonly path: TrackPath, terrain: TerrainField | null) {
    this.world = new PhysicsWorld(J, path, terrain);
    this.v = new J.Vec3(0, 0, 0);
    this.r = new J.RVec3(0, 0, 0);
    this.q = new J.Quat(0, 0, 0, 1);
    this.restLength = CAR.suspension.up + 0.05;
    this.body = this.createBody();
    this.constraint = this.createVehicle();
    this.controller = J.castObject(this.constraint.GetController(), J.WheeledVehicleController);
    for (let i = 0; i < 4; i++) this.wheels.push(J.castObject(this.constraint.GetWheel(i), J.WheelWV));
    this.world.system.AddConstraint(this.constraint);
    this.listener = new J.VehicleConstraintStepListener(this.constraint);
    this.world.system.AddStepListener(this.listener);
    this.tires = this.createTireCallback();
    this.yawInertia = 1 / this.body.GetInverseInertia().GetAxisY().GetY();
    this.world.onCarContact = this.onContact;
    this.traffic = new Traffic(this.world, this.state);
    this.reset(0, 0, 0);
  }

  get lost(): boolean {
    return this.lostTime > 0.9;
  }

  reset(x: number, z: number, yaw: number, ghostFor = 0): void {
    const s = this.state;
    s.copy(new VehicleState());
    const { bodies } = this.world;
    const id = this.body.GetID();
    const ground = surfaceHeight(this.path.nearest(x, z).lateral);
    this.r.Set(x, ground, z);
    this.q.Set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
    bodies.SetPositionAndRotation(id, this.r, this.q, this.J.EActivation_Activate);
    this.v.Set(0, 0, 0);
    bodies.SetLinearAndAngularVelocity(id, this.v, this.v);
    this.controller.SetDriverInput(0, 0, 0, 0);
    this.controller.GetEngine().SetCurrentRPM(CAR.idleRpm);
    this.controller.GetTransmission().Set(1, 1);
    for (const w of this.wheels) {
      w.SetAngularVelocity(0);
      w.SetSteerAngle(0);
    }
    this.steering = this.lostTime = this.shiftTime = this.courseRate = this.lean = this.railTime = 0;
    this.course = yaw;
    this.rearGrip = this.gear = 1;
    this.pathIndex = -1;
    this.ghostTime = ghostFor;
    this.carHit = this.touching = false;
    this.hitSpeed = 0;

    // Menus show the car without ever stepping the world, so the resting pose is written here.
    s.position.set(x, ground, z);
    s.quaternion.set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
    s.yaw = yaw;
    s.groundY = ground;
    s.rpm = CAR.idleRpm;
    s.ghost = ghostFor > 0;
    this.traffic.passThrough = s.ghost;
  }

  step(input: Readonly<VehicleInput>, dt: number): void {
    this.drive(input, dt);
    const lin = this.body.GetLinearVelocity();
    this.before.set(lin.GetX(), lin.GetY(), lin.GetZ());
    const ang = this.body.GetAngularVelocity();
    this.spinBefore.set(ang.GetX(), ang.GetY(), ang.GetZ());
    this.carHit = this.railHit = this.touching = false;
    this.hitSpeed = 0;
    this.world.step(dt);
    this.railTime = clamp(this.railTime + (this.railHit ? dt : -dt * 2), 0, 0.3);
    if (this.touching) this.calmContact();
    this.read(dt);
    this.updateGhost(dt);
  }

  dispose(): void {
    const { J, world } = this;
    this.traffic.dispose();
    world.onCarContact = null;
    world.system.RemoveStepListener(this.listener);
    world.system.RemoveConstraint(this.constraint); // held the only reference: frees wheels, controller and tester
    world.destroyBody(this.body);
    world.dispose();
    for (const o of [this.listener, this.tires, this.v, this.r, this.q]) J.destroy(o);
  }

  // --- Before the step: driver input and assists --------------------------------------------------

  private drive(input: Readonly<VehicleInput>, dt: number): void {
    const s = this.state;
    const { body } = this;
    const v = s.speed;
    const pace = Math.abs(v);
    this.axes();

    // Throttle, brake and reverse.
    const reversing = input.brake > 0 && input.throttle === 0 && v < 0.5;
    s.nitroActive = input.nitro && s.nitro > 0.01 && input.throttle > 0 && v > 3;
    s.nitro = nextNitro(s.nitro, s.nitroActive, input.nitro, dt);
    s.throttle = input.throttle;
    s.brake = reversing ? 0 : input.brake;
    s.handbrake = input.handbrake;
    this.shift(v, reversing, input.throttle > 0 || reversing, dt);
    const ratio = Math.abs(this.controller.GetTransmission().GetCurrentRatio());
    const push = (this.controller.GetEngine().mMaxTorque * ratio) / CAR.wheelRadiusRear;
    const traction = push > 0 ? Math.min(1, (H.mass * H.maxDriveAccel) / push) : 1;
    let forward = input.throttle * traction * (this.shiftTime > 0 ? 0.3 : 1);
    if (reversing) forward = v > -H.reverseSpeed ? -input.brake * 0.45 : 0;
    const parked = input.throttle === 0 && !reversing && pace < 0.6; // or the car creeps on the grid

    // Steering.
    const rate = input.analog ? 14 : input.steer === 0 ? 9 : 5.5 - 1.8 * clamp(v / 80, 0, 1);
    this.steering = damp(this.steering, input.steer, rate * (input.steer === 0 ? 1 : input.steerRate), dt);
    const angle = clamp(steerAngle(this.steering, v) + counterSteer(s.slip, v, input.analog), -H.maxWheelAngle, H.maxWheelAngle);
    s.steer = clamp(angle / CAR.steerLock(v), -1, 1);
    this.controller.SetDriverInput(forward, angle / H.maxWheelAngle, parked ? 1 : s.brake, input.handbrake ? 1 : 0);

    // A slide lives on as long as the driver keeps the power on. Lifting off or braking ends it.
    const holding = Math.abs(s.slip) > 0.16 && input.throttle > 0.4 && v > 8 && Math.abs(input.steer) > 0.2;
    this.rearGrip = nextRearGrip(this.rearGrip, input.handbrake && pace > 4, holding, dt);

    // Body forces: drag, downforce, nitro.
    const along = (s.nitroActive ? H.nitroAccel * Math.max(0, 1 - v / H.nitroTopSpeed) : 0) - H.dragPerMass * v * pace - (pace > 0.6 ? Math.sign(v) * H.rollingDecel * (input.throttle > 0 ? 0.1 : 1) : 0);
    const scrub = this.railTime > 0.1 ? -Math.sign(v) * Math.min(H.railScrub * pace, pace / dt) : 0;
    const press = s.groundedWheels > 1 ? H.downforceAt80 * H.gravity * (v / 80) ** 2 : 0;
    this.v.Set(
      (this.forward.x * (along + scrub) - this.up.x * press) * H.mass,
      (this.forward.y * (along + scrub) - this.up.y * press) * H.mass,
      (this.forward.z * (along + scrub) - this.up.z * press) * H.mass,
    );
    body.AddForce(this.v);
    this.assist(input, v, dt);
  }

  /** Shifts by road speed. Jolt's own automatic waits for the wheels to stop slipping, which hangs on the limiter at launch. */
  private shift(v: number, reversing: boolean, driving: boolean, dt: number): void {
    const tops = CAR.gearTopSpeed;
    const pace = Math.abs(v);
    let next = this.gear;
    if (reversing || (v < -0.5 && next === -1)) next = -1;
    else if (next < 1) next = 1;
    else if (pace > tops[next - 1]! * 0.97 && next < CAR.gears) next++;
    else if (next > 1 && pace < tops[next - 2]! * 0.72) next--;
    this.shiftTime = Math.max(0, this.shiftTime - dt);
    if (next > this.gear && this.gear > 0) this.shiftTime = 0.12;
    this.gear = next;
    this.controller.GetTransmission().Set(next, driving ? 1 : 0); // clutch open off the throttle, or idling pushes the car along
  }

  /**
   * Torque on top of what the tyres do. With grip it follows the yaw rate a neutral car would have. In a
   * slide the steering picks a drift angle instead and the car is held there, so a key held down gives a
   * steady drift rather than a spin, and letting go straightens it.
   */
  private assist(input: Readonly<VehicleInput>, v: number, dt: number): void {
    const s = this.state;
    const w = s.angularVelocity;
    const travel = Math.hypot(s.linearVelocity.x, s.linearVelocity.z);
    const course = Math.atan2(s.linearVelocity.x, s.linearVelocity.z);
    const bend = travel > 4 ? clamp(angleDelta(this.course, course) / dt, -2, 2) : 0;
    this.course = course;
    this.courseRate = damp(this.courseRate, bend, 10, dt);

    let yaw = 0;
    if (s.groundedWheels >= 2 && v > 3) {
      const loose = clamp((1 - this.rearGrip) * 5, 0, 1);
      const angle = -this.steering * (input.handbrake ? H.handbrakeAngle : H.slideAngle);
      const slide = (this.courseRate + (angle - s.slip) * 4.2 - w.y) * 9;
      const grip = (wantedYawRate(this.steering, v) - w.y) * (3 + v * 0.07);
      yaw = lerp(grip, slide, loose) * smoothstep(3, 9, travel);
    }

    // At this much grip the real load transfer would lift the inside wheels, so part of it is countered.
    const cornering = s.groundedWheels >= 3 ? clamp(this.courseRate * s.speed, -16, 16) : 0; // + = pulled left, leans right
    this.lean = damp(this.lean, cornering, 7, dt);
    // Upright: the springs do it on the ground, this does it in the air.
    const airborne = s.groundedWheels >= 3 ? 0 : 1;
    const lean = -H.mass * this.lean * H.antiRollLever;
    const right = (this.up.x * 22 - w.z * 5) * 0.35 * airborne * this.yawInertia;
    const nose = (-this.up.z * 22 - w.x * 5) * 0.8 * airborne * this.yawInertia;
    this.v.Set(this.forward.x * lean + nose, yaw * this.yawInertia, this.forward.z * lean + right);
    this.body.AddTorque(this.v);
  }

  // --- During the step ------------------------------------------------------------------------------

  private readonly onContact: CarContactHandler = (layer, car, other, carIsFirst, manifold, settings) => {
    if (layer === LAYER.ground) return;
    const n = manifold.mWorldSpaceNormal;
    const sign = carIsFirst ? 1 : -1; // from here on the normal points away from our car
    const nx = n.GetX() * sign;
    const ny = n.GetY() * sign;
    const nz = n.GetZ() * sign;
    const point = manifold.GetWorldSpaceContactPointOn1(0);
    const px = point.GetX();
    const py = point.GetY();
    const pz = point.GetZ();
    const a = car.GetLinearVelocity();
    let closing = a.GetX() * nx + a.GetY() * ny + a.GetZ() * nz;
    if (layer === LAYER.remote) {
      const b = other.GetLinearVelocity();
      closing -= b.GetX() * nx + b.GetY() * ny + b.GetZ() * nz;
      this.carHit = true;
    } else this.railHit = true;
    this.touching = true;
    settings.mCombinedRestitution = 0.08;
    if (closing <= this.hitSpeed) return;
    this.hitSpeed = closing;
    this.state.impactPoint.set(px, py, pz);
  };

  // --- After the step -------------------------------------------------------------------------------

  /**
   * Another player's car can't give way (its owner simulates it), and network corrections can shove it
   * into ours. Limits on what one step may do turn both into a bump instead of a launch.
   */
  private calmContact(): void {
    const { body, before, delta } = this;
    const lin = body.GetLinearVelocity();
    delta.set(lin.GetX(), lin.GetY(), lin.GetZ()).sub(before);
    if (this.carHit) delta.clampLength(0, MAX_CAR_KICK);
    this.v.Set(before.x + delta.x, Math.min(before.y + delta.y, Math.max(MAX_LIFT, before.y)), before.z + delta.z);
    body.SetLinearVelocity(this.v);
    const ang = body.GetAngularVelocity();
    this.v.Set(clamp(ang.GetX(), -MAX_TUMBLE, MAX_TUMBLE), clamp(ang.GetY(), -MAX_SPIN, MAX_SPIN), clamp(ang.GetZ(), -MAX_TUMBLE, MAX_TUMBLE));
    body.SetAngularVelocity(this.v);
  }

  private read(dt: number): void {
    const s = this.state;
    const p = this.body.GetPosition();
    s.position.set(p.GetX(), p.GetY(), p.GetZ());
    const q = this.body.GetRotation();
    s.quaternion.set(q.GetX(), q.GetY(), q.GetZ(), q.GetW());
    const lin = this.body.GetLinearVelocity();
    s.linearVelocity.set(lin.GetX(), lin.GetY(), lin.GetZ());
    const ang = this.body.GetAngularVelocity();
    s.angularVelocity.set(ang.GetX(), ang.GetY(), ang.GetZ());
    this.axes();
    s.yaw += angleDelta(s.yaw, Math.atan2(this.forward.x, this.forward.z)); // stays unwrapped
    s.speed = s.linearVelocity.dot(this.forward);
    const sideways = s.linearVelocity.dot(this.right);
    s.slip = Math.abs(s.speed) > 2 ? Math.atan2(sideways, Math.abs(s.speed)) : 0;

    let grounded = 0;
    for (let i = 0; i < 4; i++) {
      const wheel = this.wheels[i]!;
      const w = s.wheels[i]!;
      w.spin += wheel.GetAngularVelocity() * dt;
      w.steer = i < 2 ? -wheel.GetSteerAngle() : 0; // Jolt: + = left
      w.offsetY = clamp(this.restLength - wheel.GetSuspensionLength(), -CAR.suspension.down, CAR.suspension.up);
      w.grounded = wheel.HasContact();
      if (w.grounded) grounded++;
      const sliding = Math.abs(s.speed) + Math.abs(sideways) > 3 && w.grounded;
      const side = sliding ? Math.abs(wheel.mLateralSlip) / 0.35 : 0;
      const spin = sliding ? (Math.abs(wheel.mLongitudinalSlip) - 0.12) / 0.5 : 0;
      w.slip = clamp(Math.max(side - 0.25, spin), 0, 1);
    }
    s.groundedWheels = grounded;
    s.driftIntensity = driftIntensity(s.slip, s.speed) * (grounded > 1 ? 1 : 0);
    s.isDrifting = s.driftIntensity > (s.isDrifting ? 0.04 : 0.1);

    const engine = this.controller.GetEngine();
    s.gear = Math.abs(s.speed) < 0.3 && s.throttle === 0 ? 0 : this.gear;
    s.rpm = damp(s.rpm, clamp(engine.GetCurrentRPM(), CAR.idleRpm, CAR.maxRpm), 24, dt);

    s.impactImpulse = approach(s.impactImpulse, 0, Math.max(s.impactImpulse, 600) * 6 * dt);
    if (this.hitSpeed > IMPACT_SPEED) {
      const impulse = this.hitSpeed * H.mass;
      if (impulse > s.impactImpulse * 1.2) s.impactCount++;
      s.impactImpulse = Math.max(s.impactImpulse, impulse);
    }
    s.scraping = this.touching && Math.abs(s.speed) > 2;
    this.locate(dt);
  }

  /** Ground height below the car, and whether it still is where cars belong. */
  private locate(dt: number): void {
    const s = this.state;
    const { x, y, z } = s.position;
    if (!Number.isFinite(x + y + z + s.quaternion.w)) {
      this.lostTime = Infinity;
      return;
    }
    const hit = this.path.nearest(x, z, this.pathIndex);
    this.pathIndex = hit.index;
    s.groundY = surfaceHeight(hit.lateral);
    if (Math.abs(hit.lateral) > TRACK.railOffset + 0.5 || y < -1.5 || y > 6) this.lostTime = Infinity;
    else if (this.up.y < 0.35 || (s.groundedWheels === 0 && Math.abs(s.speed) < 1)) this.lostTime += dt; // on its roof or its side
    else this.lostTime = 0;
  }

  private updateGhost(dt: number): void {
    const s = this.state;
    if (!s.ghost) return;
    this.ghostTime -= dt;
    if (this.ghostTime > 0 || this.traffic.overlaps()) return;
    s.ghost = this.traffic.passThrough = false;
  }

  /** Chassis axes in the world. Right is local -X. */
  private axes(): void {
    const { quaternion } = this.state;
    this.forward.set(0, 0, 1).applyQuaternion(quaternion);
    this.right.set(-1, 0, 0).applyQuaternion(quaternion);
    this.up.set(0, 1, 0).applyQuaternion(quaternion);
  }

  // --- Construction ---------------------------------------------------------------------------------

  private createBody(): Jolt.Body {
    const { J } = this;
    const hull = carHull(J);
    const center = hull.GetCenterOfMass();
    const offset = new J.Vec3(-center.GetX(), H.centerOfMass.y - center.GetY(), H.centerOfMass.z - center.GetZ());
    const shape = new J.OffsetCenterOfMassShape(hull, offset);
    shape.AddRef();
    hull.Release(); // now held by `shape`
    J.destroy(offset);
    return this.world.createBody(shape, J.EMotionType_Dynamic, LAYER.car, (c) => {
      c.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
      c.mMassPropertiesOverride.mMass = H.mass;
      c.mMotionQuality = J.EMotionQuality_LinearCast; // sweeps the body, so a rail can't be stepped over
      c.mEnhancedInternalEdgeRemoval = true;
      c.mAllowSleeping = false;
      c.mFriction = 0.2;
      c.mRestitution = 0;
      c.mLinearDamping = 0; // drag is applied by hand
      c.mAngularDamping = 0.15;
      c.mMaxLinearVelocity = 130;
      c.mMaxAngularVelocity = 8;
    });
  }

  private createVehicle(): Jolt.VehicleConstraint {
    const { J, v } = this;
    const settings = new J.VehicleConstraintSettings();
    settings.mMaxPitchRollAngle = 0.5;
    const wheelbase = CAR.wheels[0].z - CAR.wheels[2].z;
    CAR.wheels.forEach((hub, i) => {
      const front = i < 2;
      const radius = front ? CAR.wheelRadiusFront : CAR.wheelRadiusRear;
      const share = (front ? H.centerOfMass.z - CAR.wheels[2].z : CAR.wheels[0].z - H.centerOfMass.z) / wheelbase / 2;
      const w = new J.WheelSettingsWV();
      v.Set(hub.x, radius + this.restLength, hub.z);
      w.mPosition = v;
      w.mRadius = radius;
      w.mWidth = 0.26;
      w.mInertia = 1.1;
      w.mAngularDamping = 0.1;
      w.mSuspensionMinLength = this.restLength - CAR.suspension.up;
      w.mSuspensionMaxLength = this.restLength + H.staticSag;
      const spring = w.mSuspensionSpring;
      const load = H.mass * share;
      const stiffness = (load * H.gravity) / H.staticSag;
      spring.mMode = J.ESpringMode_StiffnessAndDamping;
      spring.mStiffness = stiffness;
      spring.mDamping = 2 * H.dampingRatio * Math.sqrt(stiffness * load);
      w.mMaxSteerAngle = front ? H.maxWheelAngle : 0;
      w.mMaxHandBrakeTorque = front ? 0 : H.handbrakeTorque;
      w.mMaxBrakeTorque = (H.mass * H.brakeAccel * (front ? H.brakeSplitFront : 1 - H.brakeSplitFront) * radius) / 2;
      fill(w.mLateralFriction, H.lateralGrip);
      fill(w.mLongitudinalFriction, H.longitudinalGrip);
      settings.mWheels.push_back(w); // now held by the settings
    });
    const c = new J.WheeledVehicleControllerSettings();
    const { mEngine: engine, mTransmission: gearbox } = c;
    engine.mMinRPM = CAR.idleRpm;
    engine.mMaxRPM = CAR.maxRpm;
    engine.mMaxTorque = H.power / ((CAR.redlineRpm * 0.9 * Math.PI) / 30);
    engine.mInertia = 0.25;
    engine.mNormalizedTorque.Clear();
    for (const [x, y] of [[0, 0.8], [0.35, 1], [0.86, 1], [1, 0.82]] as const) engine.mNormalizedTorque.AddPoint(x, y);
    gearbox.mMode = J.ETransmissionMode_Manual; // see `shift`
    gearbox.mGearRatios.clear();
    for (const g of gearRatios()) gearbox.mGearRatios.push_back(g);
    gearbox.mReverseGearRatios.clear();
    gearbox.mReverseGearRatios.push_back(-gearRatios()[0]!);
    gearbox.mClutchStrength = 50;
    c.mDifferentials.clear();
    for (const left of [0, 2]) {
      const d = new J.VehicleDifferentialSettings();
      d.mLeftWheel = left;
      d.mRightWheel = left + 1;
      d.mDifferentialRatio = 1; // already part of the gear ratios
      d.mEngineTorqueRatio = left === 0 ? H.driveSplitFront : 1 - H.driveSplitFront;
      c.mDifferentials.push_back(d);
      J.destroy(d);
    }
    settings.mController = c;

    const constraint = new J.VehicleConstraint(this.body, settings);
    constraint.SetVehicleCollisionTester(new J.VehicleCollisionTesterRay(LAYER.wheel));
    J.destroy(settings);
    return constraint;
  }

  /** Runs for every wheel in every collision pass, so it must not allocate. */
  private createTireCallback(): Jolt.WheeledVehicleControllerCallbacksJS {
    const { J } = this;
    const callbacks = new J.WheeledVehicleControllerCallbacksJS();
    callbacks.OnTireMaxImpulseCallback = (wheel, out, load, longitudinal, lateral) => {
      const result = J.wrapPointer(out, J.TireMaxImpulseCallbackResult);
      result.mLongitudinalImpulse = longitudinal * load;
      result.mLateralImpulse = lateral * load * (wheel < 2 ? 1 : this.rearGrip);
    };
    callbacks.SetWheeledVehicleController(this.controller);
    return callbacks;
  }
}

/** Jolt multiplies tyre and road grip and takes the root, so the tyre table goes in squared. */
const fill = (curve: Jolt.LinearCurve, points: readonly (readonly [number, number])[]): void => {
  curve.Clear();
  points.forEach(([x, y], i) => {
    const [x0, y0] = points[i - 1] ?? [x, y];
    for (let k = 1; k <= 4; k++) if (i > 0) curve.AddPoint(x0 + ((x - x0) * k) / 4, (y0 + ((y - y0) * k) / 4) ** 2);
    if (i === 0) curve.AddPoint(x, y * y);
  });
};
