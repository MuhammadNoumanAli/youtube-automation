// node --test race/test/*.test.mjs     (planning is instant; the tiny simulated tournament takes a few seconds)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { knownCharacterIds } from '../simulate.mjs';
import {
  POINTS,
  planTournament,
  pointsFor,
  roundRaceConfig,
  simulateTournament,
  tournamentSummary,
} from '../tournament.mjs';

const ids = knownCharacterIds();
const pick = (n) => ids.slice(0, n);
const plan = (n, extra = {}) => planTournament({ id: `t-${n}`, countries: pick(n), seed: 7, ...extra });

test('points table: 10-8-6-5-4-3-2-1, nothing after 8th', () => {
  assert.deepEqual(POINTS, [10, 8, 6, 5, 4, 3, 2, 1]);
  assert.equal(pointsFor(1), 10);
  assert.equal(pointsFor(8), 1);
  assert.equal(pointsFor(9), 0);
});

test('32 countries: 4 groups of 8, top 4, two semis, 8-country final, 7 races', () => {
  const p = plan(32);
  assert.equal(p.groups.length, 4);
  assert.equal(p.groupSize, 8);
  assert.equal(p.advance, 4);
  assert.equal(p.semis.length, 2);
  assert.equal(p.finalSize, 8);
  assert.equal(p.raceCount, 7);
  assert.deepEqual(p.rounds.map((r) => r.kind), ['group', 'group', 'group', 'group', 'semi', 'semi', 'final']);
  assert.deepEqual(p.semis[0].from, ['A', 'B']);
  assert.deepEqual(p.semis[1].from, ['C', 'D']);
  // qualifiers go to the semi that pairs their group, not to "the next round in the list"
  assert.equal(p.rounds[0].nextLabel, 'Semi-final 1');
  assert.equal(p.rounds[1].nextLabel, 'Semi-final 1');
  assert.equal(p.rounds[2].nextLabel, 'Semi-final 2');
  assert.equal(p.rounds[4].nextLabel, 'Grand Final');
  assert.equal(p.rounds[6].nextLabel, null);
  // every country lands in exactly one group, in seeded order
  assert.deepEqual(p.groups.flatMap((g) => g.countries).sort(), pick(32).sort());
});

test('10 countries skip the semis: 2 groups of 5, top 2 each, 4-country final, 3 races', () => {
  const p = plan(10);
  assert.equal(p.groups.length, 2);
  assert.equal(p.groupSize, 5);
  assert.equal(p.advance, 2);
  assert.equal(p.semis.length, 0);
  assert.equal(p.finalSize, 4);
  assert.equal(p.raceCount, 3);
  assert.deepEqual(p.rounds.map((r) => r.kind), ['group', 'group', 'final']);
  assert.equal(p.rounds[0].nextLabel, 'Grand Final'); // no semis: straight from the groups to the final
});

test('groups and advance can be overridden, and finals are capped', () => {
  const p = planTournament({ id: 'cap', countries: pick(24), groups: 4, advance: 3, finalSize: 8, seed: 1 });
  assert.equal(p.groupSize, 6);
  assert.equal(p.advance, 3);
  assert.equal(p.semis.length, 2); // 12 qualifiers > 8 -> two semis of 4
  assert.equal(p.finalSize, 8);
  assert.equal(p.raceCount, 7);
  // few qualifiers (4) already fit the cap: no semis, straight to a 4-country final
  const small = planTournament({ id: 'small', countries: pick(12), groups: 4, advance: 1, seed: 1 });
  assert.equal(small.semis.length, 0);
  assert.equal(small.finalSize, 4);
  assert.equal(small.raceCount, 5);
});

test('tournament files are validated before anything is simulated', () => {
  const base = { id: 'bad', countries: pick(8) };
  assert.throws(() => planTournament({ ...base, countries: pick(3) }), /at least 4/);
  assert.throws(() => planTournament({ ...base, countries: ['uk', 'uk', 'france', 'spain'] }), /duplicate/);
  assert.throws(() => planTournament({ ...base, countries: ['uk', 'narnia', 'france', 'spain'] }), /unknown/);
  assert.throws(() => planTournament({ ...base, id: 'Bad Id' }), /lowercase/);
  assert.throws(() => planTournament({ ...base, groups: 3 }), /even/);
  assert.throws(() => planTournament({ ...base, groups: 2, countries: pick(9) }), /equal groups/);
  assert.throws(() => planTournament({ ...base, advance: 4 }), /advance/);
  assert.throws(() => planTournament({ ...base, advance: 0 }), /advance/);
});

test('each round is an ordinary race: last standing wins, intro/podium held for the cards', () => {
  const p = plan(10);
  const round = p.rounds[0];
  const cfg = roundRaceConfig(p, round, p.groups[0].countries);
  assert.equal(cfg.id, 't-10-group-a');
  assert.equal(cfg.title, 'GROUP A');
  assert.equal(cfg.stages, 4);
  assert.equal(cfg.eliminate, 'auto');
  assert.equal(cfg.seed, '7:group-a');
  assert.equal(cfg.introSeconds, 8);
  assert.equal(cfg.podiumSeconds, 12);
});

test('a simulated 8-country tournament is deterministic and follows the plan', () => {
  const snapshot = JSON.stringify(plan(8));
  const seen = [];
  const hooks = {
    onRoundStart: (round) => seen.push(`start:${round.id}`),
    onRound: (result) => seen.push(`end:${result.id}`),
  };
  const sim = simulateTournament(plan(8), hooks);
  assert.equal(sim.rounds.length, 3); // 2 groups of 4 + final of 4
  assert.deepEqual(seen, ['start:group-a', 'end:group-a', 'start:group-b', 'end:group-b', 'start:final', 'end:final']);
  assert.equal(sim.champion, sim.final.meta.winner);
  assert.equal(sim.table[0].id, sim.champion); // points, then best finish, put the champion on top
  assert.equal(sim.groupQualified.length, 4);
  assert.equal(sim.final.config.countries.length, 4);
  for (const r of sim.plan.rounds) assert.equal(r.roundNo >= 1 && r.roundNo <= r.roundCount, true);
  assert.equal(sim.totalFrames, sim.rounds.reduce((a, r) => a + r.meta.totalFrames, 0));

  // same seed -> exactly the same tournament
  assert.equal(sim.champion, simulateTournament(plan(8)).champion);
  assert.equal(JSON.stringify(plan(8)), snapshot, 'planning must not mutate its input');

  const summary = tournamentSummary(sim);
  assert.equal(summary.champion, sim.champion);
  assert.equal(summary.raceCount, 3);
  assert.equal(summary.seconds, Math.round(sim.totalFrames / 30));
  assert.ok(summary.table.every((row, i) => i === 0 || row.points <= summary.table[i - 1].points));
});
