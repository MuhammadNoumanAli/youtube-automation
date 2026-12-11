import * as THREE from 'three';

/**
 * Reads the centreline that race3d/simulate3d.mjs records in race3d.json.
 *
 * Everything that is not the ribbon itself — grandstands, floodlights, LED boards, flags, and the extra cameras —
 * has to be positioned relative to a track that curves and banks in three dimensions. The spine arrays are the
 * downsampled centreline, and this module turns them back into a frame (position, tangent, left, bank) at any
 * arc length, which is the same interpolation the geometry used when it was built.
 */

export interface SpineArrays {
  positions: number[];
  tangents: number[];
  sides: number[];
  banks: number[];
  s: number[];
}

export interface SpinePose {
  p: THREE.Vector3;
  t: THREE.Vector3;
  side: THREE.Vector3;
  bank: number;
  s: number;
}

export type SpineSampler = (s: number, out?: SpinePose) => SpinePose;

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

export function createSpineSampler(spine: SpineArrays): SpineSampler {
  const n = spine.s.length;
  const total = n > 0 ? spine.s[n - 1] : 0;
  return (s: number, out?: SpinePose) => {
    const clamped = Math.max(0, Math.min(total, s));
    let lo = 0;
    let hi = Math.max(0, n - 1);
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (spine.s[mid] <= clamped) lo = mid;
      else hi = mid;
    }
    const sa = spine.s[lo];
    const sb = spine.s[hi];
    const f = sb > sa ? (clamped - sa) / (sb - sa) : 0;
    const pose: SpinePose = out ?? {
      p: new THREE.Vector3(),
      t: new THREE.Vector3(),
      side: new THREE.Vector3(),
      bank: 0,
      s: clamped,
    };
    pose.s = clamped;
    pose.bank = lerp(spine.banks[lo], spine.banks[hi], f);
    pose.p.set(
      lerp(spine.positions[lo * 3], spine.positions[hi * 3], f),
      lerp(spine.positions[lo * 3 + 1], spine.positions[hi * 3 + 1], f),
      lerp(spine.positions[lo * 3 + 2], spine.positions[hi * 3 + 2], f),
    );
    pose.t.set(
      lerp(spine.tangents[lo * 3], spine.tangents[hi * 3], f),
      lerp(spine.tangents[lo * 3 + 1], spine.tangents[hi * 3 + 1], f),
      lerp(spine.tangents[lo * 3 + 2], spine.tangents[hi * 3 + 2], f),
    ).normalize();
    pose.side.set(
      lerp(spine.sides[lo * 3], spine.sides[hi * 3], f),
      lerp(spine.sides[lo * 3 + 1], spine.sides[hi * 3 + 1], f),
      lerp(spine.sides[lo * 3 + 2], spine.sides[hi * 3 + 2], f),
    ).normalize();
    return pose;
  };
}

/** Point on the track surface at a lateral offset (positive = left of travel), following the bank. */
export function surfaceAt(sampler: SpineSampler, s: number, offset: number, out?: THREE.Vector3): THREE.Vector3 {
  const pose = sampler(s);
  const v = out ?? new THREE.Vector3();
  return v.set(
    pose.p.x + pose.side.x * offset,
    pose.p.y + pose.bank * offset,
    pose.p.z + pose.side.z * offset,
  );
}

/** Heading in radians for rotation.y, matching how the track props are oriented. */
export function yawOf(pose: SpinePose): number {
  return Math.atan2(pose.t.x, pose.t.z);
}

/** How hard the track is turning at s, in radians per metre. Low values are straights. */
export function curvatureAt(sampler: SpineSampler, s: number, span = 2.5): number {
  const a = sampler(s - span);
  const b = sampler(s + span);
  const dot = Math.max(-1, Math.min(1, a.t.dot(b.t)));
  return Math.acos(dot) / (2 * span);
}
