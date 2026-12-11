#!/usr/bin/env node
/**
 * Captures single frames from a pre-simulated 3D race without encoding a video.
 *
 *   node scripts/stills-race3d.mjs --race-dir D:\YouTubeStudio\races3d\slice-8 \
 *        --frames 40,95,300,466,846 --out-dir D:\YouTubeStudio\temp
 *
 * A 90-frame proof costs about two minutes of rendering; a shot check needs seven frames from seven different parts
 * of the edit, so stills are the cheap way to look at framing, clipping and the HUD before committing to a render.
 * The frames are composition frames, i.e. the same numbering the MP4 gets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { ensureBrowser, renderStill, selectComposition } from '@remotion/renderer';

const STUDIO_TEMP = 'D:\\YouTubeStudio\\temp';
if (!process.env.TEMP || process.env.TEMP.startsWith('C:')) process.env.TEMP = STUDIO_TEMP;
if (!process.env.TMP || process.env.TMP.startsWith('C:')) process.env.TMP = STUDIO_TEMP;
fs.mkdirSync(process.env.TEMP, { recursive: true });

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, '..');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, []),
);
const fail = (msg) => {
  console.error(`[race3d-stills] STOPPED: ${msg}`);
  process.exit(1);
};
if (!args['race-dir']) fail('usage: node scripts/stills-race3d.mjs --race-dir <folder with race3d.json> --frames 0,10');
const raceDir = path.resolve(args['race-dir']);
const dataFile = path.join(raceDir, 'race3d.json');
if (!fs.existsSync(dataFile)) fail(`${dataFile} not found. Run race3d/simulate3d.mjs first.`);
const list = (args.frames ?? '0')
  .split(',')
  .map((v) => parseInt(v.trim(), 10))
  .filter((v) => Number.isFinite(v));
if (!list.length) fail('--frames must look like 40,95,300');
const outDir = path.resolve(args['out-dir'] ?? STUDIO_TEMP);
fs.mkdirSync(outDir, { recursive: true });
const prefix = args.prefix ?? 'still';
const cacheDir = path.resolve(args.cache ?? 'D:\\YouTubeStudio\\cache\\remotion');
const browserExecutable = args.browser ? path.resolve(args.browser) : null;

if (!browserExecutable) await ensureBrowser({ logLevel: 'warn' });
const bundleDir = path.join(cacheDir, `bundle-race3d-stills-${Date.now()}`);
const serveUrl = await bundle({
  entryPoint: path.join(moduleRoot, 'src', 'race3d', 'index.tsx'),
  outDir: bundleDir,
  publicDir: raceDir,
  onProgress: () => {},
});
const composition = await selectComposition({ serveUrl, id: 'Race3D', browserExecutable, logLevel: 'warn' });
console.log(`[race3d-stills] ${composition.durationInFrames} frame edit at ${composition.width}x${composition.height}`);

for (const frame of list) {
  if (frame < 0 || frame >= composition.durationInFrames) {
    console.warn(`[race3d-stills] skipping frame ${frame}: outside 0-${composition.durationInFrames - 1}`);
    continue;
  }
  const out = path.join(outDir, `${prefix}-${String(frame).padStart(4, '0')}.png`);
  const t = Date.now();
  await renderStill({
    composition,
    serveUrl,
    frame,
    // renderStill writes to `output`; any other key is ignored and the image only comes back as a buffer
    output: out,
    overwrite: true,
    imageFormat: 'png',
    browserExecutable,
    chromiumOptions: { gl: args.gl ?? 'angle' },
    timeoutInMilliseconds: 180_000,
    logLevel: 'warn',
  });
  // renderStill resolves before the file is visible sometimes; prove it landed rather than trusting the promise
  if (!fs.existsSync(out)) fail(`renderStill reported frame ${frame} but ${out} is not on disk`);
  console.log(`[race3d-stills] ${frame} -> ${out} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
}
fs.rmSync(bundleDir, { recursive: true, force: true });
