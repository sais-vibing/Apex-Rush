import { Matrix4, Scene, Vector3, type Object3D, type Texture } from 'three';
import { AudioEngine, type Hearing } from '@/audio/AudioEngine';
import { RaceCues } from '@/audio/RaceCues';
import { CameraDirector } from '@/camera/CameraDirector';
import { CarEffects } from '@/fx/CarEffects';
import { Particles } from '@/fx/Particles';
import { InputManager, type InputAction } from '@/input/InputManager';
import { TouchControls } from '@/input/TouchControls';
import { fetchLanIp, fetchPublicOrigin, inviteUrl, isLoopback, reachOf } from '@/net/invite';
import { MAX_PLAYERS, SEND_EVERY_STEPS, type CarPacket, type Profile } from '@/net/protocol';
import { RemoteCars } from '@/net/RemoteCars';
import type { JoltModule } from '@/physics/loadJolt';
import { countdownLabel } from '@/race/countdown';
import { isDriving } from '@/race/phase';
import { positionOf, type Runner } from '@/race/ranking';
import { Session } from '@/race/Session';
import { LAYER, setLayer } from '@/render/layers';
import { PuddleReflection } from '@/render/PuddleReflection';
import { RearView } from '@/render/RearView';
import { RenderPipeline } from '@/render/RenderPipeline';
import { clock } from '@/render/shaders';
import { createShadowVariants } from '@/render/shadowVariants';
import { Hud, type RaceInfo } from '@/ui/Hud';
import { Menus } from '@/ui/Menus';
import { Nametags } from '@/ui/Nametags';
import { Toasts } from '@/ui/Toasts';
import { CarModel } from '@/vehicle/CarModel';
import { Cockpit } from '@/vehicle/Cockpit';
import { JoltVehicleController } from '@/vehicle/JoltVehicleController';
import { MockVehicleController } from '@/vehicle/MockVehicleController';
import { PAINTS } from '@/vehicle/paints';
import { neutralInput, VehicleState, type IVehicleController } from '@/vehicle/types';
import { gridSlot, type GridSlot } from '@/world/grid';
import { LapTimer } from '@/world/LapTimer';
import { Puddles } from '@/world/Puddles';
import { createScenery, type Scenery } from '@/world/Scenery';
import { createEnvironment, createSky } from '@/world/Sky';
import { SunLight } from '@/world/SunLight';
import { Terrain } from '@/world/Terrain';
import { TerrainField } from '@/world/TerrainField';
import { createTrack } from '@/world/Track';
import { TrackPath } from '@/world/TrackPath';
import { createTrackside } from '@/world/Trackside';
import { GHOST_SECONDS, QUALITY, type Quality } from './config';
import { Loop } from './Loop';
import { browserStore, saveProfile, saveSettings, type Settings } from './settings';

const NOMINAL_STEP_MS = 1000 / 60;
const OWN_TAG = 0; // server ids start at 1
const INVITE_CHECK_MS = 4000;

export interface GameElements {
  canvas: HTMLCanvasElement;
  hud: HTMLElement;
  tags: HTMLElement;
  touch: HTMLElement;
  ui: HTMLElement;
  toasts: HTMLElement;
}

export interface GameOptions {
  quality: Quality;
  settings: Settings;
  profile: Profile;
  /** Room code from the link the player opened, or ''. */
  invitedTo: string;
  /** The physics engine on its way, or null to stay on the simple stand-in (`?physics=mock`). */
  physics: Promise<JoltModule> | null;
}

