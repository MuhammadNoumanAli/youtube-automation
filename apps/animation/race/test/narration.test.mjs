import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aliveAtStage,
  buildNarration,
  finalText,
  openingText,
  raceTimeline,
  scheduleNarration,
  winnerText,
} from '../narration.mjs';

/** A deterministic race replay meta with one segment per stage and the given eliminations. */
function makeRace({ count = 24, outs = [1], fps = 30, introSeconds = 6, stageSeconds = 10, podiumSeconds = 10 } = {}) {
  const competitors = Array.from({ length: count }, (_, i) => `c${i + 1}`);
  const out = new Map();
  let next = 0;
  const summaries = [];
  for (const [i, wanted] of outs.entries()) {
    const eliminated = [];
    const take = Math.min(wanted, Math.max(0, count - 1 - next));
    for (let k = 0; k < take; k++) {
      const id = competitors[next++];
      eliminated.push(id);
      out.set(id, i + 1);
    }
    summaries.push({ index: i + 1, frames: stageSeconds * fps, eliminated });
  }
  const qualified = competitors.slice(next);
  const eliminatedOrder = [];
  for (let i = summaries.length - 1; i >= 0; i--) eliminatedOrder.push(...summaries[i].eliminated);
  const standings = [...qualified, ...eliminatedOrder].map((id, i) => ({ place: i + 1, id, out: out.get(id) ?? null }));
  const segments = [
    { kind: 'intro', frames: Math.round(introSeconds * fps) },
    ...summaries.map((s) => ({ kind: 'stage', index: s.index, frames: s.frames, file: `stage-${s.index}.json` })),
    { kind: 'podium', frames: Math.round(podiumSeconds * fps) },
  ];
  return {
    id: 'test-race',
    title: 'Test race',
    seed: 1,
    fps,
    competitors,
    stageCount: summaries.length,
    segments,
    totalFrames: segments.reduce((a, s) => a + s.frames, 0),
    stages: summaries,
    standings,
    winner: standings[0].id,
  };
}

test('narration: a 24-country, 23-stage race gets every milestone in order', () => {
  const meta = makeRace({ count: 24, outs: Array(23).fill(1) });
  const plan = buildNarration(meta, { names: { c24: 'Cameroon' } });
  assert.deepEqual(
    plan.lines.map((l) => l.id),
    ['opening', 'start', 'middle', 'final8', 'final4', 'final2', 'winner-intro', 'winner-name', 'ending'],
  );

  const line = (id) => plan.lines.find((l) => l.id === id);
  assert.equal(line('final8').scene, 'stage-17'); // 24 - 16 = 8 left
  assert.equal(line('final4').scene, 'stage-21'); // 24 - 20 = 4 left
  assert.equal(line('final2').scene, 'stage-23'); // the last stage starts with 2
  assert.equal(line('middle').scene, 'stage-12');

  const stage = (index) => plan.timeline.stages.find((s) => s.index === index);
  assert.equal(line('final8').anchor, stage(17).startSeconds + 1.9);
  assert.equal(line('start').anchor, stage(1).startSeconds + 1.9);

  assert.match(line('opening').text, /^24 countries\. 23 brutal stages\. One world champion!/);
  assert.match(line('winner-name').text, /^Cameroon! What an incredible performance! 24 countries entered, but only one became the world champion!$/);
  assert.match(line('final8').text, /^Only eight countries remain!/);
  assert.match(line('final4').text, /^Unbelievable! We have reached the final four! Four countries\. One trophy\./);
  assert.match(line('final2').text, /^Everything comes down to this! Two countries are fighting/);
  assert.equal(line('ending').fitEnd, true);
});

