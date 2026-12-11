#!/usr/bin/env node
/**
 * Pre-simulates a 3D marble race with Rapier (Rust physics in WebAssembly) and writes one self-contained
 * race3d.json that the Remotion composition replays frame by frame.
 *
 *   node race3d/simulate3d.mjs --out D:\YouTubeStudio\races3d\slice-8 [--countries france,germany,...]
 *        [--seconds 30] [--fps 30] [--substeps 4] [--seed 7] [--damping 0.12] [--dry]
 *
 * Why pre-simulate instead of running physics in the browser: Remotion renders frames out of order across
 * parallel pages, so live physics would not be reproducible between passes, resumes or machines. Here the
 * simulation runs once in Node, the transform of every marble on every output frame is recorded, and the
 * renderer is a pure function of that data. The `--out` folder becomes Remotion's public dir.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as RAPIER from '@dimforge/rapier3d-compat';
import { buildTrack, surfaceAt, validateTrack } from './track3d.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, '..');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, []),
);
const fail = (msg) => {
  console.error(`[race3d] STOPPED: ${msg}`);
  process.exit(1);
};

const outDir = path.resolve(args.out ?? 'D:\\YouTubeStudio\\races3d\\slice-8');
const fps = Math.max(10, parseInt(args.fps ?? '30', 10) || 30);
const seconds = Math.max(5, parseFloat(args.seconds ?? '30') || 30);
const substeps = Math.max(1, parseInt(args.substeps ?? '4', 10) || 4);
const seed = parseInt(args.seed ?? '7', 10) || 7;
const linearDamping = args.damping !== undefined ? Math.max(0, parseFloat(args.damping) || 0) : 0.1;
const angularDamping = args.angular !== undefined ? Math.max(0, parseFloat(args.angular) || 0) : 0.08;
const countries = (args.countries ?? 'france,germany,japan,brazil,argentina,uk,italy,netherlands').split(',').map((s) => s.trim()).filter(Boolean);
if (countries.length < 2 || countries.length > 16) fail('--countries needs 2 to 16 ids');
const dry = args.dry === 'true';
const trace = args.trace === 'true';

const BALL_R = 0.22;
const PHYS_HZ = fps * substeps;
const FRAMES = Math.round(seconds * fps);
const RELEASE_S = 2.0;

// Seeded PRNG (mulberry32): same seed -> same nudge -> same race.
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(seed);

const bankOverride = args.bank !== undefined ? parseFloat(args.bank) : undefined;
const wallHeight = args.wall !== undefined ? Math.max(0.3, parseFloat(args.wall)) : 1.0;
const dropScale = args.drop !== undefined ? Math.max(0.5, parseFloat(args.drop)) : 1.2;
const track = buildTrack({
  width: 2.0,
  wallHeight,
  dropScale,
  ...(bankOverride !== undefined ? { maxBank: bankOverride } : {}),
  ...(args.straight === 'true'
    ? { controlPoints: Array.from({ length: 11 }, (_, i) => [0, 17 - i * 0.75, -i * 8.3]) }
    : {}),
});
const problems = validateTrack(track);
if (problems.length) fail(`track geometry is invalid:\n- ${problems.join('\n- ')}`);
const sampleAt = track.sampleAt;
const halfW = track.opts.width / 2;

await RAPIER.init();
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
world.timestep = 1 / PHYS_HZ;

// floor and walls are separate colliders so the glass walls can be slippery: marbles ricochet along them
// instead of sticking (a sticky wall stop was what killed the first packs).
// FIX_INTERNAL_EDGES matters a lot: without it every triangle edge across the ribbon hits the rolling ball
// like a speed bump and a marble never gets past ~2 m/s (measured 2.9 vs 4.2 m/s after 10 s on a test plane).
const MESH_FLAGS = RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES | RAPIER.TriMeshFlags.MERGE_DUPLICATE_VERTICES;
world.createCollider(
  RAPIER.ColliderDesc.trimesh(new Float32Array(track.floor.positions), new Uint32Array(track.floor.indices), MESH_FLAGS)
    .setFriction(0.28)
    .setRestitution(0.05),
);
world.createCollider(
  RAPIER.ColliderDesc.trimesh(new Float32Array(track.walls.positions), new Uint32Array(track.walls.indices), MESH_FLAGS)
    .setFriction(0.04)
    .setRestitution(0.15),
);

// ---- gate: a static bar just in front of the pack, removed at RELEASE_S
const gateHalfDepth = 0.05;
const gatePos = surfaceAt(sampleAt, track.gate.s, 0);
const gateQuat = { x: 0, y: Math.sin(track.gate.yaw / 2), z: 0, w: Math.cos(track.gate.yaw / 2) };
const gateCollider = world.createCollider(
  RAPIER.ColliderDesc.cuboid(halfW, 0.32, gateHalfDepth)
    .setTranslation(gatePos.p[0], gatePos.p[1] + 0.30, gatePos.p[2])
    .setRotation(gateQuat)
    .setFriction(0.2),
);

// ---- catch wall at the very end so finished marbles stop instead of free-falling past the last sample
const endSample = sampleAt(track.totalS - 0.12);
const endYaw = Math.atan2(endSample.t[0], endSample.t[2]);
world.createCollider(
  RAPIER.ColliderDesc.cuboid(halfW + 0.05, 0.7, 0.06)
    .setTranslation(endSample.p[0], endSample.p[1] + 0.7, endSample.p[2])
    .setRotation({ x: 0, y: Math.sin(endYaw / 2), z: 0, w: Math.cos(endYaw / 2) })
    .setFriction(0.1)
    .setRestitution(0.1),
);

// ---- marbles: rows of three in the pen behind the gate
const PER_ROW = 3;
const ROW_GAP = 0.52;
const SLOT_GAP = 0.55;
const rows = Math.ceil(countries.length / PER_ROW);
const rowS = Array.from({ length: rows }, (_, r) => 0.62 + r * ROW_GAP);
const rowCounts = Array.from({ length: rows }, (_, r) => Math.min(PER_ROW, countries.length - r * PER_ROW));
const marbles = countries.map((id, i) => {
  const row = Math.floor(i / PER_ROW);
  const inRow = i % PER_ROW;
  const count = rowCounts[row];
  const off = ((count - 1) * SLOT_GAP) / 2 - inRow * SLOT_GAP;
  const s = rowS[row];
  const surf = surfaceAt(sampleAt, s, off);
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(surf.p[0], surf.p[1] + BALL_R + 0.012, surf.p[2])
      .setLinearDamping(linearDamping)
      .setAngularDamping(angularDamping)
      .setCcdEnabled(true)
      .setCanSleep(false)
      .setGravityScale(0),
  );
  world.createCollider(RAPIER.ColliderDesc.ball(BALL_R).setFriction(0.4).setRestitution(0.1).setDensity(1.0), body);
  return { id, body, s, maxS: s, maxOffset: 0, escapedAt: null, finishFrame: null, frames: [], progress: [] };
});

// ---- inverse of sampleAt: arc length of the point nearest to a marble
function progressOf(point, prevS) {
  const i0 = Math.max(0, Math.floor(prevS / (track.totalS / (track.samples.length - 1))) - 12);
  const i1 = Math.min(track.samples.length - 1, i0 + 26);
  let best = i0;
  let bestD = Infinity;
  for (let i = i0; i <= i1; i++) {
    const p = track.samples[i].p;
    const d = (p[0] - point.x) ** 2 + (p[1] - point.y) ** 2 + (p[2] - point.z) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const sm = track.samples[best];
  const dx = point.x - sm.p[0];
  const dy = point.y - sm.p[1];
  const dz = point.z - sm.p[2];
  return Math.max(0, Math.min(track.totalS, sm.s + dx * sm.t[0] + dy * sm.t[1] + dz * sm.t[2]));
}
function lateralOffset(point, s) {
  const sm = sampleAt(s);
  return (point.x - sm.p[0]) * sm.side[0] + (point.z - sm.p[2]) * sm.side[2];
}

const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const stepsPerFrame = substeps;
const releaseStep = Math.round(RELEASE_S * PHYS_HZ);
let maxSpeed = 0;

console.log(`[race3d] ${countries.length} marbles on ${track.totalS.toFixed(1)} m of track (${FRAMES} frames at ${fps} fps, physics ${PHYS_HZ} Hz)`);

for (let step = 0; step <= FRAMES * stepsPerFrame; step++) {
  if (step === releaseStep) {
    world.removeCollider(gateCollider, true);
    for (const m of marbles) {
      m.body.setGravityScale(1, true);
      m.body.setLinvel({ x: (rand() - 0.5) * 0.12, y: 0, z: -(0.05 + rand() * 0.1) }, true);
    }
    console.log(`[race3d] gate open at ${RELEASE_S.toFixed(1)} s`);
  }

  if (step > 0) world.step();

  if (step % stepsPerFrame !== 0) continue;
  const frame = step / stepsPerFrame;
  if (frame > FRAMES) break;

  for (const m of marbles) {
    const t = m.body.translation();
    const r = m.body.rotation();
    const v = m.body.linvel();
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed > maxSpeed) maxSpeed = speed;
    m.frames.push([round(t.x), round(t.y), round(t.z), round(r.x), round(r.y), round(r.z), round(r.w)]);
    if (!m.escapedAt) m.s = progressOf(t, m.s);
    if (m.s > m.maxS) m.maxS = m.s;
    m.progress.push(m.s);
    const off = Math.abs(lateralOffset(t, m.s));
    if (off > m.maxOffset) m.maxOffset = off;
    if (!m.escapedAt && off > halfW + 0.2) {
      m.escapedAt = frame;
      if (trace) console.log(`  [escape] ${m.id} f${frame} s=${m.s.toFixed(1)} off=${off.toFixed(2)} at (${t.x.toFixed(2)}, ${t.y.toFixed(2)}, ${t.z.toFixed(2)})`);
    }
    // the track descends, so "fell off" is measured against the local floor, not the start height
    if (!m.escapedAt && t.y < sampleAt(m.s).p[1] - 2.5) {
      m.escapedAt = frame;
      if (trace) console.log(`  [escape-y] ${m.id} f${frame} s=${m.s.toFixed(1)} y=${t.y.toFixed(2)} at (${t.x.toFixed(2)}, ${t.z.toFixed(2)})`);
    }
    if (m.finishFrame === null && m.s >= track.finishS) m.finishFrame = frame;
  }
  if (trace && frame % 30 === 0) {
    console.log(`  f${String(frame).padStart(3)}  ` + marbles.map((m) => `${m.id.slice(0, 4)}:${m.s.toFixed(1)}`).join(' '));
  }
  if (trace && frame >= 440 && frame <= 540 && frame % 5 === 0) {
    const m = marbles[0];
    const t = m.body.translation();
    const sm = sampleAt(Math.max(0, m.s));
    const off = (t.x - sm.p[0]) * sm.side[0] + (t.z - sm.p[2]) * sm.side[2];
    console.log(`  [pos] f${frame} s=${m.s.toFixed(2)} off=${off.toFixed(2)} y=${t.y.toFixed(2)} trackY=${sm.p[1].toFixed(2)}`);
  }
}

world.free();

const finishers = marbles.filter((m) => m.finishFrame !== null).sort((a, b) => a.finishFrame - b.finishFrame);
const winner = (finishers[0] ?? [...marbles].sort((a, b) => b.maxS - a.maxS)[0]).id;
if (finishers.length === 0) console.warn('[race3d] warning: no marble reached the finish line — winner is the furthest marble');

// ---- camera path: establishing shot over the pen, smoothed chase, finish pull-back
const camPos = [];
const camLook = [];
let sCam = rowS[0];
let smoothPos = null;
let smoothLook = null;
const ease = (t) => t * t * (3 - 2 * t);
const smoothstep = (a, b, x) => ease(Math.max(0, Math.min(1, (x - a) / (b - a))));

const gate = sampleAt(track.gate.s);
const finish = sampleAt(track.finishS);
const introA = [gate.p[0] + 6.0, gate.p[1] + 4.8, gate.p[2] + 7.2];
const introB = [gate.p[0] + 1.3, gate.p[1] + 3.1, gate.p[2] + 5.4];
const introLook = [gate.p[0], gate.p[1] + 0.5, gate.p[2] - 5.0];
const finishCam = [
  finish.p[0] + finish.side[0] * 9.0 - finish.t[0] * 4.0,
  finish.p[1] + 6.2,
  finish.p[2] + finish.side[2] * 9.0 - finish.t[2] * 4.0,
];
const finishLook = [finish.p[0], finish.p[1] + 0.7, finish.p[2]];

for (let f = 0; f < FRAMES; f++) {
  // use the recorded progress of THIS frame; reading m.s here would be the end-of-race value and the camera
  // would jump straight to the finish on the first seconds
  const leader = Math.max(...marbles.map((m) => m.progress[f] ?? m.s));
  sCam += (leader - sCam) * 0.115;

  const behind = surfaceAt(sampleAt, Math.max(0.4, sCam - 2.2), 0);
  const ahead = surfaceAt(sampleAt, sCam + 6.5, 0);
  const chase = [behind.p[0] + behind.side[0] * 3.4 + behind.t[0] * -4.2, behind.p[1] + 4.7, behind.p[2] + behind.side[2] * 3.4 + behind.t[2] * -4.2];
  const chaseLook = [ahead.p[0], ahead.p[1] + 0.55, ahead.p[2]];

  const introMix = smoothstep(48, 78, f);
  const introP = introA.map((v, i) => v + (introB[i] - v) * ease(Math.min(1, f / 60)));
  let pos = introP.map((v, i) => v + (chase[i] - v) * introMix);
  let look = introLook.map((v, i) => v + (chaseLook[i] - v) * introMix);

  const out = smoothstep(track.finishS - 9, track.finishS - 1, sCam);
  pos = pos.map((v, i) => v + (finishCam[i] - v) * out);
  look = look.map((v, i) => v + (finishLook[i] - v) * out);

  if (!smoothPos) {
    smoothPos = pos;
    smoothLook = look;
  } else {
    const k = 0.3;
    smoothPos = smoothPos.map((v, i) => v + (pos[i] - v) * k);
    smoothLook = smoothLook.map((v, i) => v + (look[i] - v) * k);
  }
  camPos.push(smoothPos.map((v) => round(v, 3)));
  camLook.push(smoothLook.map((v) => round(v, 3)));
}

const results = [...marbles].sort((a, b) => (a.finishFrame ?? 1e9) - (b.finishFrame ?? 1e9) || b.maxS - a.maxS);
console.log('[race3d] results');
for (const m of results) {
  const time = m.finishFrame === null ? 'DNF' : `${(m.finishFrame / fps).toFixed(2)} s`;
  console.log(
    `  ${m.id.padEnd(14)} ${time.padStart(8)}  furthest ${m.maxS.toFixed(1).padStart(5)} m  max lateral ${m.maxOffset.toFixed(2)} m${m.escapedAt !== null ? `  ESCAPED at frame ${m.escapedAt}` : ''}`,
  );
}
console.log(`[race3d] max speed ${maxSpeed.toFixed(2)} m/s, winner ${winner}`);

const escaped = marbles.filter((m) => m.escapedAt !== null);
if (escaped.length && !dry) fail(`${escaped.map((m) => m.id).join(', ')} left the track — check the layout/banking`);
if (finishers.length === 0 && !dry) fail('no marble reached the finish line');

const payload = {
  version: 1,
  id: path.basename(outDir),
  title: 'Marble Race 3D — Track Test',
  subtitle: `${countries.length} countries · one track`,
  fps,
  frames: FRAMES,
  width: 1280,
  height: 720,
  seed,
  simulatedAt: new Date().toISOString(),
  countries,
  track: {
    totalS: round(track.totalS, 3),
    finishS: round(track.finishS, 3),
    gateS: round(track.opts.gateS, 3),
    width: track.width,
    wallHeight: track.wallHeight,
    floor: track.floor,
    walls: track.walls,
    rails: track.rails,
    railStrip: track.railStrip,
    spine: track.spine,
    stripe: track.stripe,
    props: track.props,
  },
  camera: camPos.map((p, i) => [...p, ...camLook[i]]),
  marbles: results.map((m) => ({
    id: m.id,
    finishFrame: m.finishFrame,
    frames: m.frames,
    // arc length per frame: the overlay needs the running order, and snapping a world point back onto a curved,
    // banked ribbon every frame is both slower and less exact than recording what the physics already knew
    progress: m.progress.map((v) => round(v, 2)),
  })),
  winner,
  finishOrder: results.map((m) => m.id),
};

if (dry) {
  console.log('[race3d] --dry: nothing written');
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, 'race3d.json');
fs.writeFileSync(file, JSON.stringify(payload));
const mb = fs.statSync(file).size / 1024 / 1024;
console.log(`[race3d] wrote ${file} (${mb.toFixed(2)} MB) — open with the Race3D composition`);