/** Composition root: owns every system and the order they run in. Race rules live in Session. */
export class Game {
  readonly scene = new Scene();
  readonly path = new TrackPath();
  readonly laps = new LapTimer(this.path);
  readonly remotes = new RemoteCars(this.scene, this.path);
  readonly session: Session;
  readonly director: CameraDirector;
  readonly pipeline: RenderPipeline;
  readonly hud: Hud;
  readonly audio = new AudioEngine();
  /** Interpolated state for the current frame. Views read this, never the live physics state. */
  readonly view = new VehicleState();
  paused = false;
  /** The stand-in parks the car in the menu until the real physics has loaded. */
  vehicle: IVehicleController = new MockVehicleController(this.path);
  private readonly terrain = new TerrainField(this.path);
  private disposed = false;
  private readonly previous = new VehicleState();
  private readonly car: CarModel;
  private readonly cockpit = new Cockpit();
  private readonly sun: SunLight;
  private readonly scenery: Scenery;
  private readonly particles: Particles;
  private readonly effects = new CarEffects();
  private readonly rearView: RearView;
  private readonly puddles: Puddles;
  private readonly reflection: PuddleReflection;
  private readonly input: InputManager;
  private readonly menus: Menus;
  private readonly nametags: Nametags;
  private readonly toasts: Toasts;
  private readonly cues = new RaceCues();
  private readonly loop: Loop;
  private readonly observer: ResizeObserver;
  /** World to the reflection picture. The reflection writes it, the puddles' shader reads it. */
  private readonly mirrorMatrix = new Matrix4();
  private readonly idle = neutralInput();
  /** What the sound needs to know, rewritten every frame. */
  private readonly hearing: { -readonly [K in keyof Hearing]: Hearing[K] };
  private readonly packet: CarPacket = { t: 0, x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, speed: 0, steer: 0, braking: false, nitro: false, ghost: false, lap: 1, progress: 0 };
  private readonly me: { id: number; progress: number; finishTime: number } = { id: 0, progress: 0, finishTime: Infinity };
  private readonly runners: Runner[] = [];
  private readonly race: RaceInfo = { laps: null, position: 1, cars: 1, label: '' };
  private profile: Profile;
  private settings: Settings;
  private quality: Quality;
  private pathIndex = -1;
  private steps = 0;
  private pausedAt = 0;
  private time = 0;
  private inviteFor = '';
  private invited = '';
  private inviteTimer = 0;
  private lastPhase = '';

  constructor(el: GameElements, { quality, settings, profile, invitedTo, physics }: GameOptions) {
    this.quality = quality;
    this.settings = settings;
    this.profile = profile;
    this.car = new CarModel(profile.paint, profile.name);
    this.nametags = new Nametags(el.tags);
    this.toasts = new Toasts(el.toasts);
    this.hud = new Hud(el.hud, this.path, {
      pause: () => this.togglePause(),
      camera: () => this.onAction('toggleCamera'),
      mute: () => this.onAction('mute'),
      invite: () => this.menus.toggleInvite(),
    });
    this.director = new CameraDirector((mode) => {
      this.car.setCockpitView(mode === 'cockpit');
      this.cockpit.setVisible(mode === 'cockpit');
      this.rearView.setOn(mode === 'cockpit');
      this.hud.setMode(mode);
    });
    this.hearing = { car: this.view, rivals: this.remotes.cars, ear: this.director.camera.position, right: new Vector3(), cockpit: false, world: 0, menu: true };
    this.rearView = new RearView(quality.mirror, (texture) => this.cockpit.setMirror(texture));
    this.pipeline = new RenderPipeline(el.canvas, this.scene, this.director.camera, quality);

    this.scene.environment = createEnvironment(this.pipeline.renderer);
    this.scene.environmentIntensity = 0.85;
    this.sun = new SunLight(this.scene, quality);
    new Terrain(this.scene, this.terrain, quality);
    this.scenery = createScenery(this.path, this.terrain, quality);
    this.scene.add(createSky(), createTrack(this.path, quality), this.scenery.group, createTrackside(this.path, this.terrain, quality));
    this.car.addTo(this.scene);
    this.car.root.add(setLayer(this.cockpit.root, LAYER.view));
    this.scenery.shafts.visible = quality.lightShafts;
    this.particles = new Particles(quality.particles);
    this.scene.add(this.particles.mesh);
    this.puddles = new Puddles(this.path, this.mirrorMatrix);
    this.scene.add(this.puddles.mesh);
    this.reflection = new PuddleReflection(this.director.camera, quality.puddles, this.mirrorMatrix, this.puddles.sight.any, (t) => this.showReflection(t));
    this.pipeline.extraViews.push(this.reflection, this.rearView);

    this.input = new InputManager(this.onAction);
    const touch = new TouchControls(el.touch, this.input.touch);
    this.input.onRelease = () => touch.release();
    this.session = new Session(this.path, this.remotes, {
      changed: () => this.refresh(),
      pinged: () => {
        this.menus.setPings(this.session.pings);
        this.hud.setPing(this.session.pings.get(this.session.myId) ?? null);
      },
      placed: (slot) => this.place(slot),
      notice: (text) => this.toasts.show(text),
      failed: (reason, code) => {
        if (code === null) setRoomParam(null); // or a reload would offer the dead room again
        this.menus.fail(reason, code);
      },
    });
    this.menus = new Menus(el.ui, {
      profile: (p) => {
        this.profile = p;
        saveProfile(browserStore(), p);
        this.car.setIdentity(p.paint, p.name);
      },
      host: () => this.session.connect(null, this.profile),
      join: (code) => this.session.connect(code, this.profile),
      solo: () => this.session.startSolo(),
      resume: () => this.setPaused(false),
      resetCar: () => {
        this.resetCar();
        this.setPaused(false);
      },
      exitToLobby: () => this.session.backToLobby(),
      exitToMenu: () => this.session.leave(),
      settings: (s) => this.applySettings(s),
      ready: (on) => this.session.send({ type: 'ready', ready: on }),
      laps: (n) => this.session.send({ type: 'laps', laps: n }),
      start: () => this.session.send({ type: 'start' }),
    }, profile, settings, quality.name, invitedTo);

    this.loop = new Loop(this.step, this.render, () => this.input.poll());
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(document.documentElement);
    this.resize();
    this.applyLiveSettings();
    this.place(gridSlot(this.path, 0));
    this.refresh();
    this.warmUp();
    if (physics) void this.usePhysics(physics);
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.disposed = true;
    this.loop.stop();
    this.observer.disconnect();
    this.input.dispose();
    this.audio.dispose();
    this.session.leave();
    this.vehicle.dispose();
    this.pipeline.renderer.dispose();
  }

