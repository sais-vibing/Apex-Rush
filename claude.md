# Apex Rush: Master Blueprint

Multiplayer browser supercar racer. 60 FPS, chase and cockpit views, join by QR code or link.

## Session protocol (read first)

The user runs `/clear` about every 2 prompts. Continuity lives in these files, not in the chat.

1. **Start of session:** read this file, then `memory.md`. If the user pastes a Context Connector packet, trust the files on disk where they disagree.
   **Starting a phase:** read the matching section of `docs/brief.md` (exact effect specs, controls, networking) and view the relevant image in `docs/reference/`.
2. **During work:** keep `memory.md` current (sprint, what was tested, bugs, files and line counts). Change this file only when architecture, contracts, features or backlog change.
3. **End of EVERY response:** output one fenced code block starting `<!-- CONTEXT CONNECTOR STATE PACKET vX.Y -->` containing the phase, active files, exact code status, next 3 steps and the full `memory.md` summary. Bump Y per response and X per phase.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Room server (127.0.0.1:5174) and Vite together. http://localhost:5173, and phones on the same Wi-Fi via this PC's address |
| `npm run build` then `npm run start` | Production: game, `/ws` and `/api` on one port, http://localhost:3000 (`PORT` overrides, `PUBLIC_URL=https://...` goes into invites, `FORCE_HTTPS=0` turns off the http to https redirect) |
| `npm run online` | The same, plus a free Cloudflare tunnel: prints an https address anyone can join from. Builds when needed, takes the next free port when 3000 is busy |
| `docker build -t apex-rush .` | Image with only `dist`, `server`, `protocol.ts` and `ws`. Guide: `docs/play-with-friends.md` |
| `npm run typecheck` / `npm test` / `npm run build` | Run all three before calling anything done |

URL flags: `?room=CODE` opens the join prompt. `?physics=mock` swaps Jolt for the simple stand-in (no contact between cars). `?q=high`, `?q=medium`, `?q=low` beat the saved setting (default is low on touch devices). `?car=glb` demands `public/models/supercar.glb`, `?car=code` ignores it. Dev builds expose `window.__game`.

Two players on one PC: use two windows, not two tabs (a hidden tab stops sending, so the server removes it from the race after 12 s). Make one private, since windows share the saved name.

## World convention (do not break)

- Metres, seconds, radians, +Y up. **Vehicle forward is local +Z, so its right is -X and its left is +X.**
- Positive yaw turns left. `input.steer` and `wheel.steer` are **+ = right**. Lateral track offset is **+ = right of travel**.
- Left-hand drive: the driver sits at +X.
- `VehicleState.position` is the ground point under the chassis centre, not the centre of mass.

## Architecture

