# Original brief (verbatim from the user, 2026-12-25)

Read the relevant section when starting a phase. Where it differs from `claude.md`, "Decisions that differ" there explains why.

---

You are an expert game developer specializing in high-performance WebGL/WebGPU games, Three.js, Jolt Physics (WASM), and real-time multiplayer systems.

We are building a multiplayer browser supercar racing game running at 60 FPS in 1st-person cockpit and 3rd-person follow views. It features instant QR code & URL invite-to-join multiplayer, and realistic 3D special effects optimized for the browser.

### IMPORTANT: PERSISTENT STATE & TOKEN OPTIMIZATION RULES

Because this is a long-term production build, the user will be clearing the chat (using /clear) once every 2 prompts to save context tokens. You MUST maintain strict continuity using the following system:

1. `claude.md` (Master Blueprint):
   - Maintain a file/module named `claude.md` at the root.
   - This file tracks: Architecture, Directory Structure, API contracts, Network Sync spec, Completed Features, and Remaining Backlog.

2. `memory.md` (Active State & Milestones):
   - Tracks current sprint tasks, what was just tested, current bugs, active feature branch, and exact line counts/file modifications.

3. "Context Connector" Protocol (MANDATORY at the end of EVERY response):
   - At the end of every response, output a self-contained codeblock: `<!-- CONTEXT CONNECTOR STATE PACKET vX.X -->` containing:
     - Current development phase, active files, exact code status, next 3 incremental steps, and the complete `memory.md` state summary.
   - This ensures when the user types "/clear" and pastes the context packet, you can resume work instantly with zero loss of knowledge.

### CORE GAME SPECIFICATIONS

#### 1. Visual Reference & Style
Look at reference visuals (5xjpgx794628.jpg, ab9a27-2-backup.jpg, 2xjpgx1d7fd5.jpg):
- 3rd-Person Chase View (5xjpgx794628.jpg): Low-slung rear camera trailing the supercar, subtle sway, dynamic camera shake on high-speed drifting, dynamic tyre smoke, contact shadows, tree shadow dapple.
- 1st-Person Cockpit View (ab9a27-2-backup.jpg): Fully modeled driver cabin, hands on animated steering wheel matching input, functioning dashboard gauges (RPM, Speed, Gear), working interior rearview mirror, HUD elements, windshield reflections.
- Multiplayer Multi-car Racing (2xjpgx1d7fd5.jpg): Dense pack racing, volumetric dust, tire sparks, exhaust backfire bloom, wet tarmac planar reflections, and QR code joining banners.

#### 2. The 12 Graphic Techniques for 60 FPS Browser Execution:
1. Procedural Noise: FastNoise Lite (JS/WASM) blending high-frequency asphalt micro-detail and terrain dirt variation.
2. Normal Mapping: Normal maps on road cracks, rocky terrain, and tire treads.
3. Roughness Maps: Separate glossy clearcoat (cars) vs rough terrain, rubber, and matte trim.
4. Ambient Occlusion: Baked static AO in Blender for tracks/interiors + soft screen-space contact shadows under vehicles.
5. Soft Directional Shadows: Cascaded Shadow Maps (three-csm) tracking the player's car with tight cascades.
6. Subsurface Scattering Wrap: View-dependent wrap lighting shader for backlit roadside flags and foliage.
7. Planar Reflection: Rendered to a low-res texture (256x128) updated on alternate frames for wet road patches and mirrors.
8. Water Caustics: Scrolling dual Voronoi noise maps over wet curb patches and coastal run-offs.
9. Fresnel Rim Light: Edge rim-lighting shader separating car chassis silhouettes from shadows.
10. Volumetric Fog & Dust: Exponential distance/height fog combined with alpha-blended particle cards for drift smoke and tire dust.
11. Emissive Bloom: Postprocessing Bloom selective threshold (> 1.0) for brake lights, nitro, exhaust flames, dashboard, and banners.
12. ACES Filmic Tone Mapping: THREE.ACESFilmicToneMapping for high dynamic range balance.

#### 3. Physics & Controls
- Engine: Jolt Physics WASM (`jolt-physics`) with native Raycast Vehicle Controller (suspension, tyre grip friction, downforce, drifting, collision response).
- Controls: WASD/Arrow keys (Steering, Throttle, Brake), Spacebar (Handbrake/Drift), Shift (Nitro), C (Toggle Camera 1st/3rd person). Touch controls (tilt or virtual pedals/steering) for mobile QR-code joiners. Gamepad API support.

#### 4. Multiplayer & Room Joining
- Transport: WebSockets via PartyKit, Colyseus, or Socket.io.
- Room Hosting: URL pattern `https://yourgame.app/?room=ROOM_ID`.
- Instant Join: Host generates a room, displays a scannable QR code on UI using `qrcode` or SVG generation, and produces a one-click invite link.
- State Sync: Client prediction with 20Hz broadcast of position, quaternion, linear/angular velocity, steering angle, brake, and nitro states. Linear/Hermite interpolation with 100ms lag buffer for remote cars.

### TECH STACK & ARCHITECTURE

- Bundler/Framework: Vite + TypeScript + HTML5 Canvas.
- 3D Engine: Three.js (WebGL2 with fallback/WebGPU ready) + Postprocessing.
- Physics: `@jolt-physics/wasm` or compiled WASM Jolt vehicle wrapper.
- Asset Handling: glTF/GLB compressed via `meshoptimizer` (`gltfpack`) and KTX2.
- UI/HUD: Lightweight overlay in HTML/CSS/Tailwind for 60 FPS zero-overhead rendering.

### YOUR FIRST TASK

Create Phase 1: Set up the project foundation and the Core Project State Files (`claude.md`, `memory.md`).

1. Provide the exact file structure.
2. Write the initialization scripts and configurations (`package.json`, `vite.config.ts`, `tsconfig.json`).
3. Create the boilerplate for `claude.md` and `memory.md`.
4. Provide the core Three.js setup with the dual camera system (1st-person cockpit and 3rd-person follow), basic scene, basic lighting, ACES tone mapping, post-processing bloom/fog, and a mock vehicle controller.
5. Provide the initial "Context Connector State Packet" at the end of your response.

Let's do this step-by-step, clean, robust, and production-ready.
