// The server's laundry: it looks random, but follows hidden rules that teams can crack.
//
// Behind the scenes only. Nothing in the starter kit may import this file, and
// docs/pattern-laundry.md, which explains the solution, is never shown to the teams.
//
// The game number picks one of four rules, in a fixed cycle, and sets the
// rule's parameters by simple arithmetic. The seed only adds noise inside the
// rule. Every rule draws its baskets in the drawing quarter (the one
// `laundrySpots` returns) and turns them into the other three, so every batch
// is the same for every seat.

import { rotate } from "../geometry.ts";
import { type Laundry, type LaundryMaker, laundrySpots, type LaundryView } from "../laundry.ts";
import { Rng } from "../rng.ts";
import type { Config, GameMap, Pile, Pos } from "../types.ts";

// ---------------------------------------------------------------------------
// Rules and their parameters, from the game number
// ---------------------------------------------------------------------------

export type RuleName = "walk" | "machine" | "clotheslines" | "nobody";

/** The rule for each game number, by the game number mod 4. */
export const RULE_CYCLE: readonly RuleName[] = ["nobody", "walk", "machine", "clotheslines"];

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
 * The walk. `step` is how far the walker goes between baskets, in tiles.
 * `heading` is the compass direction it drifts in, in the drawing quarter's
 * own frame (0 = north, 1 = north-east, ... clockwise).
 */
export function walkParams(game: number): { step: number; heading: number } {
  return { step: 3 + mod(game, 5), heading: mod(round4(game), 8) };
}

/** Washing machine states, in the order the machine runs them. */
export const MACHINE_STATES = ["wash", "spin", "dry", "fold"] as const;
export type MachineState = (typeof MACHINE_STATES)[number];

/**
 * The washing machine. Each state lasts about `length` turns. The machine
 * starts the game in state `MACHINE_STATES[first]` and runs them in order,
 * round and round.
 */
export function machineParams(game: number): { length: number; first: number } {
  return { length: 15 + 5 * mod(game, 3), first: mod(round4(game), 4) };
}

/**
 * Clotheslines. A line between two neighbouring burrows a and b (b is a's
 * clockwise neighbour) is the tiles where a and b are the two nearest burrows
 * by walking distance and `d(a) - d(b) === offset`. Baskets move out along
 * the lines by `stride` tiles of walking distance from the middle of the map
 * each batch, and start again from the middle after the end.
 */
export function clotheslineParams(game: number): { offset: number; stride: number } {
  return { offset: 2 * mod(round4(game), 4) - 3, stride: 2 + mod(game, 5) };
}

/**
 * Where nobody looks. A gnome looks at every tile within `reach` tiles of it
 * (the square, diagonals included). Looks are summed over the last `window`
 * turns, over a tile and its three turned copies, and baskets land where the
 * sum is lowest.
 */
export function nobodyParams(game: number): { window: number; reach: number } {
  return { window: 10 + 10 * mod(game, 5), reach: 1 + mod(game, 3) };
}

/**
 * Giant underpants: four per game, on the turns given, the first in the
 * quarter of clan `quarters[0]`, then on round clockwise. The same for every rule.
 */
export function giantSchedule(game: number): { turns: number[]; quarters: number[] } {
  const first = 20 + 5 * mod(game, 7);
  const gap = 35 + 5 * mod(game, 5);
  const q = mod(round4(game), 4);
  return {
    turns: [0, 1, 2, 3].map((i) => first + i * gap),
    quarters: [0, 1, 2, 3].map((i) => (q + i) % 4),
  };
}

// ---------------------------------------------------------------------------
// The quarter and its spots
// ---------------------------------------------------------------------------

/** A basket in the drawing quarter, before it is turned into the other three. */
type Basket = { spot: Pos; underpants: number };

interface Rule {
  /** The baskets that appear at this Laundry step. Called every step, in order. */
  baskets(view: LaundryView): Basket[];
  /** Where giant underpants would land now. Called after `baskets` on the same step. */
  giant(rng: Rng): Pos;
}

/** What every rule shares about the map. */
export class Quarter {
  readonly map: GameMap;
  readonly size: number;
  /** Every legal spot in the drawing quarter. */
  readonly spots: Pos[];
  /** Half the map, the middle of it as a coordinate. */
  readonly mid: number;

  constructor(map: GameMap, config: Config) {
    this.map = map;
    this.size = map.size;
    this.spots = laundrySpots(map, config.laundry).map(({ x, y }) => ({ x, y }));
    this.mid = (map.size - 1) / 2;
  }

