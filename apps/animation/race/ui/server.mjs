#!/usr/bin/env node
/**
 * Marble race form: pick countries and rules in the browser, then simulate + render the video.
 *
 *   node race/ui/server.mjs [--studio E:\YouTubeStudio] [--port 4600] [--browser <chrome>]
 *   then open http://127.0.0.1:4600   (scripts\race-ui.ps1 does both)
 *
 * Plain Node (no extra dependencies), listens on this computer only (127.0.0.1). Runs one job at a time:
 * race/simulate.mjs, then scripts/render-race.mjs, exactly as on the command line. Everything goes into
 * <studio>\races\<race id>\ (race file, replay, segments) and <studio>\races\<race id>.mp4. Never deletes files.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { countryCatalog, knownCharacterIds, loadRace, planEliminations } from '../simulate.mjs';
import { planTournament } from '../tournament.mjs';
import { TEMPLATES } from '../stages.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const moduleRoot = path.resolve(here, '..', '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, []),
);
const defaultStudio = () => {
  if (process.platform === 'win32') for (const d of ['E:\\YouTubeStudio', 'D:\\YouTubeStudio']) if (fs.existsSync(d.slice(0, 3))) return d;
  return path.join(os.homedir(), 'YouTubeStudio');
};
const studio = path.resolve(args.studio ?? process.env.RACE_STUDIO ?? defaultStudio());
const racesDir = path.join(studio, 'races');
const cacheDir = path.join(studio, 'cache', 'remotion');
const browser = args.browser ?? process.env.RACE_BROWSER ?? null;
const port = parseInt(args.port ?? '4600', 10);
const instanceId = crypto.randomUUID().slice(0, 8); // lets an open page notice that the server was restarted
const tmpDir = path.join(studio, 'tmp'); // Remotion/FFmpeg scratch: keep it off the system drive, which is often full
fs.mkdirSync(racesDir, { recursive: true });
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });
const childEnv = { ...process.env, FORCE_COLOR: '0', TEMP: tmpDir, TMP: tmpDir, TMPDIR: tmpDir };

// ------------------------------------------------------------------ countries + flag thumbnails
const catalog = countryCatalog();
const ids = knownCharacterIds();
const byId = Object.fromEntries(catalog.map((c) => [c.id, c]));
const countries = ids.map((id, i) => ({ id, name: byId[id]?.name ?? id, continent: byId[id]?.continent ?? 'Other', sprite: i }));
const spriteHash = crypto
  .createHash('sha256')
  .update(JSON.stringify(ids) + fs.readFileSync(path.join(moduleRoot, 'src', 'race', 'countries.json')) + fs.readFileSync(path.join(moduleRoot, 'src', 'engine', 'characters.ts')))
  .digest('hex')
  .slice(0, 12);
const spriteFile = path.join(cacheDir, `race-flags-${spriteHash}.png`);
let spriteState = fs.existsSync(spriteFile) ? 'ready' : 'rendering';
if (spriteState === 'rendering') {
  const idsFile = path.join(cacheDir, `race-flags-${spriteHash}.json`);
  fs.writeFileSync(idsFile, JSON.stringify(ids));
  const a = [path.join(here, 'render-flags.mjs'), '--out', spriteFile, '--ids', idsFile, '--cache', cacheDir];
  if (browser) a.push('--browser', browser);
  const child = spawn(process.execPath, a, { cwd: moduleRoot, windowsHide: true, env: childEnv });
  child.on('exit', (code) => {
    spriteState = code === 0 && fs.existsSync(spriteFile) ? 'ready' : 'failed';
    console.log(`[race-ui] flag thumbnails: ${spriteState}`);
  });
}

// ------------------------------------------------------------------ estimates
// typical stage lengths (s) measured with the simulator; stages that wait for almost everyone run longer
const STAGE_SECONDS = { mix: 16, zigzag: 36, plinko: 18, funnels: 17, gates: 44, spinners: 19 };
function plan(body) {
  const count = Number(body.count);
  const opts =
    body.mode === 'perStage'
      ? { eliminate: Math.max(1, parseInt(body.value, 10) || 1) }
      : body.mode === 'percent'
        ? { eliminatePercent: Number(body.value) }
        : { stages: Math.max(1, Math.min(count - 1, parseInt(body.value, 10) || 1)) };
  const eliminate = planEliminations(count, opts);
  const templates = Array.isArray(body.templates) && body.templates.length ? body.templates : TEMPLATES;
  const weight = (t) => (t === 'mix' ? 24 : 1); // engine draws mixed courses ~24 of 29 stages
  const avg = templates.reduce((a, t) => a + (STAGE_SECONDS[t] ?? 25) * weight(t), 0) / templates.reduce((a, t) => a + weight(t), 0);
  let left = count;
  let seconds = 16;
  for (const n of eliminate) {
    seconds += avg * (1 + 0.15 * Math.min(2, left / 100)) * (n / left < 0.2 ? 1.1 : 1);
    left -= n;
  }
  return { eliminate, stages: eliminate.length, estimateSeconds: Math.round(seconds), opts };
}

// ------------------------------------------------------------------ jobs
let job = null;
const raceStatus = (id) => {
  const dir = path.join(racesDir, id);
  const isTour = fs.existsSync(path.join(dir, 'tournament.tournament.json'));
  const s = {
    id,
    tournament: isTour,
    simulated: isTour ? fs.existsSync(path.join(dir, 'tournament.json')) : fs.existsSync(path.join(dir, 'replay', 'race.json')),
    video: null,
    meta: null,
  };
  try {
    s.video = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8')).path;
    if (!fs.existsSync(s.video)) s.video = null;
  } catch {}
  if (s.simulated) {
    try {
      const name = (id) => byId[id]?.name ?? id;
      if (isTour) {
        const m = JSON.parse(fs.readFileSync(path.join(dir, 'tournament.json'), 'utf8'));
        s.meta = {
          title: m.title,
          countries: m.countries,
          stages: m.raceCount,
          races: m.raceCount,
          seconds: m.seconds,
          winner: name(m.champion),
          champion: name(m.champion),
          tournament: true,
          top: m.table.slice(0, 10).map((x) => ({ ...x, name: name(x.id) })),
        };
      } else {
        const m = JSON.parse(fs.readFileSync(path.join(dir, 'replay', 'race.json'), 'utf8'));
        s.meta = {
          title: m.title,
          countries: m.competitors.length,
          stages: m.stageCount,
          seconds: Math.round(m.totalFrames / m.fps),
          winner: name(m.winner),
          top: m.standings.slice(0, 10).map((x) => ({ ...x, name: name(x.id) })),
        };
      }
    } catch {}
  }
  return s;
};

function log(line) {
  if (!job) return;
  job.log.push(line);
  if (job.log.length > 3000) job.log.splice(0, job.log.length - 3000);
  let m;
  if (job.tournament) {
    if ((m = line.match(/^\[tour\] simulate (\d+)\/(\d+) /))) {
      job.progress = { phase: 'tour-simulate', done: +m[1] - 1, total: +m[2] };
    } else if ((m = line.match(/^\[tour\] render (\d+)\/(\d+) /))) {
      job.progress = { phase: 'tour-render', done: +m[1] - 1, total: +m[2], sub: 0, segDone: 0 };
    } else if (job.progress?.phase === 'tour-render') {
      // inside one clip: follow the segment renderer, so the bar moves smoothly instead of jumping per clip
      if ((m = line.match(/\[race-render\] .*: (\d+) segment\(s\)/))) {
        job.progress = { ...job.progress, segTotal: +m[1], segDone: 0, sub: 0 };
      } else if (/^\s+seg-\d+.* frames in /.test(line)) {
        const segTotal = job.progress.segTotal || 1;
        const segDone = (job.progress.segDone ?? 0) + 1;
        job.progress = { ...job.progress, segDone, sub: Math.min(1, segDone / segTotal) };
      }
    }
    if ((m = line.match(/^\[tour\] Grand Final: winner (.+) — WORLD CHAMPION/))) job.winner = m[1];
  } else {
    if ((m = line.match(/stage (\d+)\/(\d+) /))) job.progress = { phase: 'simulate', done: +m[1], total: +m[2] };
    if ((m = line.match(/\[race-render\] .*: (\d+) segment\(s\).*?(\d+) already rendered/))) {
      job.progress = { phase: 'render', done: +m[2], total: +m[1] };
    }
    if (job.progress?.phase === 'render' && /^\s+seg-\d+.* frames in /.test(line)) job.progress.done++;
    if ((m = line.match(/\[race\] winner: ([a-z0-9_-]+)/))) job.winner = m[1];
  }
  // a tournament joins one clip at a time; only the final episode belongs in video.json
  if (!job.tournament && (m = line.match(/\[race-render\] joined .* -> (.+)$/))) {
    job.video = m[1].trim();
    fs.writeFileSync(path.join(racesDir, job.raceId, 'video.json'), JSON.stringify({ path: job.video, at: new Date().toISOString() }));
  }
  if ((m = line.match(/about (.+) left/))) job.eta = m[1];
  if (/\[narrate\] (voice:|opening|start|middle|final|winner|ending)/.test(line)) job.progress = { phase: 'narrate', done: 1, total: 1 };
}

function runStep(argv) {
  return new Promise((resolve) => {
    log(`> node ${argv.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
    const child = spawn(process.execPath, argv, { cwd: moduleRoot, windowsHide: true, env: childEnv });
    job.child = child;
    let buf = '';
    const onData = (d) => {
      buf += d.toString();
      const parts = buf.split(/\r?\n|\r/);
      buf = parts.pop();
      for (const raw of parts) {
        const p = raw.replace(/\x1b\[[0-9;]*m/g, '');
        if (p.trim() && !/^\s*seg-[\w-]+: \d+%$/.test(p) && !/memory|docker run|lower amount/i.test(p)) log(p);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      if (buf.trim()) log(buf);
      job.child = null;
      resolve(code ?? 1);
    });
  });
}

async function startJob({ raceId, simulate, render, narrate, concurrency }) {
  const dir = path.join(racesDir, raceId);
  job = { id: crypto.randomUUID(), raceId, status: 'running', log: [], progress: null, eta: null, video: null, winner: null, startedAt: Date.now(), child: null };
  try {
    if (simulate) {
      const code = await runStep([path.join(moduleRoot, 'race', 'simulate.mjs'), '--race', path.join(dir, 'race.race.json'), '--out', dir]);
      if (code !== 0) throw new Error(`simulation failed (exit ${code})`);
    }
    if (render && job.status === 'running') {
      const a = [path.join(moduleRoot, 'scripts', 'render-race.mjs'), '--race-dir', dir, '--out', path.join(racesDir, `${raceId}.mp4`), '--cache', cacheDir, '--concurrency', String(concurrency)];
      if (browser) a.push('--browser', browser);
      // if the browser still crashes, resume automatically (finished parts are kept), up to 3 times
      for (let run = 1; ; run++) {
        const from = job.log.length;
        const code = await runStep(a);
        if (code === 0 || job.status !== 'running') break;
        const crashed = /Target closed|Session closed|browser crashed|Page crashed|Protocol error|ECONNRESET|socket hang up/i.test(job.log.slice(from).join('\n'));
        if (!crashed || run >= 3) throw new Error(`render failed (exit ${code})`);
        log(`Browser crashed. Resuming automatically in 10 s (finished parts are kept), attempt ${run + 1} of 3...`);
        await new Promise((r) => setTimeout(r, 10_000));
        if (job.status !== 'running') break;
      }
    }
    // Voice-over runs as a final step on the joined video. A failure leaves the normal race video untouched.
    if (narrate && render && job.status === 'running' && job.video) {
      log('Adding voice-over narration (local Kokoro voice)...');
      const code = await runStep([path.join(moduleRoot, 'scripts', 'narrate-race.mjs'), '--race-dir', dir]);
      if (code !== 0) {
        log('Voice-over failed. The race video is ready without narration; run scripts/narrate-race.mjs later to try again.');
      } else {
        try {
          const n = JSON.parse(fs.readFileSync(path.join(dir, 'narrated.json'), 'utf8'));
          if (n.video && fs.existsSync(n.video)) {
            job.video = n.video;
            fs.writeFileSync(path.join(dir, 'video.json'), JSON.stringify({ path: n.video, at: new Date().toISOString() }));
          }
        } catch {}
      }
    }
    if (job.status === 'running') job.status = 'done';
  } catch (e) {
    if (job.status === 'running') {
      job.status = 'failed';
      log(`ERROR: ${e.message}`);
    }
  }
  job.endedAt = Date.now();
}

/**
 * One tournament job: scripts/tournament.mjs simulates every round, renders each clip (resumable), adds the cards
 * and joins the episode. The script itself is also resumable, so Stop/Render again continues where it stopped.
 */
