// Shared parts of the hauler and raider reference clans: memory, paths, the
// untangling of the clan's own moves, and the convoy that brings giant
// underpants home. Behind the scenes only.
//
// This module keeps no state of its own. The balance harness loads each clan
// fresh per game and seat, but a module a clan imports is loaded once per
// worker and shared, so all memory lives in a `Memory` that each clan module
// creates for itself.
//
// The convoy: one carrier and at least two helpers. A carrier moves only if
// two other gnomes of its clan stand next to it at the start of the turn, and
// all moves happen at once, so each turn the carrier's step and the steps of
// the helpers next to it are chosen together: every helper must end the turn
// next to the carrier's new tile, no two may want the same tile or swap, and a
// gnome may only step onto a convoy tile that its owner leaves. Helpers that
// have fallen behind walk to a tile next to where the carrier will be.

import type { Action, Direction, OwnGnome, Pos, State } from "../../engine/types.ts";

export const STEPS: [Direction, number, number][] = [
  ["north", 0, -1],
  ["east", 1, 0],
  ["south", 0, 1],
  ["west", -1, 0],
];
export const VISION = 6;

/** A plan to bring one giant underpants home. */
export type Convoy = {
  giant: number;
  /** The gnome meant to carry it, until one of the clan does. */
  carrier: number;
  helpers: number[];
};

/** Everything a clan remembers between turns. Starts over in a new game or after a restart. */
export class Memory {
  size = 0;
  lastTurn = 0;
  /** 1 for a tile known to be a wall. Unknown tiles are taken to be open. */
  wall = new Uint8Array(0);
  /** The last turn each tile was in view, 0 if never. */
  seenAt = new Int32Array(0);
  /** Underpants seen and not since seen gone: tile to how many. */
  piles = new Map<number, number>();
  /** Each gnome's tile and move last turn, to notice a move that failed. */
  lastMoves = new Map<number, { at: number; action: Action }>();
  convoy: Convoy | null = null;
  /** Giant underpants this clan has seen carried by another clan, by id. */
  carriedByOthers = new Set<number>();

  remember(state: State) {
    if (state.size !== this.size || state.turn !== this.lastTurn + 1) {
      this.size = state.size;
      this.wall = new Uint8Array(this.size * this.size);
      this.seenAt = new Int32Array(this.size * this.size);
      this.piles = new Map();
      this.lastMoves = new Map();
      this.convoy = null;
      this.carriedByOthers = new Set();
    }
    const size = this.size;
    this.lastTurn = state.turn;
    for (const g of state.gnomes) {
      for (let y = Math.max(0, g.y - VISION); y <= Math.min(size - 1, g.y + VISION); y++) {
        for (let x = Math.max(0, g.x - VISION); x <= Math.min(size - 1, g.x + VISION); x++) {
          this.seenAt[y * size + x] = state.turn;
          this.piles.delete(y * size + x);
        }
      }
    }
    // The map looks the same after a quarter turn, so a wall seen is four walls known.
    for (const w of state.walls) {
      let k = w.y * size + w.x;
      for (let q = 0; q < 4; q++) {
        this.wall[k] = 1;
        const x = k % size, y = (k - x) / size;
        k = x * size + (size - 1 - y);
      }
    }
    for (const p of state.underpants) this.piles.set(p.y * size + p.x, p.underpants);
    for (const g of state.giants) {
      if (g.carrier && g.carrier.clan !== state.clan) this.carriedByOthers.add(g.id);
    }
  }
}

/** The map as this turn sees it: walls and burrows are blocked, enemies stand where they stand. */
export class Board {
  readonly size: number;
  readonly blocked: Uint8Array;
  readonly enemyAt: Set<number>;
  readonly home: number;
  /** The 8 tiles next to the clan's own burrow, where carriers deliver. */
  readonly doorstep: number[];
  /** Steps from every tile to the doorstep. */
  readonly homeDist: Int32Array;

  constructor(readonly state: State, readonly memory: Memory) {
    this.size = state.size;
    this.blocked = memory.wall.slice();
    for (const b of state.burrows) this.blocked[this.key(b)] = 1;
    this.enemyAt = new Set(state.enemies.map((e) => this.key(e)));
    this.home = this.key(state.burrows[state.clan]);
    this.doorstep = this.ring(this.home).filter((k) => !this.blocked[k]);
    this.homeDist = this.distances(this.doorstep);
  }

  key(p: Pos): number {
    return p.y * this.size + p.x;
  }

  pos(k: number): Pos {
    const x = k % this.size;
    return { x, y: (k - x) / this.size };
  }

