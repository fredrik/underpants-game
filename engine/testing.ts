// Helpers for engine tests: small hand-drawn maps and short orders.
//
// A fixture is drawn one string per row:
//
//   #      wall
//   .      open
//   0-3    the burrow of clan 0-3
//   a-d    an empty-handed gnome of clan 0-3, on an open tile
//   A-D    the same, carrying underpants
//   *      one underpants on an open tile
//   G      giant underpants on an open tile
//
// Gnome ids are counted per clan in reading order, so the first `a` is a1.
// The game has as many clans as the fixture has burrows. Laundry is off and
// stashes start empty unless the options say otherwise.

import { DEFAULT_CONFIG } from "./config.ts";
import { Game, type Setup } from "./game.ts";
import { rotate, rotateDirection, STEP } from "./geometry.ts";
import type {
  Action,
  Config,
  Direction,
  Event,
  FrameGnome,
  GameMap,
  Orders,
  Pile,
  Pos,
  State,
} from "./types.ts";

export type FixtureOptions = {
  /** HP by gnome name, such as `{ a1: 1 }`. */
  hp?: Record<string, number>;
  /** More underpants, added to any `*`. */
  underpants?: Pile[];
  /** More giant underpants on the ground, after any `G`. Gnomes may stand on them. */
  giants?: Pos[];
  /** Gnomes that carry giant underpants, by name, such as `["a1"]`. */
  carriers?: string[];
  stashes?: number[];
  sleeping?: Setup["sleeping"];
  config?: Partial<Config>;
  seed?: number;
};

export const TEST_CONFIG: Config = {
  ...DEFAULT_CONFIG,
  startStash: 0,
  laundry: { ...DEFAULT_CONFIG.laundry, first: 0, every: 0 },
};

export function parseFixture(rows: string[]): { map: GameMap; setup: Setup } {
  const size = rows.length;
  const burrows: Pos[] = [];
  const gnomes: NonNullable<Setup["gnomes"]> = [];
  const underpants: Pile[] = [];
  const giants: Pos[] = [];
  const clean = rows.map((row, y) => {
    if (row.length !== size) throw new Error(`row ${y} is ${row.length} wide, not ${size}`);
    return [...row].map((ch, x) => {
      if (ch === "#") return "#";
      if (ch >= "0" && ch <= "3") burrows[Number(ch)] = { x, y };
      else if (ch >= "a" && ch <= "d") gnomes.push({ clan: ch.charCodeAt(0) - 97, x, y });
      else if (ch >= "A" && ch <= "D") {
        gnomes.push({ clan: ch.charCodeAt(0) - 65, x, y, carrying: true });
      } else if (ch === "*") underpants.push({ x, y, underpants: 1 });
      else if (ch === "G") giants.push({ x, y });
      else if (ch !== ".") throw new Error(`unknown fixture character ${ch}`);
      return ".";
    }).join("");
  });
  if (burrows.some((b) => !b) || burrows.length === 0) throw new Error("burrows must be 0 to n-1");
  return { map: { size, rows: clean, burrows }, setup: { gnomes, underpants, giants } };
}

/** A game set up from a fixture. */
export function fixture(rows: string[], options: FixtureOptions = {}): Game {
  const { map, setup } = parseFixture(rows);
  const config = { ...TEST_CONFIG, clans: map.burrows.length, ...options.config };
  // Awake gnomes count from 1, skipping ids the options gave to sleepers.
  const next = new Array(config.clans).fill(1);
  const asleep = new Set((options.sleeping ?? []).map((s) => name(s.clan, s.id)));
  for (const g of setup.gnomes!) {
    while (asleep.has(name(g.clan, next[g.clan]))) next[g.clan]++;
    g.id = next[g.clan]++;
    const hp = options.hp?.[name(g.clan, g.id)];
    if (hp !== undefined) g.hp = hp;
    if (options.carriers?.includes(name(g.clan, g.id))) g.giant = true;
  }
  setup.underpants!.push(...(options.underpants ?? []));
  setup.giants!.push(...(options.giants ?? []));
  setup.stashes = options.stashes ?? new Array(config.clans).fill(0);
  setup.sleeping = options.sleeping;
  return new Game(map, config, options.seed ?? 1, setup);
}

/** A gnome's name in tests: its clan's letter and its id, such as `b2`. */
export function name(clan: number, id: number): string {
  return String.fromCharCode(97 + clan) + id;
}

/**
 * Orders for every clan from gnome names: `orders(game, { a1: "east", b1: "west" })`.
 * Clans named in `recruit` also recruit.
 */
export function orders(
  game: Game,
  actions: Record<string, Action>,
  recruit: number[] = [],
): Orders[] {
  const all: Orders[] = Array.from({ length: game.config.clans }, (_, c) => ({
    actions: {},
    recruit: recruit.includes(c),
  }));
  for (const [key, action] of Object.entries(actions)) {
    const clan = key.charCodeAt(0) - 97;
    all[clan].actions![Number(key.slice(1))] = action;
  }
  return all;
}

/** Plays one turn from gnome names and returns its events. */
export function play(game: Game, actions: Record<string, Action> = {}, recruit: number[] = []) {
  return game.step(orders(game, actions, recruit));
}

/** A gnome on the map by name, or undefined if it is not on the map. */
export function gnome(game: Game, key: string): FrameGnome | undefined {
  return game.frame().gnomes.find((g) => name(g.clan, g.id) === key);
}

