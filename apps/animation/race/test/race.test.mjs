// node --test race/test/*.test.mjs     (no models, no browser, no rendering needed; takes a few seconds)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoEliminations, countryCatalog, knownCharacterIds, loadRace, planEliminations, simulateRace, simulateStage } from '../simulate.mjs';
import { buildStage, defaultBallRadius, LAYOUT, TEMPLATES } from '../stages.mjs';
import { gateClosed, pendulumAngle, World, spinpolyAngle } from '../physics.mjs';
import { makeRng } from '../rng.mjs';

const hash = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
const tmpRace = (obj) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'race-')), 'r.race.json');
  fs.writeFileSync(f, JSON.stringify(obj));
  return f;
};
const ids = knownCharacterIds();

test('the country catalog has every country once, with a flag or a project character', () => {
  assert.ok(ids.length >= 197, `only ${ids.length} countries`);
  assert.equal(new Set(ids).size, ids.length);
  const cat = countryCatalog();
  assert.equal(new Set(cat.map((c) => c.id)).size, cat.length);
  for (const c of cat) assert.ok(['Europe', 'Asia', 'Africa', 'Americas', 'Oceania'].includes(c.continent), c.id);
  for (const id of ['south_korea', 'new_zealand', 'tanzania', 'jamaica', 'nepal']) assert.ok(ids.includes(id), id);
});

test('elimination plans: per stage, number of stages, percent', () => {
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const per = planEliminations(170, { eliminate: 4 });
  assert.equal(per.length, 43);
  assert.equal(sum(per), 169);
  assert.equal(per[per.length - 1], 1);
  const st = planEliminations(170, { stages: 12 });
  assert.equal(st.length, 12);
  assert.equal(sum(st), 169);
  const pc = planEliminations(170, { eliminatePercent: 10 });
  assert.equal(sum(pc), 169);
  assert.equal(pc[0], 17);
  assert.equal(planEliminations(5, { eliminate: 1 }).length, 4);
  assert.throws(() => planEliminations(10, { eliminatePercent: 0 }));
});

test('jump pads launch a landing ball, but not a rolling one; bumpers kick', () => {
  const fall = new World({ elements: [{ type: 'pad', a: [0, 100], b: [400, 100], r: 5, kick: 600, cooldown: 1.5 }], fps: 30 });
  const b = fall.addBall(200, 0, 12);
  let minVy = 0;
  for (let i = 0; i < 20; i++) {
    fall.stepFrame();
    minVy = Math.min(minVy, b.vy);
  }
  assert.ok(minVy < -550, `pad launch speed ${minVy}`);
  assert.equal(fall.takeHits().length, 1);

  const roll = new World({ elements: [{ type: 'pad', a: [0, 100], b: [400, 100], r: 5, kick: 600, cooldown: 1.5 }], fps: 30 });
  const rb = roll.addBall(50, 100 - 5 - 12, 12);
  rb.vx = 200;
  for (let i = 0; i < 20; i++) roll.stepFrame();
  assert.equal(roll.takeHits().length, 0);
  assert.ok(rb.y > 70, 'rolling ball stays on the pad');

  const bump = new World({ elements: [{ type: 'bumper', c: [200, 100], r: 9, kick: 450, cooldown: 0.35 }], fps: 30 });
  const bb = bump.addBall(203, 40, 12);
  for (let i = 0; i < 15; i++) bump.stepFrame();
  assert.ok(bump.takeHits().length >= 1);
});

test('twists can be switched off', () => {
  for (const template of TEMPLATES) {
    const on = buildStage({ template, rng: makeRng(4), ballR: 13, count: 60 });
    const off = buildStage({ template, rng: makeRng(4), ballR: 13, count: 60, twists: { pads: false, bumpers: false, shortcuts: false } });
    assert.equal(off.elements.filter((e) => e.type === 'pad' || e.type === 'bumper' || e.role === 'trapdoor').length, 0, template);
    if (template !== 'funnels' && template !== 'mix') assert.ok(on.elements.some((e) => e.type === 'pad' || e.type === 'bumper' || e.role === 'trapdoor'), template);
  }
});

