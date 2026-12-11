/**
 * 3D track geometry for the marble race.
 *
 * A smooth descending ribbon built around a Catmull-Rom centreline: banked floor, glass side walls, neon rails
 * and a checker finish strip. The same vertices feed the visual meshes (Remotion/three.js) and the static trimesh
 * collider used by the Rapier pre-simulation, so what you see is exactly what the marbles roll on.
 *
 * Units are metres. x = across, y = up, z = backwards (the race runs towards -z).
 *
 * Pure functions only: no three.js, no Rapier, no I/O. race3d/simulate3d.mjs and the geometry tests use this.
 */

const UP = [0, 1, 0];

const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};

/** Default layout: a long slalom with three switchbacks, dropping ~8.4 m over ~86 m. */
export const DEFAULT_CONTROL_POINTS = [
  [0.0, 17.0, 0.0],
  [0.0, 16.2, -7.0],
  [4.0, 15.4, -16.0],
  [2.0, 14.6, -25.0],
  [-3.0, 13.8, -34.0],
  [-6.5, 13.0, -43.0],
  [-2.5, 12.2, -52.0],
  [3.5, 11.4, -61.0],
  [7.0, 10.6, -69.0],
  [2.5, 9.9, -77.0],
  [-2.5, 9.5, -83.0],
];

export const TRACK_DEFAULTS = {
  width: 2.0,
  wallHeight: 0.5,
  samplesPerSegment: 48,
  bankScale: 3.2, // metres of lateral offset to counter per rad/m of curvature
  maxBank: 0.12, // ~7 degrees: a low bank keeps marbles off the top of the glass walls at speed
  gateS: 2.05,
  finishFromEnd: 3.6,
  spineStep: 4, // keep every Nth centreline sample in the payload: enough to place arena assets
};

function catmullRom(p0, p1, p2, p3, t, tension = 0.5) {
  const t2 = t * t;
  const t3 = t2 * t;
  const m = tension;
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const a = 2 * p1[k];
    const b = -p0[k] + p2[k];
    const c = 2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k];
    const d = -p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k];
    out[k] = 0.5 * (a + b * (2 * m) * t + c * (2 * m) * t2 + d * (2 * m) * t3);
  }
  return out;
}

/** Sample the control polygon into evenly-spaced-ish centreline points with cumulative arc length. */
export function sampleCentreline(controlPoints, samplesPerSegment) {
  const pts = [];
  const n = controlPoints.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = controlPoints[Math.max(0, i - 1)];
    const p1 = controlPoints[i];
    const p2 = controlPoints[i + 1];
    const p3 = controlPoints[Math.min(n - 1, i + 2)];
    const last = i === n - 2;
    const steps = last ? samplesPerSegment : samplesPerSegment;
    for (let j = 0; j < steps; j++) {
      const t = j / steps;
      pts.push({ p: catmullRom(p0, p1, p2, p3, t), s: 0, t: [0, 0, -1], side: [1, 0, 0], bank: 0 });
    }
  }
  pts.push({ p: controlPoints[n - 1].slice(), s: 0, t: [0, 0, -1], side: [1, 0, 0], bank: 0 });

  for (let i = 1; i < pts.length; i++) pts[i].s = pts[i - 1].s + v3.len(v3.sub(pts[i].p, pts[i - 1].p));

  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)].p;
    const b = pts[Math.min(pts.length - 1, i + 1)].p;
    pts[i].t = v3.norm(v3.sub(b, a));
    // side = left of travel (cross of up and tangent), kept horizontal
    pts[i].side = v3.norm(v3.cross(UP, pts[i].t));
  }
  return pts;
}

/** Bank into each turn: raise the outer edge, then smooth so the ribbon flows. */
export function bankCurve(pts, { bankScale, maxBank }) {
  const raw = new Array(pts.length).fill(0);
  for (let i = 1; i < pts.length - 1; i++) {
    const ds = Math.max(1e-6, pts[i + 1].s - pts[i - 1].s);
    const dT = v3.sub(pts[i + 1].t, pts[i - 1].t);
    // dT pointing along `side` (left) means the track bends left: raise the right edge (negative bank).
    raw[i] = -v3.dot(dT, pts[i].side) / ds;
  }
  const radius = 9;
  for (let i = 0; i < pts.length; i++) {
    let sum = 0;
    let count = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + k;
      if (j < 0 || j >= pts.length) continue;
      sum += raw[j];
      count++;
    }
    pts[i].bank = Math.max(-maxBank, Math.min(maxBank, (sum / Math.max(1, count)) * bankScale));
  }
  // pin the pen flat so the marbles start level
  for (const p of pts) if (p.s < 3) p.bank *= p.s / 3;
  return pts;
}