  /** The spot nearest to `p`, not in `used`, ties broken by `rng`. */
  nearest(p: Pos, used: Pos[], rng: Rng): Pos {
    let best: Pos[] = [];
    let bestD = Infinity;
    for (const s of this.spots) {
      if (used.some((u) => u.x === s.x && u.y === s.y)) continue;
      const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
      if (d < bestD) [best, bestD] = [[s], d];
      else if (d === bestD) best.push(s);
    }
    return best.length > 0 ? pick(best, rng) : this.spots[0];
  }

  /** Walking distances (4 directions, over open tiles) from a set of tiles. -1 where unreachable. */
  distances(from: Pos[]): Int32Array {
    const { size, map } = this;
    const dist = new Int32Array(size * size).fill(-1);
    const queue: number[] = [];
    for (const p of from) {
      dist[p.y * size + p.x] = 0;
      queue.push(p.y * size + p.x);
    }
    const burrow = new Set(map.burrows.map((b) => b.y * size + b.x));
    for (let head = 0; head < queue.length; head++) {
      const k = queue[head];
      const x = k % size, y = (k - x) / size;
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const n = ny * size + nx;
        if (dist[n] >= 0 || map.rows[ny][nx] === "#" || burrow.has(n)) continue;
        dist[n] = dist[k] + 1;
        queue.push(n);
      }
    }
    return dist;
  }
}

function pick<T>(list: T[], rng: Rng): T {
  return list[rng.int(0, list.length - 1)];
}

function sameSpot(a: Pos, b: Pos): boolean {
  return a.x === b.x && a.y === b.y;
}

// ---------------------------------------------------------------------------
// 1. The walk
// ---------------------------------------------------------------------------

/** Turns between batches, and baskets of how many underpants. */
const WALK_EVERY = 15;
const WALK_UNDERPANTS = 2;
/** How far each step may stray from the heading, either way. */
const WALK_SPREAD = Math.PI * 40 / 180;

function walkRule(quarter: Quarter, game: number, rng: Rng): Rule {
  const { step, heading } = walkParams(game);
  const angle = heading * Math.PI / 4;
  // The walker wraps around the drawing quarter as if it were a torus.
  const wide = Math.floor(quarter.size / 2), tall = Math.ceil(quarter.size / 2);
  const start = pick(quarter.spots, rng);
  let walker = { x: start.x, y: start.y };

  const move = () => {
    const a = angle + (rng.next() * 2 - 1) * WALK_SPREAD;
    walker = {
      x: mod(walker.x + step * Math.sin(a), wide),
      y: mod(walker.y - step * Math.cos(a), tall),
    };
  };
  const land = (used: Pos[], r: Rng) => {
    const p = {
      x: mod(Math.round(walker.x), wide) + r.int(-1, 1),
      y: mod(Math.round(walker.y), tall) + r.int(-1, 1),
    };
    return quarter.nearest(p, used, r);
  };

  return {
    baskets({ turn }) {
      if (turn === 0) {
        const first = land([], rng);
        move();
        return [first, land([first], rng)].map((spot) => ({ spot, underpants: WALK_UNDERPANTS }));
      }
      if (turn % WALK_EVERY !== 0) return [];
      move();
      return [{ spot: land([], rng), underpants: WALK_UNDERPANTS }];
    },
    giant: (r) => land([], r),
  };
}

// ---------------------------------------------------------------------------
// 2. The washing machine
// ---------------------------------------------------------------------------

/** Underpants per basket in each state. Dry has no baskets. */
const MACHINE_BASKET: Record<MachineState, number> = { wash: 1, spin: 2, dry: 0, fold: 3 };
/** Underpants the machine earns per turn outside dry, paid out in baskets of the state's size. */
const MACHINE_RATE = 0.18;
/** Credit the machine starts with, so the first state opens with baskets. */
const MACHINE_OPENING = 4;
/** How far a state's length may stray from the game's length, as a share of it. */
const MACHINE_JITTER = 0.2;

/** A stretch of turns in one state: from `from` up to but not including `to`. */
export type MachineStretch = { state: MachineState; from: number; to: number };

/** Which spots each state uses, by distance from the middle and from the borders between quarters. */
function machineZone(state: MachineState, quarter: Quarter): Pos[] {
  const { mid } = quarter;
  const zone = quarter.spots.filter((s) => {
    const dx = Math.abs(s.x - mid), dy = Math.abs(s.y - mid);
    const far = Math.max(dx, dy), seam = Math.min(dx, dy);
    if (state === "wash") return seam <= 3.5 && far >= 6;
    if (state === "spin") return far >= mid - 6;
    if (state === "fold") return far <= 8;
    return false;
  });
  return zone.length > 0 ? zone : quarter.spots;
}