test('comeback start: the slowest of the last stage start at the front of the hopper', () => {
  const alive = ['a', 'b', 'c', 'd', 'e', 'f'];
  const prevRanking = ['f', 'e', 'x', 'd', 'c', 'b', 'a'];
  const { data } = simulateStage({ index: 2, template: 'plinko', alive, eliminate: 1, seed: 1, fps: 30, ballR: 20, startOrder: 'comeback', prevRanking });
  assert.deepEqual(data.balls, ['a', 'b', 'c', 'd', 'e', 'f']);
  const r = simulateStage({ index: 2, template: 'plinko', alive, eliminate: 1, seed: 1, fps: 30, ballR: 20, startOrder: 'random', prevRanking });
  assert.equal(r.data.balls.length, 6);
});

test('auto eliminations leave exactly one winner', () => {
  for (const [n, s] of [[10, 3], [100, 99], [196, 10], [58, 57], [5, 1]]) {
    const e = autoEliminations(n, s);
    assert.equal(e.length, s);
    assert.equal(e.reduce((a, b) => a + b, 0), n - 1);
    assert.ok(e.every((x) => x >= 1));
  }
  assert.throws(() => autoEliminations(10, 10));
});

test('ball radius shrinks with the field size', () => {
  assert.equal(defaultBallRadius(10), 20);
  assert.equal(defaultBallRadius(100), 13);
  assert.equal(defaultBallRadius(196), 10);
});

test('race files are validated', () => {
  assert.throws(() => loadRace(tmpRace({ id: 'x', countries: ['atlantis', ids[0]] })), /unknown countries/);
  assert.throws(() => loadRace(tmpRace({ id: 'x', countries: [ids[0], ids[0]] })), /duplicate/);
  assert.throws(() => loadRace(tmpRace({ id: 'Bad Id', countries: ids.slice(0, 3) })), /race.id/);
  assert.throws(() => loadRace(tmpRace({ id: 'x', countries: ids.slice(0, 4), stages: 2, eliminate: [3, 1] })), /cannot eliminate/);
  assert.throws(() => loadRace(tmpRace({ id: 'x', countries: ids.slice(0, 4), stages: 2, flow: 'fast' })), /flow/);
  const ok = loadRace(tmpRace({ id: 'x', countries: ids.slice(0, 6), stages: 2 }));
  assert.deepEqual(ok.eliminate, [3, 2]);
  assert.equal(ok.flow, 'wide');
  assert.equal(loadRace(tmpRace({ id: 'x', countries: ids.slice(0, 6), stages: 2, flow: 'single' })).flow, 'single');
});

test('same seed gives exactly the same race; another seed gives another race', () => {
  const race = loadRace(tmpRace({ id: 'det', countries: ids.slice(0, 8), stages: 2, templates: ['plinko', 'funnels'], seed: 11 }));
  const stagesA = [];
  const stagesB = [];
  const a = simulateRace(race, (d) => stagesA.push(hash(d)));
  const b = simulateRace(race, (d) => stagesB.push(hash(d)));
  assert.equal(hash(a), hash(b));
  assert.deepEqual(stagesA, stagesB);
  const c = simulateRace({ ...race, seed: 12 }, () => {});
  assert.notEqual(hash(c.standings), hash(a.standings));
});

test('standings rank every country once, winner first', () => {
  const race = loadRace(tmpRace({ id: 'st', countries: ids.slice(0, 7), stages: 3, seed: 3 }));
  const meta = simulateRace(race, () => {});
  assert.equal(meta.standings.length, 7);
  assert.equal(new Set(meta.standings.map((s) => s.id)).size, 7);
  assert.equal(meta.standings[0].id, meta.winner);
  assert.equal(meta.standings[0].out, null);
  assert.equal(meta.segments.length, 3 + 2);
  assert.equal(meta.totalFrames, meta.segments.reduce((x, s) => x + s.frames, 0));
});

