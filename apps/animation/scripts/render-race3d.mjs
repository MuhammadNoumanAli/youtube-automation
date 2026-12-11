#!/usr/bin/env node
/**
 * Renders a pre-simulated 3D marble race (race3d/simulate3d.mjs) with Remotion + three.js.
 *
 *   node scripts/render-race3d.mjs --race-dir D:\YouTubeStudio\races3d\slice-8 \
 *        [--out D:\YouTubeStudio\races3d\slice-8.mp4] [--gl angle|swangle] [--concurrency 2]
 *        [--frames 0-59] [--browser <chrome>] [--cache <dir>]
 *
 * <race-dir> holds race3d.json and is used as Remotion's public dir. The video is encoded straight from
 * renderMedia (JPEG frames -> H.264) so no frame sequence stays behind on disk. Output files are timestamped:
 * an existing MP4 is never overwritten.
 *
 * --gl angle uses the real GPU through ANGLE/D3D11 (fast, needs a working Windows GPU driver);
 * --gl swangle renders with software WebGL (slower, always works). Use --frames 0-59 for a two-second proof.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { ensureBrowser, renderMedia, selectComposition } from '@remotion/renderer';

// keep Remotion/Chrome scratch off the nearly-full C: drive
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
  console.error(`[race3d-render] STOPPED: ${msg}`);
  process.exit(1);
};
if (!args['race-dir']) fail('usage: node scripts/render-race3d.mjs --race-dir <folder with race3d.json>');
const raceDir = path.resolve(args['race-dir']);
const dataFile = path.join(raceDir, 'race3d.json');
if (!fs.existsSync(dataFile)) fail(`${dataFile} not found. Run race3d/simulate3d.mjs first.`);
const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
if (data.version !== 1) fail(`unsupported race3d.json version ${data.version}`);

const cacheDir = path.resolve(args.cache ?? 'D:\\YouTubeStudio\\cache\\remotion');
const gl = args.gl ?? 'angle';
const concurrency = Math.max(1, parseInt(args.concurrency ?? '2', 10) || 2);
const browserExecutable = args.browser ? path.resolve(args.browser) : null;
let frameRange = null;
if (args.frames) {
  const m = String(args.frames).match(/^(\d+)-(\d+)$/);
  if (!m) fail('--frames must look like 0-59');
  frameRange = [parseInt(m[1], 10), parseInt(m[2], 10)];
}
const uniquePath = (target) => {
  if (!fs.existsSync(target)) return target;
  const { dir, name, ext } = path.parse(target);
  return path.join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}${ext}`);
};
const fmt = (sec) => (sec < 90 ? `${sec.toFixed(1)} s` : `${(sec / 60).toFixed(1)} min`);

// ffprobe: --ffprobe, FFMPEG_PATH, PATH, then the copy inside Remotion's compositor package
function remotionBinary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const base = path.join(moduleRoot, 'node_modules', '@remotion');
  if (!fs.existsSync(base)) return null;
  for (const d of fs.readdirSync(base)) {
    if (!d.startsWith('compositor-')) continue;
    const p = path.join(base, d, exe);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
function findTool(name, explicit) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [explicit, exe, remotionBinary(name)].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0) return bin;
  }
  return null;
}

if (!browserExecutable) await ensureBrowser({ logLevel: 'warn' });
fs.mkdirSync(cacheDir, { recursive: true });
const bundleDir = path.join(cacheDir, `bundle-race3d-${Date.now()}`);
const tb = Date.now();
const serveUrl = await bundle({
  entryPoint: path.join(moduleRoot, 'src', 'race3d', 'index.tsx'),
  outDir: bundleDir,
  publicDir: raceDir,
  onProgress: () => {},
});
console.log(`[race3d-render] bundled in ${fmt((Date.now() - tb) / 1000)}`);

const composition = await selectComposition({
  serveUrl,
  id: 'Race3D',
  browserExecutable,
  logLevel: 'warn',
  timeoutInMilliseconds: 120_000,
});
// The composition is longer than the recorded race: calculateMetadata adds the flyover, the replay and the
// champion card on top of it, so the only hard rules are that the frame rate matches and no racing is cut off.
if (composition.fps !== data.fps) {
  fail(`composition runs at ${composition.fps} fps but race3d.json is ${data.fps} fps.`);
}
if (composition.durationInFrames < data.frames) {
  fail(
    `composition is ${composition.durationInFrames} frames but race3d.json recorded ${data.frames}. ` +
      'The shot plan is dropping simulation frames — check planShots().',
  );
}

const out = uniquePath(path.resolve(args.out ?? path.join(raceDir, `${data.id}-3d.mp4`)));
fs.mkdirSync(path.dirname(out), { recursive: true });
const partial = `${out}.partial.mp4`;
const frames = frameRange ? frameRange[1] - frameRange[0] + 1 : composition.durationInFrames;
console.log(
  `[race3d-render] ${data.id}: ${frames} frame(s) at ${composition.width}x${composition.height}, ${data.fps} fps, ` +
    `${composition.durationInFrames} in the edit over ${data.frames} recorded, ` +
    `gl=${gl}, concurrency=${concurrency}${frameRange ? `, range ${frameRange[0]}-${frameRange[1]}` : ''}`,
);

let lastBeat = 0;
const t0 = Date.now();
await renderMedia({
  composition,
  serveUrl,
  codec: 'h264',
  crf: 18,
  x264Preset: 'veryfast',
  pixelFormat: 'yuv420p',
  colorSpace: 'bt709',
  imageFormat: 'jpeg',
  jpegQuality: 92,
  muted: true,
  outputLocation: partial,
  concurrency,
  overwrite: true,
  browserExecutable,
  chromiumOptions: { gl },
  timeoutInMilliseconds: 180_000,
  logLevel: 'warn',
  ...(frameRange ? { frameRange } : {}),
  onProgress: ({ progress }) => {
    const now = Date.now();
    if (now - lastBeat > 5000 || progress === 1) {
      lastBeat = now;
      process.stdout.write(`  ${Math.floor(progress * 100)}%\r`);
    }
  },
});
fs.renameSync(partial, out);
const renderSeconds = (Date.now() - t0) / 1000;
const fpsRendered = frames / renderSeconds;
console.log(`\n[race3d-render] rendered ${frames} frames in ${fmt(renderSeconds)} (${fpsRendered.toFixed(2)} fps) -> ${out}`);

// ---- verify what actually landed on disk
const ffprobe = findTool('ffprobe', args.ffprobe);
let probe = null;
if (!ffprobe) {
  console.warn('[race3d-render] ffprobe not found; skipping the container check');
} else {
  const res = spawnSync(
    ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', out],
    { encoding: 'utf8', windowsHide: true },
  );
  if (res.status !== 0) fail(`ffprobe failed:\n${res.stderr}`);
  probe = JSON.parse(res.stdout);
  const video = probe.streams.find((s) => s.codec_type === 'video');
  if (!video) fail('no video stream in the rendered file');
  const duration = parseFloat(probe.format.duration);
  const expect = frames / data.fps;
  if (Math.abs(duration - expect) > 0.35) fail(`duration is ${duration.toFixed(2)} s, expected ${expect.toFixed(2)} s`);
  console.log(
    `[race3d-render] verified: ${video.codec_name} ${video.width}x${video.height}, ${duration.toFixed(2)} s, ` +
      `${Math.round(parseFloat(probe.format.size) / 1024 / 1024)} MB`,
  );
}

const meta = {
  race: data.id,
  winner: data.winner,
  file: out,
  frames,
  compositionFrames: composition.durationInFrames,
  raceFrames: data.frames,
  fps: data.fps,
  width: composition.width,
  height: composition.height,
  gl,
  concurrency,
  frameRange,
  renderSeconds: Math.round(renderSeconds * 10) / 10,
  framesPerSecond: Math.round(fpsRendered * 100) / 100,
  durationSeconds: Math.round((frames / data.fps) * 100) / 100,
  renderedAt: new Date().toISOString(),
  probe: probe
    ? { codec: probe.format.format_name, size: Number(probe.format.size), duration: Number(probe.format.duration) }
    : null,
};
fs.writeFileSync(path.join(raceDir, 'video.json'), JSON.stringify(meta, null, 1));
fs.rmSync(bundleDir, { recursive: true, force: true });
console.log(`[race3d-render] wrote ${path.join(raceDir, 'video.json')}`);
