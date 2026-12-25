import type Jolt from 'jolt-physics/wasm';
import type { TerrainField } from '@/world/TerrainField';
import type { TrackPath } from '@/world/TrackPath';
import { meshShape, railSweeps, roadSweep, terrainShape, vergeSweeps } from './colliders';
import type { JoltModule } from './loadJolt';

/** Who touches whom is decided by these alone. WHEEL is what the tyres probe with: ground only, or they would climb rails and cars. */
export const LAYER = { ground: 0, rail: 1, car: 2, remote: 3, ghost: 4, wheel: 5 } as const;
const LAYER_COUNT = 6;
const HITS = [[LAYER.car, LAYER.ground], [LAYER.car, LAYER.rail], [LAYER.car, LAYER.remote], [LAYER.wheel, LAYER.ground]] as const;

/** Two collision passes per 60 Hz step: at 100 m/s that is 0.8 m of travel between checks. */
const COLLISION_STEPS = 2;

/**
 * A contact between the player's car body and something else. The manifold normal points from the first
 * body to the second. Called while Jolt is solving: read the bodies, but never move them from here.
 */
export type CarContactHandler = (
  layer: number, car: Jolt.Body, other: Jolt.Body, carIsFirst: boolean, manifold: Jolt.ContactManifold, settings: Jolt.ContactSettings,
) => void;

/** The Jolt world with the circuit in it. One per game; cars come and go. */
export class PhysicsWorld {
  readonly system: Jolt.PhysicsSystem;
  readonly bodies: Jolt.BodyInterface;
  onCarContact: CarContactHandler | null = null;
  private readonly jolt: Jolt.JoltInterface;
  private readonly listener: Jolt.ContactListenerJS;
  private readonly statics: Jolt.Body[] = [];

  constructor(readonly J: JoltModule, path: TrackPath, terrain: TerrainField | null) {
    this.jolt = createInterface(J);
    this.system = this.jolt.GetPhysicsSystem();
    this.bodies = this.system.GetBodyInterface();
    this.addStatic(meshShape(J, [roadSweep(path)]), LAYER.ground, 1);
    this.addStatic(meshShape(J, vergeSweeps(path)), LAYER.ground, 0.72); // dust: less grip
    this.addStatic(meshShape(J, railSweeps(path)), LAYER.rail, 0.2);
    if (terrain) this.addStatic(terrainShape(J, terrain), LAYER.ground, 0.6);
    this.system.OptimizeBroadPhase();
    this.listener = this.createListener();
    this.system.SetContactListener(this.listener);
  }

  get bodyCount(): number {
    return this.system.GetNumBodies();
  }

  step(dt: number): void {
    this.jolt.Step(dt, COLLISION_STEPS);
  }

  /** Takes over the caller's reference to `shape`. */
  createBody(shape: Jolt.Shape, motion: Jolt.EMotionType, layer: number, configure?: (s: Jolt.BodyCreationSettings) => void): Jolt.Body {
    const { J } = this;
    const position = new J.RVec3(0, 0, 0);
    const rotation = new J.Quat(0, 0, 0, 1);
    const settings = new J.BodyCreationSettings(shape, position, rotation, motion, layer);
    configure?.(settings);
    const body = this.bodies.CreateBody(settings);
    shape.Release();
    for (const o of [position, rotation, settings]) J.destroy(o);
    this.bodies.AddBody(body.GetID(), motion === J.EMotionType_Static ? J.EActivation_DontActivate : J.EActivation_Activate);
    return body;
  }

  destroyBody(body: Jolt.Body): void {
    const id = body.GetID();
    this.bodies.RemoveBody(id);
    this.bodies.DestroyBody(id);
  }

  /** Bodies and constraints others added must be gone by now. */
  dispose(): void {
    for (const body of this.statics) this.destroyBody(body);
    this.statics.length = 0;
    this.onCarContact = null;
    this.J.destroy(this.jolt);
    this.J.destroy(this.listener);
  }

  private addStatic(shape: Jolt.Shape, layer: number, friction: number): void {
    this.statics.push(this.createBody(shape, this.J.EMotionType_Static, layer, (s) => {
      s.mFriction = friction;
      s.mRestitution = 0;
    }));
  }

  private createListener(): Jolt.ContactListenerJS {
    const { J } = this;
    const listener = new J.ContactListenerJS();
    const touch = (b1: number, b2: number, m: number, s: number): void => {
      if (!this.onCarContact) return;
      const first = J.wrapPointer(b1, J.Body);
      const second = J.wrapPointer(b2, J.Body);
      const carIsFirst = first.GetObjectLayer() === LAYER.car;
      const other = carIsFirst ? second : first;
      this.onCarContact(other.GetObjectLayer(), carIsFirst ? first : second, other, carIsFirst, J.wrapPointer(m, J.ContactManifold), J.wrapPointer(s, J.ContactSettings));
    };
    listener.OnContactAdded = touch;
    listener.OnContactPersisted = touch;
    listener.OnContactRemoved = () => {}; // Jolt calls all four, so all four must exist
    listener.OnContactValidate = () => J.ValidateResult_AcceptAllContactsForThisBodyPair;
    return listener;
  }
}

const createInterface = (J: JoltModule): Jolt.JoltInterface => {
  const pairs = new J.ObjectLayerPairFilterTable(LAYER_COUNT);
  for (const [a, b] of HITS) pairs.EnableCollision(a, b);
  const broad = new J.BroadPhaseLayerInterfaceTable(LAYER_COUNT, 2);
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    const to = new J.BroadPhaseLayer(layer <= LAYER.rail ? 0 : 1); // still or moving
    broad.MapObjectToBroadPhaseLayer(layer, to);
    J.destroy(to);
  }
  const settings = new J.JoltSettings();
  settings.mObjectLayerPairFilter = pairs;
  settings.mBroadPhaseLayerInterface = broad;
  settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(broad, 2, pairs, LAYER_COUNT);
  settings.mMaxBodies = 64;
  settings.mMaxBodyPairs = 256;
  settings.mMaxContactConstraints = 256;
  const jolt = new J.JoltInterface(settings); // now owns the three filters
  J.destroy(settings);
  return jolt;
};