  /** Chebyshev distance: 1 means next to each other. */
  apart(a: number, b: number): number {
    const ax = a % this.size, bx = b % this.size;
    return Math.max(Math.abs(ax - bx), Math.abs((a - ax) / this.size - (b - bx) / this.size));
  }

  /** The tiles next to `k` inside the map. */
  ring(k: number): number[] {
    const { x, y } = this.pos(k);
    const out: number[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if ((dx || dy) && nx >= 0 && ny >= 0 && nx < this.size && ny < this.size) {
          out.push(ny * this.size + nx);
        }
      }
    }
    return out;
  }

  /** The tile a step leads to, or -1 off the map. */
  stepTo(k: number, action: Action): number {
    const step = STEPS.find(([dir]) => dir === action);
    if (!step) return k;
    const { x, y } = this.pos(k);
    const nx = x + step[1], ny = y + step[2];
    return nx < 0 || ny < 0 || nx >= this.size || ny >= this.size ? -1 : ny * this.size + nx;
  }

  /** Steps from every tile to the nearest of `targets`, -1 where it cannot be reached. */
  distances(targets: number[], blocked = this.blocked): Int32Array {
    const size = this.size;
    const dist = new Int32Array(size * size).fill(-1);
    const queue = new Int32Array(size * size);
    let head = 0, tail = 0;
    for (const t of targets) {
      if (dist[t] === -1) {
        dist[t] = 0;
        queue[tail++] = t;
      }
    }
    while (head < tail) {
      const k = queue[head++];
      const x = k % size, y = (k - x) / size;
      for (const [, dx, dy] of STEPS) {
        const nx = x + dx, ny = y + dy, n = ny * size + nx;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size || blocked[n] || dist[n] !== -1) continue;
        dist[n] = dist[k] + 1;
        queue[tail++] = n;
      }
    }
    return dist;
  }

  /** Steps from every tile to `k`, which may itself be blocked (a gnome's tile, say). */
  distancesTo(k: number): Int32Array {
    if (!this.blocked[k]) return this.distances([k]);
    const open = this.blocked.slice();
    open[k] = 0;
    return this.distances([k], open);
  }

  /** Moves worth trying from `k` on a distance map, best first: closer, level, then `stay`. */
  choices(k: number, dist: Int32Array, blocked = this.blocked): Action[] {
    const here = dist[k] === -1 ? Infinity : dist[k];
    const closer: Action[] = [], level: Action[] = [];
    for (const [dir] of STEPS) {
      const n = this.stepTo(k, dir);
      if (n < 0 || blocked[n] || dist[n] === -1) continue;
      if (dist[n] < here) closer.push(dir);
      else if (dist[n] === here) level.push(dir);
    }
    return [...closer, ...level, "stay"];
  }

  /** Moves towards any of `targets`, or `stay` when already on one. */
  towards(k: number, targets: number[]): Action[] {
    if (targets.includes(k)) return ["stay"];
    return this.choices(k, this.distances(targets));
  }
}

/** A coin flip that is fixed for a tile and a turn, so the clan stays deterministic. */
function coin(k: number, turn: number): boolean {
  return ((Math.imul(k * 977 + turn, 2654435761) >>> 16) & 1) === 1;
}

/**
 * Picks one move per gnome so that the clan's gnomes keep out of each other's
 * way, as the starter clan does. Gnomes choose in order and earlier ones have
 * the right of way. `locked` gnomes (the convoy) never step aside and are not
 * sent another way after a blocked move; put them first.
 */