function machineRule(
  quarter: Quarter,
  game: number,
  turns: number,
  rng: Rng,
): Rule & { stretches: MachineStretch[] } {
  const { length, first } = machineParams(game);
  const jitter = Math.round(length * MACHINE_JITTER);
  const timing = rng.fork();
  const stretches: MachineStretch[] = [];
  for (let t = 0, i = first; t <= turns; i++) {
    const to = t + length + timing.int(-jitter, jitter);
    stretches.push({ state: MACHINE_STATES[i % 4], from: t, to });
    t = to;
  }
  const zones = {
    wash: machineZone("wash", quarter),
    spin: machineZone("spin", quarter),
    dry: [],
    fold: machineZone("fold", quarter),
  } as Record<MachineState, Pos[]>;
  const stateAt = (turn: number) => {
    const i = stretches.findIndex((s) => turn < s.to);
    return i >= 0 ? i : stretches.length - 1;
  };
  let credit = MACHINE_OPENING;
  let now = 0;

  const draw = (zone: Pos[], used: Pos[], r: Rng) => {
    const free = zone.filter((s) => !used.some((u) => sameSpot(u, s)));
    return pick(free.length > 0 ? free : zone, r);
  };

  return {
    stretches,
    baskets({ turn }) {
      now = stateAt(turn);
      const { state } = stretches[now];
      if (state === "dry") return [];
      if (turn > 0) credit += MACHINE_RATE;
      const size = MACHINE_BASKET[state];
      const out: Basket[] = [];
      while (credit >= size) {
        credit -= size;
        out.push({ spot: draw(zones[state], out.map((b) => b.spot), rng), underpants: size });
      }
      return out;
    },
    giant(r) {
      // In dry, giant underpants land where the next state will put its baskets.
      const { state } = stretches[now];
      const zone = state === "dry"
        ? zones[MACHINE_STATES[(MACHINE_STATES.indexOf(state) + 1) % 4]]
        : zones[state];
      return draw(zone, [], r);
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Clotheslines
// ---------------------------------------------------------------------------

const LINE_EVERY = 21;
const LINE_UNDERPANTS = 3;
const LINE_OPENING = 2;
const LINE_OPENING_UNDERPANTS = 2;

/** A spot on a clothesline and how far it is from the middle of the map, walking. */
export type LineSpot = Pos & { along: number };

/** The clothesline spots of the drawing quarter for an offset. */
export function clotheslineSpots(quarter: Quarter, offset: number): LineSpot[] {
  const { size, map } = quarter;
  const fromBurrow = map.burrows.map((b) => quarter.distances([b]));
  const middle: Pos[] = [];
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const near = Math.max(Math.abs(x + 0.5 - half), Math.abs(y + 0.5 - half)) <= 2;
      if (near && map.rows[y][x] !== "#") middle.push({ x, y });
    }
  }
  const fromMiddle = quarter.distances(middle);

  const onLine = (s: Pos, slack: number) => {
    const k = s.y * size + s.x;
    const d = fromBurrow.map((dist) => dist[k]);
    const sorted = d.slice().sort((a, b) => a - b);
    for (let a = 0; a < 4; a++) {
      const b = (a + 1) % 4;
      // a and b must be the two nearest burrows.
      if (Math.max(d[a], d[b]) > sorted[1]) continue;
      if (Math.abs(d[a] - d[b] - offset) <= slack) return true;
    }
    return false;
  };
  for (const slack of [0, 2, 4]) {
    const line = quarter.spots.filter((s) => onLine(s, slack));
    if (line.length >= 8) {
      return line.map((s) => ({ ...s, along: fromMiddle[s.y * size + s.x] }));
    }
  }
  return quarter.spots.map((s) => ({ ...s, along: fromMiddle[s.y * size + s.x] }));
}

function clotheslineRule(quarter: Quarter, game: number, rng: Rng): Rule {
  const { offset, stride } = clotheslineParams(game);
  const line = clotheslineSpots(quarter, offset);
  const lo = Math.min(...line.map((s) => s.along));
  const hi = Math.max(...line.map((s) => s.along));
  const span = hi - lo + 1;
  let at = rng.int(0, span - 1);

  const land = (used: Pos[], r: Rng) => {
    const target = lo + at + r.int(-1, 1);
    let best: LineSpot[] = [];
    let bestD = Infinity;
    for (const s of line) {
      if (used.some((u) => sameSpot(u, s))) continue;
      const d = Math.abs(s.along - target);
      if (d < bestD) [best, bestD] = [[s], d];
      else if (d === bestD) best.push(s);
    }
    const s = best.length > 0 ? pick(best, r) : pick(line, r);
    return { x: s.x, y: s.y };
  };
  const move = () => (at = (at + stride) % span);

  return {
    baskets({ turn }) {
      if (turn === 0) {
        const out: Basket[] = [];
        for (let i = 0; i < LINE_OPENING; i++) {
          if (i > 0) move();
          out.push({
            spot: land(out.map((b) => b.spot), rng),
            underpants: LINE_OPENING_UNDERPANTS,
          });
        }
        return out;
      }
      if (turn % LINE_EVERY !== 0) return [];
      move();
      return [{ spot: land([], rng), underpants: LINE_UNDERPANTS }];
    },
    giant: (r) => land([], r),
  };
}

// ---------------------------------------------------------------------------
// 4. Where nobody looks
// ---------------------------------------------------------------------------

const NOBODY_EVERY = 30;
const NOBODY_BASKETS = 2;
const NOBODY_UNDERPANTS = 2;
/** Baskets land among at least this many of the least looked-at spots. */
const NOBODY_POOL = 6;

function nobodyRule(quarter: Quarter, game: number, rng: Rng): Rule {
  const { window, reach } = nobodyParams(game);
  const { size } = quarter;
  // Every tile's turned copy in the drawing quarter, as an index.
  const home = new Int32Array(size * size);
  const inQuarter = (p: Pos) => p.x < Math.floor(size / 2) && p.y < Math.ceil(size / 2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      for (let q = 0; q < 4; q++) {
        const p = rotate({ x, y }, size, q);
        if (inQuarter(p)) {
          home[y * size + x] = p.y * size + p.x;
          break;
        }
      }
    }
  }
  const looks = new Float64Array(size * size);
  const past: number[][] = [];

  const record = (view: LaundryView) => {
    const marks: number[] = [];
    for (const g of view.gnomes) {
      for (let y = g.y - reach; y <= g.y + reach; y++) {
        if (y < 0 || y >= size) continue;
        for (let x = g.x - reach; x <= g.x + reach; x++) {
          if (x >= 0 && x < size) marks.push(home[y * size + x]);
        }
      }
    }
    for (const k of marks) looks[k]++;
    past.push(marks);
    if (past.length > window) { for (const k of past.shift()!) looks[k]--; }
  };

  const choose = (used: Pos[], r: Rng): Pos => {
    const free = quarter.spots.filter((s) => !used.some((u) => sameSpot(u, s)));
    const ranked = free.map((s) => ({ s, look: looks[s.y * size + s.x], tie: r.next() }))
      .sort((a, b) => a.look - b.look || a.tie - b.tie);
    let n = 0;
    while (n < ranked.length && ranked[n].look === ranked[0].look) n++;
    n = Math.max(n, Math.min(NOBODY_POOL, ranked.length));
    return ranked[r.int(0, n - 1)].s;
  };

  return {
    baskets(view) {
      record(view);
      const count = view.turn === 0
        ? NOBODY_BASKETS
        : view.turn % NOBODY_EVERY === 0
        ? NOBODY_BASKETS
        : 0;
      const out: Basket[] = [];
      for (let i = 0; i < count; i++) {
        out.push({ spot: choose(out.map((b) => b.spot), rng), underpants: NOBODY_UNDERPANTS });
      }
      return out;
    },
    giant: (r) => choose([], r),
  };
}

