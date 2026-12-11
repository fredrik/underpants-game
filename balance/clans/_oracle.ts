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
  clotheslineParams,
  clotheslineSpots,
  MACHINE_STATES,
  machineParams,
  nobodyParams,
  patternLaundry,
  Quarter,
  ruleOf,
  walkParams,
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
 * Knows the seed, so it runs the server's own laundry ahead of the game. The
 * walk, the machine and the clotheslines do not look at gnomes, so one run at
 * turn 1 gives every basket of the game exactly. Where nobody looks does, so
 * that rule is run again from the start each time a batch is near, fed the
 * gnomes the clan has seen and, for turns still to come, where they stand
 * now. Its forecasts are close, not exact.
 */
export function seedForecaster(ctx: Context): Forecaster {
  const map = patternMap(ctx.game, ctx.config);
  const rule = ruleOf(ctx.game);
  const turns = ctx.config.turns;
  const batches = (
    views: (turn: number) => (Pos & { clan: number; id: number })[],
    upTo: number,
  ) => {
    const laundry = patternLaundry(map, ctx.config, ctx.seed, ctx.game);
    const out: Forecast[] = [];
    for (let t = 0; t <= upTo; t++) {
      const { piles } = laundry.next({ turn: t, gnomes: views(t) });
      if (piles.length > 0) out.push({ piles, arrives: t + 1, exact: rule !== "nobody" });
    }
    return out;
  };

  if (rule !== "nobody") {
    const all = batches(() => [], turns);
    return { forecast: () => all };
  }

  const { window } = nobodyParams(ctx.game);
  /** Gnomes seen at each Laundry step: the state of turn t shows them as they stood at step t - 1. */
  const history: (Pos & { clan: number; id: number })[][] = [];
  let cached: Forecast[] = [];
  let cachedFor = -1;
  return {
    forecast(state, lead) {
      history[state.turn - 1] = [
        ...state.gnomes.map((g) => ({ clan: state.clan, id: g.id, x: g.x, y: g.y })),
        ...state.enemies.map((e) => ({ clan: e.clan, id: e.id, x: e.x, y: e.y })),
      ];
      // The next batch the clan cannot see yet.
      const step = Math.ceil((state.turn - 1) / 30) * 30;
      if (step + 1 > state.turn + lead || step > turns) return [];
      if (cachedFor !== state.turn) {
        const last = history[state.turn - 1];
        const from = Math.max(0, step - window - 1);
        cached = batches((t) => t < from ? [] : history[t] ?? last, step)
          .filter((f) => f.arrives === step + 1);
        cachedFor = state.turn;
      }
      return cached;
    },
  };
}

// ---------------------------------------------------------------------------
// The rule oracle: knows the rule and its parameters, not the seed
// ---------------------------------------------------------------------------