/** Where a gnome stands, as [x, y], or null if it is not on the map. */
export function at(game: Game, key: string): [number, number] | null {
  const g = gnome(game, key);
  return g ? [g.x, g.y] : null;
}

/** The events of one type. */
export function only<T extends Event["type"]>(
  events: Event[],
  type: T,
): Extract<Event, { type: T }>[] {
  return events.filter((e) => e.type === type) as Extract<Event, { type: T }>[];
}

/**
 * A four-fold symmetric map from its north-west quarter. The quarter is
 * `size / 2` rows of `size / 2` characters drawn like a fixture, but with only
 * `#`, `.` and one `0` for clan 0's burrow; the other burrows are turned from it.
 */
export function symmetricMap(quarter: string[]): GameMap {
  const half = quarter.length;
  const size = half * 2;
  const grid: string[][] = Array.from({ length: size }, () => new Array(size).fill("."));
  let burrow: Pos | undefined;
  for (let y = 0; y < half; y++) {
    for (let x = 0; x < half; x++) {
      const ch = quarter[y][x];
      if (ch === "0") burrow = { x, y };
      for (let q = 0; q < 4; q++) {
        const p = rotate({ x, y }, size, q);
        grid[p.y][p.x] = ch === "#" ? "#" : ".";
      }
    }
  }
  if (!burrow) throw new Error("the quarter needs a burrow");
  return {
    size,
    rows: grid.map((r) => r.join("")),
    burrows: [0, 1, 2, 3].map((q) => rotate(burrow!, size, q)),
  };
}

/**
 * A simple clan for long tests, written for seat 0 and turned for the others,
 * so every seat plays the same way and only the engine can make them differ.
 * Gnomes with an id divisible by 3 head for the middle and hold it, or
 * the tile west of it (they meet the other clans' there and fight), the rest fetch underpants. Hurt gnomes
 * to 1 HP go home to heal. It recruits
 * up to `cap` gnomes.
 */
export function seatClan(state: State, cap = 6): Orders {
  const { size, clan } = state;
  const toSeat0 = (p: Pos) => rotate(p, size, -clan);
  const key = (p: Pos) => p.y * size + p.x;
  const home = toSeat0(state.burrows[clan]);
  const piles = state.underpants.map((p) => ({ ...toSeat0(p), underpants: p.underpants }))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  // Tiles not worth stepping onto: walls, burrows and own gnomes.
  const blocked = new Set<number>();
  for (const w of state.walls) blocked.add(key(toSeat0(w)));
  for (const b of state.burrows) blocked.add(key(toSeat0(b)));
  for (const g of state.gnomes) blocked.add(key(toSeat0(g)));
  const middle = { x: Math.floor((size - 1) / 2), y: Math.floor((size - 1) / 2) };
  const actions: Record<number, Action> = {};
  const taken = new Set<number>();
  for (const g of state.gnomes) {
    const p = toSeat0(g);
    // Now and then take the other way round, so gnomes do not jam for good.
    const swerve = (state.turn + g.id) % 5 === 0;
    let action: Action;
    if (g.carrying || g.hp < 3) action = towards(p, home, blocked, size, swerve);
    else if (g.id % 3 === 0) {
      const post = g.id % 6 === 0 ? { x: middle.x - 1, y: middle.y } : middle;
      action = towards(p, post, blocked, size, swerve);
    } else if (piles.some((q) => q.x === p.x && q.y === p.y)) action = "pickup";
    else {
      // The nearest pile no other gnome of the clan is heading for.
      let best: Pos = middle, bestD = Infinity;
      for (const q of piles) {
        const d = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
        if (d < bestD && !taken.has(key(q))) [best, bestD] = [q, d];
      }
      taken.add(key(best));
      action = towards(p, best, blocked, size, swerve);
    }
    if (action === "stay" || action === "pickup" || action === "drop") {
      actions[g.id] = action;
    } else {
      // Keep the tile, so the clan's other gnomes do not walk into it. Guards
      // do not bother, and get in each other's way now and then.
      if (g.id % 3 !== 0) blocked.add(key({ x: p.x + STEP[action].x, y: p.y + STEP[action].y }));
      actions[g.id] = rotateDirection(action, clan);
    }
  }
  return { actions, recruit: state.gnomes.length + state.sleeping.length < cap };
}

/** A step that gets closer to `to`, the longer way first, around anything in `blocked`. */
function towards(
  from: Pos,
  to: Pos,
  blocked: Set<number>,
  size: number,
  swerve: boolean,
): Action {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (dx === 0 && dy === 0) return "stay";
  const h: Direction = dx > 0 ? "east" : "west";
  const v: Direction = dy > 0 ? "south" : "north";
  const order: Direction[] = Math.abs(dx) >= Math.abs(dy)
    ? [h, v, v === "south" ? "north" : "south"]
    : [v, h, h === "east" ? "west" : "east"];
  if (swerve) order.reverse();
  for (const d of order) {
    if ((d === h && dx === 0) || (d === v && dy === 0 && order[0] !== d)) continue;
    const x = from.x + STEP[d].x, y = from.y + STEP[d].y;
    if (x === to.x && y === to.y && blocked.has(y * size + x)) return "stay";
    if (!blocked.has(y * size + x)) return d;
  }
  return "stay";
}
