import React from 'react';
import { Composition, registerRoot } from 'remotion';
import { Race3D } from './Race3D';

/**
 * Remotion entry for the 3D marble race (separate from src/index.ts and src/race/index.ts).
 *
 *   node race3d/simulate3d.mjs --out D:\YouTubeStudio\races3d\slice-8
 *   node scripts/render-race3d.mjs --race-dir D:\YouTubeStudio\races3d\slice-8
 *
 * The race folder is the public dir: src/race3d/Race3D.tsx fetches race3d.json from it.
 */
const Race3DRoot: React.FC = () => (
  <>
    <Composition
      id="Race3D"
      component={Race3D}
      durationInFrames={900}
      fps={30}
      width={1280}
      height={720}
    />
  </>
);

registerRoot(Race3DRoot);
