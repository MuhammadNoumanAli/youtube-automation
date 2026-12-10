#!/usr/bin/env node
/**
 * Tournament layer on top of the marble race engine. A tournament is a short series of ordinary races:
 *
 *   groups  ->  (semi-finals)  ->  grand final
 *
 * Every round is a normal race (the last one standing wins it), so the existing simulator, renderer and segment
 * cache are reused unchanged. Advancing countries and the points table are decided here, in plain Node, before
 * anything is rendered.
 *
 * Defaults are tuned for a 20-40 minute episode: groups of 8, top 4 of each group advance, two semi-finals of 8
 * (top 4) and an 8-country grand final. Small fields (8, 10, 12, 20 countries) automatically skip a round when the
 * group qualifiers already fill the final, so 10 countries = 2 groups of 5 + a 4-country final.
 *
 *   node scripts/tournament.mjs --tournament race/tournaments/world-32.tournament.json --out D:\YouTubeStudio\races\...
 *
 * This module has no side effects: it plans and simulates, and the caller writes the replay files.
 */
import { makeRng } from './rng.mjs';
import { knownCharacterIds, normalizeRace, simulateRace } from './simulate.mjs';

/** Points for 1st..8th (Apex-style gold table). Longer fields get no points after 8th. */
export const POINTS = [10, 8, 6, 5, 4, 3, 2, 1];
export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const pointsFor = (place, table = POINTS) => table[place - 1] ?? 0;

function fail(msg) {
  throw new Error(msg);
}

/**
 * Validate a tournament file and split the field into groups. Returns a plain plan; no simulation yet.
 * Accepts the same visual/rule options as a race file (templates, twists, courseWidth, flow, fps, seed, ...).
 */