/**
 * Knows which rule the game number picks and its parameters, as a team that
 * has cracked the rule would, but not the seed. It guesses from the baskets
 * it sees land. Without the map it sketches the rule's geometry on an open
 * map and steers clear of the walls it has seen; with the map (`ctx.map`) it
 * uses the real one, as a team that has cracked both would.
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
  /** Legal spots not known to be walls (in any of their copies). */
  const usable = () =>
    spots.filter((s) =>
      [0, 1, 2, 3].every((q) => {
        const r = rotate(s, size, q);
        return !wall[r.y * size + r.x];
      })
    );
  const nearestSpot = (p: Pos, pool: Pos[]) => {
    let best = pool[0], bestD = Infinity;
    for (const s of pool) {
      const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
      if (d < bestD) [best, bestD] = [s, d];
    }
    return best;
  };

  // What was in view and lying where last turn, to spot baskets as they land.
  let lastView: Uint8Array<ArrayBuffer> = new Uint8Array(size * size);
  let lastPiles = new Set<number>();
  /** Baskets that landed in view this turn, in the drawing quarter, with their size. */
  const landed = (state: State) => {
    const out: (Pos & { underpants: number })[] = [];
    for (const p of state.underpants) {
      const k = p.y * size + p.x;
      if ((state.turn === 1 || lastView[k]) && !lastPiles.has(k)) {
        const q = toQuarter(p, size);
        if (!out.some((o) => o.x === q.x && o.y === q.y)) {
          out.push({ ...q, underpants: p.underpants });
        }
      }
    }
    return out;
  };
  const observe = (state: State) => {
    for (const w of state.walls) wall[w.y * size + w.x] = 1;
    const seen = landed(state);
    lastView = viewOf(state);
    lastPiles = new Set(state.underpants.map((p) => p.y * size + p.x));
    return seen;
  };

  const rule = ruleOf(ctx.game);

  if (rule === "walk") {
    const { step, heading } = walkParams(ctx.game);
    const angle = heading * Math.PI / 4;
    const wide = Math.floor(size / 2), tall = Math.ceil(size / 2);
    const dx = step * Math.sin(angle), dy = -step * Math.cos(angle);
    const wrap = (v: number, m: number) => ((v % m) + m) % m;
    /** The last basket seen and the batch it came in: batch b lands at step 15b. */
    let last: { at: Pos; batch: number } | null = null;
    return {
      forecast(state, lead) {
        const seen = observe(state).filter((s) => s.underpants === 2);
        if (state.turn === 1 && seen.length > 0) {
          // The opening's second basket is one step on from the first.
          let at = seen[0];
          for (const s of seen) {
            const ahead = (wrapDelta(s.x - at.x, wide)) * dx + wrapDelta(s.y - at.y, tall) * dy;
            if (ahead > 0) at = s;
          }
          last = { at, batch: 0 };
        } else if ((state.turn - 1) % 15 === 0 && seen.length > 0) {
          last = { at: seen[0], batch: (state.turn - 1) / 15 };
        }
        if (!last) return [];
        const batch = Math.ceil((state.turn - 1) / 15);
        if (batch * 15 + 1 > state.turn + lead) return [];
        const n = batch - last.batch;
        if (n <= 0) return [];
        const guess = { x: wrap(last.at.x + n * dx, wide), y: wrap(last.at.y + n * dy, tall) };
        const spot = nearestSpot({ x: Math.round(guess.x), y: Math.round(guess.y) }, usable());
        return [{ piles: copies(spot, size, 2), arrives: batch * 15 + 1, exact: false }];
      },
    };
  }

  if (rule === "clotheslines") {
    const { offset, stride } = clotheslineParams(ctx.game);
    const line = clotheslineSpots(new Quarter(open, ctx.config), offset);
    const lo = Math.min(...line.map((s) => s.along));
    const span = Math.max(...line.map((s) => s.along)) - lo + 1;
    const alongOf = (p: Pos) =>
      line.reduce((best, s) =>
        Math.abs(s.x - p.x) + Math.abs(s.y - p.y) < Math.abs(best.x - p.x) + Math.abs(best.y - p.y)
          ? s
          : best
      ).along - lo;
    /** The cursor at the last basket seen and its batch: batch b lands at step 21b. */
    let last: { at: number; batch: number } | null = null;
    return {
      forecast(state, lead) {
        const seen = observe(state).filter((s) => s.underpants >= 2);
        if (state.turn === 1 && seen.length > 0) {
          const at = seen.map(alongOf);
          // Of the opening's two, the second is a stride on from the first.
          let pick = at[0];
          if (at.length > 1 && (at[0] + stride) % span === at[1]) pick = at[1];
          last = { at: pick, batch: 0 };
        } else if ((state.turn - 1) % 21 === 0 && seen.length > 0) {
          last = { at: alongOf(seen[0]), batch: (state.turn - 1) / 21 };
        }
        if (!last) return [];
        const batch = Math.ceil((state.turn - 1) / 21);
        if (batch * 21 + 1 > state.turn + lead) return [];
        const n = batch - last.batch;
        if (n <= 0) return [];
        const target = lo + (last.at + n * stride) % span;
        const free = line.filter((s) => {
          return [0, 1, 2, 3].every((q) => {
            const r = rotate(s, size, q);
            return !wall[r.y * size + r.x];
          });
        });
        const spot = (free.length > 0 ? free : line).reduce((best, s) =>
          Math.abs(s.along - target) < Math.abs(best.along - target) ? s : best
        );
        return [{ piles: copies(spot, size, 3), arrives: batch * 21 + 1, exact: false }];
      },
    };
  }

  if (rule === "machine") {
    const { length, first } = machineParams(ctx.game);
    const mid = (size - 1) / 2;
    const zone = (state: number): Pos[] =>
      spots.filter((s) => {
        const dx = Math.abs(s.x - mid), dy = Math.abs(s.y - mid);
        const far = Math.max(dx, dy), seam = Math.min(dx, dy);
        if (state === 0) return seam <= 3.5 && far >= 6;
        if (state === 1) return far >= mid - 6;
        if (state === 3) return far <= 8;
        return false;
      });
    const zones = [0, 1, 2, 3].map(zone);
    // Where to wait in each state: the spot that sees most of its zone.
    const watch = zones.map((z) => {
      let best: Pos | null = null, bestN = -1;
      for (const c of z) {
        const n = z.filter((o) => Math.max(Math.abs(o.x - c.x), Math.abs(o.y - c.y)) <= VISION)
          .length;
        if (n > bestN) [best, bestN] = [c, n];
      }
      return best;
    });
    const SIZE_STATE: Record<number, number> = { 1: 0, 2: 1, 3: 3 };
    /** Clock: the machine is in state (first + floor((turn - shift) / length)) % 4. */
    let shift = 0;
    const index = (turn: number) => Math.floor((turn - shift) / length);
    return {
      forecast(state, lead) {
        const seen = observe(state);
        const step = state.turn - 1;
        // Re-sync the clock from the size of a basket seen landing.
        for (const s of seen) {
          const want = SIZE_STATE[s.underpants];
          // A lone underpants off its zone was dropped by a gnome, not laundry.
          if (want === undefined || !zones[want].some((z) => z.x === s.x && z.y === s.y)) continue;
          const i = index(step);
          if ((first + i) % 4 === want) continue;
          // The nearest stretch of that state, before or after the clock's.
          const after = i + ((want - first - i) % 4 + 4) % 4;
          const before = after - 4;
          if (after - i <= i - before) shift = step - after * length;
          else shift = step - (before + 1) * length + 1;
          break;
        }
        // Wait where the machine will be halfway through the lead.
        let s = (first + index(step + Math.floor(lead / 2))) % 4;
        if (MACHINE_STATES[s] === "dry") s = (s + 1) % 4;
        const at = watch[s];
        if (!at) return [];
        return [{ piles: copies(at, size, 1), arrives: state.turn, exact: false }];
      },
    };
  }

  // Where nobody looks: count the looks the clan knows of, and wait by the
  // least looked-at spot near home.
  const { window, reach } = nobodyParams(ctx.game);
  const looks = new Float64Array(size * size);
  const past: number[][] = [];
  const homeOf = (x: number, y: number) => {
    const q = toQuarter({ x, y }, size);
    return q.y * size + q.x;
  };
  const record = (gnomes: Pos[]) => {
    const marks: number[] = [];
    for (const g of gnomes) {
      for (let y = Math.max(0, g.y - reach); y <= Math.min(size - 1, g.y + reach); y++) {
        for (let x = Math.max(0, g.x - reach); x <= Math.min(size - 1, g.x + reach); x++) {
          marks.push(homeOf(x, y));
        }
      }
    }
    for (const k of marks) looks[k]++;
    past.push(marks);
    if (past.length > window) { for (const k of past.shift()!) looks[k]--; }
  };
  return {
    forecast(state, lead) {
      observe(state);
      record([...state.gnomes, ...state.enemies]);
      const step = Math.ceil((state.turn - 1) / 30) * 30;
      if (step + 1 > state.turn + lead) return [];
      const pool = usable();
      let min = Infinity;
      for (const s of pool) min = Math.min(min, looks[s.y * size + s.x]);
      const home = toQuarter(state.burrows[state.clan], size);
      const spot = nearestSpot(home, pool.filter((s) => looks[s.y * size + s.x] === min));
      return [{ piles: copies(spot, size, 2), arrives: step + 1, exact: false }];
    },
  };
}

/** The shortest signed difference on a ring of `m`. */
function wrapDelta(d: number, m: number): number {
  const r = ((d % m) + m) % m;
  return r > m / 2 ? r - m : r;
}
