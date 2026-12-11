import { createSpineSampler, curvatureAt, surfaceAt, type SpineSampler } from './spine';
import type { Race3DData } from './scene';

/**
 * The broadcast edit.
 *
 * The simulator records one chase path that follows the pack for the whole race, which is the right call for
 * physics but reads flat over thirty seconds. Everything here turns that single take into a sequence of shots:
 * a drone flyover, a start-line cut, the recorded chase, a rail cam on the straightest part of the track, a low
 * finish-line cam, a slow-motion replay of the crossing and a hero orbit on the champion.
 *
 * It is a pure function of race3d.json and returns look-up tables, because Remotion renders frames out of order:
 * any per-frame decision has to be reproducible from the composition frame number alone.
 */

export type ShotKind = 'establish' | 'gate' | 'chase' | 'rail' | 'finish' | 'replay' | 'card';

export interface Shot {
  kind: ShotKind;
  from: number; // first composition frame
  to: number; // one past the last
  simFrom: number;
  simTo: number; // last simulation frame the shot covers
  speed: number; // simulation frames per composition frame
}

export interface ShotPlan {
  fps: number;
  frames: number; // composition frames: always >= the recorded race
  simOf: Int32Array; // composition frame -> simulation frame for the marbles
  clockOf: Int32Array; // composition frame -> virtual frame for ambient motion (flags, LED boards)
  packOf: Uint8Array; // composition frame -> pack bitmask: 1 = name plates, 2 = motion trails
  poseOf: Float32Array; // composition frame * 6 -> camera x, y, z, target x, y, z
  shots: Shot[];
  crossing: number; // composition frame where the winner crosses live
  cardAt: number; // composition frame the champion card lands on
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Camera sitting `lat` metres off the centreline and `height` above the surface, aimed at a point down the track. */
function aim(
  sampler: SpineSampler,
  s: number,
  lat: number,
  height: number,
  targetS: number,
  targetLat: number,
  targetHeight: number,
): number[] {
  const cam = surfaceAt(sampler, s, lat);
  const tgt = surfaceAt(sampler, targetS, targetLat);
  return [cam.x, cam.y + height, cam.z, tgt.x, tgt.y + targetHeight, tgt.z];
}

interface Segment {
  kind: ShotKind;
  simFrom: number;
  simTo: number;
  frames: number;
  speed: number;
  show: number; // pack bitmask: 1 = name plates, 2 = motion trails
  pose: (sim: number, t: number) => number[];
}

export function planShots(data: Race3DData): ShotPlan {
  const fps = Math.max(1, data.fps || 30);
  const sampler = createSpineSampler(data.track.spine);
  const halfW = data.track.width / 2;
  const finishS = data.track.finishS;
  const gateS = data.track.gateS ?? 2;
  const total = data.track.totalS;
  const lastSim = Math.max(2, data.frames - 1);

  const winner = data.marbles.find((m) => m.id === data.winner) ?? data.marbles[0];
  const rawCross = winner?.finishFrame ?? Math.floor(lastSim * 0.85);
  // the crossing needs enough runway before it for the finish cam and enough race after it for the hero shot
  const crossing = clamp(Math.round(rawCross), Math.round(fps * 5), lastSim - 2);
  // The winner crossing is not the end of the race. Slice-8's last runner finishes 58 frames (1.9 s) after the first,
  // and an edit that cuts to the champion card at the winner's crossing never shows five marbles finish at all.
  const lastFinish = clamp(
    Math.max(crossing + Math.round(fps * 0.5), ...data.marbles.map((m) => m.finishFrame ?? 0)),
    crossing,
    lastSim,
  );

  const est = Math.round(fps * 2.5);
  const gate = Math.round(fps * 1.5);
  const rail = Math.round(fps * 1.3);
  const fin = Math.round(fps * 1.5);
  const replaySpan = Math.round(fps * 0.75);
  const replaySpeed = 0.34;
  const replayFrames = Math.max(8, Math.round(replaySpan / replaySpeed));
  const card = Math.round(fps * 2.8);

  const chaseEnd = crossing - fin;
  const chaseStart = gate;

  // the rail cam wants a straight: the winner's own arc length tells us where they are at any sim frame, so scan
  // the middle of the race for the flattest curvature and cut there
  const progress = winner?.progress ?? [];
  let railSim = Math.round((chaseStart + chaseEnd) / 2);
  let bestCurvature = Infinity;
  const scanFrom = chaseStart + Math.round(fps * 1.5);
  const scanTo = chaseEnd - rail - Math.round(fps * 1.5);
  for (let sim = scanFrom; sim <= scanTo; sim++) {
    const s = progress[sim];
    if (s === undefined || s < 6 || s > total - 12) continue;
    const c = curvatureAt(sampler, s, 3);
    if (c < bestCurvature) {
      bestCurvature = c;
      railSim = sim;
    }
  }
  const railS = progress[railSim] ?? total * 0.5;

  // the finish cam holds on the line until the last runner is home, then a beat more so the crossing does not cut
  // the moment the field clears
  const finishTo = clamp(Math.max(crossing + 5, lastFinish + Math.round(fps * 0.3)), crossing + 5, lastSim);
  // the champion card is a hero portrait, so it freezes the field at the crossing rather than after the last runner is
  // home: by then the whole field is stacked within half a metre of the winner and there is no shot that separates them
  const cardSim = clamp(crossing + Math.round(fps * 0.6), 0, lastSim);
  const cardPose = (() => {
    const idx = clamp(cardSim, 0, (winner?.frames.length ?? 1) - 1);
    const p = winner?.frames[idx] ?? [0, 0, 0, 0, 0, 0, 1];
    const s = progress[idx] ?? finishS;
    const sp = sampler(s);
    // where the runner sits across the ribbon, so the card camera can keep it centred while sweeping the other way
    const lat = (p[0] - sp.p.x) * sp.side.x + (p[2] - sp.p.z) * sp.side.z;
    return { x: p[0], y: p[1], z: p[2], s, lat };
  })();
  // A dolly across the ribbon rather than an orbit. An orbit of even 1.5 m radius puts the camera outside the glass,
  // and the wall's additive rail then sweeps a white band straight over the hero and fogs the marble. Staying inside
  // halfW - 0.3 keeps the champion on clean background for the whole card.
  const latLimit = halfW - 0.3;
  const cardSweep = (t: number) => clamp(cardPose.lat + lerp(-0.55, 0.55, t), -latLimit, latLimit);
  // The card camera has to thread two things at once. It cannot sit inside the runners it is filming, and the champion
  // has to read at a sane size: the fov is 50 degrees, so under about 1.3 m the marble overflows the frame and its
  // white bands blow out, and past 2.4 m the lower-third has no subject. The catch wall sits at the end of the
  // centreline, so pulling further *along* is not available either — search height first, then distance.
  const cardFrame = (() => {
    const hero = [cardPose.x, cardPose.y, cardPose.z];
    const others = data.marbles.slice(1).map((m) => m.frames[clamp(cardSim, 0, m.frames.length - 1)] ?? [0, 0, 0]);
    for (const height of [0.62, 0.8, 1.0, 1.3, 1.7, 2.2, 2.8]) {
      for (let out = 0.8; out <= 4.2; out += 0.3) {
        const s = Math.min(cardPose.s + out, total - 0.15);
        let near = Infinity;
        let far = 0;
        let clear = Infinity;
        for (let k = 0; k <= 4; k++) {
          const cam = surfaceAt(sampler, s, cardSweep(k / 4));
          const y = cam.y + height;
          const d = Math.hypot(cam.x - hero[0], y - hero[1], cam.z - hero[2]);
          near = Math.min(near, d);
          far = Math.max(far, d);
          for (const p of others) clear = Math.min(clear, Math.hypot(cam.x - p[0], y - p[1], cam.z - p[2]));
        }
        if (clear >= 0.85 && near >= 1.3 && far <= 2.4) return { out, height };
      }
    }
    return { out: 1.4, height: 1.9 };
  })();

  const segments: Segment[] = [
    {
      // drone: high above the start gantry, sweeping across the arena and settling into the chase height
      kind: 'establish',
      simFrom: 0,
      simTo: 0,
      frames: est,
      speed: 0,
      show: 0,
      pose: (_sim, t) => {
        const e = smooth(t);
        const s = lerp(0, 11, e);
        return aim(
          sampler,
          s,
          lerp(-7.4, 3.1, e),
          lerp(15.5, 6.4, e),
          s + lerp(21, 11, e),
          lerp(-2.5, 1.2, e),
          lerp(-3.5, -0.4, e),
        );
      },
    },
    {
      // start line: outside the wall but above it and the LED band, aimed short so the field bursts out of the gate
      // toward the lens. Two metres of track sit behind the gate, so there is no room for a camera back there, and
      // the gantry posts stand 1.4 m off the centreline — anything at that height is inside a pillar.
      kind: 'gate',
      simFrom: 0,
      simTo: gate - 1,
      frames: gate,
      speed: 1,
      show: 1,
      pose: () => aim(sampler, gateS + 4.2, -(halfW + 0.9), 1.5, gateS + 1.2, 0.2, 0.1),
    },
    {
      kind: 'chase',
      simFrom: chaseStart,
      simTo: railSim - 1,
      frames: Math.max(1, railSim - chaseStart),
      speed: 1,
      show: 3,
      pose: (sim) => recorded(data, sim),
    },
    {
      // rail cam: outside the wall but high enough to look over it and the LED band, which would otherwise fill
      // the frame from two metres away
      kind: 'rail',
      simFrom: railSim,
      simTo: railSim + rail - 1,
      frames: rail,
      speed: 1,
      show: 3,
      pose: (_sim, t) =>
        aim(sampler, railS - 2.4 + t * 1.1, halfW + 0.5, 1.35, railS + 6.2 - t * 2, -0.1, 0.1),
    },
    {
      kind: 'chase',
      simFrom: railSim + rail,
      simTo: chaseEnd - 1,
      frames: Math.max(1, chaseEnd - (railSim + rail)),
      speed: 1,
      show: 3,
      pose: (sim) => recorded(data, sim),
    },
    {
      // finish line: on the ribbon itself, low, looking back up the track. Off the centreline is worse — the
      // gantry posts stand at 1.55 m and the LED band at 2.25 m, so any side camera ends up inside one of them.
      kind: 'finish',
      simFrom: chaseEnd,
      simTo: finishTo,
      frames: finishTo - chaseEnd + 1,
      speed: 1,
      show: 3,
      pose: () => aim(sampler, finishS + 2.2, 0.45, 0.5, finishS - 2.6, -0.3, 0.34),
    },
    {
      // slow motion off the winner's crossing. The trail history is indexed by simulation frame, not composition
      // frame, so replaying at 0.34x compresses the streaks into short stubs rather than smearing them across the shot.
      kind: 'replay',
      simFrom: clamp(crossing - 12, 0, lastSim),
      simTo: clamp(crossing + 10, 0, lastSim),
      frames: replayFrames,
      speed: replaySpeed,
      show: 3,
      pose: () => aim(sampler, finishS + 3.6, -0.55, 0.62, finishS - 2.4, 0.3, 0.25),
    },
    {
      // hero orbit on the champion, frozen at the moment they cross
      kind: 'card',
      simFrom: cardSim,
      simTo: cardSim,
      frames: card,
      speed: 0,
      show: 0,
      pose: (_sim, t) => {
        const cam = surfaceAt(sampler, Math.min(cardPose.s + cardFrame.out, total - 0.15), cardSweep(smooth(t)));
        return [cam.x, cam.y + cardFrame.height, cam.z, cardPose.x, cardPose.y, cardPose.z];
      },
    },
  ];

  const frames = segments.reduce((n, s) => n + s.frames, 0);
  const simOf = new Int32Array(frames);
  const clockOf = new Int32Array(frames);
  const packOf = new Uint8Array(frames);
  const poseOf = new Float32Array(frames * 6);
  const shots: Shot[] = [];

  let cursor = 0;
  let clock = 0;
  for (const seg of segments) {
    shots.push({ kind: seg.kind, from: cursor, to: cursor + seg.frames, simFrom: seg.simFrom, simTo: seg.simTo, speed: seg.speed });
    const span = seg.simTo - seg.simFrom;
    for (let i = 0; i < seg.frames; i++) {
      const t = seg.frames > 1 ? i / (seg.frames - 1) : 0;
      const sim = Math.round(clamp(seg.simFrom + span * t, 0, lastSim));
      const f = cursor + i;
      simOf[f] = sim;
      packOf[f] = seg.show;
      // ambient life (flags, LED scroll) runs on its own monotonic clock: it slows down with a replay instead of
      // rewinding, and keeps moving while the field is held at the gate or frozen for the champion card
      const advance = seg.speed === 0 ? 1 : seg.speed;
      clock = i === 0 ? Math.max(clock, seg.simFrom) : clock + advance;
      clockOf[f] = Math.round(clock);
      const p = seg.pose(sim, t);
      poseOf[f * 6] = p[0];
      poseOf[f * 6 + 1] = p[1];
      poseOf[f * 6 + 2] = p[2];
      poseOf[f * 6 + 3] = p[3];
      poseOf[f * 6 + 4] = p[4];
      poseOf[f * 6 + 5] = p[5];
    }
    cursor += seg.frames;
  }

  const finishShot = shots.find((s) => s.kind === 'finish');
  const cardShot = shots.find((s) => s.kind === 'card');
  return {
    fps,
    frames,
    simOf,
    clockOf,
    packOf,
    poseOf,
    shots,
    crossing: clamp(crossing - (finishShot?.simFrom ?? crossing) + (finishShot?.from ?? 0), 0, frames - 1),
    cardAt: cardShot?.from ?? frames - card,
  };
}

/** The recorded chase pose, clamped so a short camera array can never run off the end. */
function recorded(data: Race3DData, sim: number): number[] {
  const path = data.camera;
  const idx = clamp(Math.round(sim), 0, Math.max(0, path.length - 1));
  const cam = path[idx] ?? [0, 12, 0, 0, 0, 0];
  return [cam[0], cam[1], cam[2], cam[3], cam[4], cam[5]];
}