export function planTournament(input) {
  const t = { ...input };
  if (!t.id || !/^[a-z0-9-]+$/.test(t.id)) fail('tournament.id must be lowercase letters, digits and dashes');
  if (!Array.isArray(t.countries)) fail('tournament.countries must be a list of country ids');
  const known = new Set(knownCharacterIds());
  const countries = t.countries.slice();
  const unknown = countries.filter((c) => !known.has(c));
  if (unknown.length) fail(`unknown countries: ${unknown.join(', ')}`);
  const dupes = countries.filter((c, i) => countries.indexOf(c) !== i);
  if (dupes.length) fail(`duplicate countries: ${dupes.join(', ')}`);
  const count = countries.length;
  if (count < 4) fail('a tournament needs at least 4 countries (two groups of two)');

  // 64 -> 8 groups, 32/24/20/16/12 -> 4 groups, anything else -> 2 groups. groupSize may vary (5, 6, 12...).
  const groups = Number(t.groups ?? (count >= 64 && count % 8 === 0 ? 8 : count % 4 === 0 && count >= 12 ? 4 : 2));
  if (!Number.isInteger(groups) || groups < 2 || groups % 2 !== 0) fail('groups must be an even whole number of at least 2');
  if (count % groups !== 0) fail(`${count} countries cannot be split into ${groups} equal groups`);
  const groupSize = count / groups;
  if (groupSize < 2) fail(`a group needs at least 2 countries (${groups} groups of ${groupSize})`);

  const advance = Number(t.advance ?? Math.min(4, Math.max(1, Math.floor(groupSize / 2))));
  if (!Number.isInteger(advance) || advance < 1 || advance >= groupSize)
    fail(`advance must be 1..${groupSize - 1} for groups of ${groupSize}`);

  // Apex-style: 16 group qualifiers -> 2 semis of 8 -> top 4 each -> final 8. Smaller fields go straight to a final
  // when the qualifiers already fit. finalSize is a cap, not a promise.
  const cap = Math.max(2, Math.min(16, Number(t.finalSize ?? 8)));
  let semis = 0;
  let perSemi = 0;
  let finalSize = groups * advance;
  if (finalSize > cap && groups >= 4 && groups % 2 === 0) {
    const wanted = groups / 2;
    const slots = Math.max(1, Math.floor(cap / wanted));
    if (slots <= 2 * advance) {
      semis = wanted;
      perSemi = slots;
      finalSize = semis * perSemi;
    }
  }
  if (finalSize < 2) fail('the final needs at least 2 countries');

  const seed = t.seed ?? 1;
  const rng = makeRng(`${seed}:groups`);
  const shuffled = rng.shuffle(countries);
  const groupList = Array.from({ length: groups }, (_, i) => ({
    id: `group-${LETTERS[i].toLowerCase()}`,
    label: LETTERS[i],
    shortLabel: `GROUP ${LETTERS[i]}`,
    countries: shuffled.slice(i * groupSize, (i + 1) * groupSize),
  }));

  const semiList = Array.from({ length: semis }, (_, i) => ({
    id: `semi-${i + 1}`,
    kind: 'semi',
    label: `Semi-final ${i + 1}`,
    shortLabel: `SEMI-FINAL ${i + 1}`,
    from: [groupList[i * 2].label, groupList[i * 2 + 1].label],
    advance: perSemi,
  }));

  const rounds = [
    ...groupList.map((g) => ({ id: g.id, kind: 'group', label: `Group ${g.label}`, shortLabel: g.shortLabel, group: g.label, advance })),
    ...semiList.map((s) => ({ id: s.id, kind: 'semi', label: s.label, shortLabel: s.shortLabel, from: s.from, advance: s.advance })),
    { id: 'final', kind: 'final', label: 'Grand Final', shortLabel: 'GRAND FINAL', advance: 1 },
  ];
  const raceCount = rounds.length;
  rounds.forEach((r, i) => {
    r.roundNo = i + 1;
    r.roundCount = raceCount;
    if (r.kind === 'final') r.nextLabel = null;
    else if (r.kind === 'semi') r.nextLabel = 'Grand Final';
    else {
      // a group's qualifiers go to the semi that pairs that group, or straight to the final when there are no semis
      const semi = semiList.find((s) => s.from.includes(r.group));
      r.nextLabel = semi ? semi.label : 'Grand Final';
    }
  });

  return {
    id: t.id,
    title: t.title ?? `${count} Countries World Championship`,
    seed,
    fps: t.fps ?? 30,
    countries,
    groups: groupList,
    groupSize,
    advance,
    semis: semiList,
    finalSize,
    raceCount,
    rounds,
    points: Array.isArray(t.points) && t.points.length ? t.points : POINTS,
    templates: t.templates,
    finalTemplate: t.finalTemplate,
    twists: t.twists,
    startOrder: t.startOrder ?? 'comeback',
    ballRadius: t.ballRadius,
    maxStageSeconds: t.maxStageSeconds,
    courseWidth: t.courseWidth,
    flow: t.flow,
    introSeconds: t.introSeconds ?? 8,
    podiumSeconds: t.podiumSeconds ?? 12,
  };
}

/** The race-file body for one round. The simulator validates it like any other race. */
export function roundRaceConfig(plan, round, countries) {
  return {
    id: `${plan.id}-${round.id}`,
    title: round.shortLabel,
    countries,
    stages: countries.length - 1,
    eliminate: 'auto',
    seed: `${plan.seed}:${round.id}`,
    fps: plan.fps,
    templates: plan.templates,
    finalTemplate: plan.finalTemplate,
    twists: plan.twists,
    startOrder: plan.startOrder,
    ballRadius: plan.ballRadius,
    maxStageSeconds: plan.maxStageSeconds,
    introSeconds: plan.introSeconds,
    podiumSeconds: plan.podiumSeconds,
    courseWidth: plan.courseWidth,
    flow: plan.flow,
  };
}

/**
 * Simulate every round. Hooks let the caller stream files to disk without keeping all replay data in memory:
 *
 *   onRoundStart(round, config)          before a round is simulated
 *   onStage(round, data, summary)        one stage, ready to write as stage-NNN.json
 *   onRound(result)                      after a round (meta still lacks the sfx kit)
 */
