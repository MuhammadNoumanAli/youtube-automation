import React from 'react';
import { CalculateMetadataFunction, Composition, registerRoot, staticFile } from 'remotion';
import { Race3D } from './Race3D';
import { planShots, type ShotPlan } from './shots';

/**
 * Remotion entry for the 3D marble race (separate from src/index.ts and src/race/index.ts).
 *
 *   node race3d/simulate3d.mjs --out D:\YouTubeStudio\races3d\slice-8
 *   node scripts/render-race3d.mjs --race-dir D:\YouTubeStudio\races3d\slice-8
 *
 * The race folder is the public dir: src/race3d/Race3D.tsx fetches race3d.json from it.
 *
 * The length is not a constant. The broadcast edit adds a flyover, a slow-motion replay and a champion card on top
 * of the recorded race, so calculateMetadata reads the same race3d.json the component will and derives the frame
 * count from the shot plan. One source of truth, and the render script can never drift out of step with it.
 */
type Race3DProps = Record<string, never>;

export const race3DMetadata: CalculateMetadataFunction<Race3DProps> = async ({ props, abortSignal }) => {
  const res = await fetch(staticFile('race3d.json'), { signal: abortSignal });
  if (!res.ok) throw new Error(`race3d.json not found in the public dir (${res.status}) — run race3d/simulate3d.mjs first`);
  const data = await res.json();
  const plan: ShotPlan = planShots(data);
  return { durationInFrames: plan.frames, fps: plan.fps, width: 1280, height: 720, props };
};

const Race3DRoot: React.FC = () => (
  <>
    <Composition
      id="Race3D"
      component={Race3D}
      durationInFrames={900}
      fps={30}
      width={1280}
      height={720}
      calculateMetadata={race3DMetadata}
    />
  </>
);

registerRoot(Race3DRoot);
