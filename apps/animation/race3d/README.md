# 3D marble race

A second race renderer next to the flat `src/race` one: eight flag marbles roll down a banked, glass-walled
track floating in a dark arena, filmed as a sequence of broadcast shots rather than one chase camera, at
1280x720 / 30 fps. Track and marbles are real 3D; track meshes, marble transforms, the recorded chase path and
the winner all come from one data file per race, and the shot list is derived from that file at load time.

The second entry point is `src/race3d/index.tsx` (composition `Race3D`). `src/index.ts` is untouched, so the
2D races keep rendering exactly as before.

## Pipeline

```
race3d/track3d.mjs      pure geometry (centreline, floor, walls, rails, checker strip, arches)
        │
race3d/simulate3d.mjs   Rapier pre-simulation in Node -> race3d.json + printed results
        │
race3d.json             track meshes + spine + per-frame marble transforms + recorded camera path
        │
src/race3d/shots.ts     the edit: shot list -> per-frame sim index, ambient clock, pack flags, camera pose
        │
src/race3d/Race3D.tsx   loads it, rasterises flag textures, draws three.js frames + HUD
src/race3d/scene.ts     three.js rig: lights, materials, marbles, post chain
src/race3d/stadium.ts   instanced arena around the track (stands, crowd, LED band, gantries, floodlights)
src/race3d/pack.ts      motion streaks and in-scene name plates for the runners near the lens
src/race3d/grade.ts     bloom, colour grade, vignette, grain, FXAA
        │
scripts/render-race3d.mjs  Remotion bundle + renderMedia + ffprobe check -> timestamped MP4
scripts/stills-race3d.mjs  single frames to PNG, for checking a shot without encoding anything
```

Physics runs **once in Node**, not in the browser. Remotion renders frames out of order across pages, and a
render can be resumed or repeated; replaying recorded transforms keeps every frame consistent. The JSON is
also the contract between the simulator and the renderer: change the track, re-simulate, re-render.

The same rule is why `shots.ts` returns look-up tables instead of deciding per frame: a shot boundary or a
replay speed has to be reproducible from the composition frame number alone.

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
npm run test:race3d

# 4. look at individual shots before committing to a render (~10 s per frame)
node scripts/stills-race3d.mjs --race-dir D:\YouTubeStudio\races3d\slice-8 \
     --frames 40,95,300,466,846,890,940 --prefix shot --browser "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

`npm run race3d`, `npm run race3d:render` and `npm run test:race3d` wrap the same commands.

Stills are the cheap verification loop: a 90-frame proof render costs about two minutes, while seven frames from
seven different parts of the edit cost about seventy seconds. `renderStill` writes to `output` (a full file path),
not `outputLocation` - pass the wrong key and it reports success while returning only a buffer.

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

**Measured on the studio PC (Intel HD 520), `--concurrency 1 --gl angle`:** the full look pass — post chain, stadium,
plates and trails — renders the 1072-frame slice-8 edit in **2.8 min = 6.5 fps**, one 17 MB H.264 file. Before the look
pass the same 900 recorded frames at a single chase camera ran at 9.9 fps, so bloom, grade, FXAA and the arena together
cost about a third of the throughput. Budget roughly 2.5 h for a 30-minute episode at this rate.

## The broadcast edit (`src/race3d/shots.ts`)

`planShots(data)` turns the recorded race into eight shots and returns four tables indexed by composition frame:
`simOf` (which recorded frame the marbles show), `clockOf` (a monotonic virtual frame for flags and LED boards),
`packOf` (bitmask: 1 = name plates, 2 = streaks) and `poseOf` (six floats: camera xyz, target xyz).

| shot | length | what it does |
| --- | --- | --- |
| `establish` | 2.5 s | drone from 15 m above the start gantry, sweeping down to chase height |
| `gate` | 1.5 s | held at the start line while the field is boxed, then the burst past the lens |
| `chase` | rest of the race | the recorded chase path, unchanged, in two pieces around the rail cam |
| `rail` | 1.3 s | low side cam on the straightest part of the track, found by scanning the leader's curvature |
| `finish` | 3.8 s | on the ribbon at the line, held until the last runner is home, gantry posts framing the shot |
| `replay` | 2.3 s | the crossing at 0.34x, with a SLOW MOTION badge |
| `card` | 2.8 s | champion dolly with the lower-third, plates and streaks suppressed |