async function startTournamentJob({ tourId, render, concurrency, narrate }) {
  const dir = path.join(racesDir, tourId);
  job = { id: crypto.randomUUID(), raceId: tourId, tournament: true, status: 'running', log: [], progress: null, eta: null, video: null, winner: null, startedAt: Date.now(), child: null };
  try {
    const argv = [
      path.join(moduleRoot, 'scripts', 'tournament.mjs'),
      '--tournament', path.join(dir, 'tournament.tournament.json'),
      '--out', dir,
      '--cache', cacheDir,
      '--concurrency', String(concurrency),
    ];
    if (!render) argv.push('--simulate-only');
    if (browser) argv.push('--browser', browser);
    const code = await runStep(argv);
    if (code !== 0) throw new Error(`tournament ${render ? 'render' : 'simulation'} failed (exit ${code})`);
    if (narrate) log('Tournament narration is not available yet: this episode has no voice-over. The race video is ready.');
    if (render) {
      try {
        const v = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'));
        if (v.path && fs.existsSync(v.path)) job.video = v.path;
      } catch {}
    }
    if (job.status === 'running') job.status = 'done';
  } catch (e) {
    if (job.status === 'running') {
      job.status = 'failed';
      log(`ERROR: ${e.message}`);
    }
  }
  job.endedAt = Date.now();
}