test('every template finishes without timing out and keeps the balls on the course', () => {
  for (const template of TEMPLATES) {
    for (const n of [12, 60]) {
      const alive = Array.from({ length: n }, (_, i) => `c${i}`);
      const { data, summary } = simulateStage({ index: 1, template, alive, eliminate: 2, seed: 5, fps: 30, ballR: defaultBallRadius(n) });
      assert.equal(summary.timedOut, false, `${template} with ${n} balls timed out`);
      assert.equal(summary.eliminated.length, 2);
      assert.equal(summary.qualified.length, n - 2);
      for (const t of data.tracks) {
        for (let f = 0; f < data.frames; f++) {
          const x = t[f * 3] / 2;
          const y = t[f * 3 + 1] / 2;
          assert.ok(x > LAYOUT.x0 && x < LAYOUT.x1 && y < LAYOUT.floorY, `${template}: ball left the course at frame ${f} (${x}, ${y})`);
        }
      }
      const finishes = data.events.filter((e) => e.type === 'finish');
      assert.ok(finishes.every((e) => e.frame <= data.decisionFrame), 'nobody finishes after the cut-off');
      assert.equal(finishes.length, summary.timedOut ? finishes.length : n - 2);
    }
  }
});

test('periodic gates open for the configured share of each period', () => {
  const g = { closed: { period: 2, open: 0.5, phase: 0 } };
  assert.equal(gateClosed(g, 0.1), false);
  assert.equal(gateClosed(g, 1.0), true);
  assert.equal(gateClosed(g, 2.2), false);
  assert.equal(gateClosed({ closed: { until: 1 } }, 0.5), true);
  assert.equal(gateClosed({ closed: { until: 1 } }, 1.5), false);
});

test('seesaw tilts under a landing ball and springs back; wheel is spun by falling balls; belt carries balls', () => {
  const see = { type: 'rotor', c: [400, 300], len: 140, r: 6, arms: 1, inertia: 14000, damping: 40000, spring: 300000, rest: 0, maxAngle: 0.45 };
  const w = new World({ elements: [see], fps: 30 });
  w.addBall(480, 200, 13);
  let maxTheta = 0;
  for (let f = 0; f < 90; f++) {
    w.stepFrame();
    maxTheta = Math.max(maxTheta, w.rotors[0].theta);
  }
  assert.ok(maxTheta > 0.3, `tilt ${maxTheta}`);
  assert.ok(Math.abs(w.rotors[0].theta) < 0.15, 'back near level after the ball left');

  const wheel = { type: 'rotor', c: [400, 300], len: 70, r: 6, arms: 3, inertia: 9000, damping: 2500, spring: 0, rest: 0, maxAngle: null };
  const w2 = new World({ elements: [wheel], fps: 30 });
  for (let i = 0; i < 6; i++) w2.addBall(430 + i * 3, 100 - i * 40, 13);
  for (let f = 0; f < 60; f++) w2.stepFrame();
  assert.ok(Math.abs(w2.rotors[0].theta) > 1, 'wheel turned');

  const belt = new World({ elements: [{ type: 'belt', a: [0, 300], b: [800, 300], r: 6, speed: 300, flip: 0 }], fps: 30 });
  const bb = belt.addBall(100, 280, 13);
  for (let f = 0; f < 45; f++) belt.stepFrame();
  assert.ok(bb.x > 300, `carried to ${bb.x}`);
});

test('mixed stages: a new course every stage, no repeated hurdles, never too tall, no jams', () => {
  const seen = new Set();
  const names = [];
  let avoid = [];
  for (let i = 1; i <= 30; i++) {
    const { data, summary } = simulateStage({
      index: i,
      template: 'mix',
      alive: ids.slice(0, 25),
      eliminate: 3,
      seed: 9,
      fps: 30,
      ballR: defaultBallRadius(25),
      avoidBands: avoid,
      takenNames: names,
    });
    assert.ok(data.bands.length >= 2 && data.bands.length <= 5, data.bands.join('>'));
    assert.equal(new Set(data.bands).size, data.bands.length, `repeated hurdle in ${data.bands.join('>')}`);
    assert.ok(!data.bands.some((b) => avoid.includes(b)), `hurdle reused from the previous stage: ${data.bands.join('>')}`);
    assert.equal(summary.timedOut, false, data.bands.join('>'));
    names.push(summary.name);
    avoid = data.bands;
    seen.add(data.bands.join('>'));
  }
  assert.ok(seen.size >= 28, `only ${seen.size} different courses in 30 stages`);
  assert.equal(new Set(names).size, names.length, `duplicate stage names: ${names.join(', ')}`);
});

