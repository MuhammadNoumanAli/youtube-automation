import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

/**
 * The broadcast edit is the one part of the 3D pipeline that can fail silently: a bad shot boundary drops
 * simulation frames (the race visibly stutters or never finishes) and a bad camera pose puts the lens inside a
 * grandstand. Both still produce a clean MP4, so they are caught here instead of in a two-minute render.
 *
 * shots.ts is TypeScript and imports './spine' without an extension, which the plain node loader cannot resolve, so
 * the module under test is bundled with esbuild first. esbuild ships with Remotion rather than as a direct
 * dependency; if it is ever missing the test reports that instead of pretending the planner passed.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, '..', '..');
const cacheDir = path.join(moduleRoot, 'node_modules', '.cache', 'race3d-tests');

let planShots;
try {
  const require = createRequire(path.join(moduleRoot, 'package.json'));
  const esbuild = require('esbuild');
  fs.mkdirSync(cacheDir, { recursive: true });
  const out = path.join(cacheDir, `shots-${process.pid}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(moduleRoot, 'src', 'race3d', 'shots.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    // spine.ts pulls in three for its vector maths; leaving it external keeps the fixture bundle a few kilobytes and
    // the test run under a second
    external: ['three'],
    outfile: out,
    logLevel: 'silent',
  });
  planShots = (await import(pathToFileURL(out).href)).planShots;
} catch (err) {
  test('the shot planner is bundleable for testing', () => {
    assert.fail(`could not bundle src/race3d/shots.ts for the shot planner tests: ${err.message}`);
  });
}

const FPS = 30;
const RACE_FRAMES = 900;
const TOTAL_S = 93.5;
const FINISH_S = 89.9;
const GATE_S = 2.05;
const WIDTH = 2;
const WINNER_FINISH = 700;

/** A banked quarter arc with eight runners that cross in a bunch, close enough to slice-8 to exercise every branch. */
function syntheticRace({ pile = false } = {}) {
  const n = 121;
  const spine = { positions: [], tangents: [], sides: [], banks: [], s: [] };
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    const th = f * (Math.PI / 2.1);
    const tx = -Math.sin(th);
    const tz = Math.cos(th);
    spine.positions.push(60 * Math.cos(th), 10 + 2 * Math.sin(th * 2), 60 * Math.sin(th));
    spine.tangents.push(tx, 0, tz);
    spine.sides.push(tz, 0, -tx);
    spine.banks.push(0.06);
    spine.s.push(f * TOTAL_S);
  }
  const pointAt = (s, lat) => {
    const th = (s / TOTAL_S) * (Math.PI / 2.1);
    const tx = -Math.sin(th);
    const tz = Math.cos(th);
    return [60 * Math.cos(th) + tz * lat, 10 + 2 * Math.sin(th * 2) + 0.06 * lat, 60 * Math.sin(th) - tx * lat];
  };
  const marbles = [];
  const camera = [];
  for (let m = 0; m < 8; m++) {
    const id = m === 0 ? 'champion' : `runner${m}`;
    const finishFrame = m === 0 ? WINNER_FINISH : WINNER_FINISH + m * 6;
    const frames = [];
    const progress = [];
    for (let i = 0; i < RACE_FRAMES; i++) {
      const t = i / (RACE_FRAMES - 1);
      // pile: every runner reaches the end wall and stops there, so the field ends up stacked on itself with no
      // centreline left to pull back along — the way the real catch wall behaves
      const s = pile
        ? (TOTAL_S - 0.55) * Math.min(1, i / finishFrame)
        : Math.min(TOTAL_S - 0.5, t * (finishFrame / (RACE_FRAMES - 1)) * TOTAL_S);
      const lat = ((m % 4) - 1.5) * 0.3;
      const p = pointAt(s, lat);
      frames.push([p[0], p[1] + 0.22, p[2], 0, 0, 0, 1]);
      progress.push(s);
    }
    marbles.push({ id, name: id, frames, progress, finishFrame });
  }
  for (let i = 0; i < RACE_FRAMES; i++) {
    const s = Math.max(0, marbles[0].progress[i] - 4.5);
    const p = pointAt(s, 0.2);
    const ahead = pointAt(s + 6, 0);
    camera.push([p[0], p[1] + 1.6, p[2], ahead[0], ahead[1] + 0.4, ahead[2]]);
  }
  return {
    fps: FPS,
    frames: RACE_FRAMES,
    title: 'Shot planner fixture',
    countries: marbles.map((m) => m.id),
    winner: 'champion',
    track: { spine, width: WIDTH, totalS: TOTAL_S, finishS: FINISH_S, gateS: GATE_S },
    marbles,
    camera,
  };
}