function stopJob() {
  if (!job || job.status !== 'running') return false;
  job.status = 'stopped';
  log('Stopped by user. Click "Render / resume" on this race to continue later: finished stages are kept.');
  if (job.child) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(job.child.pid), '/T', '/F'], { windowsHide: true });
    else job.child.kill('SIGTERM');
  }
  return true;
}

// ------------------------------------------------------------------ http
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(d ? JSON.parse(d) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
const slug = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'race';
const validId = (id) => typeof id === 'string' && /^[a-z0-9-]+$/.test(id) && fs.existsSync(path.join(racesDir, id));

function serveFile(req, res, file, type) {
  const stat = fs.statSync(file);
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? parseInt(range[1], 10) : 0;
    const end = range[2] ? parseInt(range[2], 10) : stat.size - 1;
    res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'content-type': type, 'content-length': stat.size, 'accept-ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(path.join(here, 'index.html')));
    }
    if (req.method === 'GET' && p === '/api/info')
      return json(res, 200, { countries, templates: TEMPLATES, studio, sprite: spriteState, cores: os.cpus().length, instance: instanceId });
    if (req.method === 'GET' && p === '/flags.png') {
      if (spriteState !== 'ready') return json(res, 404, { error: 'not ready' });
      return serveFile(req, res, spriteFile, 'image/png');
    }
    if (req.method === 'POST' && p === '/api/plan') return json(res, 200, plan(await readBody(req)));
    if (req.method === 'POST' && p === '/api/tour-plan') {
      const b = await readBody(req);
      const picked = Array.isArray(b.countries) ? b.countries.filter((c) => ids.includes(c)) : [];
      if (picked.length < 4) return json(res, 400, { error: 'A tournament needs at least 4 countries.' });
      try {
        const t = planTournament({
          id: 'preview',
          title: String(b.title || `${picked.length} Countries Championship`).slice(0, 80),
          countries: picked,
          groups: b.groups ? +b.groups : undefined,
          advance: b.advance ? +b.advance : undefined,
          finalSize: b.finalSize ? +b.finalSize : undefined,
          seed: b.seed === '' || b.seed === undefined ? 1 : Number.isNaN(Number(b.seed)) ? b.seed : Number(b.seed),
          fps: 30,
          templates: Array.isArray(b.templates) && b.templates.length ? b.templates.filter((x) => TEMPLATES.includes(x)) : undefined,
        });
        const templates = Array.isArray(b.templates) && b.templates.length ? b.templates.filter((x) => TEMPLATES.includes(x)) : TEMPLATES;
        const weight = (x) => (x === 'mix' ? 24 : 1);
        const avg = templates.reduce((a, x) => a + (STAGE_SECONDS[x] ?? 25) * weight(x), 0) / templates.reduce((a, x) => a + weight(x), 0);
        const stages = [];
        for (const g of t.groups) stages.push({ field: g.countries.length, stages: g.countries.length - 1 });
        for (const s of t.semis) stages.push({ field: 2 * s.advance, stages: 2 * s.advance - 1 });
        stages.push({ field: t.finalSize, stages: t.finalSize - 1 });
        let seconds = 18 + t.raceCount * 2; // intro/podium per race
        for (const r of stages) seconds += avg * Math.max(1, r.stages) * (1 + 0.15 * Math.min(2, r.field / 100));
        return json(res, 200, {
          groups: t.groups.length,
          groupSize: t.groupSize,
          advance: t.advance,
          semis: t.semis.length,
          finalSize: t.finalSize,
          raceCount: t.raceCount,
          estimateSeconds: Math.round(seconds),
          rounds: t.rounds.map((r) => ({ id: r.id, kind: r.kind, label: r.label, advance: r.advance })),
        });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (req.method === 'GET' && p === '/api/job') {
      if (!job) return json(res, 200, null);
      const { child, ...rest } = job;
      return json(res, 200, { ...rest, log: job.log.slice(-400), race: raceStatus(job.raceId) });
    }
    if (req.method === 'POST' && p === '/api/job/stop') return json(res, 200, { stopped: stopJob() });
    if (req.method === 'GET' && p === '/api/races') {
      const list = fs
        .readdirSync(racesDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => {
          const raceFile = path.join(racesDir, d.name, 'race.race.json');
          const tourFile = path.join(racesDir, d.name, 'tournament.tournament.json');
          const file = fs.existsSync(raceFile) ? raceFile : fs.existsSync(tourFile) ? tourFile : null;
          if (!file) return null;
          return { ...raceStatus(d.name), mtime: fs.statSync(file).mtimeMs };
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 30);
      return json(res, 200, list);
    }
    if (req.method === 'POST' && p === '/api/create') {
      if (job?.status === 'running') return json(res, 409, { error: 'A video is already being made. Stop it first or wait.' });
      const b = await readBody(req);
      const picked = Array.isArray(b.countries) ? b.countries.filter((c) => ids.includes(c)) : [];
      if (picked.length < 2) return json(res, 400, { error: 'Pick at least 2 countries.' });
      const d = new Date();
      const two = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
      if (b.format === 'tournament') {
        if (picked.length < 4) return json(res, 400, { error: 'A tournament needs at least 4 countries.' });
        const title = String(b.title || `${picked.length} Countries Championship`).slice(0, 80);
        const tourId = `${slug(title)}-${stamp}`;
        const tour = {
          id: tourId,
          title,
          countries: picked,
          groups: b.groups ? +b.groups : undefined,
          advance: b.advance ? +b.advance : undefined,
          finalSize: b.finalSize ? +b.finalSize : undefined,
          templates: Array.isArray(b.templates) && b.templates.length ? b.templates.filter((t) => TEMPLATES.includes(t)) : undefined,
          twists: { pads: b.twists?.pads !== false, bumpers: b.twists?.bumpers !== false, shortcuts: b.twists?.shortcuts !== false },
          startOrder: b.comeback === false ? 'random' : 'comeback',
          // one-ball passages only make sense for a small field; a big crowd would jam behind every chute
          flow: b.flow === 'single' && picked.length <= 24 ? 'single' : undefined,
          seed: b.seed === '' || b.seed === undefined ? Math.floor(Math.random() * 1e6) : Number.isNaN(Number(b.seed)) ? String(b.seed) : Number(b.seed),
          fps: 30,
          introSeconds: 8,
          podiumSeconds: 12,
        };
        const dir = path.join(racesDir, tourId);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'tournament.tournament.json');
        fs.writeFileSync(file, JSON.stringify(tour, null, 2));
        try {
          planTournament(tour); // validate before starting
        } catch (e) {
          return json(res, 400, { error: e.message });
        }
        startTournamentJob({
          tourId,
          render: !b.simulateOnly,
          narrate: Boolean(b.narrate) && !b.simulateOnly,
          concurrency: Math.max(1, Math.min(32, parseInt(b.concurrency, 10) || 2)),
        });
        return json(res, 200, { raceId: tourId, tournament: true });
      }
      const pl = plan({ ...b, count: picked.length });
      const title = String(b.title || `${picked.length} Countries Marble Race`).slice(0, 80);
      const raceId = `${slug(title)}-${stamp}`;
      const race = {
        id: raceId,
        title,
        countries: picked,
        ...pl.opts,
        templates: Array.isArray(b.templates) && b.templates.length ? b.templates.filter((t) => TEMPLATES.includes(t)) : undefined,
        twists: { pads: b.twists?.pads !== false, bumpers: b.twists?.bumpers !== false, shortcuts: b.twists?.shortcuts !== false },
        startOrder: b.comeback === false ? 'random' : 'comeback',
        // one-ball passages only make sense for a small field; a big crowd would jam behind every chute
        flow: b.flow === 'single' && picked.length <= 24 ? 'single' : undefined,
        seed: b.seed === '' || b.seed === undefined ? Math.floor(Math.random() * 1e6) : Number.isNaN(Number(b.seed)) ? String(b.seed) : Number(b.seed),
        fps: 30,
        // a narrated race holds the intro card and podium longer, so the opening and the winner/outro lines fit
        introSeconds: b.narrate ? 14 : undefined,
        podiumSeconds: b.narrate ? 18 : undefined,
      };
      const dir = path.join(racesDir, raceId);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'race.race.json');
      fs.writeFileSync(file, JSON.stringify(race, null, 2));
      try {
        loadRace(file); // validate before starting
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
      startJob({
        raceId,
        simulate: true,
        render: !b.simulateOnly,
        narrate: Boolean(b.narrate) && !b.simulateOnly,
        concurrency: Math.max(1, Math.min(32, parseInt(b.concurrency, 10) || 2)),
      });
      return json(res, 200, { raceId });
    }
    if (req.method === 'POST' && p === '/api/render') {
      if (job?.status === 'running') return json(res, 409, { error: 'A video is already being made.' });
      const b = await readBody(req);
      if (!validId(b.raceId)) return json(res, 400, { error: 'unknown race' });
      const concurrency = Math.max(1, Math.min(32, parseInt(b.concurrency, 10) || 2));
      if (fs.existsSync(path.join(racesDir, b.raceId, 'tournament.tournament.json'))) {
        startTournamentJob({ tourId: b.raceId, render: true, narrate: Boolean(b.narrate), concurrency });
        return json(res, 200, { raceId: b.raceId, tournament: true });
      }
      const simulated = fs.existsSync(path.join(racesDir, b.raceId, 'replay', 'race.json'));
      startJob({
        raceId: b.raceId,
        simulate: !simulated,
        render: true,
        narrate: Boolean(b.narrate),
        concurrency,
      });
      return json(res, 200, { raceId: b.raceId });
    }
    if (req.method === 'GET' && p.startsWith('/video/')) {
      const id = p.slice(7);
      if (!validId(id)) return json(res, 404, { error: 'unknown race' });
      const v = raceStatus(id).video;
      if (!v) return json(res, 404, { error: 'no video yet' });
      return serveFile(req, res, v, 'video/mp4');
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[race-ui] open http://127.0.0.1:${port}   (videos go to ${racesDir})`);
  if (spriteState === 'rendering') console.log('[race-ui] preparing flag thumbnails (first start only, about a minute)...');
});