test('uniqueBands: every stage gets hurdles the race has never shown before', () => {
  const base = {
    id: 'uniq',
    templates: ['mix'],
    finalTemplate: 'mix',
    uniqueBands: true,
    seed: 3,
    fps: 30,
    flow: 'single',
    ballRadius: 22,
    maxStageSeconds: 60,
  };
  const race = loadRace(tmpRace({ ...base, countries: ids.slice(0, 8), eliminate: Array(7).fill(1) }));
  const meta = simulateRace(race, () => {});
  const seen = new Set();
  for (const s of meta.stages) {
    assert.equal(s.template, 'mix', 'the final must stay a mix too');
    assert.equal(s.bands.length, 2, `stage ${s.index} got ${s.bands.length} hurdles: ${s.bands.join('>')}`);
    assert.equal(s.timedOut, false, `stage ${s.index} timed out`);
    for (const b of s.bands) {
      assert.ok(!seen.has(b), `hurdle "${b}" appears again in stage ${s.index}`);
      seen.add(b);
    }
  }
  assert.equal(seen.size, 14);
  // 23 hurdle types, but one-ball unique races cannot use rockfall or the special chutes band:
  // 21 are available, so 11 stages (22 hurdles) must be refused
  assert.throws(
    () => loadRace(tmpRace({ ...base, countries: ids.slice(0, 12), eliminate: Array(11).fill(1) })),
    /two new hurdles per stage/,
  );
  assert.throws(
    () => loadRace(tmpRace({ ...base, countries: ids.slice(0, 4), eliminate: [1, 1, 1], finalTemplate: 'zigzag' })),
    /finalTemplate/,
  );
});

test('one-ball races finish too, and the tight final carries hammers over its landings', () => {
  const alive = Array.from({ length: 12 }, (_, i) => `c${i}`);
  const { data, summary } = simulateStage({ index: 1, template: 'zigzag', alive, eliminate: 3, seed: 1, fps: 30, ballR: 24, tight: true });
  assert.equal(summary.timedOut, false);
  assert.equal(summary.qualified.length, 9);
  const hammers = data.elements.filter((e) => e.type === 'pendulum');
  assert.ok(hammers.length >= 2, `only ${hammers.length} hammers in the tight final`);
  // the whole hammer hangs inside the course, below the hopper and above the finish
  for (const h of hammers) {
    assert.ok(h.pivot[1] > LAYOUT.hopperBottom, JSON.stringify(h));
    assert.ok(h.pivot[1] + h.len + h.bobR < LAYOUT.finishY, JSON.stringify(h));
  }
  // the bobs clip a hopping ball, so a ball rolling down a landing ramp really does get struck
  const hits = hammerContactFrames(data);
  assert.ok(hits >= 10, `the final hammers touch a ball in only ${hits} frames`);
  const mix = simulateStage({ index: 1, template: 'mix', alive, eliminate: 2, seed: 7, fps: 30, ballR: 24, tight: true });
  assert.equal(mix.summary.timedOut, false);
  assert.ok(mix.data.bands.length >= 2, mix.data.bands.join('>'));
});

test('a two-ball final: the low hammer really strikes a rolling ball and still lets the field finish', () => {
  let struck = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const { data, summary } = simulateStage({ index: 9, template: 'zigzag', alive: ['a', 'b'], eliminate: 1, seed, fps: 30, ballR: 22, tight: true, maxSeconds: 60 });
    assert.equal(summary.timedOut, false, `seed ${seed} timed out`);
    const hits = hammerContactFrames(data);
    assert.ok(hits > 0, `seed ${seed}: the final hammers never touch a ball`);
    if (hits >= 4) struck++;
    // the low hammer uses a small bob on a long arm, so it dips into the ball and clears it at each extreme
    for (const h of data.elements.filter((e) => e.type === 'pendulum')) assert.ok(h.bobR < data.ballR, 'the low hammer has an oversized bob');
  }
  assert.ok(struck >= 10, `only ${struck} of 12 finals show a real strike`);
});