function makeSampleAt(pts, totalS) {
  return (s) => {
    const clamped = Math.max(0, Math.min(totalS, s));
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].s <= clamped) lo = mid;
      else hi = mid;
    }
    const a = pts[lo];
    const b = pts[hi];
    const f = b.s > a.s ? (clamped - a.s) / (b.s - a.s) : 0;
    return {
      p: v3.lerp(a.p, b.p, f),
      t: v3.norm(v3.lerp(a.t, b.t, f)),
      side: v3.norm(v3.lerp(a.side, b.side, f)),
      bank: a.bank + (b.bank - a.bank) * f,
      s: clamped,
    };
  };
}

/**
 * Floor point at arc length s and lateral offset (positive = left of travel), following the bank.
 */
export function surfaceAt(sampleAt, s, offset) {
  const sm = sampleAt(s);
  return {
    p: [sm.p[0] + sm.side[0] * offset, sm.p[1] + sm.bank * offset, sm.p[2] + sm.side[2] * offset],
    t: sm.t,
    side: sm.side,
    bank: sm.bank,
    s,
  };
}

export function buildTrack(opts = {}) {
  const o = { ...TRACK_DEFAULTS, ...opts };
  const control = (o.controlPoints ?? DEFAULT_CONTROL_POINTS).map((p) => p.slice());
  if (o.dropScale && o.dropScale !== 1) {
    const y0 = control[0][1];
    for (const p of control) p[1] = y0 + (p[1] - y0) * o.dropScale;
  }
  const pts = bankCurve(sampleCentreline(control, o.samplesPerSegment), o);

  const totalS = pts[pts.length - 1].s;
  const finishS = totalS - o.finishFromEnd;
  const sampleAt = makeSampleAt(pts, totalS);
  const halfW = o.width / 2;

  // ---- floor ribbon
  const floorPos = [];
  for (const p of pts) {
    const left = [p.p[0] + p.side[0] * halfW, p.p[1] + p.bank * halfW, p.p[2] + p.side[2] * halfW];
    const right = [p.p[0] - p.side[0] * halfW, p.p[1] - p.bank * halfW, p.p[2] - p.side[2] * halfW];
    floorPos.push(...left, ...right);
  }
  const floorIdx = [];
  const wallPos = [];
  const wallIdx = [];
  for (let i = 0; i < pts.length; i++) {
    const L = [floorPos[i * 6], floorPos[i * 6 + 1], floorPos[i * 6 + 2]];
    const R = [floorPos[i * 6 + 3], floorPos[i * 6 + 4], floorPos[i * 6 + 5]];
    wallPos.push(...L, ...v3.add(L, v3.mul(UP, o.wallHeight)), ...R, ...v3.add(R, v3.mul(UP, o.wallHeight)));
    if (i < pts.length - 1) {
      const a = i * 2;
      const b = (i + 1) * 2;
      floorIdx.push(a, a + 1, b + 1, a, b + 1, b);
      const wa = i * 4;
      const wb = (i + 1) * 4;
      // Winding matters: Rapier's trimesh only collides from the side the normal faces, so both walls are
      // wound to face the track (left wall -> inwards = +side, right wall -> inwards = -side). The visual
      // material is DoubleSide, so nothing changes on screen.
      // left wall: bottom, top, top / bottom, top, bottom
      wallIdx.push(wa, wb + 1, wa + 1, wa, wb, wb + 1);
      // right wall: 2 = bottom, 3 = top
      wallIdx.push(wa + 2, wb + 3, wb + 2, wa + 2, wa + 3, wb + 3);
    }
  }

  // ---- neon rails along the top of both walls
  // LineSegments stay one pixel wide in WebGL whatever the camera does, so the glow never reads. Each rail is
  // therefore also emitted as a flat ribbon lying along the direction of travel: same vertices, but wide enough
  // for bloom to catch and for a 720p frame to show as a light strip.
  const railPos = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const base = i * 4;
    const next = (i + 1) * 4;
    railPos.push(...wallPos.slice(base * 3 + 3, base * 3 + 6), ...wallPos.slice(next * 3 + 3, next * 3 + 6));
    railPos.push(...wallPos.slice(base * 3 + 9, base * 3 + 12), ...wallPos.slice(next * 3 + 9, next * 3 + 12));
  }

  const railHalf = 0.05;
  const railStripPos = [];
  const railStripIdx = [];
  const railRibbon = (topAt) => {
    const start = railStripPos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const top = topAt(i);
      const t = pts[i].t;
      railStripPos.push(top[0] - t[0] * railHalf, top[1] + 0.007, top[2] - t[2] * railHalf);
      railStripPos.push(top[0] + t[0] * railHalf, top[1] + 0.007, top[2] + t[2] * railHalf);
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = start + i * 2;
      const b = start + (i + 1) * 2;
      railStripIdx.push(a, a + 1, b + 1, a, b + 1, b);
    }
  };
  // wall vertices come four per sample: left bottom, left top, right bottom, right top
  railRibbon((i) => [wallPos[i * 12 + 3], wallPos[i * 12 + 4], wallPos[i * 12 + 5]]);
  railRibbon((i) => [wallPos[i * 12 + 9], wallPos[i * 12 + 10], wallPos[i * 12 + 11]]);

  // ---- centreline, downsampled, for anything that has to be placed along the track
  const r4 = (n) => Math.round(n * 1e4) / 1e4;
  const spine = { positions: [], tangents: [], sides: [], banks: [], s: [] };
  const step = Math.max(1, Math.round(o.spineStep));
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i];
    spine.positions.push(r4(p.p[0]), r4(p.p[1]), r4(p.p[2]));
    spine.tangents.push(r4(p.t[0]), r4(p.t[1]), r4(p.t[2]));
    spine.sides.push(r4(p.side[0]), r4(p.side[1]), r4(p.side[2]));
    spine.banks.push(r4(p.bank));
    spine.s.push(r4(p.s));
  }
  const last = pts[pts.length - 1];
  if (spine.s[spine.s.length - 1] !== r4(last.s)) {
    spine.positions.push(...last.p.map(r4));
    spine.tangents.push(...last.t.map(r4));
    spine.sides.push(...last.side.map(r4));
    spine.banks.push(r4(last.bank));
    spine.s.push(r4(last.s));
  }

  // ---- checker finish strip (12x2 cells), 9 mm above the floor to avoid z-fighting.
  // Cells are not shared so each one keeps its own flat colour (a shared-vertex grid would smear the checker).
  const stripePos = [];
  const stripeIdx = [];
  const stripeColors = [];
  const cols = 12;
  const rows = 2;
  const s0 = finishS - 0.5;
  const s1 = finishS + 0.5;
  const white = [0.92, 0.96, 1.0];
  const dark = [0.05, 0.08, 0.14];
  const surfacePoint = (s, off) => {
    const sm = sampleAt(s);
    return [sm.p[0] + sm.side[0] * off, sm.p[1] + sm.bank * off + 0.009, sm.p[2] + sm.side[2] * off];
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const sa = s0 + ((s1 - s0) * r) / rows;
      const sb = s0 + ((s1 - s0) * (r + 1)) / rows;
      const oa = halfW - (o.width * c) / cols;
      const ob = halfW - (o.width * (c + 1)) / cols;
      const base = stripePos.length / 3;
      stripePos.push(...surfacePoint(sa, oa), ...surfacePoint(sb, oa), ...surfacePoint(sb, ob), ...surfacePoint(sa, ob));
      stripeIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      const col = (r + c) % 2 === 0 ? white : dark;
      for (let k = 0; k < 4; k++) stripeColors.push(...col);
    }
  }

  // ---- gate and finish arch (visual boxes; the gate collider is created by the simulator)
  const gate = sampleAt(o.gateS);
  const finish = sampleAt(finishS);
  const yawOf = (t) => Math.atan2(t[0], t[2]);
  const props = [];
  for (const sgn of [-1, 1]) {
    const base = surfaceAt(sampleAt, o.gateS, sgn * (halfW + 0.12));
    props.push({ pos: [base.p[0], base.p[1] + 0.62, base.p[2]], size: [0.12, 1.24, 0.12], yaw: yawOf(gate.t), color: '#38e8ff' });
    const fBase = surfaceAt(sampleAt, finishS, sgn * (halfW + 0.18));
    props.push({ pos: [fBase.p[0], fBase.p[1] + 1.15, fBase.p[2]], size: [0.14, 2.3, 0.14], yaw: yawOf(finish.t), color: '#ffd166' });
  }
  props.push({ pos: [gate.p[0], gate.p[1] + 1.24, gate.p[2]], size: [o.width + 0.5, 0.14, 0.12], yaw: yawOf(gate.t), color: '#38e8ff' });
  props.push({ pos: [finish.p[0], finish.p[1] + 2.28, finish.p[2]], size: [o.width + 0.7, 0.16, 0.14], yaw: yawOf(finish.t), color: '#ffd166' });

  // ---- collider = floor + walls (one static trimesh)
  const collPos = [...floorPos, ...wallPos];
  const collIdx = [...floorIdx, ...wallIdx.map((i) => i + floorPos.length / 3)];

  return {
    opts: { ...o, finishS },
    samples: pts,
    totalS,
    finishS,
    width: o.width,
    wallHeight: o.wallHeight,
    sampleAt,
    floor: { positions: floorPos, indices: floorIdx },
    walls: { positions: wallPos, indices: wallIdx },
    rails: { positions: railPos },
    railStrip: { positions: railStripPos, indices: railStripIdx },
    spine,
    stripe: { positions: stripePos, indices: stripeIdx, colors: stripeColors },
    collider: { positions: collPos, indices: collIdx },
    gate: { s: o.gateS, pos: gate.p, t: gate.t, yaw: yawOf(gate.t) },
    finish: { s: finishS, pos: finish.p, t: finish.t, yaw: yawOf(finish.t) },
    props,
  };
}