  togglePause(): void {
    if (this.menus.escape()) return;
    this.setPaused(!this.paused);
  }

  // --- Setup ------------------------------------------------------------------------------------

  /** Racing stays locked in the menu until this settles, so the controller is never swapped under a moving car. */
  private async usePhysics(loading: Promise<JoltModule>): Promise<void> {
    this.menus.setLoading(true);
    try {
      const jolt = await loading;
      if (this.disposed) return;
      const vehicle = new JoltVehicleController(jolt, this.path, this.terrain);
      this.vehicle.dispose();
      this.vehicle = vehicle;
      this.remotes.traffic = vehicle.traffic;
      this.place(gridSlot(this.path, 0));
    } catch (error) {
      console.error(error);
      // Too little memory on a phone, or no download. The stand-in is enough to race with friends.
      this.menus.say("The physics engine didn't load, so cars will drive through each other. Reload to try again.");
      this.toasts.show('Simple physics on this device. You can still race.', 6000);
    }
    this.menus.setLoading(false);
  }

  /**
   * Draws everything once, on or off screen, through every view. Shaders compile and buffers upload here
   * instead of stalling the first frame that needs them.
   */
  private warmUp(): void {
    const { view, scene } = this;
    const hidden: Object3D[] = [];
    const culled: Object3D[] = [];
    const shadows = createShadowVariants();
    scene.add(shadows.group);
    this.cockpit.setMirror(null); // both kinds of mirror glass
    view.ghost = view.nitroActive = true;
    for (let pass = 0; pass < 2; pass++) {
      this.car.update(view, 0, 0);
      scene.traverse((o) => {
        if (!o.visible) hidden.push(o);
        if (o.frustumCulled) culled.push(o);
        o.visible = true;
        o.frustumCulled = false;
      });
      this.rearView.setOn(true);
      this.pipeline.render(0);
      if (pass === 0) this.rearView.setSize(this.quality.mirror); // shows the live picture again
      view.ghost = view.nitroActive = false;
    }
    shadows.dispose();
    for (const o of hidden) o.visible = false;
    for (const o of culled) o.frustumCulled = true;
    this.rearView.setOn(this.director.mode === 'cockpit');
    this.car.update(view, 0, 0);
  }

