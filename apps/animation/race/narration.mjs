/**
 * Trailer-style commentary for a simulated race: where each line belongs and what it says.
 *
 * The planner only needs the replay metadata (replay/race.json): segment frame counts give the timeline, each
 * stage's `eliminated` list gives the field size, and the standings give the winner's real name. The CLI
 * (scripts/narrate-race.mjs) generates the WAVs first, then schedules the lines with their measured durations, so
 * nothing overlaps and the endgame lands on the right stages.
 *
 * Milestones, in order: opening over the intro card, the first gate, the halfway point, the stage that starts with
 * eight / four / two countries left, the winner reveal and the outro. All of them are anchored to segment starts;
 * a late line is pushed back rather than allowed to talk over the previous one.
 */

const COUNT_WORDS = {
  2: 'two',
  3: 'three',
  4: 'four',
  5: 'five',
  6: 'six',
  7: 'seven',
  8: 'eight',
  9: 'nine',
  10: 'ten',
  11: 'eleven',
  12: 'twelve',
  13: 'thirteen',
  14: 'fourteen',
  15: 'fifteen',
  16: 'sixteen',
  17: 'seventeen',
  18: 'eighteen',
  19: 'nineteen',
  20: 'twenty',
};

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const countWord = (n) => COUNT_WORDS[n] ?? String(n);
const countryNoun = (n) => (n === 1 ? 'country' : 'countries');
const stageNoun = (n) => (n === 1 ? 'stage' : 'stages');

export function openingText(countries, stages) {
  return `${countries} ${countryNoun(countries)}. ${stages} brutal ${stageNoun(stages)}. One world champion! Countries from every corner of the world are entering the ultimate marble race. Only one can take the crown. Who will survive? Let's find out!`;
}

export function startText(countries) {
  return `The gates are open! All ${countries} countries are rushing into the first obstacle. Nobody wants to fall behind. Every second matters, and one mistake could change everything!`;
}

export const MIDDLE_TEXT =
  'The competition is getting tougher! Some favourites are losing their positions, while unexpected countries are climbing the leaderboard. This race is becoming completely unpredictable!';

/** Words the endgame by the countries still in it, so a stage that drops several at once still reads right. */
export function finalText(n) {
  const word = countWord(n);
  if (n >= 5) {
    return `Only ${word} countries remain! The competition is now reaching its most dangerous point. One more elimination, and another country says goodbye to the championship!`;
  }
  if (n === 3 || n === 4) {
    return `Unbelievable! We have reached the final ${word}! ${cap(word)} ${countryNoun(n)}. One trophy. Who has enough momentum to survive the final stages?`;
  }
  if (n === 2) {
    return 'Everything comes down to this! Two countries are fighting for the championship. There is no room for mistakes now!';
  }
  return `Only ${word} ${countryNoun(n)} remain! One trophy. Nothing is decided yet!`;
}

export function winnerText(name, countries) {
  return `${name}! What an incredible performance! ${countries} countries entered, but only one became the world champion!`;
}

export const ENDING_TEXT =
  'Did your favourite country win? Tell us your champion in the comments! Subscribe for more country marble races and international competitions!';

/** Segment start/end seconds in the joined video, plus convenient intro / stages / podium views. */
export function raceTimeline(meta) {
  const fps = Number(meta?.fps) > 0 ? Number(meta.fps) : 30;
  const segments = [];
  let frame = 0;
  for (const seg of meta?.segments ?? []) {
    const frames = Math.max(0, Math.round(Number(seg.frames) || 0));
    segments.push({ ...seg, startFrame: frame, endFrame: frame + frames, startSeconds: frame / fps, endSeconds: (frame + frames) / fps });
    frame += frames;
  }
  return {
    fps,
    segments,
    totalSeconds: frame / fps,
    intro: segments.find((s) => s.kind === 'intro') ?? null,
    podium: segments.find((s) => s.kind === 'podium') ?? null,
    stages: segments.filter((s) => s.kind === 'stage'),
  };
}

/** alive(stageIndex) = countries still racing when that stage starts. */
export function aliveAtStage(meta) {
  const total = meta?.competitors?.length ?? 0;
  const outs = (meta?.standings ?? []).map((p) => p.out).filter((n) => Number.isInteger(n));
  return (stageIndex) => total - outs.filter((n) => n < stageIndex).length;
}

/**
 * Builds the commentary plan. Anchors are earliest starts, in seconds; scheduleNarration() later turns them into
 * real starts once the voice durations are measured. `names` maps country ids to display names.
 */