export function untangle(
  board: Board,
  gnomes: OwnGnome[],
  plans: Map<number, Action[]>,
  locked: Set<number>,
): Record<number, Action> {
  const memory = board.memory;
  const from = new Map(gnomes.map((g) => [g.id, board.key(g)]));
  const ruledOut = new Set<string>();
  for (const g of gnomes) {
    const last = memory.lastMoves.get(g.id), here = from.get(g.id)!;
    if (
      !locked.has(g.id) && last && last.at === here && board.stepTo(here, last.action) !== here &&
      coin(here, memory.lastTurn)
    ) {
      ruledOut.add(`${g.id} ${last.action}`);
    }
  }
  for (let tries = 0;; tries++) {
    const actions: Record<number, Action> = {};
    const to = new Map<number, number>();
    const wanted = new Set<number>();
    for (const g of gnomes) {
      const here = from.get(g.id)!;
      let options = plans.get(g.id) ?? ["stay"];
      if (wanted.has(here) && !locked.has(g.id)) {
        options = [...options, ...STEPS.map(([dir]) => dir), "stay"];
      }
      actions[g.id] = "stay";
      to.set(g.id, here);
      for (const action of options) {
        const next = board.stepTo(here, action);
        if (next < 0 || ruledOut.has(`${g.id} ${action}`)) continue;
        if (next !== here) {
          if (board.blocked[next] || board.enemyAt.has(next) || wanted.has(next)) continue;
          if (gnomes.some((o) => to.get(o.id) === here && from.get(o.id) === next)) continue;
        } else if (wanted.has(here) && !locked.has(g.id)) continue;
        actions[g.id] = action;
        to.set(g.id, next);
        break;
      }
      wanted.add(to.get(g.id)!);
    }
    const stuck = gnomes.find((g) => {
      const here = from.get(g.id)!, next = to.get(g.id)!;
      return next !== here &&
        gnomes.some((o) =>
          o !== g && from.get(o.id) === next && (to.get(o.id) === next || to.get(o.id) === here)
        );
    });
    if (!stuck || tries === 2 * gnomes.length) {
      memory.lastMoves = new Map(
        gnomes.map((g) => [g.id, { at: from.get(g.id)!, action: actions[g.id] }]),
      );
      return actions;
    }
    ruledOut.add(`${stuck.id} ${actions[stuck.id]}`);
  }
}

// ---------------------------------------------------------------------------
// The convoy
// ---------------------------------------------------------------------------

export type ConvoyOptions = {
  /** Helpers a carrier needs next to it to move (the game's rule). */
  helpers: number;
  /** Helpers to send when the clan has gnomes to spare, so one knockout does not stop the convoy. */
  spareHelpers: number;
  /** The clan needs this many awake gnomes before it sends a spare helper. */
  spareFrom: number;
  /** Giant underpants further than this from home are left alone. */
  maxHaul: number;
  /** Nor are those the convoy's third gnome is further than this from. */
  maxGather: number;
  /** A convoy goes about this many times slower than a lone gnome. */
  slowdown: number;
  /** Turns kept in hand at the end of the game. */
  margin: number;
  /** Whether to go for giant underpants on the ground at all, by id. */
  wanted?: (giant: number, at: number) => boolean;
};

export const CONVOY_DEFAULTS: ConvoyOptions = {
  helpers: 2,
  spareHelpers: 1,
  spareFrom: 6,
  maxHaul: 50,
  maxGather: 35,
  slowdown: 1.3,
  margin: 6,
};

/** What the convoy does this turn. Its members' moves are `locked`. */
export type ConvoyOrders = {
  plans: Map<number, Action[]>;
  locked: Set<number>;
  members: Set<number>;
};

/**
 * Decides whether to go for giant underpants, keeps the convoy's members up to
 * date, and plans their moves. Members are knocked out, wake elsewhere, or
 * end up carrying: the convoy is rebuilt from who is awake every turn, keeping
 * the members it had where it can.
 */