// ---------------------------------------------------------------------------
// The laundry source
// ---------------------------------------------------------------------------

/**
 * The server's laundry: one of four hidden rules, picked and tuned by the
 * game number, with noise from the seed.
 */
export const patternLaundry: LaundryMaker = (map, config, seed, game): Laundry => {
  const quarter = new Quarter(map, config);
  const root = new Rng(seed);
  const rng = root.fork();
  const giantRng = root.fork();
  const name = ruleOf(game);
  const rule = quarter.spots.length === 0
    ? null
    : name === "walk"
    ? walkRule(quarter, game, rng)
    : name === "machine"
    ? machineRule(quarter, game, config.turns, rng)
    : name === "clotheslines"
    ? clotheslineRule(quarter, game, rng)
    : nobodyRule(quarter, game, rng);
  const giants = giantSchedule(game);

  return {
    next(view) {
      if (!rule) return { piles: [], giants: [] };
      const piles: Pile[] = [];
      for (const { spot, underpants } of rule.baskets(view)) {
        for (let q = 0; q < 4; q++) piles.push({ ...rotate(spot, map.size, q), underpants });
      }
      const out: Pos[] = [];
      const i = giants.turns.indexOf(view.turn);
      if (config.giant && i >= 0) {
        out.push(rotate(rule.giant(giantRng), map.size, giants.quarters[i]));
      }
      return { piles, giants: out };
    },
  };
};

/** The machine's states over a game, for tests and the docs. */
export function machineStretches(
  map: GameMap,
  config: Config,
  seed: number,
  game: number,
): MachineStretch[] {
  const rng = new Rng(seed).fork();
  return machineRule(new Quarter(map, config), game, config.turns, rng).stretches;
}