export function buildNarration(meta, { names = {}, gap = 0.5 } = {}) {
  const timeline = raceTimeline(meta);
  const stages = timeline.stages;
  const total = meta?.competitors?.length ?? 0;
  const display = (id) => names[id] ?? id;
  if (total < 2) throw new Error('narration needs at least two competitors');
  if (!stages.length) throw new Error('race has no stage segments');
  const firstStage = stages[0];
  const lastStage = stages[stages.length - 1];
  const alive = aliveAtStage(meta);

  // The title card holds for about 1.6 s, then the hopper gate opens (stage replays carry gateFrame ~48 at 30 fps),
  // so lines about the running race start just after that.
  const gateOffset = 1.9;

  const lines = [
    {
      id: 'opening',
      scene: 'intro',
      anchor: (timeline.intro?.startSeconds ?? 0) + 0.3,
      fitIntro: true,
      text: openingText(total, meta.stageCount ?? stages.length),
    },
    { id: 'start', scene: 'stage-1', anchor: firstStage.startSeconds + gateOffset, text: startText(total) },
  ];

  // The first stage with <= 8 / <= 4 / <= 2 countries still in it. A target at or above the starting field would
  // fire on stage 1 ("only six remain" before the gates open), so it is skipped. If one stage drops several
  // (percent eliminations, 10 out at once), the crossings land on the same stage; keep the smallest field word.
  const byStage = new Map();
  for (const target of [8, 4, 2]) {
    if (total <= target) continue;
    const stage = stages.find((s) => {
      const n = alive(s.index);
      return n >= 2 && n <= target;
    });
    if (!stage) continue;
    const n = alive(stage.index);
    const previous = byStage.get(stage.index);
    if (!previous || n < previous.n) byStage.set(stage.index, { stage, n });
  }
  const finals = [...byStage.values()].sort((a, b) => a.stage.startSeconds - b.stage.startSeconds);

  // Halfway through the running stages, but only when it gets its own stage before the endgame.
  const midpoint = (firstStage.startSeconds + lastStage.endSeconds) / 2;
  const mid = stages.find((s) => midpoint >= s.startSeconds && midpoint < s.endSeconds);
  if (mid && mid.index > 1 && mid.index < (finals[0]?.stage.index ?? Infinity) && !byStage.has(mid.index)) {
    lines.push({ id: 'middle', scene: `stage-${mid.index}`, anchor: mid.startSeconds + gateOffset, text: MIDDLE_TEXT });
  }

  for (const { stage, n } of finals) {
    const id = n <= 2 ? 'final2' : n <= 4 ? 'final4' : 'final8';
    lines.push({ id, scene: `stage-${stage.index}`, anchor: stage.startSeconds + gateOffset, text: finalText(n) });
  }

  const podiumStart = timeline.podium?.startSeconds ?? lastStage.endSeconds;
  const podiumEnd = timeline.podium?.endSeconds ?? podiumStart + 10;
  lines.push({ id: 'winner-intro', scene: 'podium', anchor: podiumStart + 0.5, text: 'And the winner is...' });
  lines.push({ id: 'winner-name', scene: 'podium', anchor: podiumStart + 0.5, text: winnerText(display(meta.winner), total) });
  lines.push({
    id: 'ending',
    scene: 'podium',
    anchor: podiumStart + Math.max(6, (podiumEnd - podiumStart) * 0.55),
    fitEnd: true,
    text: ENDING_TEXT,
  });

  return { timeline, lines, gap };
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Turns anchors into real starts using the measured voice durations. Lines never overlap: each starts at its
 * anchor or after the previous line plus `gap`. The outro (`fitEnd`) may move earlier to finish inside the video;
 * anything that still does not fit is reported as an issue instead of silently cutting the sentence.
 */
export function scheduleNarration(plan, durationsSeconds, { videoSeconds, gap = plan.gap ?? 0.5 } = {}) {
  const issues = [];
  const scheduled = [];
  let previousEnd = 0;
  for (const line of plan.lines) {
    const duration = Number(durationsSeconds[line.id]);
    if (!(duration > 0)) {
      issues.push({ line: line.id, problem: 'no generated audio' });
      continue;
    }
    let start = Math.max(line.anchor ?? 0, previousEnd > 0 ? previousEnd + gap : 0);
    if (line.fitEnd) start = Math.max(previousEnd + 0.25, Math.min(start, videoSeconds - duration - 0.15));
    start = Math.max(0, start);
    const item = {
      id: line.id,
      scene: line.scene,
      text: line.text,
      anchor: round3(line.anchor ?? 0),
      start: round3(start),
      duration: round3(duration),
      end: round3(start + duration),
    };
    scheduled.push(item);
    previousEnd = item.end;
    if (line.fitEnd && item.end > videoSeconds + 0.05) {
      issues.push({
        line: line.id,
        problem: `runs ${round1(item.end - videoSeconds)} s past the end of the video`,
        suggestion: 'add "podiumSeconds": 18 to the race file (the race form does this when voice-over is ticked) and render again',
      });
    }
  }
  const introEnd = plan.timeline?.intro?.endSeconds;
  const opening = scheduled.find((l) => l.id === 'opening');
  if (introEnd && opening && opening.end > introEnd + 0.05) {
    issues.push({
      line: 'opening',
      problem: `runs ${round1(opening.end - introEnd)} s past the intro card`,
      suggestion: 'add "introSeconds": 14 to the race file (the race form does this when voice-over is ticked) and render again',
    });
  }
  return { lines: scheduled, issues };
}