```
server/                      Node runs these .ts files directly: erasable syntax only, relative imports end in .ts
  index.ts                   entry, ports, --serve
  app.ts                     http + ws, static files, /api/lan-info, /api/public-origin, /api/health, caching, gzip, heartbeat
  origin.ts                  who counts as local, who is behind a proxy, public address, http to https
  Gate.ts                    connection limits per visitor and in total   (no sockets, time is passed in)
  RoomHub.ts                 connections <-> rooms, validation, rate limit   (no sockets, tested directly)
  Room.ts                    lobby, countdown, results, host migration       (no timers, time is passed in)
  lan.ts                     picks the Wi-Fi address
scripts/                     run on this PC only, never in the Docker image. Same rules as server/
  online.ts                  `npm run online`: build, server in this process, tunnel, retries, Ctrl+C
  tunnel.ts                  find or download cloudflared, one tunnel, check that it is reachable
src/
  main.ts                    boot, font preload, error message
  core/     Game.ts          composition root, system order
            Loop.ts  config.ts  math.ts
            settings.ts      settings and profile, localStorage        async.ts  inTime (timeout)
  race/     Session.ts       phases, room connection, countdown clock, results. No DOM, no rendering
            phase.ts  ranking.ts  countdown.ts
  net/      protocol.ts      messages, limits, validation. Shared with server/, so NO imports in it
            RoomClient.ts    one WebSocket    SnapshotBuffer.ts  interpolation
            RemoteCars.ts    opponents        invite.ts          link, LAN address, copy
  vehicle/  types.ts         VehicleInput, VehicleState, IVehicleController  <- physics seam
            JoltVehicleController.ts   the player's car on Jolt, plus arcade assists
            handling.ts      every tuning number, the pure handling functions, and `Pedals`
            MockVehicleController.ts   stand-in: shown while the WASM loads, `?physics=mock`, load failure
            carBody.ts       lofted body      carParts.ts  shared geometry, merged per material
            CarModel.ts      one car: paint, number plate, lights      paints.ts
            Cockpit.ts       interior, gauges, hands  GlyphReadout.ts  baked digit atlas
            occlusion.ts     ambient occlusion baked into vertices
  physics/  loadJolt.ts      lazy WASM load, browser only      PhysicsWorld.ts  layers, static bodies, contacts
            colliders.ts     road, verge, rail, terrain shapes  carHull.ts  convex body
            Traffic.ts       other cars as kinematic bodies, ghosting
            glbCar.ts        optional Blender car -> the same CarParts (docs/blender-export.md)
  audio/    AudioEngine.ts   context, unlock, mute, mix  CarVoice.ts  engine, tyres, wind, nitro of the player
            Rivals.ts        3 closest cars, panned          Shots.ts  8 channels for one-shot sounds
            RaceCues.ts      beeps, lap chime, finish        mix.ts  telemetry -> levels, pure
            synth.ts         waves and baked shots, pure     nodes.ts  Glide and small helpers
  camera/   CameraDirector.ts  one camera, ChaseRig + CockpitRig + OrbitRig (menus)
  render/   RenderPipeline.ts  HDR composer         ResolutionGovernor.ts  adaptive resolution
            shaders.ts       EVERY change to three.js' own shaders (cascades, fog, FOLIAGE, RIM_LIGHT, VERTEX_AO, SWAY, CROWD)
            layers.ts        which passes draw an object    offscreen.ts  extra views, drawn before the main picture
            shadowVariants.ts  warms up three's shared shadow shader
            RearView.ts      live mirrors                   PuddleReflection.ts  planar reflection
  fx/       Particles.ts     one pool, one draw call        CarEffects.ts  VehicleState -> smoke, dust, sparks, flames, and the same triggers for sound
  world/    TrackPath.ts     centre-line maths, no meshes    grid.ts  start slots
            surface.ts       cross-sections shared by the meshes and the colliders
            TerrainField.ts  terrain heights, no meshes
            LapTimer.ts  Track.ts  Terrain.ts  Scenery.ts  Sky.ts  textures.ts
            sun.ts           direction, colour, haze        SunLight.ts  two shadow cascades
            Puddles.ts       wet patches and caustics       LightShafts.ts  sunbeam cards
            Trackside.ts     gantry, flags, crowd
  input/    InputManager.ts  GamepadSource.ts  TouchControls.ts
            pointers.ts      which finger holds which pad, no DOM
  ui/       Hud.ts  hud.css  Menus.ts  menus.css  Nametags.ts  Toasts.ts  stacking.ts  dom.ts  format.ts
tests/                       vitest, node environment, no DOM. server.test.ts uses real sockets
docs/brief.md                the user's full original spec, verbatim
docs/reference/              1-chase (user's 5xjpgx794628.jpg), 2-cockpit (ab9a27-2-backup.jpg),
                             3-pack-racing (2xjpgx1d7fd5.jpg)
docs/play-with-friends.md, docs/blender-export.md   user guides
Dockerfile                   multi-stage, Node 22        render.yaml   Render Blueprint: Singapore, free, one instance
docs/screenshots/            how the game looks now, one set per phase
```

Phases: `menu -> lobby -> countdown -> racing -> finished -> lobby`. Solo practice goes `menu -> countdown -> racing` and has no last lap. Pause is an overlay (`Game.paused`), not a phase.