test('narration: a stage that drops several countries announces the real field once', () => {
  const meta = makeRace({ count: 12, outs: [5, 5, 1] }); // alive at stage starts: 12, 7, 2
  const plan = buildNarration(meta, { names: {} });
  const finals = plan.lines.filter((l) => l.id.startsWith('final'));
  assert.deepEqual(finals.map((l) => [l.id, l.scene]), [
    ['final8', 'stage-2'],
    ['final2', 'stage-3'],
  ]);
  assert.match(finals[0].text, /^Only seven countries remain!/);
  assert.match(finals[1].text, /^Everything comes down to this! Two countries/);
});

test('narration: a short race without a final-eight stage still ends correctly', () => {
  const meta = makeRace({ count: 6, outs: [1, 1, 1, 1, 1] });
  const plan = buildNarration(meta);
  const ids = plan.lines.map((l) => l.id);
  assert.ok(!ids.includes('final8'));
  assert.deepEqual(plan.lines.filter((l) => l.id.startsWith('final')).map((l) => l.scene), ['stage-3', 'stage-5']);
  assert.match(finalText(2), /^Everything comes down to this!/);
  assert.match(finalText(3), /^Unbelievable! We have reached the final three!/);
  assert.match(openingText(24, 23), /^24 countries\. 23 brutal stages\./);
  assert.match(winnerText('Brazil', 24), /^Brazil! .*24 countries entered/);
});

test('narration: lines are scheduled without overlaps and fit when the podium is long enough', () => {
  const meta = makeRace({ count: 24, outs: Array(23).fill(1), podiumSeconds: 20 });
  const plan = buildNarration(meta);
  const durations = Object.fromEntries(plan.lines.map((l) => [l.id, 4]));
  const videoSeconds = raceTimeline(meta).totalSeconds;
  const { lines, issues } = scheduleNarration(plan, durations, { videoSeconds });
  assert.equal(lines.length, plan.lines.length);
  assert.deepEqual(issues, []);
  for (let i = 1; i < lines.length; i++) {
    assert.ok(lines[i].start >= lines[i - 1].end + plan.gap - 0.001, `${lines[i].id} starts before ${lines[i - 1].id} ends`);
  }
  const winner = lines.find((l) => l.id === 'winner-intro');
  assert.equal(winner.start, raceTimeline(meta).podium.startSeconds + 0.5);
  const ending = lines.find((l) => l.id === 'ending');
  assert.ok(ending.end <= videoSeconds);
});

test('narration: a short podium is reported instead of cutting the ending silently', () => {
  const meta = makeRace({ count: 24, outs: Array(23).fill(1), podiumSeconds: 10 });
  const plan = buildNarration(meta);
  const durations = Object.fromEntries(plan.lines.map((l) => [l.id, 4]));
  const videoSeconds = raceTimeline(meta).totalSeconds;
  const { lines, issues } = scheduleNarration(plan, durations, { videoSeconds });
  const ending = lines.find((l) => l.id === 'ending');
  assert.ok(ending.end > videoSeconds);
  const problem = issues.find((i) => i.line === 'ending');
  assert.ok(problem);
  assert.match(problem.problem, /past the end of the video/);
  assert.match(problem.suggestion, /podiumSeconds/);
});

test('narration: a long opening over a short intro is reported too', () => {
  const meta = makeRace({ count: 10, outs: Array(9).fill(1), introSeconds: 6 });
  const plan = buildNarration(meta);
  const durations = { ...Object.fromEntries(plan.lines.map((l) => [l.id, 4])), opening: 7 };
  const { issues } = scheduleNarration(plan, durations, { videoSeconds: raceTimeline(meta).totalSeconds });
  const opening = issues.find((i) => i.line === 'opening');
  assert.ok(opening);
  assert.match(opening.problem, /intro card/);
  assert.match(opening.suggestion, /introSeconds/);
});

test('narration: alive counts come from the standings, not from the stage list', () => {
  const meta = makeRace({ count: 24, outs: Array(23).fill(1) });
  const alive = aliveAtStage(meta);
  assert.equal(alive(1), 24);
  assert.equal(alive(17), 8);
  assert.equal(alive(21), 4);
  assert.equal(alive(23), 2);
  assert.equal(alive(24), 1);
});