if (planShots) {
  const data = syntheticRace();
  const plan = planShots(data);

  test('the edit is at least as long as the race it was built from', () => {
    assert.ok(plan.frames >= data.frames, `edit runs ${plan.frames} frames but the race recorded ${data.frames}`);
    assert.equal(plan.fps, FPS);
  });

  test('shots tile the timeline with no gap or overlap', () => {
    assert.equal(plan.shots[0].from, 0);
    assert.equal(plan.shots[plan.shots.length - 1].to, plan.frames);
    for (let i = 1; i < plan.shots.length; i++) assert.equal(plan.shots[i].from, plan.shots[i - 1].to);
    assert.deepEqual(
      plan.shots.map((s) => s.kind),
      ['establish', 'gate', 'chase', 'rail', 'chase', 'finish', 'replay', 'card'],
    );
  });

  test('every pose is finite and every simulation index stays in range', () => {
    for (let f = 0; f < plan.frames; f++) {
      assert.ok(plan.simOf[f] >= 0 && plan.simOf[f] <= data.frames - 1, `simOf[${f}] = ${plan.simOf[f]} out of range`);
      for (let k = 0; k < 6; k++) {
        assert.ok(Number.isFinite(plan.poseOf[f * 6 + k]), `poseOf[${f}][${k}] is ${plan.poseOf[f * 6 + k]}`);
      }
    }
  });

  test('the ambient clock never rewinds, so flags and LED boards never jump', () => {
    for (let f = 1; f < plan.frames; f++) {
      assert.ok(plan.clockOf[f] >= plan.clockOf[f - 1], `clockOf dropped at frame ${f}: ${plan.clockOf[f - 1]} -> ${plan.clockOf[f]}`);
    }
  });

  test('the replay slows the field down instead of running it backwards', () => {
    const replay = plan.shots.find((s) => s.kind === 'replay');
    const step = plan.simOf[replay.from + 1] - plan.simOf[replay.from];
    assert.ok(step >= 0 && step <= 1, `replay advances ${step} simulation frames per composition frame`);
  });

  test('the crossing frame shows the winner actually crossing', () => {
    assert.equal(plan.simOf[plan.crossing], WINNER_FINISH);
    assert.ok(plan.crossing > 0 && plan.crossing < plan.frames);
    assert.ok(plan.cardAt > plan.crossing, 'the champion card has to land after the live crossing');
  });

  test('the edit shows the whole field come home before the card', () => {
    // cutting away at the winner's crossing hides every runner that finishes after them
    const last = Math.max(...data.marbles.map((m) => m.finishFrame ?? 0));
    const shown = Math.max(...Array.from(plan.simOf.slice(0, plan.cardAt)));
    assert.ok(shown >= last, `the last runner finishes at sim ${last} but the edit only reaches ${shown} before the card`);
    const finish = plan.shots.find((s) => s.kind === 'finish');
    assert.ok(finish.simTo >= last, `the finish shot stops at sim ${finish.simTo}, before the last runner at ${last}`);
  });

  test('the champion card stays inside the glass', () => {
    // the wall rails are additive, so a camera outside them paints a white band straight over the hero
    const card = plan.shots.find((s) => s.kind === 'card');
    const halfW = WIDTH / 2;
    for (let f = card.from; f < card.to; f += 3) {
      const x = plan.poseOf[f * 6];
      const z = plan.poseOf[f * 6 + 2];
      let best = Infinity;
      for (let i = 0; i < data.track.spine.s.length; i++) {
        const dx = x - data.track.spine.positions[i * 3];
        const dz = z - data.track.spine.positions[i * 3 + 2];
        const d = Math.hypot(dx, dz);
        if (d < best) best = d;
      }
      assert.ok(best <= halfW, `card camera sits ${best.toFixed(2)} m off the centreline at frame ${f}`);
    }
  });

  test('no camera pose lands on top of the pack it is filming', () => {
    const leader = data.marbles[0].frames;
    for (const shot of plan.shots) {
      if (shot.kind === 'establish' || shot.kind === 'card') continue;
      for (let f = shot.from; f < shot.to; f += 5) {
        const sim = plan.simOf[f];
        const p = leader[Math.min(sim, leader.length - 1)];
        const d = Math.hypot(plan.poseOf[f * 6] - p[0], plan.poseOf[f * 6 + 1] - p[1], plan.poseOf[f * 6 + 2] - p[2]);
        assert.ok(d > 0.9, `${shot.kind} camera is ${d.toFixed(2)} m from the leader at frame ${f}`);
      }
    }
  });

  // The card pose is planned against wherever the field actually ends up, so it needs the heap fixture rather than the
  // spread-out one: with the runners still strung along the track any camera reads as clear of them.
  {
    const heapData = syntheticRace({ pile: true });
    const heap = planShots(heapData);
    const heapCard = heap.shots.find((s) => s.kind === 'card');

    test('the champion card does not land inside the pile of stopped runners', () => {
      const field = heapData.marbles.map((m) => m.frames[heapCard.simFrom]);
      let closest = Infinity;
      for (let f = heapCard.from; f < heapCard.to; f++) {
        for (const p of field) {
          const d = Math.hypot(heap.poseOf[f * 6] - p[0], heap.poseOf[f * 6 + 1] - p[1], heap.poseOf[f * 6 + 2] - p[2]);
          closest = Math.min(closest, d);
        }
      }
      assert.ok(closest >= 0.85, `the card camera comes within ${closest.toFixed(2)} m of a stopped runner`);
    });
  }
}