/** Data checks that catch the mistakes geometry code usually makes (NaN, collapsed width, holes). */
export function validateTrack(track) {
  const problems = [];
  const { floor, walls, collider, samples } = track;
  for (const [name, arr] of [
    ['floor.positions', floor.positions],
    ['walls.positions', walls.positions],
    ['collider.positions', collider.positions],
  ]) {
    if (arr.some((n) => !Number.isFinite(n))) problems.push(`${name} contains a non-finite number`);
  }
  if (track.stripe.positions.some((n) => !Number.isFinite(n))) problems.push('stripe.positions contains a non-finite number');
  const n = samples.length;
  if (floor.indices.length !== (n - 1) * 6) problems.push(`floor has ${floor.indices.length / 3} triangles, expected ${(n - 1) * 2}`);
  if (walls.indices.length !== (n - 1) * 12) problems.push(`walls have ${walls.indices.length / 3} triangles, expected ${(n - 1) * 4}`);
  const maxIdx = Math.max(...floor.indices, ...walls.indices);
  if (maxIdx >= floor.positions.length / 3 + walls.positions.length / 3) problems.push('wall index exceeds the vertex count');
  const stripeVerts = track.stripe.positions.length / 3;
  if (track.stripe.indices.some((i) => i >= stripeVerts)) problems.push('stripe index exceeds the vertex count');
  if (track.stripe.colors.length !== track.stripe.positions.length) problems.push('stripe colours do not match its vertex count');
  if (track.railStrip.positions.some((v) => !Number.isFinite(v))) problems.push('railStrip.positions contains a non-finite number');
  const railVerts = track.railStrip.positions.length / 3;
  if (track.railStrip.indices.some((i) => i >= railVerts)) problems.push('railStrip index exceeds the vertex count');
  if (track.railStrip.indices.length / 3 !== (n - 1) * 4) {
    problems.push(`railStrip has ${track.railStrip.indices.length / 3} triangles, expected ${(n - 1) * 4}`);
  }
  const sp = track.spine;
  const m = sp.s.length;
  if (sp.positions.length !== m * 3 || sp.tangents.length !== m * 3 || sp.sides.length !== m * 3 || sp.banks.length !== m) {
    problems.push('spine arrays disagree on the sample count');
  }
  if (sp.positions.some((v) => !Number.isFinite(v))) problems.push('spine.positions contains a non-finite number');
  for (let i = 1; i < m; i++) {
    if (!(sp.s[i] > sp.s[i - 1])) {
      problems.push(`spine arc length does not increase at sample ${i}`);
      break;
    }
  }
  for (let i = 0; i < m; i++) {
    const tl = Math.hypot(sp.tangents[i * 3], sp.tangents[i * 3 + 1], sp.tangents[i * 3 + 2]);
    const sl = Math.hypot(sp.sides[i * 3], sp.sides[i * 3 + 1], sp.sides[i * 3 + 2]);
    if (Math.abs(tl - 1) > 0.02 || Math.abs(sl - 1) > 0.02) {
      problems.push(`spine sample ${i} has a non-unit frame (tangent ${tl.toFixed(3)}, side ${sl.toFixed(3)})`);
      break;
    }
  }
  if (Math.abs(sp.s[m - 1] - track.totalS) > 0.5) {
    problems.push(`spine stops at s=${sp.s[m - 1]} but the track is ${track.totalS.toFixed(2)} m long`);
  }
  for (let i = 0; i < n; i++) {
    const L = [...floor.positions.slice(i * 6, i * 6 + 3)];
    const R = [...floor.positions.slice(i * 6 + 3, i * 6 + 6)];
    const w = Math.hypot(L[0] - R[0], L[2] - R[2]);
    if (Math.abs(w - track.opts.width) > 1e-6) {
      problems.push(`sample ${i} has width ${w.toFixed(4)}, expected ${track.opts.width}`);
      break;
    }
  }
  // no two distant parts of the track may overlap in plan view
  let minGap = Infinity;
  for (let i = 0; i < n; i++) {
    for (let j = i + 40; j < n; j += 8) {
      const a = samples[i].p;
      const b = samples[j].p;
      const d = Math.hypot(a[0] - b[0], a[2] - b[2]);
      if (d < minGap) minGap = d;
    }
  }
  if (minGap < track.opts.width * 1.2) problems.push(`track passes within ${minGap.toFixed(2)} m of itself (needs ${(track.opts.width * 1.2).toFixed(2)} m)`);
  return problems;
}