/** Smallest gap between any ball's surface and rotor bar `i` on a replay. */
function closestToRotor(data, i) {
  const el = data.elements[i];
  let best = Infinity;
  for (let f = 0; f < data.frames; f++) {
    const th = (data.kin[i][f] / 10) * (Math.PI / 180);
    const dir = el.style === 'flap' ? el.side ?? 1 : null;
    const ax = dir === -1 ? el.c[0] : el.c[0] - Math.cos(th) * el.len;
    const ay = dir === -1 ? el.c[1] : el.c[1] - Math.sin(th) * el.len;
    const bx = el.c[0] + (dir ?? 1) * Math.cos(th) * el.len;
    const by = el.c[1] + (dir ?? 1) * Math.sin(th) * el.len;
    const ex = bx - ax;
    const ey = by - ay;
    for (const t of data.tracks) {
      const x = t[f * 3] / 2;
      const y = t[f * 3 + 1] / 2;
      let u = ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1);
      u = Math.max(0, Math.min(1, u));
      best = Math.min(best, Math.hypot(x - (ax + ex * u), y - (ay + ey * u)) - el.r);
    }
  }
  return best;
}

/** Frames in which any ball touches any hammer bob of the stage. */
function hammerContactFrames(data) {
  const pends = data.elements.filter((e) => e.type === 'pendulum');
  let frames = 0;
  for (let f = 0; f < data.frames; f++) {
    const t = f / data.fps;
    const bobs = pends.map((e) => {
      const a = pendulumAngle(e, t);
      return [e.pivot[0] + Math.sin(a) * e.len, e.pivot[1] + Math.cos(a) * e.len, e.bobR];
    });
    for (const tr of data.tracks) {
      const x = tr[f * 3] / 2;
      const y = tr[f * 3 + 1] / 2;
      if (bobs.some(([bx, by, br]) => Math.hypot(x - bx, y - by) < data.ballR + br + 0.5)) frames++;
    }
  }
  return frames;
}