Frame: `Loop` -> gamepad poll -> 0..n `Game.step(1/60)` (remote bodies, input, physics, laps, send every 3rd) -> `Game.render(alpha, dt, now)` (interpolate, car, remotes, sun, camera, particles, tags, HUD, then the pipeline: extra views, composer).

Rules:
- `step` never touches the scene graph. Views read the interpolated `game.view`, never `vehicle.state`.
- Nothing outside `vehicle/` may depend on a specific controller.
- HUD writes go through its cache. No per-frame allocation in hot paths.
- **Never redraw and re-upload a CanvasTexture while driving** (measured stalls up to 390 ms). Name tags are HTML moved with `transform`. Number plates are baked once in `CarModel.setIdentity`. Changing 3D text uses `GlyphReadout`.
- Sample remote cars at the frame time `Loop` passes in, not `performance.now()` (drawn speed swung by 40% instead of 5%).
- Player names reach the page as text nodes only (`ui/dom.ts`), never through `innerHTML`.
- Driving keys work only after `InputManager.setActive(true)`, or W, A, S, D, C and R could not be typed in a name.
- `carParts()` geometry is shared by all cars. `CarModel.dispose` frees only per-car resources.
- Rank by `LapTimer.distance` (negative on the grid), never by lap + position on the lap.
- Racing stays locked in the menu until the WASM has loaded or failed. `Game.vehicle` is swapped only there, so read it fresh, never cache it.
- `step` gets `at`, the time its result is on screen. Remote bodies are sampled at `at` (`RemoteCar.body`), drawn cars at `now` (`RemoteCar.state`). Never feed the drawn state to the physics: it changes once per frame, not once per step.
- Remote obstacles are removed only in `RemoteCars.remove`, the single path for leaving, exit and a new race.
- Road shape changes go in `surface.ts`, or the car will drive on something other than what is drawn.
- Gamepads: `standard` mapping only. Polled once per frame even in menus and while paused, so Start can resume.
- Scatter uses `mulberry32` seeds, so all clients see the same world.

## Rendering rules