  // --- State ------------------------------------------------------------------------------------

  private setPaused(on: boolean): void {
    if (on === this.paused || (on && !isDriving(this.session.phase))) return;
    this.paused = on;
    if (this.session.solo) {
      const now = performance.now();
      if (on) this.pausedAt = now;
      else this.session.shiftClock(now - this.pausedAt);
      this.previous.copy(this.vehicle.state); // hold the car still instead of blending between two steps
    }
    this.refresh();
  }

  /** Solo pause stops the world. In a room only this player's controls stop. */
  private get frozen(): boolean {
    const { phase } = this.session;
    return phase === 'menu' || phase === 'lobby' || (this.paused && this.session.solo);
  }

  /** Brings camera, controls and menus in line after anything about the session changed. */
  private refresh(): void {
    const { session } = this;
    const { phase, room } = session;
    if (phase !== this.lastPhase) {
      const driving = isDriving(phase);
      if (!driving || !isDriving(this.lastPhase as typeof phase)) this.paused = false;
      if (driving && this.director.mode === 'orbit') this.director.drive(this.view);
      else if (!driving) this.director.set('orbit', this.view);
      if (phase === 'menu' || phase === 'lobby') this.nametags.clear();
      if (driving) (document.activeElement as HTMLElement | null)?.blur();
      document.documentElement.dataset.phase = phase;
      this.lastPhase = phase;
    }
    this.input.setActive(isDriving(phase) && !this.paused);
    // The server may have changed the name to keep it unique in the room.
    this.car.setIdentity(this.profile.paint, session.myName ?? this.profile.name);
    this.showRoom(room?.code ?? '');
    this.menus.render({ phase, paused: this.paused, connecting: session.connecting, room, myId: session.myId, results: session.results });
  }

  /** Invite link, QR code and address bar for a room. The address makes a reload come back to it. */
  private showRoom(code: string): void {
    if (code === this.inviteFor) return;
    this.inviteFor = code;
    this.hud.setRoom(code || null, null);
    setRoomParam(code || null);
    window.clearInterval(this.inviteTimer);
    this.invited = '';
    if (!code) return this.hud.setPing(null);
    void this.buildInvite(code);
    // On this computer or the Wi-Fi, a public address may still come or change. A public page has its address already.
    if (reachOf(window.location.origin) !== 'internet') this.inviteTimer = window.setInterval(() => {
      if (!isDriving(this.session.phase) && !document.hidden) void this.buildInvite(code);
    }, INVITE_CHECK_MS);
  }

  private async buildInvite(code: string): Promise<void> {
    const local = isLoopback(window.location.hostname);
    const [ip, publicUrl, { default: QRCode }] = await Promise.all([local ? fetchLanIp() : null, fetchPublicOrigin(), import('qrcode')]);
    const url = inviteUrl(window.location, ip, code, publicUrl);
    if (this.inviteFor !== code || this.invited === url) return; // left meanwhile, or nothing new
    this.invited = url;
    const svg = (margin: number): Promise<string> => QRCode.toString(url, { type: 'svg', margin, errorCorrectionLevel: 'M' });
    const [qr, mini] = await Promise.all([svg(3), svg(1)]);
    if (this.invited !== url) return; // out of date meanwhile
    this.menus.setInvite({ url, qr, reach: reachOf(url) });
    this.hud.setRoom(code, mini);
  }

  private applySettings(s: Settings): void {
    const chosen = s.quality !== this.settings.quality; // a slider must not undo `?q=`
    this.settings = s;
    saveSettings(browserStore(), s);
    this.applyLiveSettings();
    const quality = s.quality && QUALITY[s.quality];
    if (!chosen || !quality || quality === this.quality) return;
    this.quality = quality;
    this.pipeline.setQuality(quality);
    this.sun.setQuality(quality);
    this.particles.setLimit(quality.particles);
    this.scenery.shafts.visible = quality.lightShafts;
    this.rearView.setSize(quality.mirror);
    this.reflection.setSize(quality.puddles);
    this.warmUp();
  }