export function planConvoy(board: Board, options: ConvoyOptions = CONVOY_DEFAULTS): ConvoyOrders {
  const { state, memory } = board;
  const out: ConvoyOrders = { plans: new Map(), locked: new Set(), members: new Set() };
  const byId = new Map(state.gnomes.map((g) => [g.id, g]));

  // Which giant underpants, and who carries them.
  const holder = state.gnomes.find((g) => g.giant);
  let convoy = memory.convoy;
  if (holder) {
    const giant = state.giants.find((p) =>
      p.carrier?.clan === state.clan && p.carrier.id === holder.id
    );
    if (!giant) return out;
    convoy = {
      giant: giant.id,
      carrier: holder.id,
      helpers: (convoy?.helpers ?? []).filter((id) => id !== holder.id),
    };
  } else {
    const giant = convoy && state.giants.find((p) => p.id === convoy!.giant);
    if (!giant || giant.carrier) convoy = null;
    convoy = chooseGiant(board, options, convoy);
  }
  memory.convoy = convoy;
  if (!convoy) return out;
  const giant = state.giants.find((p) => p.id === convoy!.giant)!;
  const focus = board.key(giant);
  const focusDist = board.distancesTo(focus);

  // Members: the carrier first, then helpers, nearest first, keeping the old ones.
  const free = (g: OwnGnome) => !g.carrying;
  const reach = (g: OwnGnome) => focusDist[board.key(g)] < 0 ? Infinity : focusDist[board.key(g)];
  if (!holder) {
    // Until someone picks it up, the nearest member (or free gnome) is the carrier.
    const pool = [convoy.carrier, ...convoy.helpers].map((id) => byId.get(id))
      .filter((g): g is OwnGnome => !!g && free(g));
    const others = state.gnomes.filter((g) => free(g) && !pool.includes(g));
    const nearest = [...pool, ...others].sort((a, b) => reach(a) - reach(b))[0];
    if (!nearest) {
      memory.convoy = null;
      return out;
    }
    convoy.carrier = nearest.id;
  }
  const carrier = byId.get(convoy.carrier)!;
  const awake = state.gnomes.length;
  const want = options.helpers + (awake >= options.spareFrom ? options.spareHelpers : 0);
  const helpers = convoy.helpers.map((id) => byId.get(id))
    .filter((g): g is OwnGnome => !!g && g !== carrier && free(g));
  const spare = state.gnomes.filter((g) => g !== carrier && free(g) && !helpers.includes(g))
    .sort((a, b) => reach(a) - reach(b));
  while (helpers.length < want && spare.length > 0) helpers.push(spare.shift()!);
  convoy.helpers = helpers.map((g) => g.id);
  out.members.add(carrier.id);
  for (const h of helpers) out.members.add(h.id);

  if (!holder) {
    // Gather: the carrier goes to the giant underpants and picks them up, the
    // helpers wait next to them.
    const c = board.key(carrier);
    if (c === focus) {
      // It stands guard on the tile, where nobody else can pick them up, and
      // fights until enough helpers are next to it to move off at once.
      const ready = helpers.filter((h) => board.apart(board.key(h), c) <= 1).length;
      out.plans.set(carrier.id, [ready >= options.helpers ? "pickup" : "stay"]);
      out.locked.add(carrier.id);
    } else {
      out.plans.set(carrier.id, board.choices(c, focusDist));
    }
    const around = board.ring(focus).filter((k) => !board.blocked[k]);
    for (const h of helpers) out.plans.set(h.id, board.towards(board.key(h), around));
    return out;
  }

  // Haul: the carrier and the helpers next to it move together.
  const moves = haulStep(board, carrier, helpers, options.helpers);
  for (const [id, action] of moves.actions) {
    out.plans.set(id, [action]);
    out.locked.add(id);
  }
  // Helpers that fell behind head for a tile next to where the carrier will be.
  const taken = new Set(moves.targets);
  const around = board.ring(moves.carrierTo).filter((k) => !board.blocked[k] && !taken.has(k));
  for (const h of helpers) {
    if (moves.actions.has(h.id)) continue;
    out.plans.set(h.id, board.towards(board.key(h), around));
  }
  return out;
}

/** Keeps the current plan or picks the giant underpants on the ground most worth going for. */
function chooseGiant(board: Board, options: ConvoyOptions, current: Convoy | null): Convoy | null {
  const { state } = board;
  const free = state.gnomes.filter((g) => !g.carrying);
  let best: Convoy | null = null, bestCost = Infinity;
  for (const giant of state.giants) {
    if (giant.carrier) continue;
    const at = board.key(giant);
    if (options.wanted && !options.wanted(giant.id, at)) continue;
    const haul = board.homeDist[at];
    if (haul < 0 || haul > options.maxHaul) continue;
    const dist = board.distancesTo(at);
    const reach = free.map((g) => dist[board.key(g)]).filter((d) => d >= 0).sort((a, b) => a - b);
    const needed = 1 + options.helpers;
    const kept = current?.giant === giant.id;
    if (reach.length < needed) continue;
    // The convoy can start once the last of its gnomes is there.
    const gather = reach[needed - 1];
    if (!kept && gather > options.maxGather) continue;
    const finish = state.turn + gather + Math.ceil(haul * options.slowdown) + options.margin;
    if (finish > state.turns) continue;
    // Another clan's gnomes standing on or around it got there first.
    const rivals = state.enemies.filter((e) => board.apart(board.key(e), at) <= 1).length;
    if (!kept && rivals >= 2 && reach[0] > 2) continue;
    const cost = gather + haul - (kept ? 10 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = kept ? current : { giant: giant.id, carrier: -1, helpers: [] };
    }
  }
  return best;
}

type HaulStep = {
  actions: Map<number, Action>;
  /** Where the convoy's moving members will stand. */
  targets: number[];
  carrierTo: number;
};

/**
 * The carrier's step and the steps of the helpers next to it, chosen together
 * so that enough helpers end the turn next to the carrier's new tile. Tries
 * the carrier's steps closest to home first and stays if none works.
 */
