#!/usr/bin/env node
/**
 * Voice-over narration for a rendered marble race (race/simulate.mjs + scripts/render-race.mjs).
 *
 *   node scripts/narrate-race.mjs --race-dir D:\YouTubeStudio\races\test-10
 *   node scripts/narrate-race.mjs --race-dir D:\YouTubeStudio\races\test-10 --video <in.mp4> --out <out.mp4>
 *        [--voice am_michael|af_heart|...] [--speed 1] [--gap 0.5] [--force] [--fake]
 *        [--audio-root <dir>] [--ffmpeg <path>]
 *
 * Reuses the local voice pipeline (apps/animation/voice: Kokoro on sherpa-onnx, no network): every milestone line is
 * synthesised, cached and measured, then placed on the race timeline from the replay metadata:
 *
 *   intro card -> first gate -> halfway -> stage starting with 8 / 4 / 2 countries -> winner reveal -> outro
 *
 * The real country count, stage count and winner name are filled in. The narration is mixed over the race's own
 * sound effects (kept at half volume), and a plain narration track is written too, so the ending is never lost if
 * an older video's podium is shorter than the script.
 *
 * Writes under <race-dir>\narration\ (manifest + WAV track) and next to the race video (default
 * <race-dir>\..\<race id>-narrated.mp4). The source video is never modified; an existing output gets a timestamp.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateVoice } from '../voice/generate.mjs';
import { loadConfig } from '../voice/config.mjs';
import { buildNarration, scheduleNarration } from '../race/narration.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, '..');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, []),
);
const fail = (msg) => {
  console.error(`[narrate] STOPPED: ${msg}`);
  process.exit(1);
};
if (!args['race-dir']) fail('usage: node scripts/narrate-race.mjs --race-dir <folder from race/simulate.mjs> [--video <mp4>] [--out <mp4>]');

const raceDir = path.resolve(args['race-dir']);
const metaFile = path.join(raceDir, 'replay', 'race.json');
if (!fs.existsSync(metaFile)) fail(`${metaFile} not found. Simulate and render the race first.`);
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
if (meta.version !== 1) fail(`unsupported replay version ${meta.version}`);

const countriesFile = path.join(moduleRoot, 'src', 'race', 'countries.json');
const names = Object.fromEntries((JSON.parse(fs.readFileSync(countriesFile, 'utf8')).countries ?? []).map((c) => [c.id, c.name]));

// ------------------------------------------------------------------ tools + files

function remotionBinary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const base = path.join(moduleRoot, 'node_modules', '@remotion');
  if (!fs.existsSync(base)) return null;
  for (const d of fs.readdirSync(base)) {
    if (!d.startsWith('compositor-')) continue;
    const p = path.join(base, d, exe);
    if (fs.existsSync(p)) return { bin: p, dir: path.join(base, d) };
  }
  return null;
}
function findTool(name, explicit) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [explicit && { bin: explicit }, { bin: exe }, remotionBinary(name)].filter(Boolean);
  for (const c of candidates) {
    if (spawnSync(c.bin, ['-version'], { encoding: 'utf8', windowsHide: true }).status === 0) return c;
  }
  return null;
}
function run(tool, argv) {
  const env = { ...process.env };
  if (tool.dir && process.platform === 'linux') env.LD_LIBRARY_PATH = `${tool.dir}:${env.LD_LIBRARY_PATH ?? ''}`;
  const r = spawnSync(tool.bin, argv, { encoding: 'utf8', windowsHide: true, env, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${path.basename(tool.bin)} failed (exit ${r.status}):\n${r.stderr || r.stdout}`);
  return r.stdout;
}

const ffmpeg = findTool('ffmpeg', args.ffmpeg ?? process.env.FFMPEG_PATH);
if (!ffmpeg) fail('no ffmpeg found (pass --ffmpeg <path> or set FFMPEG_PATH).');
const ffprobe = findTool('ffprobe', args.ffprobe);

function newestRaceVideo() {
  if (args.video) {
    const v = path.resolve(args.video);
    if (!fs.existsSync(v)) fail(`video not found: ${v}`);
    return v;
  }
  const dir = path.dirname(raceDir);
  // <id>.mp4, or the timestamped name render-race uses when <id>.mp4 already exists. Newest wins: a stale
  // <id>.mp4 must not hide the fresh timestamped render.
  const candidates = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.mp4$/i.test(e.name) && e.name.startsWith(meta.id) && !/narrat/i.test(e.name))
    .map((e) => ({ file: path.join(dir, e.name), mtime: fs.statSync(path.join(dir, e.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!candidates.length) fail(`no rendered video for ${meta.id} in ${dir}. Render it first or pass --video <file>.`);
  return candidates[0].file;
}
const video = newestRaceVideo();

const uniquePath = (target) => {
  if (!fs.existsSync(target)) return target;
  const { dir, name, ext } = path.parse(target);
  return path.join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}${ext}`);
};
const out = uniquePath(args.out ? path.resolve(args.out) : path.join(path.dirname(raceDir), `${meta.id}-narrated.mp4`));
const narrationDir = path.join(raceDir, 'narration');
fs.mkdirSync(narrationDir, { recursive: true });
fs.mkdirSync(path.dirname(out), { recursive: true });

function probe(file) {
  if (!ffprobe) return null;
  const r = spawnSync(ffprobe.bin, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name', '-of', 'json', file], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;
  return JSON.parse(r.stdout);
}
const baseProbe = probe(video);
const baseSeconds = baseProbe ? parseFloat(baseProbe.format.duration) : meta.totalFrames / meta.fps;
const baseAudio = baseProbe ? baseProbe.streams.some((s) => s.codec_type === 'audio') : true;

// ------------------------------------------------------------------ script + voice

const voiceSpec = { engine: 'kokoro', voice: args.voice ?? 'am_michael', speed: Math.max(0.5, Math.min(2, parseFloat(args.speed ?? '1') || 1)) };
const plan = buildNarration(meta, { names });
const gap = args.gap !== undefined ? Math.max(0, parseFloat(args.gap) || 0) : plan.gap;
const script = {
  schemaVersion: 1,
  videoId: `${meta.id}-voiceover`,
  language: 'en',
  narrator: { voice: voiceSpec },
  characters: {},
  lines: plan.lines.map((l) => ({ id: l.id, scene: l.scene, speaker: 'narrator', text: l.text })),
};

const cfg = loadConfig(args['audio-root'] ? { audioRoot: path.resolve(args['audio-root']) } : {});
if (args.fake) cfg.fake = { kokoro: 'ok', piper: 'ok' };
const display = `${meta.title}: ${meta.competitors.length} countries, ${meta.stageCount} stages, winner ${names[meta.winner] ?? meta.winner}`;
console.log(`[narrate] ${display}`);
console.log(`[narrate] video: ${video}`);
console.log(`[narrate] voice: kokoro ${voiceSpec.voice} at speed ${voiceSpec.speed}${cfg.fake ? '   (FAKE test tones)' : ''}`);

const manifest = await generateVoice({ script, source: { kind: 'race', file: metaFile }, cfg, force: Boolean(args.force), log: (line) => console.log(line) });
const failed = manifest.lines.filter((l) => l.error);
if (failed.length) {
  fail(
    `voice generation incomplete (${failed.length} of ${manifest.lines.length} lines failed).\n` +
      `The race video is unchanged. Check the local TTS setup (models under D:\\YouTubeStudio\\models\\tts and the runtime under D:\\YouTubeStudio\\runtime\\sherpa-onnx; scripts\\voice.ps1 -Smoke).\n` +
      failed.map((l) => `  ${l.id}: ${l.error}`).join('\n'),
  );
}
const durations = Object.fromEntries(manifest.lines.map((l) => [l.id, l.durationMs / 1000]));
const wavFor = Object.fromEntries(manifest.lines.map((l) => [l.id, l.cachePath]));

const videoSeconds = meta.totalFrames / meta.fps;
const { lines, issues } = scheduleNarration(plan, durations, { videoSeconds, gap });

console.log(`[narrate] ${lines.length} lines, ${lines.reduce((a, l) => a + l.duration, 0).toFixed(1)} s of speech`);
for (const issue of issues) console.log(`[narrate] NOTE: ${issue.line}: ${issue.problem}. ${issue.suggestion ?? ''}`);

// ------------------------------------------------------------------ narration track

const speech = lines.map((l) => ({ ...l, wav: wavFor[l.id] }));
const trackSeconds = Math.max(videoSeconds, ...speech.map((l) => l.end)) + 0.2;
const wavFile = path.join(narrationDir, 'narration.wav');
// No video input here: the first line is input 0.
const filters = speech.map((l, i) => `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${Math.round(l.start * 1000)}:all=1[n${i}]`);
filters.push(`${speech.map((_, i) => `[n${i}]`).join('')}amix=inputs=${speech.length}:normalize=0:duration=longest,apad,alimiter=limit=0.95[a]`);
const wavArgs = ['-hide_banner', '-loglevel', 'error', '-y'];
for (const l of speech) wavArgs.push('-i', l.wav);
wavArgs.push('-filter_complex', filters.join(';'), '-map', '[a]', '-t', String(trackSeconds), '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2', wavFile);
try {
  run(ffmpeg, wavArgs);
} catch (e) {
  fail(`building the narration track failed:\n${e.message}`);
}
console.log(`[narrate] narration track: ${wavFile} (${trackSeconds.toFixed(1)} s)`);

// ------------------------------------------------------------------ mix into the video

// Kokoro lines come out quiet (peaks around -11 dBFS), so lift the narration track to about -1.5 dBFS peak.
// Without this the voice sits at the same level as the race sound effects instead of on top of them.
function peakDb(file) {
  const env = { ...process.env };
  if (ffmpeg.dir && process.platform === 'linux') env.LD_LIBRARY_PATH = `${ffmpeg.dir}:${env.LD_LIBRARY_PATH ?? ''}`;
  const r = spawnSync(ffmpeg.bin, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8', windowsHide: true, env });
  const m = /max_volume:\s*(-?[\d.]+) dB/.exec(`${r.stderr ?? ''}\n${r.stdout ?? ''}`);
  return m ? parseFloat(m[1]) : null;
}
const voicePeak = peakDb(wavFile);
const voiceGain = voicePeak === null ? 8 : Math.max(0, Math.min(15, -1.5 - voicePeak));
console.log(`[narrate] voice peak ${voicePeak === null ? 'unknown' : `${voicePeak.toFixed(1)} dB`} -> gain +${voiceGain.toFixed(1)} dB`);

const mixFilter = baseAudio
  ? `[0:a]volume=0.5[bed];[1:a]volume=${voiceGain.toFixed(1)}dB[narr];[bed][narr]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]`
  : `[1:a]volume=${voiceGain.toFixed(1)}dB,alimiter=limit=0.95[a]`;
const partial = out.replace(/\.mp4$/i, '.partial.mp4');
const failOut = (msg) => {
  try {
    fs.rmSync(partial, { force: true });
  } catch {}
  fail(msg);
};
try {
  run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', video,
    '-i', wavFile,
    '-filter_complex', mixFilter,
    '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    partial,
  ]);
  fs.renameSync(partial, out);
} catch (e) {
  failOut(`mixing the narration into the video failed:\n${e.message}`);
}
console.log(`[narrate] mixed: ${out}`);

// ------------------------------------------------------------------ manifest + checks

const rel = (f) => path.relative(raceDir, f).split(path.sep).join('/');
const narration = {
  version: 1,
  race: meta.id,
  title: meta.title,
  createdAt: new Date().toISOString(),
  baseVideo: video,
  video: out,
  narration: wavFile,
  voice: { engine: 'kokoro', voice: voiceSpec.voice, speed: voiceSpec.speed },
  videoSeconds: Math.round(videoSeconds * 100) / 100,
  trackSeconds: Math.round(trackSeconds * 100) / 100,
  lines: speech.map((l) => ({ ...l, wav: l.wav, file: rel(l.wav) })),
  issues,
  credits: manifest.attributions,
};
const manifestFile = path.join(narrationDir, 'narration.json');
fs.writeFileSync(manifestFile, JSON.stringify(narration, null, 2));
fs.writeFileSync(path.join(raceDir, 'narrated.json'), JSON.stringify({ video: out, baseVideo: video, narration: wavFile, manifest: manifestFile, at: narration.createdAt }, null, 2));

const outProbe = probe(out);
const outSeconds = outProbe ? parseFloat(outProbe.format.duration) : null;
const audio = outProbe?.streams.find((s) => s.codec_type === 'audio');
const checks = outProbe
  ? {
      video: outProbe.streams.some((s) => s.codec_type === 'video' && s.codec_name === 'h264'),
      audio: audio?.codec_name === 'aac',
      duration: Math.abs(outSeconds - baseSeconds) < 0.6,
    }
  : null;
const ok = checks ? Object.values(checks).every(Boolean) : null;

const md = [
  `# Voice-over: ${meta.title}`,
  '',
  `- Video: ${out}`,
  `- Source: ${video} (${baseSeconds.toFixed(1)} s)`,
  `- Narration track: ${wavFile} (${trackSeconds.toFixed(1)} s)`,
  `- Voice: Kokoro ${voiceSpec.voice}, speed ${voiceSpec.speed} (local, Apache-2.0)`,
  `- Lines: ${lines.length}, ${lines.reduce((a, l) => a + l.duration, 0).toFixed(1)} s of speech`,
  `- Checks: ${checks ? Object.entries(checks).map(([k, v]) => `${k} ${v ? 'PASS' : 'FAIL'}`).join(', ') : 'NOT RUN (no ffprobe)'}`,
  ...(issues.length ? ['', '## Notes', '', ...issues.map((i) => `- **${i.line}**: ${i.problem}. ${i.suggestion ?? ''}`)] : []),
  '',
  '## Lines',
  '',
  '| time | line | text |',
  '| --- | --- | --- |',
  ...speech.map((l) => `| ${l.start.toFixed(1)} s | ${l.id} | ${l.text.replace(/\|/g, '\\|')} |`),
  '',
  '## Credits',
  '',
  ...(manifest.attributions.length ? manifest.attributions.map((a) => `- ${a}`) : ['- Voice: Kokoro-82M by hexgrad (Apache-2.0)']),
  '',
];
const reportFile = out.replace(/\.mp4$/i, '') + '.narration.md';
fs.writeFileSync(reportFile, md.join('\n'));

console.log(`[narrate] ${ok === null ? 'NOT CHECKED' : ok ? 'PASS' : 'FAIL'}: ${outSeconds ? `${outSeconds.toFixed(1)} s` : ''} -> ${reportFile}`);
if (issues.length) console.log(`[narrate] ${issues.length} note(s): see the report. The full narration track keeps the ending.`);
if (ok === false) process.exit(2);