test('new hurdles are used: independent sliders, a seesaw cascade, springboards and a pinch gate', () => {
  const alive = Array.from({ length: 10 }, (_, i) => `c${i}`);
  const run = (seed) => simulateStage({ index: 1, template: 'mix', alive, eliminate: 1, seed, fps: 30, ballR: 22, tight: true });
  // the hurdle library keeps growing, so look for a seed whose course has the hurdles under test
  const find = (ok, okRes = () => true) => {
    for (let seed = 1; seed <= 600; seed++) {
      const res = run(seed);
      if (ok(res.summary.bands) && okRes(res)) return res;
    }
    throw new Error('no seed found with the wanted hurdles');
  };

  // sliders: panels on their own clocks, with springboards below them
  const sl = find((b) => b.indexOf('bounce') === b.indexOf('sliders') + 1 && b.includes('sliders'));
  assert.ok(sl.summary.bands.includes('sliders'), sl.summary.bands.join('>'));
  const sliders = sl.data.elements.filter((e) => e.type === 'slider');
  assert.ok(sliders.length >= 2, `only ${sliders.length} slider panels`);
  assert.ok(new Set(sliders.map((e) => e.period)).size > 1, 'every slider shares one clock');
  assert.ok(new Set(sliders.map((e) => e.phase)).size > 1, 'every slider starts in the same place');
  const pads = sl.data.elements.filter((e) => e.type === 'pad');
  assert.ok(pads.length >= 4, `only ${pads.length} springboard ramps`);
  for (const p of pads) assert.ok(p.a[1] > sliders[0].a[1] && p.b[1] > sliders[0].a[1], 'springboards are not below the sliders');
  assert.ok(sl.summary.boosts >= 3, `the springboards lifted only ${sl.summary.boosts} balls`);
  // at full deflection the row reaches within a ball's width of each wall, so no side lane goes uncovered
  const reach = 2 * sl.data.ballR + 16;
  const left = Math.min(...sliders.map((e) => e.a[0] - e.amp));
  const right = Math.max(...sliders.map((e) => e.b[0] + e.amp));
  assert.ok(left <= LAYOUT.x0 + reach, `the sliders stop ${(left - LAYOUT.x0).toFixed(0)} px from the left wall`);
  assert.ok(right >= LAYOUT.x1 - reach, `the sliders stop ${(LAYOUT.x1 - right).toFixed(0)} px from the right wall`);

  // seesaw cascade: two wall flaps and a centre seesaw, and each one is actually hit
  // a course where the balls reach every part of the cascade (with only 10 balls the centre seesaw often sends
  // the whole field one way, so not every course touches both wall flaps)
  const touchedAll = (res) =>
    res.data.elements.every((el, i) => el.type !== 'rotor' || closestToRotor(res.data, i) <= res.data.ballR + 1);
  const see = find((b) => b.includes('seesaws'), touchedAll);
  assert.ok(see.summary.bands.includes('seesaws'), see.summary.bands.join('>'));
  const rot = see.data.elements.map((el, i) => ({ el, i })).filter(({ el }) => el.type === 'rotor');
  assert.equal(rot.filter(({ el }) => el.style === 'flap').length, 2);
  assert.equal(rot.filter(({ el }) => el.style === 'seesaw').length, 1);
  for (const { el, i } of rot) assert.ok(closestToRotor(see.data, i) <= see.data.ballR + 1, `the ${el.style} is never touched`);

  // pinch gate: the field still gets through, and the hammers above it catch a ball now and then. That course is
  // rare, so look for it by building lines only, then simulate just the few seeds that stack hammers over pinch.
  const pinchSeeds = [];
  for (let seed = 1; seed <= 8000 && pinchSeeds.length < 15; seed++) {
    const b = buildStage({ template: 'mix', rng: makeRng(`${seed}:stage:1`), ballR: 22, count: 10, tight: true }).bands;
    const at = b.indexOf('pinch');
    if (at > 0 && b[at - 1] === 'hammers') pinchSeeds.push(seed);
  }
  assert.ok(pinchSeeds.length, 'no course puts the hammers directly above the pinch gate');
  let pin = null;
  for (const seed of pinchSeeds) {
    const res = run(seed);
    if (hammerContactFrames(res.data) > 10) {
      pin = res;
      break;
    }
  }
  assert.ok(pin, `the hammers above the pinch gate never touch a ball (seeds ${pinchSeeds.join(', ')})`);
  assert.equal(pin.summary.timedOut, false);
  const pinHits = hammerContactFrames(pin.data);
  assert.ok(pinHits > 10, `the hammers above the pinch gate touch a ball in only ${pinHits} frames`);
});

test('a whole race never reuses the previous stage hurdles and never repeats a stage name', () => {
  const race = loadRace(tmpRace({ id: 'variety', countries: ids.slice(0, 12), stages: 10, templates: ['mix'], seed: 21 }));
  const names = [];
  let prev = [];
  simulateRace(race, (data, summary) => {
    const bands = data.bands ?? []; // the grand final is a classic long course even when only mix was picked
    assert.ok(!bands.some((b) => prev.includes(b)), `stage ${summary.index} reused ${bands.join('>')} after ${prev.join('>')}`);
    assert.ok(!names.includes(summary.name), `duplicate stage name ${summary.name}`);
    assert.equal(summary.timedOut, false, `stage ${summary.index} timed out`);
    names.push(summary.name);
    prev = bands;
  });
  assert.equal(names.length, 10);
});

test('reference hurdles: gear, shapes, slats, paddles, stairs, buckets, rockfall, giant pegs all appear and never jam', () => {
  const NEW = ['gear', 'shapes', 'slats', 'paddles', 'stairs', 'buckets', 'rockfall', 'bigpegs'];
  const seen = Object.fromEntries(NEW.map((b) => [b, 0]));
  let rocks = 0;
  for (let i = 1; i <= 200 && NEW.some((b) => seen[b] < 2); i++) {
    const n = i % 2 ? 25 : 60;
    const { data, summary } = simulateStage({ index: i, template: 'mix', alive: ids.slice(0, n), eliminate: 3, seed: 31, fps: 30, ballR: defaultBallRadius(n), courseWidth: i % 3 === 0 ? 0.7 : 1 });
    if (!data.bands.some((b) => NEW.includes(b))) continue;
    for (const b of data.bands) if (b in seen) seen[b]++;
    rocks += data.boulders.length;
    assert.equal(summary.timedOut, false, `${data.bands.join('>')} timed out`);
    const { x0, x1 } = data.course;
    for (const t of data.tracks)
      for (let f = 0; f < data.frames; f++) {
        const x = t[f * 3] / 2;
        assert.ok(x > x0 && x < x1 && t[f * 3 + 1] / 2 < LAYOUT.floorY, `${data.bands.join('>')}: a ball left the course`);
      }
  }
  for (const b of NEW) assert.ok(seen[b] >= 2, `${b} appeared only ${seen[b]} times`);
  assert.ok(rocks > 0, 'the rockfall never dropped a boulder');
});

