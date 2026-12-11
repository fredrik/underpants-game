// Oracle clans for the balance harness: the starter clan, told secrets it should
// not have, to measure what cracking the hidden pattern is worth.
//
// Behind the scenes only. They read the server's pattern code, so they never
// go anywhere near the teams.
//
// Every oracle wraps a fresh copy of the starter clan and changes only the
// state it is shown:
//
// - Map: every wall of the map is listed in `walls` from turn 1, so the
//   starter plans its paths and its choice of target on the real map. That is
//   all walls can do for it: it explores by sight, sight goes through walls,
//   and it already sees a wall 6 tiles before it could walk into one.
// - Laundry: a few turns (`lead`) before a basket lands, its spot is listed in
//   `underpants` as if it were already there, so the starter sends gnomes to
//   wait on it (`pickup` on an empty tile does nothing). Only copies near the
//   clan's own quarter are listed (`margin`), or gnomes cross the map for
//   baskets other clans are nearer to. When a guess turns out wrong, the tile
//   is listed once with 0 underpants, which makes the starter forget it
//   without anyone walking there. A sure spot is left in its memory: by then
//   the basket is really there.
//
// The oracles do nothing with giant underpants: the starter does not carry
// them, so knowing where they land is no use to it.

import { DEFAULT_CONFIG } from "../../engine/config.ts";
import { rotate } from "../../engine/geometry.ts";
import { laundrySpots } from "../../engine/laundry.ts";
import {
  basketIndex,
  basketTargets,
  EVERY,
  patternLaundry,
  UNDERPANTS,
} from "../../engine/pattern/laundry.ts";
import { patternMap } from "../../engine/pattern/maps.ts";
import type { Config, GameMap, Orders, Pile, Pos, State } from "../../engine/types.ts";

type Clan = (state: State) => Orders | Promise<Orders>;

/** How many tiles a gnome sees in every direction. */
const VISION = 6;

/** A basket the oracle expects: its four copies, and the turn the clans can first see it. */
export type Forecast = {
  piles: Pile[];
  /** The first turn whose state shows it: one after the Laundry step that drops it. */
  arrives: number;
  /** True when the spot is certain, false for a guess. */
  exact: boolean;
};

/** Looks at each turn's state and says which baskets are coming. */
export interface Forecaster {
  forecast(state: State, lead: number): Forecast[];
}

export type OracleOptions = {
  /** Show the starter every wall from turn 1. */
  map?: boolean;
  /** Makes the forecaster for a game, if any. */
  laundry?: (ctx: Context) => Forecaster;
  /** Turns ahead of a basket that gnomes are sent to wait for it. */
  lead?: number;
  /**
   * Gnomes wait only at copies no more than this many steps (as the crow
   * walks) farther from the clan's burrow than from the nearest other one.
   */
  margin?: number;
};

/** What a forecaster may know about the game it plays. */
export type Context = {
  game: number;
  seed: number;
  config: Config;
  size: number;
  burrows: Pos[];
  /** The whole map, for an oracle that also knows it. */
  map?: GameMap;
};

/** Loads a fresh starter with this module's query, and wraps it. */
export async function oracle(selfUrl: string, options: OracleOptions): Promise<Clan> {
  const self = new URL(selfUrl);
  const innerUrl = new URL("../../clans/starter.ts", self);
  for (const [k, v] of self.searchParams) innerUrl.searchParams.set(k, v);
  const inner: Clan = (await import(innerUrl.href)).default;
  const seed = Number(self.searchParams.get("seed") ?? 0);
  const lead = options.lead ?? 10;
  const margin = options.margin ?? 12;

  let walls: Pos[] | null = null;
  let forecaster: Forecaster | null = null;
  /** Tiles where fake underpants were listed last turn: tile to whether the guess was exact. */
  let faked = new Map<number, boolean>();

  return (state: State) => {
    const size = state.size;
    if (state.turn === 1 || (!walls && options.map) || (!forecaster && options.laundry)) {
      const config = configFor(state);
      const map = options.map ? patternMap(state.game, config) : undefined;
      if (map) walls = wallsOf(map);
      if (options.laundry) {
        forecaster = options.laundry({
          game: state.game,
          seed,
          config,
          size,
          burrows: state.burrows,
          map,
        });
      }
      faked = new Map();
    }

    let shown = state;
    if (walls) shown = { ...shown, walls };
    if (forecaster) {
      const inView = viewOf(state);
      const real = new Set(state.underpants.map((p) => p.y * size + p.x));
      const home = state.burrows[state.clan];
      const listed = new Map<number, Pile>();
      const now = new Map<number, boolean>();
      for (const f of forecaster.forecast(state, lead)) {
        if (f.arrives < state.turn || f.arrives > state.turn + lead) continue;
        for (const p of f.piles) {
          const k = p.y * size + p.x;
          if (real.has(k) || !mine(p, home, state.burrows, margin)) continue;
          // A guess that is due now and has real underpants in view near it was
          // a near miss: let the gnomes go for the real ones.
          if (!f.exact && f.arrives === state.turn && realNear(p, state.underpants)) continue;
          listed.set(k, {
            x: p.x,
            y: p.y,
            underpants: Math.max(listed.get(k)?.underpants ?? 0, p.underpants),
          });
          now.set(k, (now.get(k) ?? true) && f.exact);
        }
      }
      // Fakes that are no longer listed: the starter forgets them when it next
      // sees the tile. A guess out of view is forgotten now, by listing it empty.
      for (const [k, exact] of faked) {
        if (now.has(k) || inView[k] || exact) continue;
        listed.set(k, { x: k % size, y: Math.floor(k / size), underpants: 0 });
      }
      faked = now;
      if (listed.size > 0) {
        shown = { ...shown, underpants: [...state.underpants, ...listed.values()] };
      }
    }
    return inner(shown);
  };
}

