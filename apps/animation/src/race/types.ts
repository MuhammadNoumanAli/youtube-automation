/**
 * Replay format written by race/simulate.mjs and read by the race renderer. Plain data only.
 * Positions are stored as half-pixel integers (x2) to keep the files small; angles in whole degrees.
 */

export type RaceElement =
  | { type: 'wall'; a: [number, number]; b: [number, number]; r: number; tint?: string }
  | { type: 'peg'; style?: 'big'; c: [number, number]; r: number }
  | { type: 'poly'; style?: 'shape'; points: [number, number][]; r: number; closed?: boolean }
  | {
      type: 'spinpoly';
      style?: 'gear' | 'shape' | 'slat' | 'bucket';
      c: [number, number];
      /** relative to c, before rotation */
      points: [number, number][];
      r: number;
      closed?: boolean;
    }
  | { type: 'pad'; a: [number, number]; b: [number, number]; r: number; kick: number; cooldown: number }
  | { type: 'bumper'; style?: 'big'; c: [number, number]; r: number; kick: number; cooldown: number }
  | {
      type: 'rotor';
      style?: 'seesaw' | 'wheel' | 'flap';
      /** flap: which half reaches into the course, +1 from the left wall, -1 from the right wall */
      side?: 1 | -1;
      c: [number, number];
      len: number;
      r: number;
      arms: number;
      rest?: number;
      maxAngle?: number | null;
    }
  | { type: 'pendulum'; pivot: [number, number]; len: number; rod: number; bobR: number; amp: number; period: number; phase: number }
  | { type: 'slider'; a: [number, number]; b: [number, number]; r: number; axis: [number, number]; amp: number }
  | { type: 'belt'; a: [number, number]; b: [number, number]; r: number; speed: number; flip: number }
  | { type: 'spinner'; style?: 'paddle'; c: [number, number]; len: number; r: number; arms: number; speed: number; phase: number }
  | {
      type: 'gate';
      a: [number, number];
      b: [number, number];
      r: number;
      role?: 'hopper' | 'trapdoor';
      closed: { until: number } | { period: number; open: number; phase: number };
    };

export interface RaceTheme {
  name: string;
  bg1: string;
  bg2: string;
  wall: string;
  accent: string;
}

export type RaceEvent =
  | { frame: number; type: 'gate' }
  | { frame: number; type: 'finish'; id: string; place: number }
  | { frame: number; type: 'boost'; id: string; el: number }
  | { frame: number; type: 'eliminated'; ids: string[]; timedOut: boolean };

export interface StageData {
  version: number;
  index: number;
  template: string;
  name: string;
  /** Hurdle rows of a 'mix' stage, top to bottom (null for classic courses). */
  bands?: string[] | null;
  theme: RaceTheme;
  fps: number;
  frames: number;
  gateFrame: number;
  decisionFrame: number;
  ballR: number;
  finishY: number;
  /** Narrow races: the course walls, otherwise the full COURSE. */
  course?: { x0: number; x1: number };
  hopper: { x0: number; x1: number; y0: number; y1: number };
  elements: RaceElement[];
  /** Country id per ball index. */
  balls: string[];
  /** Per ball: [x2, y2, deg, x2, y2, deg, ...], one triple per frame. */
  tracks: number[][];
  /** Rockfall boulders: drawn from frame `start`, positions [x2, y2, deg, ...] (absent in older replays). */
  boulders?: { start: number; r: number; t: number[] }[];
  /** Per kinematic element index: spinner angle in tenths of a degree, or gate 1 = closed / 0 = open, per frame. */
  kin: Record<string, number[]>;
  events: RaceEvent[];
  ranking: string[];
  qualified: string[];
  eliminated: string[];
  timedOut: boolean;
}

export type RaceSegmentInfo =
  | { kind: 'intro'; frames: number }
  | { kind: 'stage'; index: number; file: string; frames: number }
  | { kind: 'podium'; frames: number }
  /** Tournament cards (gold table): data in `card.json` in the replay folder. */
  | { kind: 'card'; file: string; frames: number };

export interface TournamentRoundInfo {
  kind: 'group' | 'semi' | 'final';
  label: string;
  shortLabel: string;
  roundNo: number;
  roundCount: number;
  /** How many countries leave this round (1 for the final). */
  advance: number;
  tournament: string;
  nextLabel: string | null;
  field: number;
}

export interface CardRow {
  id: string;
  place?: number;
  points?: number;
  group?: string | null;
  qualified?: boolean;
  finalist?: boolean;
}

export interface RaceCard {
  kind: 'standings';
  title: string;
  subtitle?: string;
  columns: { title: string; rows: CardRow[] }[];
  footer?: string;
}

export interface RaceStageSummary {
  index: number;
  template: string;
  name: string;
  frames: number;
  alive: number;
  eliminate: number;
  qualified: string[];
  eliminated: string[];
  timedOut: boolean;
  nudges: number;
}

export interface RaceMeta {
  version: number;
  id: string;
  title: string;
  seed: number | string;
  fps: number;
  width: number;
  height: number;
  ballRadius: number;
  competitors: string[];
  stageCount: number;
  segments: RaceSegmentInfo[];
  totalFrames: number;
  stages: RaceStageSummary[];
  standings: { place: number; id: string; out: number | null }[];
  winner: string;
  /** Tournament races: a line under the title and the stage of the bracket this race belongs to. */
  subtitle?: string;
  round?: TournamentRoundInfo;
  sfx?: { dir: string; files: Record<string, string>; license: string };
}

export const COURSE = { x0: 40, x1: 1480, panelX: 1500, width: 1920, height: 1080 };
