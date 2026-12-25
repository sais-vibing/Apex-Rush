# Your own car from Blender

Save the car as `public/models/supercar.glb`, then restart `npm run dev` or build again. Without that file the built-in car is used and nothing is downloaded. `?car=code` shows the built-in car for comparison.

## Size and direction

- Units are metres, scale 1. The car is about 4.6 long, 2.0 wide and 1.2 tall. The tyres touch the ground at Z = 0.
- **In Blender the nose points to -Y** (front view, Numpad 1, looks at the nose). The exporter turns that into the game's +Z forward, +Y up. The car's left side is on +X.
- Apply rotation and scale (Ctrl+A) before exporting.

The wheel origins must be at the hubs:

| Node | Blender X, Y, Z | In the game X, Y, Z |
|---|---|---|
| `Wheel_FL` | 0.83, -1.35, 0.34 | 0.83, 0.34, 1.35 |
| `Wheel_FR` | -0.83, -1.35, 0.34 | -0.83, 0.34, 1.35 |
| `Wheel_RL` | 0.81, 1.30, 0.355 | 0.81, 0.355, -1.30 |
| `Wheel_RR` | -0.81, 1.30, 0.355 | -0.81, 0.355, -1.30 |

The Z value is also the tyre radius: 0.34 m in front, 0.355 m at the back. The physics doesn't change with the model, so wheels in other places are moved to these.

## Names

| Name | Kind | Needed | Purpose |
|---|---|---|---|
| `Wheel_FL`, `_FR`, `_RL`, `_RR` | object | yes | Spins and steers. Children come along |
| `BodyPaint` | material | for colours | Replaced by the player's paint |
| `TailLight` | material | no | Lights up when braking |
| `Caliper_FL`, `_FR`, `_RL`, `_RR` | object | no | Steers, but doesn't spin. Must not be a child of the wheel |
| `Hood...` | object | no | The only part of the body that stays visible in the cockpit view |
| `Plate` | empty | no | Centre of the name plate at the back, a little outside the body. Default: X 0, Y 2.28, Z 0.74 |

Everything else is fixed bodywork. Leave the back free of lettering where the name plate goes. The cockpit interior and the shadow on the ground are the game's own.

## Budget

- **At most 60,000 triangles** with wheels. 20,000 to 40,000 is a good target, because eight cars are drawn at once, and again in mirrors, puddles and shadows.
- At most about 8 materials. Every material costs a draw call per car, or four on the wheels.
- Few textures, 1024 px at most, PNG or JPEG. KTX2 is not supported.
- Glass: a transparent material. Transmission is turned into plain transparency.
- Vertex colours, animations, armatures and lights are ignored.

## Export

File, Export, glTF 2.0:

- Format **glTF Binary (.glb)**
- Transform: **+Y Up** on
- Mesh: **Apply Modifiers**, UVs and Normals on
- Draco compression **off**

Then compress with [gltfpack](https://github.com/zeux/meshoptimizer/releases):

```
gltfpack -i supercar-raw.glb -o public/models/supercar.glb -cc -kn -km -vpf
```

`-kn` keeps the object names and `-km` the material names, so the game can find the parts. Don't add `-tc` (it makes KTX2 textures).

## Check it

The browser console says what is wrong. A missing wheel, or a car facing the wrong way or in the wrong unit, brings back the built-in car. Unknown colours, wheels that are slightly off and too many triangles only give a warning.

Use a model you made or have a licence for. Real car makers' names, badges and designs are protected, and this game is public.