test('serpentine chutes: all three lengths ride the pipes and never jam', () => {
  // one deterministic stage per length: the wide S, the single slide and the three-level tower that fills a stage
  const cases = [
    { seed: 28, type: 'chutes' },
    { seed: 9, type: 'chutes1' },
    { seed: 5, type: 'chutes3' },
  ];
  for (const c of cases) {
    const { data, summary } = simulateStage({ index: 1, template: 'mix', alive: ids.slice(0, 11), eliminate: 2, seed: c.seed, fps: 30, ballR: 22, maxSeconds: 60, tight: true });
    assert.ok(data.bands.includes(c.type), `seed ${c.seed} lost its ${c.type} band (${data.bands.join('>')})`);
    assert.equal(summary.timedOut, false, `seed ${c.seed}: ${data.bands.join('>')} timed out`);
    assert.ok(summary.nudges <= 20, `seed ${c.seed}: ${summary.nudges} anti-jam nudges (the pipes should flow)`);
    const { x0, x1 } = data.course;
    for (const t of data.tracks)
      for (let f = 0; f < data.frames; f++)
        assert.ok(t[f * 3] / 2 > x0 && t[f * 3] / 2 < x1 && t[f * 3 + 1] / 2 < LAYOUT.floorY, `seed ${c.seed}: a ball left the course`);
    // the exit stream must feed the rest of the course, not drop straight down a side gap to the finish
    const lowest = Math.max(...data.tracks.map((t) => t[data.decisionFrame * 3 + 1] / 2));
    assert.ok(lowest > 800, `seed ${c.seed}: nobody made it past the chutes (lowest ${lowest.toFixed(0)})`);
  }
});


test('tipping bucket holds a ball then pours it out; flip slat snaps both ways; a boulder shoves a marble', () => {
  const bucket = { type: 'spinpoly', c: [400, 300], points: [[-30, 0], [-30, 40], [30, 40], [30, 0]], r: 4, closed: false, motion: { kind: 'dump', angle: 2.3, period: 3, phase: 0 } };
  const w = new World({ elements: [bucket], fps: 30 });
  const b = w.addBall(400, 250, 12);
  let caughtAt = null;
  for (let f = 0; f < 120; f++) {
    w.stepFrame();
    if (caughtAt === null && f > 15 && Math.abs(b.y - 323) < 6) caughtAt = f;
  }
  assert.ok(caughtAt !== null, 'the bucket did not catch the ball');
  assert.ok(b.y > 400, `the bucket never poured the ball out (y ${b.y.toFixed(0)})`);

  assert.ok(Math.abs(spinpolyAngle({ motion: { kind: 'flip', amp: 0.7, period: 3, phase: 0 } }, 0.75) - 0.7) < 1e-9);
  assert.ok(Math.abs(spinpolyAngle({ motion: { kind: 'flip', amp: 0.7, period: 3, phase: 0 } }, 2.25) + 0.7) < 1e-9);

  const hit = new World({ elements: [], fps: 30 });
  const rock = hit.addBall(100, 300, 20);
  rock.m = 5;
  rock.vx = 400;
  const marble = hit.addBall(160, 300, 12);
  for (let f = 0; f < 6; f++) hit.stepFrame();
  assert.ok(marble.vx > rock.vx, 'the marble did not fly off faster than the boulder');
  assert.ok(rock.vx > 150, 'the boulder lost most of its speed against a light marble');
});