function configFor(state: State): Config {
  return { ...structuredClone(DEFAULT_CONFIG), size: state.size, turns: state.turns };
}

function wallsOf(map: GameMap): Pos[] {
  const out: Pos[] = [];
  map.rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === "#") out.push({ x, y });
  });
  return out;
}

/** 1 for every tile the clan's gnomes see this turn. */
export function viewOf(state: State): Uint8Array<ArrayBuffer> {
  const size = state.size;
  const seen = new Uint8Array(size * size);
  for (const g of state.gnomes) {
    for (let y = Math.max(0, g.y - VISION); y <= Math.min(size - 1, g.y + VISION); y++) {
      for (let x = Math.max(0, g.x - VISION); x <= Math.min(size - 1, g.x + VISION); x++) {
        seen[y * size + x] = 1;
      }
    }
  }
  return seen;
}

/** True if the clan's own burrow is the nearest to `p`, ties included. */
function mine(p: Pos, home: Pos, burrows: Pos[], margin: number): boolean {
  const d = (b: Pos) => Math.abs(b.x - p.x) + Math.abs(b.y - p.y);
  const own = d(home);
  return burrows.every((b) => b === home || d(b) + margin >= own);
}

function realNear(p: Pos, piles: Pile[]): boolean {
  return piles.some((q) => Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) <= VISION);
}

/** The four copies of a drawing-quarter spot. */
export function copies(spot: Pos, size: number, underpants: number): Pile[] {
  return [0, 1, 2, 3].map((q) => ({ ...rotate(spot, size, q), underpants }));
}

/** The copy of `p` in the drawing quarter. */
export function toQuarter(p: Pos, size: number): Pos {
  for (let q = 0; q < 4; q++) {
    const r = rotate(p, size, q);
    if (r.x < Math.floor(size / 2) && r.y < Math.ceil(size / 2)) return r;
  }
  return p;
}

// ---------------------------------------------------------------------------
// The seed oracle: plays the server's laundry ahead in a shadow copy
// ---------------------------------------------------------------------------

/**
 * Knows the seed, so it runs the server's own laundry ahead of the game. No
 * rule looks at gnomes, so one run at turn 1 gives every basket of the game
 * exactly.
 */
export function seedForecaster(ctx: Context): Forecaster {
  const map = patternMap(ctx.game, ctx.config);
  const laundry = patternLaundry(map, ctx.config, ctx.seed, ctx.game);
  const all: Forecast[] = [];
  for (let t = 0; t <= ctx.config.turns; t++) {
    const { piles } = laundry.next({ turn: t, gnomes: [] });
    if (piles.length > 0) all.push({ piles, arrives: t + 1, exact: true });
  }
  return { forecast: () => all };
}

// ---------------------------------------------------------------------------
// The rule oracle: knows the rule and its formula, not the seed
// ---------------------------------------------------------------------------

/**
 * Knows the rule the game number picks and its formula, as a team that has
 * cracked it fully would, but not the seed: it knows where every basket is
 * aimed, not the noise. Without the map it moves each aim to the nearest
 * legal spot of an open map that is not a wall it has seen; with the map
 * (`ctx.map`) it uses the real one, as a team that has cracked both would.
 */
export function ruleForecaster(ctx: Context): Forecaster {
  const { size } = ctx;
  // Without the map, one with no walls inside.
  const rows = Array.from(
    { length: size },
    (_, y) =>
      Array.from(
        { length: size },
        (_, x) => x === 0 || y === 0 || x === size - 1 || y === size - 1 ? "#" : ".",
      ).join(""),
  );
  const open: GameMap = ctx.map ?? { size, rows, burrows: ctx.burrows };
  const spots = laundrySpots(open, ctx.config.laundry).map(({ x, y }) => ({ x, y }));
  const wall = new Uint8Array(size * size);
  /** The legal spot nearest `p` that is not known to be a wall (in any of its copies). */
  const nearestSpot = (p: Pos) => {
    let best = spots[0], bestD = Infinity;
    for (const s of spots) {
      const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
      if (d >= bestD) continue;
      if (
        [0, 1, 2, 3].some((q) => {
          const r = rotate(s, size, q);
          return wall[r.y * size + r.x];
        })
      ) continue;
      [best, bestD] = [s, d];
    }
    return best;
  };
  const targets = basketTargets(ctx.game, size, 2 + Math.floor(ctx.config.turns / EVERY) + 2);

  return {
    forecast(state, lead) {
      for (const w of state.walls) wall[w.y * size + w.x] = 1;
      const out: Forecast[] = [];
      // The Laundry step after turn t shows in the state of turn t + 1.
      for (let t = Math.max(0, state.turn - 1); t < state.turn + lead; t++) {
        for (const i of basketIndex(t)) {
          const aim = targets[i];
          const spot = nearestSpot({ x: Math.round(aim.x), y: Math.round(aim.y) });
          out.push({ piles: copies(spot, size, UNDERPANTS), arrives: t + 1, exact: false });
        }
      }
      return out;
    },
  };
}