Because the edit repeats and slows footage, it is **longer than the race**: slice-8 records 900 frames and edits to
1072 (35.7 s). `calculateMetadata` reads the plan, so the composition length follows automatically, and
`render-race3d.mjs` fails if the plan ever ends up shorter than the recorded race.

The `finish` shot runs to `lastFinish` (the latest `finishFrame` in the field) rather than stopping at the winner's
crossing. Slice-8's eighth runner finishes 58 frames after the first, and an edit that cut to the card at the crossing
never showed five marbles cross the line.

The card itself still freezes at the crossing, because that is the only moment the leader is alone — 2.1 m clear of the
nearest runner in slice-8, against half a metre once the field piles up on the catch wall. `cardFrame` searches height
then distance for a pose that keeps the lens 0.85 m clear of every other runner while holding the champion between
1.3 and 2.4 m away, which at a 50 degree fov is a third to a half of the frame. A fixed pose along the centreline fails
two ways: the catch wall is at the end of the spine, so there is nothing to pull back along, and a camera below 1 m
makes the hero overflow the frame and its white bands blow out.

The geometry latitudes that constrain every camera, measured from the ribbon surface: glass walls at `+/-1.0`,
gantry posts at `+/-1.55`, LED band at `+/-2.25`, grandstand tiers from `+/-3.22` outward. `stadium.ts` reads the
plan and stops building stands and canopies where a shot would fly through them.

## Where to change the look

Post chain in `src/race3d/grade.ts`, everything else in `src/race3d/scene.ts`:

- **Exposure / tone mapping**: `NeutralToneMapping`, exposure `1.08`. Raise for a brighter arena.
- **Bloom**: strength `0.45`, radius `0.5`, threshold `0.95`. The pass reads the pre-tonemap linear buffer, so a
  threshold under about 0.9 makes lit white paint glow; the neon rails and the specular coin on the glass are above
  1.0 and still bloom at 0.95.
- **Arena**: dark ground disc + grid, fog `45-175 m`, sky-dome gradient and stars (stars ignore fog).
- **Track**: semi-gloss floor (`0x0f1b30`, roughness `0.5`, metalness `0.16`, clearcoat `0.25`, emissive
  `0x0a2038`), cyan translucent glass walls (opacity `0.14`, roughness `0.22`), bright rails. The floor/wall/stripe
  geometry itself comes from the JSON, not from this file.
- **Finish stripe**: baked near-white in the JSON, so the material carries a `0.62` linear gain on the vertex colours
  to keep it below the bloom threshold.
- **Lights**: key light follows the pack (sharp 1024 px shadows), hemisphere + two fills + a 30 cd point light riding
  4.2 m above and 2.5 m behind the pack. A point light is inverse-square: parking it two metres from a runner delivers
  fifteen times the intended level and fogs the shot. Dim `RoomEnvironment` supplies reflections.
- **Marbles**: 0.22 m spheres, `MeshPhysicalMaterial` with clearcoat `1.0` / clearcoatRoughness `0.32`; the flag
  texture is the project's own `RaceFlag` SVG rasterised 2x2 so a flag face is visible from every side.
- **Overlay**: `src/race3d/Race3D.tsx` (title, live order, SLOW MOTION badge, champion card, watermark).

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
- A glossy ribbon is a mirror at grazing incidence. With metalness 0.45 and clearcoat 0.55 the floor reflected the
  sky dome and filled the bottom of every close shot with white fog - it looked like bloom, like the pack light and
  like the floodlight beams, and it was none of them. Change one thing at a time and re-shoot a still.
- Additive geometry paints over whatever is behind it. The champion card originally orbited outside the glass, so the
  wall's additive rail swept a white band across the marble. Keep close cameras inside `halfW`.
- `material.toneMapped` does nothing inside an `EffectComposer`: three disables per-material tone mapping whenever it
  is drawing to a render target, so `OutputPass` is the only tone mapper in the chain.
- Baked vertex colours are linear, not sRGB. The checker strip's `[0.92, 0.96, 1.0]` is pure white as far as the GPU
  is concerned, which is why it needed a gain at the material.
