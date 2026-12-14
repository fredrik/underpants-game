// The server's laundry: it looks random, but follows hidden rules that teams can crack.
//
// Behind the scenes only. Nothing in the starter kit may import this file, and
// docs/pattern-laundry.md, which explains the solution, is never shown to the teams.
//
// The game number picks one of four rules, in a fixed cycle, and sets the
// rule's parameters by simple arithmetic. Every rule is a path of points in
// the drawing quarter (the one `laundrySpots` returns), one point per basket,
// worked out from the game number alone. The seed only adds a little noise
// where each basket lands. Every rule has the same cadence and basket size as
// plain laundry, so the rules differ only in where the baskets land. Each
// basket is turned into the other three quarters, so every batch is the same
// for every seat.

import { rotate } from "../geometry.ts";
import { type Laundry, type LaundryMaker, laundrySpots } from "../laundry.ts";
import { Rng } from "../rng.ts";
import type { Config, GameMap, Pile, Pos } from "../types.ts";

// ---------------------------------------------------------------------------
// What every rule shares
// ---------------------------------------------------------------------------

export type RuleName = "walk" | "machine" | "clotheslines" | "clock";

/** The rule for each game number, by the game number mod 4. */
export const RULE_CYCLE: readonly RuleName[] = ["clock", "walk", "machine", "clotheslines"];

/** Baskets before turn 1. */
export const OPENING = 2;
/** Turns between batches after the opening: one basket at the end of every 15th turn. */
export const EVERY = 15;
/** Underpants per basket, in every rule. */
export const UNDERPANTS = 2;
/** How far a basket may land from its rule's point, in x and in y, before it is snapped to a spot. */
const NOISE = 1;

/** A remainder that is never negative. */
function mod(a: number, m: number): number {
  return ((a % m) + m) % m;
}

/** How many games of the same rule came before this one: floor(game / 4). */
function round4(game: number): number {
  return Math.floor(game / 4);
}

export function ruleOf(game: number): RuleName {
  return RULE_CYCLE[mod(game, 4)];
}

/**
 * The numbers of the baskets that land at the Laundry step after `turn`. The
 * opening's two are baskets 0 and 1, and the one after turn 15·m is basket m + 1.
 */
export function basketIndex(turn: number): number[] {
  if (turn === 0) return [0, 1];
  return turn % EVERY === 0 ? [turn / EVERY + 1] : [];
}

/** The turn after whose Laundry step basket `i` lands: the opening's two at turn 0, then every 15 turns. */
export function basketTurn(i: number): number {
  return Math.max(0, (i - 1) * EVERY);
}

/** A unit step towards a compass bearing in degrees: 0 north (towards y = 0), 90 east. */
function heading(deg: number): Pos {
  const a = deg * Math.PI / 180;
  return { x: Math.sin(a), y: -Math.cos(a) };
}

/** The drawing quarter's width and height: x < wide, y < tall. */
function quarterSize(size: number): { wide: number; tall: number } {
  return { wide: Math.floor(size / 2), tall: Math.ceil(size / 2) };
}

// ---------------------------------------------------------------------------
// 1. The walk: a walker that turns a fixed angle every step, blown by the wind
// ---------------------------------------------------------------------------

/**
 * The walk. The walker starts at `start`, facing `heading` (compass degrees,
 * 0 north, clockwise). Each step it goes `step` tiles the way it faces, plus
 * `wind`, and then turns `turn` degrees (clockwise if positive). The quarter
 * inside its edge wall wraps round like a torus: tiles 1 to 23 on a 48 × 48 map.
 */
export function walkParams(game: number): {
  start: Pos;
  heading: number;
  turn: number;
  step: number;
  wind: Pos;
} {
  const k = round4(game);
  const facing = 45 * mod(k, 8);
  const w = heading(facing + 90);
  return {
    start: { x: 2 + mod(7 * k, 20), y: 2 + mod(11 * k + 5, 20) },
    heading: facing,
    turn: (60 + 15 * mod(game, 3)) * (mod(k, 2) === 0 ? 1 : -1),
    step: 4 + mod(game, 5),
    wind: { x: WIND * w.x, y: WIND * w.y },
  };
}

