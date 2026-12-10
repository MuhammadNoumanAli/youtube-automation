# Marble race (add-on to apps/animation)

Country marble races in the style of "100 countries, 99 stages, last marble standing", as a single race or a short
tournament (groups → semis → final, Apex-style). A separate add-on: it does **not** change any existing file,
composition, script or dependency. `render.ps1`, `voice.ps1`, `Root.tsx` and the voiced/spec videos work exactly as
before.

## Easiest: the form

```powershell
powershell -ExecutionPolicy Bypass -File D:\wamp64\www\youtube-automation\apps\animation\scripts\race-ui.ps1
```

Your browser opens **Marble Race Maker** (http://127.0.0.1:4600, only on this PC):

1. **Countries**: click to pick any of the 197 (search, filter by continent, select a whole continent, or pick N at
   random). 2 to 197 countries for a single race, 4 or more for a tournament.
2. **Format**: *Single race* (one elimination race) or *Tournament* (groups → semis → final). Tournament rules set
   the number of groups, how many advance per group and the final size; the plan box shows every round (for example
   "32 countries → 4 groups of 8 → 2 semis → final of 8 · 7 races"). See below for the defaults.
3. **Rules** (single race): choose one of
   - *countries out per stage* (e.g. 1 = "last marble standing", the number of stages follows),
   - *number of stages* (eliminations spread evenly),
   - *percent out per stage* (big stages first, tense one-by-one stages at the end).
   The plan box shows the stages, the expected video length and roughly how long rendering takes.
4. Stage types, twists, seed, render speed (workers = CPU cores used; more is faster). **Mixed hurdles** is checked
   by default, so every stage is a fresh 3–5 hurdle course; tick a classic type as well for the odd single-theme
   stage (ramps, pegs, funnels, gates, spinners). Tick **Voice-over narration** for the trailer-style commentary
   (see below); the finished video is then the narrated copy, with a longer intro card and podium so every line fits.
5. **Preview results only** simulates in seconds and shows the winner, top 10 and video length; if you like it,
   click **Looks good: render this video**. Or click **Create video** to do both.
6. Progress, time left, log, and the finished video right in the page. **Stop** any time; **Render / resume** under
   *Recent races* continues where it stopped (finished stages are kept).

Videos: `D:\YouTubeStudio\races\<race>.mp4` (+ report). Keep the PowerShell window open while a video is made.

**Do 170 countries need 170 stages?** No. Only "1 out per stage" needs (countries - 1) stages. 170 countries with
4 out per stage = 43 stages (~15 min video), 10% per stage = 36 stages, or simply ask for 20 stages.

## Command line (Windows)

```powershell
cd D:\wamp64\www\youtube-automation\apps\animation
powershell -ExecutionPolicy Bypass -File scripts\race.ps1                                         # 10 countries, ~1.5 min
powershell -ExecutionPolicy Bypass -File scripts\race.ps1 -Race race\races\world-197.race.json -Concurrency 4
powershell -ExecutionPolicy Bypass -File scripts\race.ps1 -Race race\races\long-58.race.json -SimulateOnly
powershell -ExecutionPolicy Bypass -File scripts\race.ps1 -Only 2        # render only stage 2 as a preview
powershell -ExecutionPolicy Bypass -File scripts\race.ps1 -Race race\races\world-58.race.json -Narrate
powershell -ExecutionPolicy Bypass -File scripts\tournament.ps1 -Tournament race\tournaments\quick-10.tournament.json
powershell -ExecutionPolicy Bypass -File scripts\tournament.ps1 -Tournament race\tournaments\world-32.tournament.json -Concurrency 4
powershell -ExecutionPolicy Bypass -File scripts\tournament.ps1 -Tournament race\tournaments\world-32.tournament.json -SimulateOnly
```

Without PowerShell:

```powershell
node race/simulate.mjs --race race/races/test-10.race.json --out D:\YouTubeStudio\races\test-10 [--seed 7]
node scripts/render-race.mjs --race-dir D:\YouTubeStudio\races\test-10 --out D:\YouTubeStudio\races\test-10.mp4 --concurrency 4
node scripts/narrate-race.mjs --race-dir D:\YouTubeStudio\races\test-10     # voice-over copy of the finished video
node scripts/tournament.mjs --tournament race/tournaments/world-32.tournament.json --out D:\YouTubeStudio\races\world-32 [--seed 7] [--simulate-only] [--force] [--concurrency 4]
npx remotion studio src/race/index.ts --public-dir D:\YouTubeStudio\races\test-10\replay   # "RaceFull", "RaceFlags"
node --test race/test/*.test.mjs                                                               # 36 tests, about two minutes
```

## Tournament format

A tournament is a short series of ordinary elimination races: **groups → (semi-finals) → grand final**. Every round
is played like a normal race (last marble standing wins it), so the simulator, the renderer and the segment cache are
used unchanged. The countries that advance and the points table are decided before anything is rendered.

| Field | Typical plan | Races | Episode |
| --- | --- | --- | --- |
| 32 countries | 4 groups of 8, top 4 → 2 semis of 8, top 4 → final of 8 | 7 | ~20–25 min |
| 20 countries | 4 groups of 5, top 2 → final of 8 | 5 | ~15–20 min |
| 10 countries | 2 groups of 5, top 2 → final of 4 | 3 | ~4 min |

Defaults (all overridable): 2 groups below 12 countries, 4 groups from 12 (when divisible by 4), 8 groups from 64
(when divisible by 8); `advance` is half the group capped at 4; the final is capped at 8. Semi-finals are only added
when there are at least 4 groups **and** the qualifiers exceed the final cap — so a 10-country tournament goes
straight from two groups to a 4-country final. Points are awarded in every race on the 10-8-6-5-4-3-2-1 table; the
gold table sorts by points, then by best finish. **The champion is the winner of the grand final**, not the table
leader.

On screen the tournament adds two cards and reuses the normal intro/podium:

- the **opening card** lists every country with its group (same layout as a race intro);
- after the group races, a **gold table card** shows points, group, and who qualified (green) or is out (red);
  large fields get several table cards, 26 names per column, so nothing is pushed off the screen;
- each round podium says `GROUP A WINNER: …` / `SEMI-FINAL 1 WINNER: …` and lists `ADVANCING: 1. … 2. …`, with
  "Top 4 advance to the Semi-final 1" as the call to action; the grand final keeps the normal `CHAMPION` podium.

Clips are rendered one round at a time into `<out>\clips\` and joined at the end; an existing clip is reused unless
`--force` is given or the tournament plan (countries/seed/groups/advance/semis/final) changed. Stopping keeps finished
clips and stage segments, so a long tournament can be resumed with the same command. Output:

- `<out>\rounds\<round>\` — a normal race folder (replay + segments), one per group/semi/final
- `<out>\cards\opening\` and `<out>\cards\gold-table\` — the two card replays
- `<out>\<id>.mp4`, `<out>\tournament.json`, `<out>\<id>.report.md`, `<out>\tournament.metrics.json`
- a new join never overwrites an existing episode: if `<id>.mp4` is already there, the new one gets a timestamp
  suffix (`<id>-<timestamp>.mp4`), like a single race.

Voice-over narration is not available for tournaments yet (the form disables the checkbox in tournament mode); the
round races themselves keep their normal sound effects. A tournament file can still be run without the form:

```powershell
node scripts/tournament.mjs --tournament race/tournaments/quick-10.tournament.json --out D:\YouTubeStudio\races\quick-10-tournament
```

## How it works

1. **Simulate** (`race/simulate.mjs`, plain Node, no dependencies). A small deterministic 2D physics engine
   (`race/physics.mjs`: balls against walls, pegs, spinners and gates) runs the whole tournament and records every
   ball's position for every frame into `<race>\replay\` (`race.json` + one `stage-NNN.json` per stage + the
   project's own synthesised sound kit). **Same race file + same seed = exactly the same race.** Simulating a
   57-stage race takes about 10 seconds.
2. **Render** (`scripts/render-race.mjs` + `src/race/`, its own Remotion entry point). Remotion only *draws* the
   replay. Each segment (intro, every stage, podium) is rendered to its own file in `<race>\segments\`; when all
   exist they are joined with FFmpeg stream copy (seconds, no re-encode). A segment is re-rendered only when its
   replay or the renderer code changed.

On screen: the course, the marbles (flag rolls, eyes stay upright and react: determined, surprised in the danger
zone, happy when through, sad when out), a stage title card, gold/silver/bronze badges for the first three, a live
panel (qualified count, finish order, **danger zone** with the current last places), an ELIMINATED banner, a
champion banner on the last stage, an intro with every competitor, and a podium with a crown. Sounds: gate whoosh,
finish pops, winner ding, elimination sound, podium sparkle (all original, from `voice/sfx.mjs`).

## Voice-over narration

Every race can get a trailer-style commentary track from the **local Kokoro voice** — the same offline engine as
`voice.ps1`, no network and no API keys. The real country count, stage count, halfway point, final-eight / four / two
stages and the actual winner are filled in, following the familiar script:

> opening → "the gates are open" → the competition getting tougher → only eight / four / two remain → winner reveal
> → "did your favourite country win?"

In the form, tick **Voice-over narration**. A new race is then created with `introSeconds: 14` and
`podiumSeconds: 18`, so the opening line fits the intro card and the winner + outro fit the podium; the finished video
shown in the page is the narrated copy. From the command line:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\race.ps1 -Race race\races\world-58.race.json -Narrate
node scripts/narrate-race.mjs --race-dir D:\YouTubeStudio\races\test-10 [--video <mp4>] [--out <mp4>]
```

`narrate-race.mjs` reads `replay\race.json`, synthesises the lines through `voice/generate.mjs` (cached like every
other voice line), schedules them on the segment timeline without overlaps, and mixes them over the race's own sound
effects (kept at half volume). The voice track is peak-normalised before mixing, because the Kokoro lines come out
quiet (about -9 dBFS); it is lifted to roughly -1.5 dBFS so the commentary sits clearly above the effects. It writes:

- `<races>\<race id>-narrated.mp4` — the source video is never modified; an existing output gets a timestamp
- `<race dir>\narration\narration.wav` — the full voice track, including the outro if the video is shorter
- `<race dir>\narration\narration.json` and `<video>.narration.md` — line timings, text, checks and credits
- `<race dir>\narrated.json` — the narrated path the form shows when the job finishes

The commentary is anchored to segment starts: the intro card, just after the first gate (the stage title card holds
for about 1.6 s), halfway through the running stages, the stage that starts with eight / four / two countries left,
the winner banner and an outro. A late line is pushed back rather than allowed to talk over the previous one. On an
older video whose intro/podium are still 6 s / 10 s, the opening or outro is reported as too long and stays complete in
`narration.wav`; render again with `"introSeconds": 14` and `"podiumSeconds": 18` (or use the form) for a clean finish.
`--voice am_michael` is the default (`af_heart`, `am_puck`, etc. also work), plus `--speed`, `--gap`, `--force` and
`--fake` (test tones, no models). If generation fails, the race video is left untouched.

The model is Kokoro-82M (Apache-2.0, see `voice/catalog.mjs`); fallback voices and their credits are written into the
narration report, so a licence attribution is never lost.

## Race file (`race/races/*.race.json`)

| Field | Meaning |
| --- | --- |
| `id` | lowercase id, used for folder and file names |
| `title` | shown on screen |
| `countries` | `"all"` (197) or a list of ids (see `src/race/countries.json`) |
| `eliminate` | number out per stage (stages follow), a list (one number per stage), or `"auto"` with `stages` |
| `eliminatePercent` | instead: percent of the remaining field out per stage |
| `stages` | with `"auto"`: number of stages (at most countries - 1) |
| `templates` | optional list of stage types, cycled; default is a seeded mix with no repeats in a row |
| `finalTemplate` | course of the last stage; default zigzag (or gates) so the final is a long race |
| `twists` | `{ "pads": true, "bumpers": true, "shortcuts": true }`; set any to false |
| `startOrder` | `"comeback"` (default: last stage's slowest start at the front of the hopper) or `"random"` |
| `seed` | any number or text; change it for a different race with the same settings |
| `courseWidth` | `1` (default, full width) down to `0.5`: squeezes the walls toward the centre and rebuilds every hurdle inside them, so a small field races almost single file |
| `flow` | `"wide"` (default) or `"single"`: one-ball passages. Drop chutes, funnel necks, slider slots and the space between mixed hurdles shrink to about a ball and a half, and the final's ramps get swinging hammers over their landing zones. In the last stage, where only a couple of balls are left and there is no queue to throttle, the bob hangs low enough to strike a ball rolling underneath it. Intended for 24 or fewer countries; a big field would jam behind every chute |
| `uniqueBands` | `true`: a short-race mode where no hurdle type appears twice in the whole race. Each stage stacks two hurdles the race has never used (the checker refuses a plan with too few types), and the final is kept as a mix. Needs `templates: ["mix"]`; one-ball races have 21 usable types, so up to 10 stages. The race file is refused if it asks for more hurdles than exist |
| `fps`, `ballRadius`, `maxStageSeconds`, `introSeconds`, `podiumSeconds` | optional |

## Tournament file (`race/tournaments/*.tournament.json`)

| Field | Meaning |
| --- | --- |
| `id`, `title`, `countries`, `seed` | as in a race file (at least 4 countries, no duplicates) |
| `groups` | even number of equal groups (default: 2, 4 from 12 countries, 8 from 64 when divisible) |
| `advance` | countries that leave each group (default: half the group, capped at 4) |
| `finalSize` | cap for the final field (default 8); semis are added only when they help |
| `templates`, `finalTemplate`, `twists`, `startOrder`, `courseWidth`, `flow`, `fps`, `ballRadius`, `maxStageSeconds`, `introSeconds`, `podiumSeconds` | passed to every round as it is |

`race/tournaments/quick-10.tournament.json` (2 groups of 5 + final of 4) and `world-32.tournament.json` (4 groups of
8, 2 semis, final of 8) are ready to run.

Stage types, all randomised from the seed:

- **`mix` – mixed hurdles (a new course every stage)**: 3–5 rows of obstacles stacked between the hopper and the
  finish, picked from 25 hurdles (`race/bands.mjs`). A hurdle never appears twice in one stage, and the next stage
  skips every hurdle the previous stage used, so the course in front of the viewers is always new. With all types
  allowed, about 85% of stages are mixed. With `uniqueBands`, each stage is two rows and the race as a whole never
  repeats a hurdle.
  - **Seesaws** (green): a hinged flap on each side wall, with its free end over the drop lane of the hurdle above,
    and a centre seesaw below. A landing ball dives inwards on the flap and the centre bar tips whoever comes down
    the middle towards a side, so no lane slips past untouched
  - **Windmills** (blue hub): free paddle wheels spun by the falling balls, which then fling the next balls
  - **Hammers**: two or three swinging pendulums over a ramp; they whack every ball that bounces into them
  - **Conveyor belts**: carry balls to one end and reverse direction every few seconds
  - **Sliders** (purple): panels and slots tile the whole course, so the outer panels slide right up to the walls;
    every panel is on its own clock — some slide left while the next slides right, fast or slow — so the slots
    open and close unpredictably and neighbours can close up without ever crossing; balls drop through the slots
  - **Springboards** (orange): a row of steep jump ramps tilted one way; a ball landing on any of them is flung up
    and along the row, back into the crowd, while a ball that misses drops through the gaps between them. Usually
    placed straight under the sliders, so a ball that falls through a slot bounces back up into them
  - **Pinch gate**: two long ramps steer a ball from whichever side it enters towards a one-ball neck; a splitter
    peg under the neck throws the ball that wins the slot to a side while the queue fights for the gap
  - **Double floor**: two sliders stacked, the second moving against the first
  - **Trapdoor floor**: a row of timed hatches that opens in a wave and rains the whole field down
  - **Bumper field**: staggered pinball bumpers that throw balls back up the course
  - **Pinball pegs**, **spinners**, **funnels**, **slides** (with trapdoors and jump pads)
  - **Gear grinder**: a spiked gear spins in a funnel neck; balls squeeze past either side or get flung by the teeth
  - **Shape field**: triangles, squares and diamonds at odd angles (no flat tops, so nothing rests on them); about a
    third of them spin
  - **Flip slats**: rows of bars that snap from one slant to the other, tossing balls left, then right
  - **Giant paddles**: two or three huge red-and-grey bars turning slowly against each other
  - **Staircase**: steps down across the course, balls hop from step to step (treads slope down: no pockets)
  - **Tipping buckets**: green cups catch balls and every few seconds tip them out, alternating sides
  - **Rockfall**: heavy grey boulders (5x a marble's mass) drop onto a ramp and roll down through the field,
    shoving marbles back; they disappear when they leave the ramp so they never block a later hurdle
  - **Giant pegs**: rows of big round posts, some of them bumpers
  - **Serpentine chutes** (steel grey): S-band pipes with an open catch pocket at the mouth, so the crowd has to
    queue while exactly one marble rolls through at a time; the stream then drops onto the next level. Three
    lengths: **Serpentine Slide** (one band), **Serpentine Chutes** (two stacked bands) and **Endless Serpentine**
    (a compact three-level tower that fills a whole stage on its own — wall-to-wall levels would flatten it to a
    crawl). A first chute sits an apron below the hopper gate, and a mouth that lands against a frame wall is
    closed by the wall itself, so no ball can wedge under the gate or perch on a lip. Offered only to one-ball
    races with 30 balls or fewer (a big field would jam the pipe), and kept out of `uniqueBands` (for one-ball
    races that leaves 21 usable types, still 10 stages)
  With more than 80 balls, a narrow exit (gear, funnel) is never followed by a single ramp, so big fields don't queue.
- Classic courses: `zigzag` (switchback ramps), `plinko` (peg board + run-out ramp), `funnels` (three bottlenecks),
  `gates` (ramps with timed red/green gates), `spinners` (rotating bars + run-out ramp). Each template has ten names.

Never the same classic course twice in a row, no stage name repeats in a race, and the grand final runs on a long
zigzag. Every gap is wider than a ball and moving parts never come closer to a wall than a ball's width, so nothing
wedges or gets crushed; this is checked by the tests for 8 to 197 balls.

## Twists and fairness

Marbles bounce livelier off walls and each other, and three twists give the back of the field a real chance:

- **Jump pads** (orange springs) where balls land after dropping off a ramp, on run-out ramps and funnel landings:
  a ball landing on one is launched back up into the crowd, so the order shuffles. Rolling over a pad does nothing.
- **Bumpers** (pink) among plinko pegs kick balls sideways and up.
- **Shortcut trapdoors** (yellow/black) in the middle of ramps open for under a second now and then: whoever is
  rolling over it drops straight to the next ramp.
- **Comeback start**: in the next stage the slowest qualifiers start at the bottom of the hopper (released first)
  and the fastest at the top.

All of it comes from the seed, nothing is aimed at a country. A stage ends when enough marbles have crossed the finish
line (or lands on the pile of finished marbles in the tray); the last ones are out. A marble that has barely moved
for 4 seconds, or has got no further down the course for 12 seconds (riding a sliding panel), gets a small random
nudge; a marble packed in a queue gets 8 / 20 seconds instead (rare, counted in the log). At `maxStageSeconds` (90 s) the rest are ranked by how far down the course they are ("TIME UP"). Pick the
seed before you look at the result if you tell viewers the race is random.

## Countries and flags

197 countries: all 193 UN members plus Kosovo, Palestine, Taiwan and Vatican City. The 60 project characters keep
their flags from `src/engine/characters.ts` (unchanged); the others are in `src/race/countries.json` as simplified
geometric flags (no coats of arms or text, like the existing ones), drawn by `src/race/RaceFlag.tsx`. Check them all
in Remotion Studio: composition **RaceFlags**. To fix a flag, edit its entry in `countries.json`.

## Long videos

- Measured on this PC with the dense new courses at 1080p30 and `-Concurrency 3`: about 2.5–4 frames/s, slower
  while 100 marbles are all on screen. The log prints the real speed and "about N min left" after every stage;
  the form's estimate uses the same numbers.
- Rule of thumb: rendering takes about **6–7× the video length**. A 99-stage, 31-minute episode takes roughly
  3.5 hours; a 3-minute race about 20 minutes. Stopping keeps finished segments, so a long render can be split
  across sessions.
- Disk: about 30 MB per minute of video for the segments, the same again for the joined file
  (1 hour ≈ 4 GB in total). `race.ps1` stops if the studio drive has less than 5 GB free.
- Remotion copies the `replay\` folder into each bundle in the cache, like `render.mjs` does with its audio
  folder; old `bundle-race-*` folders in `D:\YouTubeStudio\cache\remotion` can be removed by hand.

## Limits and next steps

- No music yet: add a licensed track through the existing audio library when wanted.
- Tournament voice-over is not wired yet: narration is single-race only for now (the form disables it in tournament
  mode). The commentary planner can cover the opening, each round and the champion when it is added.
- Next: the survival-games format (Freeze, Peg Drop, Sumo, Hot Bomb, Penalty Final...) can reuse this physics engine
  and replay renderer.

## Files

```text
race/rng.mjs, physics.mjs, stages.mjs, bands.mjs, simulate.mjs   simulator (plain Node)
race/tournament.mjs                                    groups -> semis -> final, points table, streaming hooks
race/narration.mjs                                     where the voice-over lines go and what they say
race/races/*.race.json                                 example races (test-10, world-58, long-58, world-197)
race/tournaments/*.tournament.json                     example tournaments (quick-10, world-32)
race/ui/server.mjs, index.html, render-flags.mjs       the form (local web page)
race/test/race.test.mjs, narration.test.mjs, tournament.test.mjs   tests
src/race/                                              Remotion renderer (entry: src/race/index.ts), country catalog,
                                                       CardView.tsx (opening + gold table)
scripts/render-race.mjs, race.ps1, race-ui.ps1         chunked render + join, Windows wrappers
scripts/tournament.mjs, tournament.ps1                 every round + cards, clip join, reports
scripts/narrate-race.mjs                               TTS lines + narration track + narrated MP4
```
