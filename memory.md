# Active State

**Phase 4: all 12 visual effects, particles, live mirrors, puddles, trackside. COMPLETE.** Updated 2026-12-25. Next: Phase 5 (ship).
**Git:** own repository in this folder since 2026-12-25, branch `main`, pushed to https://github.com/sais-vibing/Apex-Rush (public). The author is set for this repository only, to GitHub's noreply address: keep it, so no private email is published. The home folder above is a separate, empty repository: always run git from inside this folder.

## FPS (Intel Arc 140T, headless Edge, one run each, 24 s from the countdown on)

**Full lap, worst case, high, final build:** seven cars around the player all the way, everyone sliding and smoking, nitro. This is the number to trust.

| View | Average | Slowest 250 m | 99% of frames under | Longest frames |
|---|---|---|---|---|
| Chase, lap 1 | 78 | 72 | 17 ms | 100 and 75 ms at 1611 m |
| Chase, lap 2 | 74 | 67 | 25 ms | 50 ms at 1683 m |
| Cockpit | 78 | 74 | 17 ms | none over 34 ms |

- 0 shader compiles over all three laps. Each run also has one 41 to 66 ms frame in its first 0.1 s, when the test starts.
- The 100 ms hitch did not repeat at the same place. Cause unknown.

**After each stage:** the same scene as in Phase 3, first 650 m only. The player overtakes the scripted cars after about 11 s of racing, so the last part is mostly scenery. High is 2160x1350. The resolution governor never stepped down (ratio stayed at its maximum), so these are full-resolution numbers.

| Stage | Chase | Cockpit | 99% of frames under |
|---|---|---|---|
| Phase 3 baseline | 94, 93 | 96 (217 ms stall on the first toggle) | 17 ms |
| 1: particles, cascades, mirrors, foliage | 89 | not run | 17 ms |
| 2: AO, rim light, fog, shafts, road detail | 86, 86 | not run | 18 ms |
| 3: puddles, gantry, flags, crowd | 91 | 82 | 17 ms |
| Final, high | 82 (79 in a 14 s run) | 80 | 25 ms |
| Final, medium (1800x1125) | 103 | 119 (14 s run) | 17 ms |
| Final, low (1440x900) | 118, 119 | not run | 17 ms |

- Single runs of the same build differ by about 10 FPS, so don't read small differences as progress.
- The screen refreshes at 120 Hz, so frames take 8.3 or 16.7 ms.

## Tested this sprint

