import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrack, sampleCentreline, validateTrack, TRACK_DEFAULTS, DEFAULT_CONTROL_POINTS } from '../track3d.mjs';

const track = buildTrack();
const samples = track.samples;

function triNormal(positions, indices, offset) {
  const a = indices[offset];
  const b = indices[offset + 1];
  const c = indices[offset + 2];
  const pa = positions.slice(a * 3, a * 3 + 3);
  const pb = positions.slice(b * 3, b * 3 + 3);
  const pc = positions.slice(c * 3, c * 3 + 3);
  const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
  const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const len = Math.hypot(...n) || 1;
  return n.map((x) => x / len);
}

test('the default track validates without problems', () => {
  assert.deepEqual(validateTrack(track), []);
});

test('sample and triangle counts follow the default layout', () => {
  const expectedSamples = (DEFAULT_CONTROL_POINTS.length - 1) * TRACK_DEFAULTS.samplesPerSegment + 1;
  assert.equal(samples.length, expectedSamples);
  assert.equal(track.floor.indices.length, (expectedSamples - 1) * 6);
  assert.equal(track.walls.indices.length, (expectedSamples - 1) * 12);
  assert.equal(track.rails.positions.length, (expectedSamples - 1) * 12);
});

test('the ribbon keeps a constant width for the whole run', () => {
  for (let i = 0; i < samples.length; i++) {
    const l = track.floor.positions.slice(i * 6, i * 6 + 3);
    const r = track.floor.positions.slice(i * 6 + 3, i * 6 + 6);
    const w = Math.hypot(l[0] - r[0], l[2] - r[2]);
    assert.ok(Math.abs(w - TRACK_DEFAULTS.width) < 1e-9, `sample ${i} is ${w.toFixed(4)} m wide`);
  }
});

test('both glass walls face the inside of the track (Rapier trimesh contacts are one-sided)', () => {
  for (let i = 0; i < samples.length - 1; i++) {
    const center = samples[i].p;
    for (let k = 0; k < 4; k++) {
      const offset = i * 12 + k * 3;
      const normal = triNormal(track.walls.positions, track.walls.indices, offset);
      const tri = track.walls.indices.slice(offset, offset + 3);
      const centroid = [0, 0, 0];
      for (const idx of tri) {
        centroid[0] += track.walls.positions[idx * 3] / 3;
        centroid[1] += track.walls.positions[idx * 3 + 1] / 3;
        centroid[2] += track.walls.positions[idx * 3 + 2] / 3;
      }
      const inward = [center[0] - centroid[0], center[2] - centroid[2]];
      const len = Math.hypot(...inward) || 1;
      const facing = (normal[0] * inward[0] + normal[2] * inward[1]) / len;
      assert.ok(facing > 0.5, `wall triangle ${i}/${k} faces away from the track (${facing.toFixed(2)})`);
    }
  }
});

test('rails sit exactly on the wall tops', () => {
  const tops = new Set();
  for (let i = 0; i < samples.length; i++) {
    for (const v of [1, 3]) {
      const o = (i * 4 + v) * 3;
      tops.add(track.walls.positions.slice(o, o + 3).map((n) => n.toFixed(5)).join(','));
    }
  }
  const rail = track.rails.positions;
  for (let i = 0; i < rail.length; i += 3) {
    const key = [rail[i], rail[i + 1], rail[i + 2]].map((n) => n.toFixed(5)).join(',');
    assert.ok(tops.has(key), `rail point ${i / 3} is not a wall-top vertex`);
  }
});

test('the checker stripe stays inside its vertex buffer and has one colour per vertex', () => {
  const verts = track.stripe.positions.length / 3;
  assert.equal(track.stripe.colors.length, track.stripe.positions.length);
  assert.ok(track.stripe.indices.every((i) => i >= 0 && i < verts));
  assert.ok(verts % 4 === 0, 'each checker cell owns four vertices');
});

test('the finish sits the configured distance from the end', () => {
  assert.ok(Math.abs(track.finishS - (track.totalS - TRACK_DEFAULTS.finishFromEnd)) < 1e-9);
});

test('dropScale only squashes height, not the plan layout', () => {
  const flat = buildTrack({ dropScale: 0.5 });
  const span = (t) => {
    const ys = t.floor.positions.filter((_, i) => i % 3 === 1);
    return Math.max(...ys) - Math.min(...ys);
  };
  assert.ok(Math.abs(span(flat) - span(track) * 0.5) < 0.05);
  assert.ok(Math.abs(flat.totalS - track.totalS) < 0.05 * track.totalS);
});

test('geometry is deterministic for the same options', () => {
  const again = buildTrack();
  assert.deepEqual(again.floor.positions, track.floor.positions);
  assert.deepEqual(again.walls.indices, track.walls.indices);
});

test('banking stays within the limit and flattens the start', () => {
  for (const s of samples) {
    assert.ok(Math.abs(s.bank) <= TRACK_DEFAULTS.maxBank + 1e-12);
    if (s.s < 1) assert.ok(Math.abs(s.bank) <= TRACK_DEFAULTS.maxBank / 3 + 1e-12);
  }
});

test('the centreline contains no non-finite points', () => {
  for (const s of sampleCentreline(DEFAULT_CONTROL_POINTS, 12)) assert.ok(s.p.every(Number.isFinite));
});
