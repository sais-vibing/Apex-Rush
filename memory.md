# Active State

**Phase 5.2: friends can join from any internet connection. Committed and pushed.** Updated 2026-12-26. Next: the user plays with friends through `npm run online`, then deploys on Render.
**Git:** own repository in this folder, branch `main`, remote https://github.com/sais-vibing/Apex-Rush (public). Phase 5 is 7d2e9f6, pushed. Phase 5.1 is 0a802a3, pushed. Phase 5.2 is the commit after it. Keep the noreply author address set for this repository, so no private email is published. The home folder above is a separate, empty repository: always run git from inside this folder.

## Phase 5.2

- **`npm run online`:** tested for real, four tunnels. Address after 10 to 20 s, https health check 200, a killed tunnel comes back with a new address, Ctrl+C leaves nothing running. cloudflared was downloaded into `node_modules/cloudflared/bin` (it isn't on the PATH here).
- **Two Edge windows, host on localhost and guest through the tunnel:** the QR code decodes to the https link, badge green, guest on `wss://`, names and pings right on both sides, start 33 and 101 ms apart, 60 FPS, no console messages. Ran on port 3001, because the user's own server held 3000.
- **Real line measured** (this PC was probably on a phone hotspot): 50 to 140 ms round trip, packets up to 640 ms apart, one stall of 1.5 s. Replayed through both versions: the old buffer jumped back up to 3.1 m, the new one never moves backwards, and its worst frame moves the car 3.4 steps instead of 12 to 17. **A stall longer than the buffer still freezes the other car for a moment:** frames more than half a step off went only from 78 to 66 of 775 and from 65 to 60 of 778, nearly all in that one stall.
- **Simulated 100 ms with 40 ms jitter:** the delay settles near 115 ms and no frame is guessed (1 in 100 before). With short stalls 2 in 100 instead of 7.
- **Kept on purpose:** `maxPayload` 2 KB (asked: 8 KB, stricter is fine) and a ping every 3 s (asked: 25 s, but dead players would then stay for a minute).
- Tests: `npm test` 226/226 (17 files), typecheck and build clean. `render.yaml` is valid against Render's own schema.
- **Dockerfile:** its steps were run by hand on Node 22.18 on Windows (clean `npm ci`, build, then the server from only the copied files): works. The lockfile also installs the Linux packages (`npm ci --os=linux --libc=glibc`). `docker build` itself was NOT run. Docker Desktop did not start from here: it can not remove the old file `%LOCALAPPDATA%\Docker\run\dockerInference`, and offers only "Reset to factory defaults", which was not done.
- Phone layouts (four sizes, emulated): no overlaps. Sideways the link is cut to one line, the button copies all of it.
- NOT tested: Render itself, a guest on another network or a real phone, more than two players over the internet, FPS on high after this change.

## Phase 5.1

- **Gas drove backwards:** the gearbox stayed in reverse while the car rolled back, and Jolt pushes in the direction of the gear. Fixed with `Pedals` (`handling.ts`), used by both controllers.
- **No sound on the phone:** the context was suspended in the menu and resumed by a server message, outside a touch. Now it stays running, the ringer switch is overridden on iOS 17 and later, `'interrupted'` is handled, and the speaker icon pulses when a tap is needed. **The real cause on the user's phone is not confirmed.** On the same emulated phone the Phase 5 build had sound too, so the ringer switch is the main suspect. Ask for model, OS version and browser if it is still silent.
- **Stuck pedals:** when the last finger leaves the glass, every pad is let go, even if iOS lost an event.
- Tests: `npm test` 202/202 (16 files), typecheck and build clean. The new direction tests failed on the old code.
- Headless Edge, production bundle, Jolt and stand-in, keys and touch: brake to -11 m/s, then gas gives -11, 0, +16 (Jolt) and +19 (stand-in) with no step more than 0.04 m/s backwards. From speed the brake stops the car first, then reverses.
- Emulated phone where every context starts suspended and `resume()` works only inside `touchend` or `click`: running in lobby, countdown and race. Taken away in a race, it came back with one tap on the icon (without muting) and with one press of Gas. 57 nodes throughout, no console messages. Four-finger touch and HUD overlaps checked again.
- NOT tested: the fix on a real phone, Safari, FPS after this change.

## FPS (Intel Arc 140T, headless Edge, one run each)

Full lap on high at 2160x1350, seven cars around the player all the way, everyone sliding and smoking, nitro, sound on. The seven are scripted clients that send over the real server.

| Build, view | Average | Slowest 250 m | 99% of frames under | Longest frame |
|---|---|---|---|---|
| Production, chase | 71.5 | 62 | 25 ms | 34 ms |
| Production, cockpit | 73.5 | 66 | 25 ms | 34 ms |
| Dev server, chase, two laps | 68 and 63 | 59 and 55 | 25 ms | 33 and 41 ms |
| Phase 4, dev, chase, no sound | 78 and 74 | 72 and 67 | 17 and 25 ms | 100 and 50 ms |

- Resolution stayed at its maximum. 0 shader compiles, 0 texture uploads, 0 audio nodes added.
- **Phase 5 costs no speed.** First 1100 m in chase view, builds taking turns, three runs each: Phase 4 73.2, 75.6, 73.7. Phase 5 with sound 74.5, 74.8, 74.8. Phase 5 muted 74.9, 74.9, 75.0. Dev server 75.1. Slowest 250 m about 72.
- So the slow dev laps most likely came from other load on the PC (cause not confirmed). A busy PC can fall to 55 FPS in the tightest stretch (500 to 1000 m).
- Phase 4's own rivals were moved inside the page, these come over the network.
- The production figures come from the same bundle with only `window.__game` added.
- Average on medium was 103 and on low 118 in Phase 4. Not measured again.

## Tested in Phase 5

- `npm run typecheck` clean, `npm test` 177/177 (16 files), `npm run build` clean (one harmless notice: `node:module` externalized, from Jolt's Node branch).
- **Leaks:** five 8-car races with exit to menu, on dev and production: geometries (155), textures (50), programs (48), physics bodies (5), WASM memory, DOM nodes and audio (1 context, 57 nodes) the same after every one.
- **Sound (Edge, dev and production):** no context before the first tap, no console messages, M key, HUD icon, switch and slider work and are remembered. Recorded peaks 0.80 at most, about -13 dB while driving. Checked by levels and spectrogram, not by ear.
- **Phones (Edge emulation, dev and production, 390x844, 844x390, 360x640, 667x375):** low by default, four fingers at once, slide from left to right, no scrolling or zooming, no overlapping HUD parts.
- **Failures:** blocked WASM shows the toast and the car drives on the stand-in. Lost graphics context shows "Tap to reload". A frozen player was removed after 12.7 s and could rejoin.
- **Production server:** run from exactly the files the Dockerfile copies. Health, caching, ETag, gzip (first visit 1.28 MB instead of 4.06), https redirect, no LAN address through a proxy, malformed requests and messages.
- **GLB:** a plain Blender export and a meshopt-packed one, both test models, fed in by the test browser. Nothing was put in `public/`.
- **Bug found and fixed:** a WebSocket request for `//` ended the whole server. 829b093 still has it, 7d2e9f6 doesn't.
- **NOT tested:** real iPhone or Android, Safari, Firefox, a real cloudflared tunnel or cloud host, `docker build` (Docker wasn't running), Node 22 itself (this PC has 26), real `gltfpack` output, a gamepad, listening by ear.

## Known issues

- Remote cars are drawn 100 to 200 ms in the past, plus the trip over the network, so at 50 m/s each player sees the other 5 to 15 m behind the real place. In side-by-side contact the two screens can disagree on who hit whom.
- Remote cars can't be pushed on your screen. They move when their owner's game feels your car.
- Extreme head-on (50 against 50 m/s): the cars overlap up to 2.5 m for a moment before they separate.
- Never steering and leaning on the rails gives laps of 79 to 105 s, against 57 to 67 s for the autopilot. Tune with `railScrub`.
- The circuit is flat, so there is no camber or elevation for the colliders to follow.
- Quality changes apply live, except the number of trees and spectators and the road texture (next load, the settings panel says so).
- Smoke, sparks and grass don't show in puddles, and grass and particles don't show in the mirrors (layers, to save time). Nitro flames do reflect.
- Puddles are for looks only: no change in grip, no splashes.
- Ghost cars have no rim light or baked occlusion.
- A name tag can slide under the lap and position panels at the edge of the screen. In a tight bunch a tag pushed more than 7 rows up is hidden, and tags can cross for a moment while they glide to a new row.
- Switching to another tab or app for more than 12 s during a race removes the player from it (locked phones look the same to the server). They can rejoin and wait in the lobby.
- Rivals' engine sound is worked out from speed, because rpm isn't sent.
- The stand-in physics has no contact between cars.
- Before iOS 17 an iPhone's silent switch mutes the game. From iOS 17 on the game plays anyway and stops music from other apps, also while muted in the game.
- Tyre smoke and the exhaust pops of other players are worked out from their movement, because throttle and slip aren't sent.

## Gotchas

- Jolt memory rules, layers and conventions are in `claude.md`, "Physics (Jolt)". Read them before touching `src/physics/`.
- In Node, `await init()` from `jolt-physics/wasm` needs no URL. `loadJolt.ts` is for the browser only. Tests mock `CarModel`, because it needs a canvas.
- `VehicleState.impactCount` goes back to 0 on a reset: effects must treat a drop as "no hit".
- `npm run dev` listens on the whole network. Windows Firewall may ask about Node the first time: allow private networks or phones can't join.
- Editing `server/` or `src/net/` during `npm run dev` restarts the room server and closes open rooms.
- In `vite.config.ts` keep the object form for the `/api` proxy. The string form rewrites the Host header, which made `/api/lan-info` reveal the LAN address through tunnels.
- Ports: 5173 (strict) and 5174 for dev, 3000 for `npm run start` and `npm run online` (the next free one if it is busy).
- A build replaces `dist` under a running server. After changes in `server/` restart it as well.
- Never look up a new tunnel address with the system's DNS before it works: routers remember the failure for minutes. `reachable` asks 1.1.1.1.
- cloudflared's errors mention `https://api.trycloudflare.com`, which is not the game's address.
- On Windows, killing the launcher from Git Bash skips its Ctrl+C handling. Use a real terminal or `taskkill /T`.
- The Claude preview pane caps WebGL at 30 FPS. Never judge performance there.
- The project sits in OneDrive: pause syncing if npm or Vite reports EPERM.
- Phase 4 rendering rules (layers, cascades, warm-up, untextured shadow casters, NaN and MSAA) are in `claude.md`, "Rendering rules". Read them before adding a material or a pass.
- `bufferSubData` with a length of 0 uploads the whole buffer: `Particles.flush` never sends an empty range.
- Paint `clearcoat` must never be 0, or that colour compiles its own shader.
- Sun highlights are capped at 2.0 in `shaders.ts`, or bloom turns a glint on glass into a floodlight.
- A new or removed `public/models/supercar.glb` is noticed only after a dev restart or a new build (`__GLB_CAR__` in `vite.config.ts`).
- Scripted test clients must keep sending car state, or the server drops them after 12 s.
- `server/app.ts` keeps gzipped files in memory, keyed by size and date.

## Next 3 steps

1. The user plays with a friend on mobile data through `npm run online`. Check the badge, the ping and the phone's sound (5.1).
2. Render: New, Blueprint, `sais-vibing/Apex-Rush` (`render.yaml` is on GitHub).
3. Speed on low and touch on real phones.

## Files (lines)

| File | Lines |
|---|---|
| `package.json` | 39 |
| `vite.config.ts` | 40 |
| `tsconfig.json` | 21 |
| `index.html` | 26 |
| `Dockerfile` | 22 |
| `render.yaml` | 11 |
| `scripts/online.ts` | 133 |
| `scripts/tunnel.ts` | 92 |
| `.dockerignore` | 9 |
| `docs/play-with-friends.md` | 84 |
| `docs/blender-export.md` | 64 |
| `server/Gate.ts` | 53 |
| `server/Room.ts` | 200 |
| `server/RoomHub.ts` | 179 |
| `server/app.ts` | 189 |
| `server/index.ts` | 31 |
| `server/lan.ts` | 20 |
| `server/origin.ts` | 70 |
| `server/tsconfig.json` | 9 |
| `src/audio/AudioEngine.ts` | 293 |
| `src/audio/CarVoice.ts` | 133 |
| `src/audio/RaceCues.ts` | 28 |
| `src/audio/Rivals.ts` | 128 |
| `src/audio/Shots.ts` | 54 |
| `src/audio/mix.ts` | 46 |
| `src/audio/nodes.ts` | 37 |
| `src/audio/synth.ts` | 119 |
| `src/build.d.ts` | 2 |
| `src/camera/CameraDirector.ts` | 185 |
| `src/core/Game.ts` | 577 |
| `src/core/Loop.ts` | 58 |
| `src/core/async.ts` | 6 |
| `src/core/config.ts` | 111 |
| `src/core/math.ts` | 53 |
| `src/core/settings.ts` | 83 |
| `src/fastnoise-lite.d.ts` | 14 |
| `src/fx/CarEffects.ts` | 230 |
| `src/fx/Particles.ts` | 263 |
| `src/input/GamepadSource.ts` | 52 |
| `src/input/InputManager.ts` | 112 |
| `src/input/TouchControls.ts` | 91 |
| `src/input/pointers.ts` | 50 |
| `src/main.ts` | 81 |
| `src/net/RemoteCars.ts` | 151 |
| `src/net/RoomClient.ts` | 71 |
| `src/net/SnapshotBuffer.ts` | 148 |
| `src/net/invite.ts` | 86 |
| `src/net/protocol.ts` | 163 |
| `src/physics/PhysicsWorld.ts` | 127 |
| `src/physics/Traffic.ts` | 123 |
| `src/physics/carHull.ts` | 33 |
| `src/physics/colliders.ts` | 76 |
| `src/physics/loadJolt.ts` | 21 |
| `src/race/Session.ts` | 194 |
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
| `src/ui/Hud.ts` | 216 |
| `src/ui/Menus.ts` | 442 |
| `src/ui/Nametags.ts` | 131 |
| `src/ui/Toasts.ts` | 13 |
| `src/ui/dom.ts` | 17 |
| `src/ui/format.ts` | 11 |
| `src/ui/hud.css` | 192 |
| `src/ui/menus.css` | 165 |
| `src/ui/stacking.ts` | 34 |
| `src/vehicle/CarModel.ts` | 210 |
| `src/vehicle/Cockpit.ts` | 350 |
| `src/vehicle/GlyphReadout.ts` | 51 |
| `src/vehicle/JoltVehicleController.ts` | 487 |
| `src/vehicle/MockVehicleController.ts` | 185 |
| `src/vehicle/carBody.ts` | 155 |
| `src/vehicle/carParts.ts` | 222 |
| `src/vehicle/glbCar.ts` | 127 |
| `src/vehicle/handling.ts` | 163 |
| `src/vehicle/occlusion.ts` | 50 |
| `src/vehicle/paints.ts` | 25 |
| `src/vehicle/types.ts` | 145 |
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
| `tests/audio.test.ts` | 524 |
| `tests/carBody.test.ts` | 19 |
| `tests/effects.test.ts` | 205 |
| `tests/gamepad.test.ts` | 54 |
| `tests/glb.test.ts` | 112 |
| `tests/governor.test.ts` | 46 |
| `tests/helpers.ts` | 44 |
| `tests/jolt.test.ts` | 344 |
| `tests/lap.test.ts` | 35 |
| `tests/multiplayer.test.ts` | 324 |
| `tests/protocol.test.ts` | 47 |
| `tests/room.test.ts` | 320 |
| `tests/server.test.ts` | 282 |
| `tests/touch.test.ts` | 106 |
| `tests/tunnel.test.ts` | 17 |
| `tests/vehicle.test.ts` | 171 |
| `tests/views.test.ts` | 188 |
| `tests/world.test.ts` | 93 |

Totals: src 9899, server 751, scripts 225, tests 2931.