/** Tiles the wind carries the walker each step, to the right of where it first faces. */
const WIND = 1.5;

/**
 * Wraps a coordinate round the drawing quarter inside its edge wall: from 0.5
 * up to the quarter's side less a half, so it rounds to tiles 1 to side - 1.
 */
function torus(v: number, side: number): number {
  return 0.5 + mod(v - 0.5, side - 1);
}

function walkPath(game: number, size: number, n: number): Pos[] {
  const { start, heading: h, turn, step, wind } = walkParams(game);
  const { wide, tall } = quarterSize(size);
  const out: Pos[] = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    out.push(p);
    const d = heading(h + i * turn);
    p = { x: torus(p.x + step * d.x + wind.x, wide), y: torus(p.y + step * d.y + wind.y, tall) };
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. The washing machine: a drum whose programmes put baskets on rings
// ---------------------------------------------------------------------------

/** Washing machine programmes, in the order the machine runs them. */
export const MACHINE_STATES = ["wash", "spin", "dry", "fold"] as const;
export type MachineState = (typeof MACHINE_STATES)[number];

/** How far from the drum's centre each programme puts its basket, in tiles. */
const MACHINE_RADIUS: Record<MachineState, number> = { wash: 4.5, spin: 8.5, dry: 6.5, fold: 2.5 };
/** How far the drum turns after each programme's basket, in degrees, before the game's extra. */
const MACHINE_PACE: Record<MachineState, number> = { wash: 100, spin: 170, dry: 60, fold: 130 };
/** How far the drum's centre is from the burrow of the drawing quarter. */
const MACHINE_OFFSET = 3;

/**
 * The washing machine. Every basket is one programme, in the order of
 * `MACHINE_STATES`, starting with `MACHINE_STATES[first]`, round and round.
 * The basket lands on the programme's ring round the drum's `centre`, at the
 * drum's angle (compass degrees). After each basket the drum turns by the
 * programme's pace plus `extra` degrees, clockwise if `clockwise`.
 */
export function machineParams(game: number, size = 48): {
  first: number;
  centre: Pos;
  angle: number;
  extra: number;
  clockwise: boolean;
} {
  const k = round4(game);
  const burrow = quarterMiddle(size);
  const off = heading(45 * mod(k + 3, 8));
  return {
    first: mod(k, 4),
    centre: { x: burrow.x + MACHINE_OFFSET * off.x, y: burrow.y + MACHINE_OFFSET * off.y },
    angle: 30 * mod(game, 7),
    extra: 10 * mod(game, 5),
    clockwise: mod(game, 3) !== 1,
  };
}

/** The middle tile of the drawing quarter, near where clan 0's burrow is. */
function quarterMiddle(size: number): Pos {
  const { wide, tall } = quarterSize(size);
  return { x: Math.floor(wide / 2), y: Math.floor(tall / 2) };
}

/** The programme of every basket, for tests and the docs. */
export function machineProgrammes(game: number, n: number): MachineState[] {
  const { first } = machineParams(game);
  return Array.from({ length: n }, (_, i) => MACHINE_STATES[(first + i) % 4]);
}

function machinePath(game: number, size: number, n: number): Pos[] {
  const { centre, angle, extra, clockwise } = machineParams(game, size);
  const out: Pos[] = [];
  let a = angle;
  for (const state of machineProgrammes(game, n)) {
    const d = heading(a);
    const r = MACHINE_RADIUS[state];
    out.push({ x: centre.x + r * d.x, y: centre.y + r * d.y });
    a += (MACHINE_PACE[state] + extra) * (clockwise ? 1 : -1);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Clotheslines: two crossing lines, hung with baskets in turn
// ---------------------------------------------------------------------------

/**
 * Clotheslines. Two straight lines cross at `cross`, at bearings `a` and `b`
 * (compass degrees). Each runs from one side of the drawing quarter to the
 * other (from tile 1 to the last tile of the quarter, in x and y). Baskets go
 * on line a and line b in turn. On each line a peg starts `pegA` (`pegB`)
 * tiles from the line's north end (or west end, for a line that runs east and
 * west) and moves `stride` tiles along each time the line gets a basket,
 * starting over from that end past the other.
 */
export function clotheslineParams(game: number): {
  cross: Pos;
  a: number;
  b: number;
  stride: number;
  pegA: number;
  pegB: number;
} {
  const k = round4(game);
  const a = 15 + 30 * mod(k, 6);
  return {
    cross: { x: 6 + 3 * mod(game, 5), y: 6 + 3 * mod(k, 5) },
    a,
    b: a + 40 + 10 * mod(game, 7),
    stride: 4 + mod(game, 3),
    pegA: mod(5 + 3 * k, 11),
    pegB: mod(2 + 5 * k, 11),
  };
}

/** A line through `p` at bearing `deg`, from where it enters the quarter to where it leaves. */
export function clothesline(
  p: Pos,
  deg: number,
  size: number,
): { from: Pos; dir: Pos; length: number } {
  const { wide, tall } = quarterSize(size);
  let d = heading(deg);
  // Run every line from its north end (west end if it is level), so it reads the same way round.
  if (d.y > 1e-9 || (Math.abs(d.y) <= 1e-9 && d.x > 0)) d = { x: -d.x, y: -d.y };
  const lo = 1, hiX = wide - 1, hiY = tall - 1;
  let t0 = -Infinity, t1 = Infinity;
  for (const [o, v, hi] of [[p.x, d.x, hiX], [p.y, d.y, hiY]]) {
    if (Math.abs(v) < 1e-9) continue;
    const a = (lo - o) / v, b = (hi - o) / v;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  // `d` points north (or west), so that end is at the larger t: run from there backwards.
  return {
    from: { x: p.x + t1 * d.x, y: p.y + t1 * d.y },
    dir: { x: -d.x, y: -d.y },
    length: t1 - t0,
  };
}

function clotheslinePath(game: number, size: number, n: number): Pos[] {
  const { cross, a, b, stride, pegA, pegB } = clotheslineParams(game);
  const lines = [clothesline(cross, a, size), clothesline(cross, b, size)];
  const pegs = [pegA, pegB];
  const out: Pos[] = [];
  for (let i = 0; i < n; i++) {
    const line = lines[i % 2];
    const t = mod(pegs[i % 2] + Math.floor(i / 2) * stride, line.length);
    out.push({ x: line.from.x + t * line.dir.x, y: line.from.y + t * line.dir.y });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. The clock: a hand round the middle of the map
// ---------------------------------------------------------------------------

/**
 * The clock. A hand turns round the middle of the map, `pace` degrees per
 * basket (clockwise if positive), starting at `angle` (compass degrees). Its
 * length swings: `length + swing · cos(i · beat)` tiles for basket i. The
 * basket lands at the tip, turned into the drawing quarter.
 */
export function clockParams(game: number): {
  angle: number;
  pace: number;
  length: number;
  swing: number;
  beat: number;
} {
  const k = round4(game);
  return {
    angle: 15 * mod(k, 6),
    pace: (36 + 4 * mod(game, 5)) * (mod(k, 2) === 0 ? 1 : -1),
    length: 10 + 3 * mod(game, 3),
    swing: CLOCK_SWING,
    beat: 40 + 20 * mod(k, 3),
  };
}

const CLOCK_SWING = 4;

function clockPath(game: number, size: number, n: number): Pos[] {
  const { angle, pace, length, swing, beat } = clockParams(game);
  const mid = (size - 1) / 2;
  const out: Pos[] = [];
  for (let i = 0; i < n; i++) {
    const r = length + swing * Math.cos(i * beat * Math.PI / 180);
    // Turned into the north-west quarter: bearings 270 (west) to 360 (north).
    const d = heading(270 + mod(angle + i * pace, 90));
    out.push({ x: mid + r * d.x, y: mid + r * d.y });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Giant underpants: the rule's turning points
// ---------------------------------------------------------------------------

/** Giant underpants per game: one in each quarter. */
export const GIANTS = 4;
/** Giant underpants come with baskets 2 to 15: after turns 15 to 210. */
export const GIANT_BASKETS = { first: 2, last: 15 } as const;

/**
 * A turning point of a rule: something its motion does on the way from basket
 * `basket - 1` to basket `basket`, and the point in the drawing quarter where
 * it happens. `quarter` is set only where the rule itself says which quarter
 * (the clock).
 */
export type TurningPoint = { basket: number; kind: string; aim: Pos; quarter?: number };

/** One giant underpants: the Laundry step after `turn`, aimed at `aim`, turned into `quarter`. */
export type GiantEvent = TurningPoint & { turn: number; quarter: number };

/**
 * Every turning point of the game's rule, by kind, in order of preference.
 * The giant underpants take the first kind's; if it has fewer than four with
 * baskets 2 to 15, the next kind's fill in, and so on.
 */
export function turningPoints(game: number, size: number, n = 22): TurningPoint[][] {
  const rule = ruleOf(game);
  return rule === "walk"
    ? walkTurns(game, size, n)
    : rule === "machine"
    ? machineTurns(game, size, n)
    : rule === "clotheslines"
    ? clotheslineTurns(game, size, n)
    : [clockTurns(game, size, n)];
}

/**
 * The game's four giant underpants, from the game number alone, in order. Each
 * comes with the basket that follows a turning point of the rule (`turningPoints`),
 * at the Laundry step that drops that basket, and is aimed at the turning point.
 * The first goes to the quarter its basket number gives (mod 4), the rest on
 * round clockwise; on the clock, to the quarter the hand turns into.
 */
export function giantEvents(game: number, size: number): GiantEvent[] {
  const { first, last } = GIANT_BASKETS;
  const chosen: TurningPoint[] = [];
  for (const kind of turningPoints(game, size, last + 1)) {
    for (const t of kind) {
      if (chosen.length >= GIANTS) break;
      if (t.basket < first || t.basket > last) continue;
      if (chosen.some((c) => c.basket === t.basket)) continue;
      chosen.push(t);
    }
    if (chosen.length >= GIANTS) break;
  }
  chosen.sort((a, b) => a.basket - b.basket);
  const q0 = mod(chosen[0]?.basket ?? 0, 4);
  return chosen.map((t, j) => ({
    ...t,
    turn: basketTurn(t.basket),
    quarter: t.quarter ?? (q0 + j) % 4,
  }));
}

/**
 * Where a move from `a` to `b` first crosses one of the lines `v = at[v] + m · period[v]`
 * (m whole) in x or in y, if it does: how far through the move, which axis and which way.
 */
function crossing(
  a: Pos,
  b: Pos,
  at: Pos,
  period: Pos,
): { t: number; axis: "x" | "y"; up: boolean } | null {
  let best: { t: number; axis: "x" | "y"; up: boolean } | null = null;
  for (const axis of ["x", "y"] as const) {
    const k0 = Math.floor((a[axis] - at[axis]) / period[axis]);
    const k1 = Math.floor((b[axis] - at[axis]) / period[axis]);
    if (k0 === k1) continue;
    const t = (at[axis] + period[axis] * Math.max(k0, k1) - a[axis]) / (b[axis] - a[axis]);
    if (!best || t < best.t) best = { t, axis, up: b[axis] > a[axis] };
  }
  return best;
}

/**
 * The walk's turning points: where its path wraps round the edge of the
 * quarter (aimed where it comes back in, on the tile inside the edge wall),
 * then where it crosses the quarter's middle lines (x or y = 12 on a 48 map),
 * then where it turns past north (aimed where it stands as it turns).
 */
function walkTurns(game: number, size: number, n: number): TurningPoint[][] {
  const { start, heading: h, turn, step, wind } = walkParams(game);
  const { wide, tall } = quarterSize(size);
  const period = { x: wide - 1, y: tall - 1 };
  const wraps: TurningPoint[] = [], middles: TurningPoint[] = [], norths: TurningPoint[] = [];
  let p = start;
  for (let i = 1; i < n; i++) {
    const d0 = heading(h + (i - 1) * turn);
    // Worked out exactly as in walkPath, so the wraps agree to the last bit.
    const q = { x: p.x + step * d0.x + wind.x, y: p.y + step * d0.y + wind.y };
    const d = { x: q.x - p.x, y: q.y - p.y };
    const next = { x: torus(q.x, wide), y: torus(q.y, tall) };
    // It wraps where the torus moves it by a whole side; it crosses the first such edge first.
    let edge: { t: number; axis: "x" | "y"; up: boolean } | null = null;
    for (const axis of ["x", "y"] as const) {
      if (Math.abs(next[axis] - q[axis]) < 1) continue;
      const up = d[axis] > 0;
      const t = ((up ? 0.5 + period[axis] : 0.5) - p[axis]) / d[axis];
      if (!edge || t < edge.t) edge = { t, axis, up };
    }
    if (edge) {
      const at = { x: p.x + edge.t * d.x, y: p.y + edge.t * d.y };
      const side = edge.axis === "x" ? wide : tall;
      const aim = { x: torus(at.x, wide), y: torus(at.y, tall) };
      aim[edge.axis] = edge.up ? 1 : side - 1;
      wraps.push({ basket: i, kind: "wrap", aim });
    }
    const middle = crossing(p, q, { x: 0.5 + period.x / 2, y: 0.5 + period.y / 2 }, period);
    if (middle) {
      const at = { x: p.x + middle.t * d.x, y: p.y + middle.t * d.y };
      middles.push({
        basket: i,
        kind: "middle",
        aim: { x: torus(at.x, wide), y: torus(at.y, tall) },
      });
    }
    if (i >= 2) {
      const before = h + (i - 2) * turn, now = h + (i - 1) * turn;
      if (Math.floor(Math.min(before, now) / 360) !== Math.floor(Math.max(before, now) / 360)) {
        norths.push({ basket: i, kind: "north", aim: p });
      }
    }
    p = next;
  }
  return [wraps, middles, norths];
}

/**
 * The washing machine's turning points, all aimed at the middle of the drum:
 * where the programme starts over (the wash after a fold), then where the drum
 * turns past north.
 */
function machineTurns(game: number, size: number, n: number): TurningPoint[][] {
  const { centre, angle, extra, clockwise } = machineParams(game, size);
  const programmes = machineProgrammes(game, n);
  const over: TurningPoint[] = [], norths: TurningPoint[] = [];
  let a = angle;
  for (let i = 1; i < n; i++) {
    const b = a + (MACHINE_PACE[programmes[i - 1]] + extra) * (clockwise ? 1 : -1);
    if (programmes[i] === "wash") over.push({ basket: i, kind: "over", aim: centre });
    if (Math.floor(Math.min(a, b) / 360) !== Math.floor(Math.max(a, b) / 360)) {
      norths.push({ basket: i, kind: "north", aim: centre });
    }
    a = b;
  }
  return [over, norths];
}

/**
 * The clotheslines' turning points, all aimed where the two lines cross: where
 * a peg wraps back to the start of its line, then where a peg passes the crossing.
 */
function clotheslineTurns(game: number, size: number, n: number): TurningPoint[][] {
  const { cross, a, b, stride, pegA, pegB } = clotheslineParams(game);
  const lines = [clothesline(cross, a, size), clothesline(cross, b, size)];
  const pegs = [pegA, pegB];
  const wraps: TurningPoint[] = [], passes: TurningPoint[] = [];
  for (let i = 2; i < n; i++) {
    const line = lines[i % 2];
    const before = pegs[i % 2] + (Math.floor(i / 2) - 1) * stride;
    const now = before + stride;
    const atCross = Math.hypot(cross.x - line.from.x, cross.y - line.from.y);
    if (Math.floor(now / line.length) !== Math.floor(before / line.length)) {
      wraps.push({ basket: i, kind: "wrap", aim: cross });
    }
    if (
      Math.floor((now - atCross) / line.length) !== Math.floor((before - atCross) / line.length)
    ) {
      passes.push({ basket: i, kind: "cross", aim: cross });
    }
  }
  return [wraps, passes];
}

/**
 * The clock's turning points: where the hand passes from one quarter of the
 * map into the next (in the drawing quarter, where it passes north and starts
 * over from the west), aimed at the tip of the hand as it passes, in the
 * quarter it turns into.
 */
function clockTurns(game: number, size: number, n: number): TurningPoint[] {
  const { angle, pace, length, swing, beat } = clockParams(game);
  const mid = (size - 1) / 2;
  const out: TurningPoint[] = [];
  for (let i = 1; i < n; i++) {
    const before = angle + (i - 1) * pace, now = angle + i * pace;
    const q0 = Math.floor(before / 90), q1 = Math.floor(now / 90);
    if (q0 === q1) continue;
    // The seam it passes, and how far through the move it is there.
    const seam = 90 * Math.max(q0, q1);
    const f = (seam - before) / pace;
    const r = length + swing * Math.cos((i - 1 + f) * beat * Math.PI / 180);
    // Turned into the drawing quarter, it enters from the west going clockwise, from the north going back.
    const d = heading(pace > 0 ? 270 : 360);
    out.push({
      basket: i,
      kind: "seam",
      aim: { x: mid + r * d.x, y: mid + r * d.y },
      quarter: mod(q1, 4),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The laundry source
// ---------------------------------------------------------------------------

/**
 * Where each basket of a game aims, in the drawing quarter, before noise and
 * before it is moved to the nearest spot: basket i is the i-th point of the
 * game's rule. From the game number alone.
 */
export function basketTargets(
  game: number,
  size: number,
  n = 2 + Math.floor(300 / EVERY) + 2,
): Pos[] {
  const rule = ruleOf(game);
  return rule === "walk"
    ? walkPath(game, size, n)
    : rule === "machine"
    ? machinePath(game, size, n)
    : rule === "clotheslines"
    ? clotheslinePath(game, size, n)
    : clockPath(game, size, n);
}

/** Every legal spot of the drawing quarter, and the one nearest a point. */
export class Quarter {
  readonly size: number;
  /** Every legal spot in the drawing quarter. */
  readonly spots: Pos[];

  constructor(map: GameMap, config: Config) {
    this.size = map.size;
    this.spots = laundrySpots(map, config.laundry).map(({ x, y }) => ({ x, y }));
  }

  /** The spot nearest to `p`, not in `used`, ties broken by `rng` (or the first, without one). */
  nearest(p: Pos, used: Pos[] = [], rng?: Rng): Pos {
    let best: Pos[] = [];
    let bestD = Infinity;
    for (const s of this.spots) {
      if (used.some((u) => u.x === s.x && u.y === s.y)) continue;
      const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
      if (d < bestD) [best, bestD] = [[s], d];
      else if (d === bestD) best.push(s);
    }
    if (best.length === 0) return this.spots[0];
    return rng ? best[rng.int(0, best.length - 1)] : best[0];
  }
}

/** Where a basket aimed at `target` lands: rounded, moved by the noise, then to the nearest spot. */
function land(quarter: Quarter, target: Pos, used: Pos[], rng: Rng): Pos {
  const p = {
    x: Math.round(target.x) + rng.int(-NOISE, NOISE),
    y: Math.round(target.y) + rng.int(-NOISE, NOISE),
  };
  return quarter.nearest(p, used, rng);
}

/**
 * The server's laundry: one of four hidden rules, picked and tuned by the
 * game number, with noise from the seed.
 */
export const patternLaundry: LaundryMaker = (map, config, seed, game): Laundry => {
  const quarter = new Quarter(map, config);
  const root = new Rng(seed);
  const rng = root.fork();
  const giantRng = root.fork();
  const n = 2 + Math.floor(config.turns / EVERY) + 2;
  const targets = basketTargets(game, map.size, n);
  const giants = giantEvents(game, map.size);

  return {
    next({ turn }) {
      if (quarter.spots.length === 0) return { piles: [], giants: [] };
      const piles: Pile[] = [];
      const used: Pos[] = [];
      for (const i of basketIndex(turn)) {
        const spot = land(quarter, targets[i], used, rng);
        used.push(spot);
        for (let q = 0; q < 4; q++) {
          piles.push({ ...rotate(spot, map.size, q), underpants: UNDERPANTS });
        }
      }
      const out: Pos[] = [];
      for (const g of giants) {
        if (!config.giant || g.turn !== turn) continue;
        out.push(rotate(land(quarter, g.aim, [], giantRng), map.size, g.quarter));
      }
      return { piles, giants: out };
    },
  };
};