function haulStep(board: Board, carrier: OwnGnome, helpers: OwnGnome[], need: number): HaulStep {
  const { state, homeDist, blocked, enemyAt } = board;
  const c = board.key(carrier);
  const near = helpers.filter((h) => board.apart(board.key(h), c) <= 1);
  const ownAt = new Set(
    state.gnomes.filter((g) => g !== carrier && !helpers.includes(g)).map((g) => board.key(g)),
  );
  // The carrier may move only with enough of the clan next to it, helpers or not.
  const company = state.gnomes.filter((g) => g !== carrier && board.apart(board.key(g), c) <= 1);
  const open = (k: number) => k >= 0 && !blocked[k] && !enemyAt.has(k);

  const carrierOptions: [Action, number][] = [];
  if (company.length >= need) {
    for (const [dir] of STEPS) {
      const n = board.stepTo(c, dir);
      if (open(n) && homeDist[n] >= 0 && homeDist[n] < homeDist[c]) carrierOptions.push([dir, n]);
    }
    // Closest to home first, but keep away from enemy fighters where there is a choice.
    const fighters = state.enemies.filter((e) => !e.carrying).map((e) => board.key(e));
    const danger = (k: number) => fighters.filter((f) => board.apart(f, k) <= 1).length;
    carrierOptions.sort((a, b) => danger(a[1]) - danger(b[1]) || homeDist[a[1]] - homeDist[b[1]]);
  }
  carrierOptions.push(["stay", c]);

  const from = near.map((h) => board.key(h));
  const helperOptions = near.map((_, i) => {
    const list: [Action, number][] = [["stay", from[i]]];
    for (const [dir] of STEPS) {
      const n = board.stepTo(from[i], dir);
      if (open(n)) list.push([dir, n]);
    }
    return list;
  });

  for (const [carrierAction, cTo] of carrierOptions) {
    // The tile after this one, so helpers can line up for the next step too.
    let ahead = cTo;
    for (const [dir] of STEPS) {
      const n = board.stepTo(cTo, dir);
      if (open(n) && homeDist[n] >= 0 && homeDist[n] < homeDist[ahead]) ahead = n;
    }
    // Steps from each tile to a tile next to `ahead`. Counted in steps, not in
    // a straight line, so helpers find their way round a corner into a narrow
    // passage instead of waiting beside it.
    const lineUp = board.distances(board.ring(ahead).filter((k) => !blocked[k]));
    const found = { picked: null as number[] | null, score: -Infinity };
    const choice: number[] = new Array(near.length).fill(0);
    const search = (i: number) => {
      if (i === near.length) {
        const to = choice.map((o, j) => helperOptions[j][o][1]);
        if (!valid(c, cTo, from, to)) return;
        const adjacent = to.filter((t) => board.apart(t, cTo) <= 1).length;
        if (cTo !== c && adjacent < need) return;
        let score = adjacent * 1000;
        to.forEach((t, j) => {
          score -= 10 * (lineUp[t] < 0 ? 20 : lineUp[t]);
          if (t === ahead && ahead !== cTo) score -= 5;
          if (ownAt.has(t)) score -= 3;
          if (t !== from[j]) score -= 0.5;
        });
        if (score > found.score) Object.assign(found, { picked: [...choice], score });
        return;
      }
      for (let o = 0; o < helperOptions[i].length; o++) {
        choice[i] = o;
        search(i + 1);
      }
    };
    search(0);
    const picked = found.picked;
    if (!picked) continue;
    const actions = new Map<number, Action>([[carrier.id, carrierAction]]);
    near.forEach((h, j) => actions.set(h.id, helperOptions[j][picked[j]][0]));
    return {
      actions,
      targets: [cTo, ...near.map((_, j) => helperOptions[j][picked[j]][1])],
      carrierTo: cTo,
    };
  }
  // Unreachable: staying in place with everyone still is always valid.
  return { actions: new Map([[carrier.id, "stay"]]), targets: [c], carrierTo: c };
}

/**
 * Whether the convoy's moves can all happen: no two members want the same tile,
 * none swap, and a member steps onto another's tile only if that one leaves.
 */
function valid(c: number, cTo: number, from: number[], to: number[]): boolean {
  const allFrom = [c, ...from], allTo = [cTo, ...to];
  for (let i = 0; i < allTo.length; i++) {
    for (let j = 0; j < allTo.length; j++) {
      if (i === j) continue;
      if (allTo[i] === allTo[j]) return false;
      if (allTo[i] === allFrom[j] && allFrom[i] !== allTo[i]) {
        if (allTo[j] === allFrom[j]) return false; // walks into one that stays
        if (allTo[j] === allFrom[i]) return false; // a swap
      }
    }
  }
  return true;
}
