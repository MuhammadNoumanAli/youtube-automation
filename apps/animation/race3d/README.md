# 3D marble race

A second race renderer next to the flat `src/race` one: eight flag marbles roll down a banked, glass-walled
track floating in a dark arena, filmed by a chase camera, at 1280x720 / 30 fps. Track and marbles are real 3D;
the camera path, marble transforms and winner banner come from one data file per race.

The second entry point is `src/race3d/index.tsx` (composition `Race3D`). `src/index.ts` is untouched, so the
2D races keep rendering exactly as before.

## Pipeline

```
race3d/track3d.mjs      pure geometry (centreline, floor, walls, rails, checker strip, arches)
        │
race3d/simulate3d.mjs   Rapier pre-simulation in Node -> race3d.json + printed results
        │
race3d.json             track meshes + per-frame marble transforms + camera path (public dir)
        │
src/race3d/Race3D.tsx   loads it, rasterises flag textures, draws three.js frames
src/race3d/scene.ts     three.js rig: lights, materials, arena, marbles
        │
scripts/render-race3d.mjs  Remotion bundle + renderMedia + ffprobe check -> timestamped MP4
```

Physics runs **once in Node**, not in the browser. Remotion renders frames out of order across pages, and a
render can be resumed or repeated; replaying recorded transforms keeps every frame consistent. The JSON is
also the contract between the simulator and the renderer: change the track, re-simulate, re-render.

## Commands

```bash
cd apps/animation

# 1. simulate (writes <out>/race3d.json; prints the finishing order)
node race3d/simulate3d.mjs --out D:\YouTubeStudio\races3d\slice-8

# 2. render the whole race (2-4 min on the studio PC)
node scripts/render-race3d.mjs --race-dir D:\YouTubeStudio\races3d\slice-8

# quick look: frames 0-149 only, to a separate file
node scripts/render-race3d.mjs --race-dir D:\YouTubeStudio\races3d\slice-8 --frames 0-149 --out ...\smoke.mp4

# 3. tests
node --test race3d/test/track3d.test.mjs
```

`npm run race3d`, `npm run race3d:render` and `npm run test:race3d` wrap the same commands.

## Simulator options (`race3d/simulate3d.mjs`)

| flag | default | meaning |
| --- | --- | --- |
| `--out` | `D:\YouTubeStudio\races3d\slice-8` | folder for `race3d.json`; becomes Remotion's public dir |
| `--countries` | 8 ids | 2-16 country ids from `src/race/countries.ts` |
| `--seconds` / `--fps` | `30` / `30` | video length and frame rate (`substeps` are physics steps per frame) |
| `--substeps` | `4` | 120 Hz at 30 fps |
| `--seed` | `7` | same seed + options = identical race |
| `--damping` / `--angular` | `0.10` / `0.08` | rolling resistance; higher = slower field |
| `--wall` | `1.0` | glass wall height in metres |
| `--bank` | track default | maximum bank in radians |
| `--drop` | `1.2` | vertical squash of the control points (speed control) |
| `--straight` | off | straight test ramp instead of the slalom |
| `--dry` | off | build and validate the track only |

The default layout is a 93.5 m slalom falling from y = 17 m to y = 6.3 m, 2 m wide, 1 m glass walls, ~7 degree
bank, with a 2 s gate hold and an end catch wall. Current slice: Netherlands wins in 25.90 s; all eight finish
inside 27.9 s, top speed 4.9 m/s.

## Renderer options (`scripts/render-race3d.mjs`)

| flag | default | meaning |
| --- | --- | --- |
| `--race-dir` | required | folder with `race3d.json` |
| `--out` | `<race-dir>/<id>-3d.mp4` | output file; never overwrites - a timestamp is appended if it exists |
| `--gl` | `angle` | GPU through ANGLE/D3D11; `swangle` is the slow software fallback |
| `--concurrency` | `2` | pages rendering at once; use `1` on the studio PC |
| `--frames` | all | `start-end` frame range for previews |
| `--cache` | `D:\YouTubeStudio\cache\remotion` | Remotion bundle cache |

The script forces `TEMP`/`TMP` to `D:\YouTubeStudio\temp` when they live on C:, encodes H.264 (crf 18,
yuv420p, bt709) straight from JPEG frames, and runs ffprobe afterwards (stream present, duration within 0.35 s).
`video.json` next to the data records the file, render seconds and measured fps.

**Measured on the studio PC (Intel HD 520):** 900 frames at 1280x720 in **1.5 min = 9.9 fps** with
`--concurrency 1 --gl angle`; the 5 s smoke test ran at 4-6 fps. A full 30 s slice is one 7 MB file.

## Where to change the look

All in `src/race3d/scene.ts`:

- **Exposure / tone mapping**: `NeutralToneMapping`, exposure `1.15`. Raise for a brighter arena.
- **Arena**: dark ground disc + grid, fog `38-150 m`, sky-dome gradient and stars (stars ignore fog).
- **Track**: glossy floor (`0x0f1b30`, emissive `0x0a2038`), cyan translucent glass walls (opacity `0.14`),
  bright rails. The floor/wall/stripe geometry itself comes from the JSON, not from this file.
- **Lights**: key light follows the pack (sharp 1024 px shadows), hemisphere + two fills + a small point light
  riding with the marbles so the glass always catches a highlight. Dim `RoomEnvironment` supplies reflections.
- **Marbles**: 0.22 m spheres, `MeshPhysicalMaterial` with clearcoat; the flag texture is the project's own
  `RaceFlag` SVG rasterised 2x2 so a flag face is visible from every side.
- **Overlay**: `src/race3d/Race3D.tsx` (title, champion banner, watermark, vignette).

## Gotchas (learned the hard way)

- Rapier trimesh triangle edges sap energy: use `TriMeshFlags.FIX_INTERNAL_EDGES | MERGE_DUPLICATE_VERTICES`,
  otherwise marbles cap out near 2 m/s.
- Trimesh contacts are one-sided: both walls must be wound to face the track interior or marbles pass
  through at speed. The test suite checks the winding.
- Buffer arrays must agree: the checker strip is built per cell (4 vertices, one colour each) because a shared
  grid smeared colours and an off-by-one row produced indices past the vertex buffer (a white ramp on screen).
  `validateTrack` now checks index ranges and colour counts.
- Keep `TEMP`, `TMP` and the Remotion cache on D:; C: is nearly full.
- The ANGLE renderer can crash a frame and leave the retry hanging; if a full render fails that way, just run
  it again (it is a driver hiccup, not bad data).