  /** No reflection, no puddles: on the low setting the road is dry. */
  private showReflection(texture: Texture | null): void {
    this.puddles.setReflection(texture);
    this.puddles.mesh.visible = texture !== null;
  }

  private applyLiveSettings(): void {
    this.director.fov = this.settings.fov;
    this.input.steerRate = this.settings.steering;
    this.input.stickDeadzone = this.settings.deadzone;
    this.hud.setShowFps(this.settings.showFps);
    this.hud.setMuted(this.settings.muted);
    this.audio.setVolume(this.settings.volume, this.settings.muted);
  }

  // --- Car --------------------------------------------------------------------------------------

  private place(slot: GridSlot): void {
    this.vehicle.reset(slot.x, slot.z, slot.yaw, this.session.phase === 'countdown' ? this.ghostTime : 0);
    this.laps.reset(slot.s);
    this.particles.clear(); // a new start or back in the menu
    this.cues.reset();
    this.snapView();
  }

  /** Nobody to pass through when driving alone. */
  private get ghostTime(): number {
    return this.session.solo ? 0 : GHOST_SECONDS;
  }

  /** Back to the middle of the road where the car is, keeping laps and boost. */
  resetCar(): void {
    if (this.session.phase === 'racing') this.recover();
  }

  private recover(): void {
    const { state } = this.vehicle;
    const { nitro } = state;
    // The last good place, since a lost car's position may be anything. -1 right after another reset.
    const index = this.pathIndex >= 0 ? this.pathIndex : this.path.nearest(state.position.x, state.position.z).index;
    this.vehicle.reset(this.path.x[index]!, this.path.z[index]!, this.path.yawAt(index), this.ghostTime);
    state.nitro = nitro; // or R would be a free refill
    this.snapView();
  }

  private snapView(): void {
    this.previous.copy(this.vehicle.state);
    this.view.copy(this.vehicle.state);
    this.pathIndex = -1;
    this.effects.reset();
    this.audio.reset();
    this.director.set(this.director.mode, this.view);
  }

  private readonly onAction = (action: InputAction): void => {
    switch (action) {
      case 'pause': return this.togglePause();
      case 'toggleCamera': return this.director.toggle(this.view);
      case 'reset': return this.resetCar();
      case 'mute': return this.toggleMute();
    }
  };

  private toggleMute(): void {
    if (this.audio.blocked) return; // this key press has just let the sound start
    const muted = !this.settings.muted;
    this.menus.setMuted(muted);
    this.applySettings({ ...this.settings, muted });
  }

  // --- Frame ------------------------------------------------------------------------------------

  /** Fixed rate. Simulation only: nothing here may touch the scene graph. */
  readonly step = (dt: number, at: number): void => {
    if (this.frozen) return;
    const { session, vehicle, laps } = this;
    const { state } = vehicle;
    this.previous.copy(state);
    const racing = session.phase === 'racing';
    // Held on the grid until GO, and rolled to a stop after the flag.
    this.idle.brake = session.phase === 'finished' && state.speed > 1 ? 0.6 : 0;
    this.remotes.simulate(at, dt);
    vehicle.step(racing && !this.paused ? this.input.sample() : this.idle, dt);
    if (vehicle.lost) return; // `render` puts it back on the road
    const hit = this.path.nearest(state.position.x, state.position.z, this.pathIndex);
    this.pathIndex = hit.index;
    if (racing) {
      laps.update(hit.s, dt);
      if (session.laps !== null && laps.completed >= session.laps) session.finish(performance.now(), laps.best);
    }
    if (++this.steps % SEND_EVERY_STEPS === 0 && !session.solo) this.sendCar();
  };