- `npm run typecheck` clean, `npm test` 130/130 (13 files), `npm run build` clean (one harmless notice: `node:module` externalized, from Jolt's Node branch).
- New unit tests: no sparks when `impactCount` drops on a reset, one burst per hit, rail side, exhaust triggers, particle ring uploads, puddles culled by view and distance, reflection maths, reflection and rear view taking turns, mirror off in chase view, name tag positions never overlapping in 300 random crowds, shader patches present.
- Five 8-car races with exit to menu: GPU geometries (155), textures (50), programs (48), physics bodies and WASM memory identical after every one. **While racing: 0 canvas uploads, 0 texture uploads, 0 shader compiles**, including the first cockpit toggle, R, nitro and ghosting.
- Live quality switching low, medium, high in both directions: puddles, shafts and particle limit follow, memory returns to the same numbers.
- Production build on its own server: WASM served, menu locked while loading, blocked download falls back to the mock with a message.
- Screenshots in `docs/screenshots/`: drift, cockpit with rivals in the mirror, 8 cars at the gantry. The FPS number in them is lowered by taking the picture.
- NOT tested: a real gamepad, real phones, other GPUs, real internet latency, Firefox, Safari. The rivals in the FPS runs are scripted.

## Known issues

- Remote cars are drawn 100 ms in the past, so at 50 m/s each player sees the other about 5 m behind the real place. In side-by-side contact the two screens can disagree on who hit whom.
- Remote cars can't be pushed on your screen. They move when their owner's game feels your car.
- Extreme head-on (50 against 50 m/s): the cars overlap up to 2.5 m for a moment before they separate.
- Never steering and leaning on the rails gives laps of 79 to 105 s, against 57 to 67 s for the autopilot. Tune with `railScrub`.
- The circuit is flat, so there is no camber or elevation for the colliders to follow.
- Quality changes apply live, except the number of trees and spectators and the road texture (next load, the settings panel says so).
- Smoke, sparks and grass don't show in puddles, and grass and particles don't show in the mirrors (layers, to save time). Nitro flames do reflect.
- Puddles are for looks only: no change in grip, no splashes.
- Ghost cars have no rim light or baked occlusion.
- A name tag can slide under the lap and position panels at the edge of the screen. In a tight bunch a tag pushed more than 7 rows up is hidden, and tags can cross for a moment while they glide to a new row.
- Tyre smoke and the exhaust pops of other players are worked out from their movement, because throttle and slip aren't sent.

## Gotchas

- Jolt memory rules, layers and conventions are in `claude.md`, "Physics (Jolt)". Read them before touching `src/physics/`.
- In Node, `await init()` from `jolt-physics/wasm` needs no URL. `loadJolt.ts` is for the browser only. Tests mock `CarModel`, because it needs a canvas.
- `VehicleState.impactCount` goes back to 0 on a reset: effects must treat a drop as "no hit".
- `npm run dev` listens on the whole network. Windows Firewall may ask about Node the first time: allow private networks or phones can't join.
- Editing `server/` or `src/net/` during `npm run dev` restarts the room server and closes open rooms.
- In `vite.config.ts` keep the object form for the `/api` proxy. The string form rewrites the Host header, which made `/api/lan-info` reveal the LAN address through tunnels.
- Ports: 5173 (strict) and 5174 for dev, 3000 for `npm run start`.
- The Claude preview pane caps WebGL at 30 FPS. Never judge performance there.
- The project sits in OneDrive: pause syncing if npm or Vite reports EPERM.
- Phase 4 rendering rules (layers, cascades, warm-up, untextured shadow casters, NaN and MSAA) are in `claude.md`, "Rendering rules". Read them before adding a material or a pass.
- `bufferSubData` with a length of 0 uploads the whole buffer: `Particles.flush` never sends an empty range.
- Paint `clearcoat` must never be 0, or that colour compiles its own shader.
- Sun highlights are capped at 2.0 in `shaders.ts`, or bloom turns a glint on glass into a floodlight.

## Next 3 steps

1. Phase 5: engine, tyre and impact sound from the same telemetry `CarEffects` reads.
2. Real-phone pass (memory, speed on low, touch).
3. Deploy. A GLB car can follow behind `CarModel`.

## Files (lines)

| File | Lines |
|---|---|
| `package.json` | 37 |
| `vite.config.ts` | 36 |
| `tsconfig.json` | 21 |
| `index.html` | 19 |
| `server/Room.ts` | 181 |
| `server/RoomHub.ts` | 116 |
| `server/app.ts` | 103 |
| `server/index.ts` | 23 |
| `server/lan.ts` | 20 |
| `server/tsconfig.json` | 9 |
| `src/camera/CameraDirector.ts` | 185 |
| `src/core/Game.ts` | 516 |
| `src/core/Loop.ts` | 58 |
| `src/core/config.ts` | 102 |
| `src/core/math.ts` | 53 |
| `src/core/settings.ts` | 75 |
| `src/fastnoise-lite.d.ts` | 14 |
| `src/fx/CarEffects.ts` | 206 |
| `src/fx/Particles.ts` | 263 |
| `src/input/GamepadSource.ts` | 52 |
| `src/input/InputManager.ts` | 105 |
| `src/input/TouchControls.ts` | 75 |
| `src/main.ts` | 46 |
| `src/net/RemoteCars.ts` | 150 |
| `src/net/RoomClient.ts` | 69 |
| `src/net/SnapshotBuffer.ts` | 102 |
| `src/net/invite.ts` | 51 |
| `src/net/protocol.ts` | 161 |
| `src/physics/PhysicsWorld.ts` | 127 |
| `src/physics/Traffic.ts` | 123 |
| `src/physics/carHull.ts` | 33 |
| `src/physics/colliders.ts` | 76 |
| `src/physics/loadJolt.ts` | 11 |
| `src/race/Session.ts` | 186 |
| `src/race/countdown.ts` | 6 |
| `src/race/phase.ts` | 15 |
| `src/race/ranking.ts` | 20 |
| `src/render/PuddleReflection.ts` | 82 |
| `src/render/RearView.ts` | 59 |
| `src/render/RenderPipeline.ts` | 96 |
| `src/render/ResolutionGovernor.ts` | 69 |
| `src/render/layers.ts` | 20 |
| `src/render/offscreen.ts` | 25 |
| `src/render/shaders.ts` | 202 |
| `src/render/shadowVariants.ts` | 30 |
| `src/ui/Hud.ts` | 199 |
| `src/ui/Menus.ts` | 402 |
| `src/ui/Nametags.ts` | 131 |
| `src/ui/dom.ts` | 17 |
| `src/ui/format.ts` | 8 |
| `src/ui/hud.css` | 171 |
| `src/ui/menus.css` | 154 |
| `src/ui/stacking.ts` | 34 |
| `src/vehicle/CarModel.ts` | 204 |
| `src/vehicle/Cockpit.ts` | 350 |
| `src/vehicle/GlyphReadout.ts` | 51 |
| `src/vehicle/JoltVehicleController.ts` | 484 |
| `src/vehicle/MockVehicleController.ts` | 168 |
| `src/vehicle/carBody.ts` | 155 |
| `src/vehicle/carParts.ts` | 209 |
| `src/vehicle/handling.ts` | 102 |
| `src/vehicle/occlusion.ts` | 50 |
| `src/vehicle/paints.ts` | 25 |
| `src/vehicle/types.ts` | 144 |
| `src/world/LapTimer.ts` | 49 |
| `src/world/LightShafts.ts` | 96 |
| `src/world/Puddles.ts` | 250 |
| `src/world/Scenery.ts` | 232 |
| `src/world/Sky.ts` | 91 |
| `src/world/SunLight.ts` | 86 |
| `src/world/Terrain.ts` | 87 |
| `src/world/TerrainField.ts` | 62 |
| `src/world/Track.ts` | 160 |
| `src/world/TrackPath.ts` | 116 |
| `src/world/Trackside.ts` | 277 |
| `src/world/grid.ts` | 22 |
| `src/world/sun.ts` | 8 |
| `src/world/surface.ts` | 62 |
| `src/world/textures.ts` | 287 |
| `tests/carBody.test.ts` | 19 |
| `tests/effects.test.ts` | 205 |
| `tests/gamepad.test.ts` | 54 |
| `tests/governor.test.ts` | 46 |
| `tests/helpers.ts` | 44 |
| `tests/jolt.test.ts` | 303 |
| `tests/lap.test.ts` | 35 |
| `tests/multiplayer.test.ts` | 188 |
| `tests/protocol.test.ts` | 47 |
| `tests/room.test.ts` | 188 |
| `tests/server.test.ts` | 70 |
| `tests/vehicle.test.ts` | 83 |
| `tests/views.test.ts` | 188 |
| `tests/world.test.ts` | 93 |

Totals: src 8406, server 452, tests 1563.