export function simulateTournament(plan, hooks = {}) {
  const points = Object.fromEntries(plan.countries.map((id) => [id, 0]));
  const best = {};
  const groupOf = {};
  for (const g of plan.groups) for (const id of g.countries) groupOf[id] = g.label;
  const qualifiers = new Map(); // group label -> ids that leave the group
  const results = [];

  const runRound = (round, countries, advance) => {
    const config = roundRaceConfig(plan, round, countries);
    round.field = countries.length;
    round.stages = countries.length - 1;
    hooks.onRoundStart?.(round, config);
    const race = normalizeRace(config);
    const meta = simulateRace(race, (data, summary) => hooks.onStage?.(round, data, summary));
    meta.title = round.shortLabel;
    meta.subtitle = `${plan.title} · Race ${round.roundNo} of ${plan.raceCount}`;
    meta.round = {
      kind: round.kind,
      label: round.label,
      shortLabel: round.shortLabel,
      roundNo: round.roundNo,
      roundCount: plan.raceCount,
      advance,
      tournament: plan.title,
      nextLabel: round.nextLabel,
      field: countries.length,
    };
    const roundPoints = {};
    for (const s of meta.standings) {
      roundPoints[s.id] = pointsFor(s.place, plan.points);
      points[s.id] = (points[s.id] ?? 0) + roundPoints[s.id];
      if (!best[s.id] || s.place < best[s.id]) best[s.id] = s.place;
    }
    const qualified = meta.standings.slice(0, advance).map((s) => s.id);
    const result = {
      id: round.id,
      kind: round.kind,
      label: round.label,
      shortLabel: round.shortLabel,
      roundNo: round.roundNo,
      roundCount: round.roundCount,
      advance,
      countries,
      config,
      meta,
      winner: meta.winner,
      qualified,
      points: roundPoints,
    };
    results.push(result);
    hooks.onRound?.(result);
    return result;
  };

  for (const g of plan.groups) {
    const round = plan.rounds.find((r) => r.id === g.id);
    const result = runRound(round, g.countries, plan.advance);
    qualifiers.set(g.label, result.qualified);
  }
  const groupResults = results.slice();
  const groupQualified = plan.groups.flatMap((g) => qualifiers.get(g.label));

  for (const s of plan.semis) {
    const round = plan.rounds.find((r) => r.id === s.id);
    const countries = s.from.flatMap((label) => qualifiers.get(label));
    if (new Set(countries).size !== countries.length) fail(`semi-final ${s.id}: a country qualified twice`);
    qualifiers.set(s.id, runRound(round, countries, s.advance).qualified);
  }

  const finalCountries = plan.semis.length
    ? plan.semis.flatMap((s) => qualifiers.get(s.id))
    : plan.groups.flatMap((g) => qualifiers.get(g.label));
  const finalRound = plan.rounds.find((r) => r.kind === 'final');
  const final = runRound(finalRound, finalCountries, 1);

  const finalist = new Set(finalCountries);
  const table = plan.countries
    .map((id) => ({
      id,
      points: points[id] ?? 0,
      best: best[id] ?? 999,
      group: groupOf[id] ?? null,
      finalist: finalist.has(id),
      qualified: groupQualified.includes(id),
    }))
    .sort((a, b) => b.points - a.points || a.best - b.best || a.id.localeCompare(b.id))
    .map((row, i) => ({ ...row, place: i + 1 }));

  return {
    plan,
    rounds: results,
    groupResults,
    groupQualified,
    table,
    champion: final.meta.winner,
    final,
    totalFrames: results.reduce((a, r) => a + r.meta.totalFrames, 0),
  };
}

/** Human summary used in logs and tournament.json. */
export function tournamentSummary(sim) {
  const { plan } = sim;
  return {
    id: plan.id,
    title: plan.title,
    seed: plan.seed,
    fps: plan.fps,
    countries: plan.countries.length,
    groups: plan.groups.map((g) => ({ label: g.label, countries: g.countries })),
    groupSize: plan.groupSize,
    advance: plan.advance,
    semis: plan.semis.map((s) => ({ id: s.id, from: s.from, advance: s.advance })),
    finalSize: plan.finalSize,
    raceCount: plan.raceCount,
    rounds: sim.rounds.map((r) => ({
      id: r.id,
      kind: r.kind,
      label: r.label,
      countries: r.countries.length,
      advance: r.advance,
      winner: r.winner,
      qualified: r.qualified,
      frames: r.meta.totalFrames,
    })),
    table: sim.table,
    champion: sim.champion,
    totalFrames: sim.totalFrames,
    seconds: Math.round(sim.totalFrames / plan.fps),
  };
}