  private sendCar(): void {
    const { position: p, quaternion: q, speed, steer, brake, handbrake, nitroActive, ghost } = this.vehicle.state;
    const k = this.packet;
    k.t = this.steps * NOMINAL_STEP_MS;
    k.x = p.x;
    k.y = p.y;
    k.z = p.z;
    k.qx = q.x;
    k.qy = q.y;
    k.qz = q.z;
    k.qw = q.w;
    k.speed = speed;
    k.steer = steer;
    k.braking = brake > 0.05 || handbrake;
    k.nitro = nitroActive;
    k.ghost = ghost;
    k.lap = this.laps.lap;
    k.progress = this.laps.distance;
    this.session.sendCar(k);
  }

  /** Once per display frame. */
  readonly render = (alpha: number, dt: number, now: number): void => {
    this.time += dt;
    if (!this.paused || !this.session.solo) this.session.tick(now);
    if (this.vehicle.lost) this.recover();
    const s = this.view.interpolate(this.previous, this.vehicle.state, alpha);
    this.car.update(s, this.time, dt);
    this.cockpit.update(s);
    this.remotes.update(now, this.time, dt);
    this.sun.follow(s.position, s.yaw, this.pipeline.frame);
    this.rearView.follow(s);
    this.director.update(s, this.time, dt);
    if (!this.frozen) this.updateEffects(s, dt);
    if (!this.frozen) this.updateRace(s, now, dt);
    this.updateSound(dt);
    this.hud.update(s, this.laps, this.race, dt);
    this.pipeline.render(dt);
  };

  /** Runs on its own clock, which stops with the world: smoke must not drift on while paused. */
  private updateEffects(s: VehicleState, dt: number): void {
    const { particles, path } = this;
    const eye = this.director.camera.position;
    clock[0]! += dt;
    this.effects.update(s, path, eye, dt, particles, this.audio);
    for (const car of this.remotes.cars.values()) car.effects.update(car.state, path, eye, dt, particles);
    particles.flush();
  }

  /** Runs in every phase, because the sound has to fade out when the world stops. */
  private updateSound(dt: number): void {
    const { hearing: h, director } = this;
    const { phase } = this.session;
    h.right.setFromMatrixColumn(director.camera.matrixWorld, 0);
    h.cockpit = director.mode === 'cockpit';
    h.world = this.frozen ? 0 : phase === 'finished' ? 0.4 : 1;
    h.menu = phase === 'menu';
    this.audio.update(h, dt);
    this.hud.setSoundBlocked(this.audio.blocked);
  }

  /** Positions, name tags, rivals on the map and the start lights. */
  private updateRace(s: VehicleState, now: number, dt: number): void {
    const { session, me, runners, race } = this;
    const cars = this.remotes.cars;
    me.id = session.myId;
    me.progress = this.laps.distance;
    me.finishTime = session.finishTime;
    runners.length = 0;
    runners.push(me);
    for (const car of cars.values()) runners.push(car);

    race.laps = session.laps;
    race.cars = runners.length;
    race.position = positionOf(me, runners);
    race.label = countdownLabel(session.goAt - now);
    const cue = this.cues.update(race.label, this.laps.completed, session.phase);
    if (cue) this.audio.cue(cue);

    const { camera, mode } = this.director;
    this.nametags.begin();
    let slot = 0;
    for (const car of cars.values()) {
      this.nametags.place(car.id, car.name, positionOf(car, runners), car.state.position, camera);
      this.hud.rival(slot++, car.state.position, PAINTS[car.paint].swatch);
    }
    for (; slot < MAX_PLAYERS - 1; slot++) this.hud.rival(slot, null, '');
    if (this.settings.ownNametag && mode !== 'cockpit' && session.phase !== 'countdown') { // the digits go there
      this.nametags.place(OWN_TAG, session.myName ?? this.profile.name, session.solo ? 0 : race.position, s.position, camera);
    }
    this.nametags.end(dt);
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = document.documentElement;
    if (!w || !h) return;
    this.pipeline.resize(w, h);
    this.director.resize(w / h);
    this.nametags.resize(w, h);
  }
}

const setRoomParam = (code: string | null): void => {
  const url = new URL(window.location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  window.history.replaceState(null, '', url);
};