- **Patch three.js only in `render/shaders.ts`.** Materials opt in through `defines`. It throws at start-up when an upgrade changes a chunk. `Material.clone` drops defines, so ghost cars have no rim light or baked occlusion.
- **Layers:** `all` 0, `view` 1 (player's view only: grass, particles, small parts, cockpit), `ground` 2 (not in puddles), `shadow` 3 (shadow maps only). Lights stay on 0: a camera that misses one changes the light count and recompiles everything.
- **Cascades:** two directional lights. Light 0 is the sun and owns the near map, light 1 is black and only owns the far map. The shader picks by position, not by depth, so mirrors and puddles are right too. Custom shaders call `sunShadow()`.
- **Turns:** puddle reflection on even frames, rear view on odd frames, far cascade when no reflection is drawn. The reflection is skipped with no puddle in sight, the rear view outside the cockpit.
- **No compiles while driving.** `Game.warmUp()` draws everything once, unculled, through all views, also after a live quality change. A new material state (visible only sometimes, a `needsUpdate`) must be reachable there.
- **Shadow casters must not have a texture.** three shares one depth material, and a textured caster gives it a second variant that compiles mid-race. Use the untextured back or a copy on `LAYER.shadow`.
- **Clamp varyings before `pow`, `sqrt` or a division.** MSAA reads outside the triangle, and one NaN turns the whole picture black through bloom.
- `renderer.info` and `updateMatrixWorld` are handled once per frame in the pipeline. `clock` (`shaders.ts`) is the effects time. It stops with the world.
- Effects start on changes. A drop in `impactCount` is a reset, never a hit. `impactPoint` goes stale while scraping, so `CarEffects` works out the rail side itself.

## Audio rules

- **The node graph is fixed:** 57 nodes, built at the first tap or key press, never added to while driving. Engine, tyres and rivals run all the time at gain 0 and are only turned up. One-shots go through `Shots` (buffer sources on 8 fixed channels).
- Change parameters only through `Glide`: it skips unchanged and non-finite values. Never set `.value` per frame.
- Mapping numbers belong in `mix.ts`, waveforms in `synth.ts`. Both are pure and tested.
- `CarEffects` finds the triggers (hit, pop, shift, slide, verge, scrape) once, for particles and sound together. A drop in `impactCount` is a reset, never a hit.
- **Never suspend the context while the page is visible.** Phones may refuse `resume()` outside a touch, and races start from a server message. Menu, mute and volume 0 turn the master gain to 0 instead. Only a hidden page suspends.
- Test for `state !== 'running'`, never for `'suspended'`: iOS also has `'interrupted'`. Every touch, click and key asks again while it isn't running, so the listeners stay for good.
- `audioSession.type = 'playback'` is set before the context is made (Safari only), or the iPhone's ringer switch mutes the game.
- `AudioEngine.blocked` drives the pulsing speaker icon. The tap that unlocks the sound must not also toggle mute.

## API contracts

```ts
interface VehicleInput { throttle: 0..1; brake: 0..1; steer: -1..1; handbrake: boolean; nitro: boolean; steerRate: number; analog: boolean }
interface IVehicleController { readonly state: VehicleState; readonly traffic: ITraffic; readonly lost: boolean;
  step(input, dt): void; reset(x, z, yaw, ghostFor?): void; dispose(): void }
interface ITraffic { move(id, pose, ghost, dt): void; remove(id): void }   // before every step, for every car
// VehicleState: position, quaternion, linearVelocity, angularVelocity, wheels[4]{spin, steer, offsetY},
//   yaw (unwrapped), speed, steer, throttle, brake, handbrake, nitroActive, nitro, rpm, gear, slip
//   For effects and sound: isDrifting, driftIntensity 0..1, impactImpulse (N s, fades out),
//   impactCount (+1 per hit, back to 0 on reset), impactPoint, scraping, groundedWheels 0..4,
//   wheels[i].slip 0..1, wheels[i].grounded, groundY, ghost
//   interpolate(a, b, t) smooths rendering between fixed steps
```

## Network sync

- Rooms: `/?room=CODE`, 5 characters, 8 players, kept 30 s when empty so a reload can return. The longest-present player inherits the host role.
- Lobby messages are JSON objects (`ClientMessage`, `ServerMessage`). Car state is a bare array of 13 numbers, 20 Hz: `t, x, y, z, qx, qy, qz, qw, speed, steer, flags(1 brake, 2 nitro, 4 ghost), lap, progress`. The server puts the player id in front and relays it to racing players only.
- `t` is the sender's simulation clock. `SnapshotBuffer` estimates the offset and draws 100 ms behind, up to 200 ms on a shaky line: position lerp, quaternion slerp, 200 ms of coasting when packets are late, a jump instead of a slide after a reset. Wheel spin, wheel angle and suspension are derived on arrival.
- **Drawing delay:** it never jumps. `lagAt(time)` is a ramp that depends only on the time asked for, because physics and drawing ask for different times in one frame. Never change state in `sample()`. Lateness is measured against the sender's clock. After a stall of over 0.5 s the car goes on from where it is seen, at half speed: jumping back would be metres.
- **Heartbeat:** one protocol ping every 3 s keeps proxies from closing the connection, measures the delay (middle of the last 5) and finds dead connections: dropped after four missed (12 to 15 s). The `pings` message goes out apart from `room` and must not call `changed()`, which rebuilds the lobby and the cars. A locked phone still answers pings, so a racing player who sends no car state for 12 s is dropped too (`SILENT_MS`). Lobby and finished players are exempt.
- **Invites:** the server's public address comes first (`/api/public-origin`: the tunnel or `PUBLIC_URL`), also for a host on localhost or the Wi-Fi. The lobby asks again every 4 s, because a tunnel opens later and can change. The badge is worked out from the finished link (`reachOf`).
- Without a public address invite links copy the page's own origin, so a public host reached over http (`X-Forwarded-Proto`) is redirected to https first. The LAN address is told only to a browser on this very machine, never through a proxy.
- **Limits:** 2 KB a message, 60 messages a second per connection (5 s of flooding closes it), 50 rooms, 10 per address, 40 connections and 80 new ones a minute per address, 450 in total, and 10 s to join a room. Addresses come from `visitorAddress`: behind a tunnel everyone arrives from 127.0.0.1. Whole colleges share one address, so never go below a few full rooms.
- One server instance only: rooms live in memory.
- Anything thrown in the `upgrade` handler ends the process and every race. Parse request addresses with `pathOf`.
- Countdown is sent as a duration (3.9 s), never as a clock time.
- Race time is the client's, unless it is more than 1.5 s off the server's clock. Anyone still driving 60 s after the winner gets "Did not finish". Joining mid-race means waiting in the lobby.
- Clients own their car, so there is no cheat protection beyond validation.

## Physics (Jolt)

- Import `jolt-physics/wasm` plus the `.wasm?url`. The bare `jolt-physics` import is a 3.2 MB build with the WASM inlined. Own chunk, 2.0 MB `.wasm`, 134 MB heap.
- **Memory:** nothing is garbage collected. Everything made with `new J.X` needs `J.destroy`, except what a ref-counted owner took: shapes by bodies, settings by their parent, tester and controller by the constraint. `RemoveConstraint` frees the constraint. No `new J.X` per step. Order: remote bodies, step listener, constraint, car body, static bodies, `JoltInterface`, listeners.
- **Conventions:** Jolt's steer angle is + = left, so `wheel.steer = -GetSteerAngle()`. Mesh triangles are solid only on the side where they run counter-clockwise. The lateral friction curve is in degrees. Jolt takes the root of tyre x road grip, so the tyre table goes in squared.
- **Layers:** ground, rail, car, remote, ghost, wheel. Car hits ground, rail and remote. Wheels feel ground only. The step is 1/60 s with 2 collision passes, and the car body is swept.
- **Remote cars** are kinematic, so they push but can't be pushed. Each client simulates only its own car. One step can change the car's speed by at most 14 m/s through contact, with limits on lift, tumble and spin.
- **Ghosting** (`GHOST_SECONDS` = 2, rooms only): after R and at the start of the countdown. It lasts until the cars are apart.
- **Recovery:** `lost` is set at once when the car is past a rail, under the road or above 6 m, and after 0.9 s on its roof or side. `Game.render` then puts it back on the road.
- **Forward, brake, reverse** is one state machine for both controllers, `Pedals` in `handling.ts`. Only `pedals.power` may reach an engine, never `input.throttle`: Jolt pushes in the direction of the gear, so gas in reverse gear speeds the car up backwards. After braking to a stop, reverse waits 0.15 s. `VehicleState.throttle` and `.brake` are what the car applies, not the pedals.
- **Assists** (all in `handling.ts`): traction cap, speed-sensitive steering, counter-steer (0.8 keys, 0.45 stick), yaw control with grip, a drift-angle target in slides, part of the roll moment cancelled instead of anti-roll bars. Gears are shifted by road speed, because Jolt's automatic hangs on the limiter.
- **Measured:** 0-60 mph 3.0 s, 0-100 mph 5.6 s, top 93 m/s (106 is the nitro limit), 60 to 0 m/s in 4.0 s, cornering 14.5 to 22 m/s2, roll about 2 degrees.
- The circuit is flat: no camber or elevation. Colliders follow `surface.ts`, so both would arrive there together with the meshes.

## Decisions that differ from the original brief

| Brief | Actual | Why |
|---|---|---|
| `@jolt-physics/wasm` | `jolt-physics` | The scoped package does not exist on npm |
| latest three.js | `three ~0.187` | `postprocessing` 6.39 requires `<0.188`. Upgrade both together |
| `renderer.toneMapping = ACES` | `ToneMappingEffect` (ACES) as last effect | Renderer tone mapping clamps to 0..1 before bloom, so a > 1.0 threshold never fires |
| `three-csm` | own two cascades in `SunLight.ts` and `shaders.ts` | Unmaintained since 2023. three's `SunLight` add-on picks by view depth, which is wrong in the mirror and puddle views |
| Raymarched light shafts | sunbeam cards where the trees leave a gap | Too slow for an integrated GPU |
| Glowing checkpoints | orange flags at each quarter lap, for looks only | The lap timer works on distance and needs no checkpoints |
| WebGPU ready | WebGL2 only | `postprocessing` and the GLSL sky shader need WebGL. Moving means three's `WebGPURenderer` and TSL, a separate project |
| Tailwind | plain CSS | Two files cover HUD and menus |
| PartyKit, Colyseus or Socket.io | own `ws` server in `server/` | User's decision for Phase 2: no hosted service |
| Hermite interpolation | linear, 100 ms buffer | User's Phase 2 spec |
| KTX2 textures for the GLB car | meshopt only, PNG or JPEG textures | The Basis transcoder adds about 500 KB for one optional model |
| Ferrari 458/488 | original unbranded car | Badges and likeness need a licence for a public game |

## The 12 graphics techniques

All complete.

| # | Technique | Where |
|---|---|---|
| 1 | Procedural noise | FastNoise terrain, tileable value noise for road, water and smoke textures |
| 2 | Normal maps | Road with cracks, tar seams and joints, ground, sea, tyre tread, puddle ripples |
| 3 | Roughness and clearcoat | Paint, glass, wet against dry asphalt |
| 4 | Ambient occlusion | Baked into cabin, body and wheel arches (`occlusion.ts`), contact shadow under every car |
| 5 | Cascaded shadows | Two cascades (`SunLight.ts`) |
| 6 | Foliage wrap / SSS | `FOLIAGE`: trees, grass, flags |
| 7 | Planar reflection, live mirrors | `PuddleReflection.ts`, `RearView.ts` (inside and both doors) |
| 8 | Caustics | Two drifting cell patterns on the shallow rim of each puddle, only in the sun |
| 9 | Fresnel rim light | `RIM_LIGHT`: paint, trim, glass |
| 10 | Fog and dust | Distance fog, height mist, sunbeam cards, dust and smoke particles |
| 11 | Selective bloom | HDR above 1.0 only |
| 12 | ACES | Last effect in the composer |

## Completed

- **Phase 1:** project foundation, 1.9 km procedural circuit, car, cockpit with live gauges, dual cameras, mock physics, HUD, laps, HDR pipeline, adaptive resolution, 29 tests.
- **Phase 2, multiplayer:** menu, rooms, QR and link join, lobby, synced countdown, 20 Hz sync, remote cars, positions, results, name tags, number plates, paint colours, pause and exit, live settings, touch controls, production server.

- **Phase 3, physics:** Jolt car behind `IVehicleController`, road, verge, rail and terrain colliders, car-to-car contact with ghosting, auto-recovery, telemetry for effects, gamepad with adjustable deadzone, lazy WASM with fallback.

- **Phase 4, visuals:** the 12 techniques above, pooled particles, live mirrors, puddles, gantry, flags, spectators, name tags that stack instead of overlapping (hidden when pushed more than 7 rows up), three quality tiers that switch live.

- **Phase 5, ship:** procedural sound with mute and volume, phone defaults and multi-touch by pointer id, toast and stand-in physics when the WASM fails, reload prompt when the graphics context is lost, stale players removed, optional GLB car, gzip, caching, health check, https links, Dockerfile, guides.
- **Phase 5.2, internet play:** `npm run online`, invites with the public address, lobby badge, adaptive drawing delay, ping in lobby and HUD, connection limits, Render Blueprint.
- **Phase 5.1, playtest fixes:** gas always ends reverse (`Pedals`), sound stays open on phones once a touch has allowed it, ringer switch overridden on iOS 17 and later.

## Backlog

- Test on a real iPhone and Android phone, then tune `low`.
- First deployment on Render (needs the user's account).
- Ideas: camber and elevation (starts in `surface.ts`), grip change in puddles, a finished Blender car.
