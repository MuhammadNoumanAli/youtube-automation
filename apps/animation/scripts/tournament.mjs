#!/usr/bin/env node
/**
 * Build a tournament episode from a *.tournament.json file:
 *
 *   groups -> gold table -> (semi-finals) -> grand final
 *
 * Every round is simulated with the normal race engine (race/simulate.mjs) and rendered with the normal chunked
 * renderer (scripts/render-race.mjs), so finished segments are reused after a crash. The opening card and the
 * gold-table card are tiny single-segment replays rendered by the same renderer. Finally every clip is joined with
 * FFmpeg's concat demuxer (stream copy).
 *
 *   node scripts/tournament.mjs --tournament race/tournaments/world-32.tournament.json --out D:\YouTubeStudio\races\world-32
 *        [--seed 7] [--simulate-only] [--force] [--concurrency 2] [--cache <dir>] [--browser <chrome>] [--ffmpeg <path>]
 *
 * Writes only into --out:
 *   rounds\<round>\   replay + race.race.json for every race (resumable)
 *   cards\<name>\     replay + card.json for the opening and gold-table cards (one card per 26 names per column)
 *   clips\            one MP4 per round/card, plus per-clip reports from render-race.mjs
 *   <id>.mp4          the joined episode
 *   plan.json         plan fingerprint, written before clips exist, so a stopped render resumes
 *   tournament.json   plan, results, gold table, champion, clip list
 *   <id>.report.md    human-readable report
 *
 * Existing clips are kept and reused. --force re-renders them; a changed tournament plan also starts from fresh
 * clips (the segment cache inside each round still reuses unchanged stages).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { countryCatalog } from '../race/simulate.mjs';
import { planTournament, pointsFor, simulateTournament, tournamentSummary } from '../race/tournament.mjs';
import { writeSfxKit } from '../voice/sfx.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, '..');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, []),
);
const fail = (msg) => {
  console.error(`[tour] STOPPED: ${msg}`);
  process.exit(1);
};
const log = (line) => console.log(`[tour] ${line}`);
if (!args.tournament) fail('usage: node scripts/tournament.mjs --tournament <file.tournament.json> --out <folder>');

const tourFile = path.resolve(args.tournament);
if (!fs.existsSync(tourFile)) fail(`tournament file not found: ${tourFile}`);
const raw = fs.readFileSync(tourFile, 'utf8');
const input = JSON.parse(raw);
const seed = args.seed !== undefined ? (Number.isNaN(Number(args.seed)) ? args.seed : Number(args.seed)) : input.seed;
const plan = planTournament({ ...input, seed });
const defaultStudio = () => {
  if (fs.existsSync('D:\\YouTubeStudio')) return 'D:\\YouTubeStudio';
  if (fs.existsSync('E:\\YouTubeStudio')) return 'E:\\YouTubeStudio';
  return path.join(process.env.USERPROFILE ?? '.', 'YouTubeStudio');
};
const studio = path.resolve(args.studio ?? process.env.RACE_STUDIO ?? defaultStudio());
const outDir = path.resolve(args.out ?? path.join(studio, 'races', plan.id));
const roundsDir = path.join(outDir, 'rounds');
const cardsDir = path.join(outDir, 'cards');
const clipsDir = path.join(outDir, 'clips');
const cacheDir = path.resolve(args.cache ?? path.join(studio, 'cache', 'remotion'));
const tmpDir = path.join(studio, 'tmp');
for (const d of [outDir, roundsDir, cardsDir, clipsDir, cacheDir, tmpDir]) fs.mkdirSync(d, { recursive: true });
const concurrency = Math.max(1, Math.min(32, parseInt(args.concurrency ?? '2', 10) || 2));
const browser = args.browser ? path.resolve(args.browser) : null;
const ffmpegArg = args.ffmpeg ? path.resolve(args.ffmpeg) : process.env.FFMPEG_PATH;
const force = Boolean(args.force);
const simOnly = Boolean(args['simulate-only']);
const fps = plan.fps;
const OPENING_SECONDS = 8;
const TABLE_SECONDS = 10;
const OPENING_FRAMES = Math.round(OPENING_SECONDS * fps);
const TABLE_FRAMES = Math.round(TABLE_SECONDS * fps);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const planHash = sha(`${raw}|${seed}`);
const names = Object.fromEntries(countryCatalog().map((c) => [c.id, c.name]));
const nameOf = (id) => names[id] ?? id;
const fmt = (sec) => (sec < 90 ? `${sec.toFixed(1)} s` : sec < 5400 ? `${(sec / 60).toFixed(1)} min` : `${(sec / 3600).toFixed(2)} h`);
const uniquePath = (target) => {
  if (!fs.existsSync(target)) return target;
  const { dir, name, ext } = path.parse(target);
  return path.join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}${ext}`);
};

let oldPlanHash = null;
// plan.json is written before any clip exists, so a render stopped early still resumes (tournament.json is only
// written after a successful join, and an older run may only have that file).
const planFile = path.join(outDir, 'plan.json');
try {
  oldPlanHash = JSON.parse(fs.readFileSync(planFile, 'utf8')).planHash ?? null;
} catch {}
if (!oldPlanHash) {
  try {
    oldPlanHash = JSON.parse(fs.readFileSync(path.join(outDir, 'tournament.json'), 'utf8')).planHash ?? null;
  } catch {}
}
const fresh = force || oldPlanHash !== planHash;
if (fresh) {
  // working clips of a different plan; the segment cache in every round is untouched and still valid by content
  for (const e of fs.readdirSync(clipsDir)) {
    if (/\.(mp4|md|json)$/i.test(e)) fs.rmSync(path.join(clipsDir, e), { force: true });
  }
}
fs.writeFileSync(planFile, JSON.stringify({ id: plan.id, planHash, at: new Date().toISOString() }, null, 1));

log(`${plan.title}: ${plan.countries.length} countries, ${plan.groups.length} groups of ${plan.groupSize}, ` +
  `${plan.semis.length ? `${plan.semis.length} semi-finals, ` : ''}final of ${plan.finalSize}, ${plan.raceCount} races, seed ${plan.seed}`);
log(`${fresh ? 'simulating from scratch' : 'plan unchanged: replay and finished clips are reused'}`);

// ------------------------------------------------------------------ simulate
const t0 = Date.now();
const sim = simulateTournament(plan, {
  onRoundStart(round, config) {
    const dir = path.join(roundsDir, round.id);
    fs.mkdirSync(path.join(dir, 'replay'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'race.race.json'), JSON.stringify(config, null, 2));
    log(`simulate ${round.roundNo}/${plan.raceCount} ${round.label} (${config.countries.length} countries)`);
  },
  onStage(round, data, summary) {
    const replay = path.join(roundsDir, round.id, 'replay');
    fs.writeFileSync(path.join(replay, `stage-${String(summary.index).padStart(3, '0')}.json`), JSON.stringify(data));
    const flag = summary.timedOut ? ' (TIMEOUT: ranked by position)' : '';
    console.log(
      `  stage ${summary.index}/${round.stages ?? summary.index} ${summary.template.padEnd(8)} "${summary.name}": ` +
        `${summary.alive} -> ${summary.qualified.length}, ${(summary.frames / fps).toFixed(1)} s, out: ${summary.eliminated.join(', ')}${flag}`,
    );
  },
  onRound(result) {
    const dir = path.join(roundsDir, result.id);
    const replay = path.join(dir, 'replay');
    result.meta.sfx = writeSfxKit(replay);
    fs.writeFileSync(path.join(replay, 'race.json'), JSON.stringify(result.meta, null, 1));
    log(`${result.label}: winner ${nameOf(result.winner)}` +
      `${result.kind === 'final' ? ` — WORLD CHAMPION` : `, advancing: ${result.qualified.map(nameOf).join(', ')}`}`);
  },
});
log(`simulated ${plan.raceCount} races in ${((Date.now() - t0) / 1000).toFixed(1)} s; ` +
  `${fmt(sim.totalFrames / fps)} of racing + cards; champion ${nameOf(sim.champion)}`);

// ------------------------------------------------------------------ cards
function writeCardReplay(dir, meta, card) {
  const replay = path.join(dir, 'replay');
  fs.mkdirSync(replay, { recursive: true });
  if (card) fs.writeFileSync(path.join(replay, 'card.json'), JSON.stringify(card, null, 1));
  meta.sfx = writeSfxKit(replay);
  fs.writeFileSync(path.join(replay, 'race.json'), JSON.stringify(meta, null, 1));
  fs.writeFileSync(path.join(dir, 'race.race.json'), JSON.stringify({ id: meta.id, title: meta.title, countries: meta.competitors, stages: 0 }, null, 2));
}
const cardMeta = (id, title, competitors, segments, subtitle) => ({
  version: 1,
  id,
  title,
  subtitle,
  seed: plan.seed,
  fps,
  width: 1920,
  height: 1080,
  ballRadius: 16,
  competitors,
  stageCount: 0,
  segments,
  totalFrames: segments.reduce((a, s) => a + s.frames, 0),
  stages: [],
  standings: [],
  winner: competitors[0] ?? '',
});

const openingDir = path.join(cardsDir, 'opening');
writeCardReplay(
  openingDir,
  cardMeta(
    `${plan.id}-opening`,
    plan.title,
    plan.countries,
    [{ kind: 'intro', frames: OPENING_FRAMES }],
    `${plan.countries.length} countries · ${plan.groups.length} groups · ${plan.raceCount} races · one world champion`,
  ),
);

// The gold table sits after the group races, so it shows only the points earned in the groups. Building it from the
// final table would already reveal the semis/final (and spoil the champion, who is often not the points leader yet).
const groupOf = Object.fromEntries(plan.groups.flatMap((g) => g.countries.map((id) => [id, g.label])));
const groupPoints = {};
const groupBest = {};
for (const r of sim.groupResults) {
  for (const s of r.meta.standings) {
    groupPoints[s.id] = (groupPoints[s.id] ?? 0) + pointsFor(s.place, plan.points);
    if (!groupBest[s.id] || s.place < groupBest[s.id]) groupBest[s.id] = s.place;
  }
}
const byPoints = (a, b) => b.points - a.points || a.best - b.best || a.id.localeCompare(b.id);
const groupTable = plan.countries
  .map((id) => ({
    id,
    points: groupPoints[id] ?? 0,
    best: groupBest[id] ?? 999,
    group: groupOf[id] ?? null,
    qualified: sim.groupQualified.includes(id),
  }))
  .sort(byPoints);
const qualifiers = groupTable.filter((r) => r.qualified);
const eliminated = groupTable.filter((r) => !r.qualified);
const col = (title, rows, qualifiedFlag, base = 0) => ({
  title,
  rows: rows.map((r, i) => ({ id: r.id, place: base + i + 1, points: r.points, group: r.group, qualified: qualifiedFlag })),
});
// One card fits about 26 rows per column; bigger tournaments get several gold-table cards, so no name is pushed
// off the screen. The first card keeps the plain `gold-table` folder (older clips stay reusable).
const TABLE_ROWS = 26;
const chunk = (rows) => Array.from({ length: Math.max(1, Math.ceil(rows.length / TABLE_ROWS)) }, (_, i) => rows.slice(i * TABLE_ROWS, (i + 1) * TABLE_ROWS));
const qChunks = chunk(qualifiers);
const eChunks = chunk(eliminated);
const tablePages = Math.max(qChunks.length, eChunks.length);
const tableCards = [];
for (let p = 0; p < tablePages; p++) {
  const base = p * TABLE_ROWS;
  const label = (name, rows) => (tablePages === 1 ? `${name} (${rows.length})` : `${name} (${base + 1}–${base + rows.length})`);
  const columns = [];
  if (qChunks[p]?.length) columns.push(col(label(plan.semis.length ? 'SEMI-FINALISTS' : 'GRAND FINAL', qChunks[p]), qChunks[p], true, base));
  if (eChunks[p]?.length) columns.push(col(label('ELIMINATED', eChunks[p]), eChunks[p], false, base));
  const dir = path.join(cardsDir, p === 0 ? 'gold-table' : `gold-table-${p + 1}`);
  writeCardReplay(
    dir,
    cardMeta(
      `${plan.id}-gold-table${p ? `-${p + 1}` : ''}`,
      'GOLD TABLE',
      plan.countries,
      [{ kind: 'card', file: 'card.json', frames: TABLE_FRAMES }],
      `${plan.title} · after the group stage${tablePages > 1 ? ` · table ${p + 1} of ${tablePages}` : ''}`,
    ),
    {
      kind: 'standings',
      title: 'GOLD TABLE',
      subtitle: `${plan.title} · after the group stage${tablePages > 1 ? ` · table ${p + 1} of ${tablePages}` : ''}`,
      columns,
      footer: `Top ${plan.advance} of each group advance · points 10-8-6-5-4-3-2-1`,
    },
  );
  tableCards.push({ dir, key: p === 0 ? 'gold-table' : `gold-table-${p + 1}` });
}

// ------------------------------------------------------------------ clips
const clip = (key, label, dir, index, frames) => ({
  key,
  label,
  dir,
  file: path.join(clipsDir, `${String(index).padStart(2, '0')}-${key}.mp4`),
  frames: frames ?? sim.rounds.find((r) => r.id === key)?.meta.totalFrames,
});
const clips = [];
clips.push(clip('opening', 'Opening card', openingDir, clips.length + 1, OPENING_FRAMES));
for (const g of plan.groups) clips.push(clip(g.id, `Group ${g.label}`, path.join(roundsDir, g.id), clips.length + 1));
for (const [i, t] of tableCards.entries())
  clips.push(clip(t.key, `Gold table${tableCards.length > 1 ? ` ${i + 1}/${tableCards.length}` : ''}`, t.dir, clips.length + 1, TABLE_FRAMES));
for (const s of plan.semis) clips.push(clip(s.id, s.label, path.join(roundsDir, s.id), clips.length + 1));
clips.push(clip('final', 'Grand Final', path.join(roundsDir, 'final'), clips.length + 1));

const summary = tournamentSummary(sim);
summary.planHash = planHash;
summary.cards = { openingFrames: OPENING_FRAMES, tableFrames: TABLE_FRAMES, tablePages };
summary.clips = clips.map((c) => ({ key: c.key, label: c.label, file: c.file, frames: c.frames }));
summary.expectedFrames = clips.reduce((a, c) => a + c.frames, 0);
summary.seconds = Math.round(summary.expectedFrames / fps);
fs.writeFileSync(path.join(outDir, 'tournament.json'), JSON.stringify(summary, null, 1));

if (simOnly) {
  log(`simulation only; replay + tournament.json written to ${outDir}`);
  process.exit(0);
}

// ------------------------------------------------------------------ render
function findTool(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [];
  if (name === 'ffmpeg' && ffmpegArg) candidates.push(ffmpegArg);
  candidates.push(exe);
  const base = path.join(moduleRoot, 'node_modules', '@remotion');
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base)) {
      if (d.startsWith('compositor-')) candidates.push(path.join(base, d, exe));
    }
  }
  for (const bin of candidates) {
    if (spawnSync(bin, ['-version'], { encoding: 'utf8', windowsHide: true }).status === 0) return bin;
  }
  return null;
}
const ffmpeg = findTool('ffmpeg');
const ffprobe = findTool('ffprobe');
if (!ffmpeg) fail('no ffmpeg found to join the clips (pass --ffmpeg <path> or set FFMPEG_PATH).');

for (const [i, c] of clips.entries()) {
  if (fs.existsSync(c.file) && !force) {
    log(`render ${i + 1}/${clips.length} ${c.label}: already rendered`);
    continue;
  }
  if (force) fs.rmSync(c.file, { force: true });
  log(`render ${i + 1}/${clips.length} ${c.label}`);
  const argv = [
    path.join(moduleRoot, 'scripts', 'render-race.mjs'),
    '--race-dir', c.dir,
    '--out', c.file,
    '--cache', cacheDir,
    '--concurrency', String(concurrency),
  ];
  if (browser) argv.push('--browser', browser);
  if (ffmpegArg) argv.push('--ffmpeg', ffmpegArg);
  const r = spawnSync(process.execPath, argv, {
    cwd: moduleRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, TEMP: tmpDir, TMP: tmpDir, TMPDIR: tmpDir },
  });
  if (r.status !== 0) fail(`rendering ${c.label} failed (exit ${r.status}); finished clips and segments are kept, run the same command to resume.`);
}

// ------------------------------------------------------------------ join
const concat = path.join(clipsDir, 'concat.txt');
fs.writeFileSync(concat, clips.map((c) => `file '${c.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
const signature = sha(clips.map((c) => `${path.basename(c.file)}:${fs.statSync(c.file).size}`).join('|'));
let finalVideo = null;
try {
  const v = JSON.parse(fs.readFileSync(path.join(outDir, 'video.json'), 'utf8'));
  if (v.signature === signature && v.path && fs.existsSync(v.path)) finalVideo = v.path;
} catch {}
if (!finalVideo) {
  finalVideo = uniquePath(path.join(outDir, `${plan.id}.mp4`));
  const tj = Date.now();
  const j = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', concat, '-c', 'copy', '-movflags', '+faststart', finalVideo], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (j.status !== 0) fail(`joining the clips failed:\n${j.stderr}`);
  log(`joined ${clips.length} clips in ${((Date.now() - tj) / 1000).toFixed(1)} s -> ${finalVideo}`);
}
fs.writeFileSync(path.join(outDir, 'video.json'), JSON.stringify({ path: finalVideo, signature, at: new Date().toISOString() }, null, 1));

// ------------------------------------------------------------------ check + report
const expected = summary.expectedFrames / fps;
let probe = null;
if (ffprobe) {
  const p = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,nb_frames', '-of', 'json', finalVideo], { encoding: 'utf8', windowsHide: true });
  if (p.status === 0) probe = JSON.parse(p.stdout);
}
const duration = probe ? parseFloat(probe.format.duration) : null;
const v = probe?.streams?.find((x) => x.codec_type === 'video');
const a = probe?.streams?.find((x) => x.codec_type === 'audio');
const frames = v?.nb_frames ? parseInt(v.nb_frames, 10) : null;
const padding = 0.02 * clips.length;
const checks = probe
  ? {
      duration: frames !== null ? Math.abs(frames - summary.expectedFrames) <= clips.length + 2 : Math.abs(duration - expected) < 0.5 + padding,
      video: v?.codec_name === 'h264' && v.width === 1920 && v.height === 1080,
      audio: a?.codec_name === 'aac',
    }
  : null;
const ok = checks ? Object.values(checks).every(Boolean) : null;
const lines = [
  `# Tournament: ${plan.title}`,
  '',
  `- Champion: **${nameOf(sim.champion)}** (${sim.champion})`,
  `- Format: ${plan.countries.length} countries · ${plan.groups.length} groups of ${plan.groupSize} · ` +
    `${plan.semis.length ? `${plan.semis.length} semi-finals · ` : ''}final of ${plan.finalSize} · ${plan.raceCount} races`,
  `- Seed: ${plan.seed} · ${fmt(duration ?? expected)} (${summary.expectedFrames} frames + AAC padding)`,
  `- Video: ${finalVideo}`,
  `- Checks: ${checks ? Object.entries(checks).map(([k, val]) => `${k} ${val ? 'PASS' : 'FAIL'}`).join(', ') : 'NOT RUN (no ffprobe)'}`,
  '',
  '## Rounds',
  '',
  '| Round | Field | Winner | Advancing |',
  '| --- | --- | --- | --- |',
  ...sim.rounds.map((r) => `| ${r.label} | ${r.countries.length} | ${nameOf(r.winner)} | ${r.qualified.map(nameOf).join(', ')} |`),
  '',
  '## Gold table (top 20)',
  '',
  ...sim.table.slice(0, 20).map((r) => `${r.place}. ${nameOf(r.id)} — ${r.points} pts${r.finalist ? ' · finalist' : r.qualified ? ' · semi-finalist' : ''}`),
  '',
  '## Clips',
  '',
  ...clips.map((c, i) => `${i + 1}. ${c.label}: ${c.file}`),
  '',
];
const stem = finalVideo.replace(/\.mp4$/i, '');
fs.writeFileSync(`${stem}.report.md`, lines.join('\n') + '\n');
fs.writeFileSync(path.join(outDir, 'tournament.metrics.json'), JSON.stringify({ ...summary, output: finalVideo, checks, duration, frames }, null, 1));
log(`${ok === null ? 'NOT CHECKED' : ok ? 'PASS' : 'FAIL'}: ${fmt(duration ?? expected)} -> ${stem}.report.md`);
if (ok === false) process.exit(2);
