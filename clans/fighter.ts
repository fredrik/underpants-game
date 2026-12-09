// A reference clan that gathers and fights. Behind the scenes only: it shows
// whether fighting pays under the rules.
//
// On top of the starter's gathering it:
// - fills in walls by the map's four-fold symmetry,
// - hunts enemy carriers with empty-handed gnomes (a carrier deals no damage),
// - sends a gnome at any enemy that comes near one of its own carriers,
// - picks fights with empty-handed enemies only when it has more gnomes there,
// - steers its carriers around enemy fighters,
// - sends hurt gnomes home to heal,
// - recruits while a recruit has time to pay back.

import type {
  Action,
  Direction,
  EnemyGnome,
  Orders,
  OwnGnome,
  Pos,
  State,
} from "../engine/types.ts";

const RECRUIT_UP_TO = 8;
const LAST_RECRUIT_BEFORE_END = 80;
const RECRUIT_COST = 3;
const STALE_AFTER = 40;
const VISION = 6;
/** How far a gnome will go to hunt a carrier. */
const HUNT_RANGE = 4;
/** Gnomes sent after one carrier. Two knock out a 3 HP carrier in two turns. */
const HUNTERS_PER_CARRIER = 2;
/** How near an enemy has to come to a carrier before a guard goes for it. */
const GUARD_RANGE = 3;
/** How far to look when counting gnomes for a fair fight. */
const BRAWL_RANGE = 3;

const STEPS: [Direction, number, number][] = [
  ["north", 0, -1],
  ["east", 1, 0],
  ["south", 0, 1],
  ["west", -1, 0],
];

let size = 0;
let lastTurn = 0;
let wall = new Uint8Array(0);
let seenAt = new Int32Array(0);
let piles = new Map<number, number>();
/** Each gnome's tile and move last turn, to notice a move that failed. */
let lastMoves = new Map<number, { at: number; action: Action }>();

/** A tile turned a quarter turn clockwise around the middle of the map. */
function turned(k: number): number {
  const x = k % size, y = (k - x) / size;
  return x * size + (size - 1 - y);
}

function remember(state: State) {
  if (state.size !== size || state.turn !== lastTurn + 1) {
    size = state.size;
    wall = new Uint8Array(size * size);
    seenAt = new Int32Array(size * size);
    piles = new Map();
    lastMoves = new Map();
  }
  lastTurn = state.turn;
  for (const g of state.gnomes) {
    for (let y = Math.max(0, g.y - VISION); y <= Math.min(size - 1, g.y + VISION); y++) {
      for (let x = Math.max(0, g.x - VISION); x <= Math.min(size - 1, g.x + VISION); x++) {
        seenAt[y * size + x] = state.turn;
        piles.delete(y * size + x);
      }
    }
  }
  // The map looks the same after a quarter turn, so a wall seen is four walls known.
  for (const w of state.walls) {
    let k = w.y * size + w.x;
    for (let q = 0; q < 4; q++, k = turned(k)) wall[k] = 1;
  }
  for (const p of state.underpants) piles.set(p.y * size + p.x, p.underpants);
}

function distances(targets: number[], blocked: Uint8Array): Int32Array {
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

function choices(k: number, dist: Int32Array, blocked: Uint8Array): Action[] {
  const x = k % size, y = (k - x) / size;
  const here = dist[k] === -1 ? Infinity : dist[k];
  const closer: Action[] = [], level: Action[] = [];
  for (const [dir, dx, dy] of STEPS) {
    const nx = x + dx, ny = y + dy, n = ny * size + nx;
    if (nx < 0 || ny < 0 || nx >= size || ny >= size || blocked[n] || dist[n] === -1) continue;
    if (dist[n] < here) closer.push(dir);
    else if (dist[n] === here) level.push(dir);
  }
  return [...closer, ...level, "stay"];
}

/** A coin flip that is fixed for a tile and a turn, so the clan stays deterministic. */
function coin(k: number, turn: number): boolean {
  return ((Math.imul(k * 977 + turn, 2654435761) >>> 16) & 1) === 1;
}

function stepTo(k: number, action: Action): number {
  const step = STEPS.find(([dir]) => dir === action);
  return step ? k + step[2] * size + step[1] : k;
}

function apart(a: Pos, b: Pos): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function ringAround(p: Pos): number[] {
  const ring: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = p.x + dx, y = p.y + dy;
      if ((dx || dy) && x >= 0 && y >= 0 && x < size && y < size) ring.push(y * size + x);
    }
  }
  return ring;
}

/** Where an enemy carrier will most likely be next turn: a step towards its own burrow. */
function carrierNext(e: EnemyGnome, state: State, blocked: Uint8Array): number {
  const b = state.burrows[e.clan];
  const k = e.y * size + e.x;
  if (apart(e, b) <= 1) return k;
  let best = k, bestD = Math.abs(e.x - b.x) + Math.abs(e.y - b.y);
  for (const [, dx, dy] of STEPS) {
    const x = e.x + dx, y = e.y + dy, n = y * size + x;
    const d = Math.abs(x - b.x) + Math.abs(y - b.y);
    if (!blocked[n] && d < bestD) [best, bestD] = [n, d];
  }
  return best;
}

/**
 * Picks one move per gnome so that the clan's gnomes keep out of each other's
 * way. A move fails if two gnomes want the same tile, if two want to swap, or
 * if a gnome walks into one that does not leave. Gnomes choose in order, and
 * earlier ones have the right of way: a gnome whose tile is wanted steps
 * aside, backwards if it must. If it cannot, the gnome that wanted its tile
 * gives up that move and tries its next choice.
 */
function untangle(
  gnomes: OwnGnome[],
  plans: Map<number, Action[]>,
  blocked: Uint8Array,
  enemyAt: Set<number>,
): Record<number, Action> {
  const from = new Map(gnomes.map((g) => [g.id, g.y * size + g.x]));
  const ruledOut = new Set<string>();
  // A gnome still on the tile it tried to leave last turn was blocked, most
  // likely by an enemy gnome that wanted the same tile. Both may try the same
  // again forever, so on a coin flip it tries something else this time.
  for (const g of gnomes) {
    const last = lastMoves.get(g.id), here = from.get(g.id)!;
    if (last && last.at === here && stepTo(here, last.action) !== here && coin(here, lastTurn)) {
      ruledOut.add(`${g.id} ${last.action}`);
    }
  }
  for (let tries = 0;; tries++) {
    const actions: Record<number, Action> = {};
    const to = new Map<number, number>();
    const wanted = new Set<number>();
    for (const g of gnomes) {
      const here = from.get(g.id)!;
      let options = plans.get(g.id)!;
      if (wanted.has(here)) options = [...options, ...STEPS.map(([dir]) => dir), "stay"];
      actions[g.id] = "stay";
      to.set(g.id, here);
      for (const action of options) {
        const next = stepTo(here, action);
        if (ruledOut.has(`${g.id} ${action}`)) continue;
        if (next !== here) {
          if (blocked[next] || enemyAt.has(next) || wanted.has(next)) continue;
          // A swap with a gnome that has already chosen.
          if (gnomes.some((o) => to.get(o.id) === here && from.get(o.id) === next)) continue;
        } else if (wanted.has(here)) continue;
        actions[g.id] = action;
        to.set(g.id, next);
        break;
      }
      wanted.add(to.get(g.id)!);
    }
    // A move into the tile of a gnome that stays, or a swap, would fail.
    const stuck = gnomes.find((g) => {
      const here = from.get(g.id)!, next = to.get(g.id)!;
      return next !== here &&
        gnomes.some((o) =>
          o !== g && from.get(o.id) === next && (to.get(o.id) === next || to.get(o.id) === here)
        );
    });
    if (!stuck || tries === 2 * gnomes.length) {
      lastMoves = new Map(
        gnomes.map((g) => [g.id, { at: from.get(g.id)!, action: actions[g.id] }]),
      );
      return actions;
    }
    ruledOut.add(`${stuck.id} ${actions[stuck.id]}`);
  }
}

export default function (state: State): Orders {
  remember(state);
  const home = state.burrows[state.clan];
  const blocked = wall.slice();
  for (const b of state.burrows) blocked[b.y * size + b.x] = 1;
  const enemyAt = new Set(state.enemies.map((e) => e.y * size + e.x));
  const fighters = state.enemies.filter((e) => !e.carrying);

  const doorstep = ringAround(home);
  const homeDist = distances(doorstep, blocked);
  // Carriers keep off tiles next to enemy fighters when there is another way.
  const risky = blocked.slice();
  for (const e of fighters) for (const k of ringAround(e)) risky[k] = 1;
  for (const k of doorstep) risky[k] = blocked[k];
  const safeHomeDist = distances(doorstep, risky);

  const plans = new Map<number, Action[]>();
  const headedFor = new Map<number, number>();
  const exploring: number[] = [];
  const hunters = new Map<string, number>();
  const engaged = new Set<string>();
  const enemyKey = (e: EnemyGnome) => `${e.clan}:${e.id}`;
  const chase = (k: number, goal: number, g: Pos): Action[] => {
    const gx = goal % size, gy = (goal - gx) / size;
    if (apart(g, { x: gx, y: gy }) <= 1) return ["stay"];
    const open = blocked.slice();
    open[goal] = 0;
    return choices(k, distances([goal], open), blocked);
  };

  const healthy = state.gnomes.filter((g) => !g.carrying && g.hp >= 2);
  const order = [...state.gnomes].sort((a, b) =>
    Number(b.carrying) - Number(a.carrying) || a.id - b.id
  );
  for (const g of order) {
    const k = g.y * size + g.x;
    // How many more underpants this gnome can carry.
    const room = state.carryCap - g.carried;
    const near = fighters.filter((e) => apart(e, g) <= 1);
    // Pick up takes one underpants a turn, from the tile the gnome stands on.
    const canLoad = room > 0 && piles.has(k) && near.length === 0;
    // A carrying gnome goes home, unless it can load more where it stands.
    if (g.carrying && !canLoad) {
      const route = safeHomeDist[k] >= 0 ? safeHomeDist : homeDist;
      plans.set(g.id, choices(k, route, safeHomeDist[k] >= 0 ? risky : blocked));
      continue;
    }
    // Hurt gnomes go home, and heal 1 HP a turn next to the burrow.
    if (g.hp <= 1 || (g.hp < 3 && homeDist[k] === 0)) {
      plans.set(g.id, homeDist[k] === 0 ? ["stay"] : choices(k, homeDist, blocked));
      continue;
    }
    if (canLoad) {
      plans.set(g.id, ["pickup"]);
      headedFor.set(k, (headedFor.get(k) ?? 0) + room);
      continue;
    }

    // Hunt: the nearest enemy carrier in range that still wants a hunter.
    const fromHere = distances([k], blocked);
    let prey: EnemyGnome | null = null, preyD = Infinity;
    for (const e of state.enemies) {
      if (!e.carrying || (hunters.get(enemyKey(e)) ?? 0) >= HUNTERS_PER_CARRIER) continue;
      const d = apart(e, g);
      if (d <= HUNT_RANGE && d < preyD) [prey, preyD] = [e, d];
    }
    if (prey) {
      hunters.set(enemyKey(prey), (hunters.get(enemyKey(prey)) ?? 0) + 1);
      plans.set(g.id, chase(k, carrierNext(prey, state, blocked), g));
      continue;
    }

    // Guard: go for an enemy fighter close to one of our carriers.
    const threat = fighters.find((e) =>
      !engaged.has(enemyKey(e)) && apart(e, g) <= GUARD_RANGE + 2 &&
      state.gnomes.some((c) => c.carrying && apart(c, e) <= GUARD_RANGE)
    );
    // Brawl: an enemy fighter nearby, where we have more healthy gnomes than they have gnomes.
    const brawl = threat ?? fighters.find((e) => {
      if (engaged.has(enemyKey(e)) || apart(e, g) > BRAWL_RANGE) return false;
      const ours = healthy.filter((o) => apart(o, e) <= BRAWL_RANGE).length;
      const theirs = state.enemies.filter((o) => apart(o, e) <= BRAWL_RANGE).length;
      return ours > theirs;
    });
    if (brawl) {
      engaged.add(enemyKey(brawl));
      plans.set(g.id, chase(k, brawl.y * size + brawl.x, g));
      continue;
    }
    // Already next to an enemy fighter: hold the tile and trade blows.
    if (near.length > 0 && g.hp >= 2) {
      plans.set(g.id, ["stay"]);
      continue;
    }

    // Gather, as the starter does.
    let target = -1, best = Infinity;
    for (const [p, underpants] of piles) {
      const d = fromHere[p];
      if (d >= 0 && d < best && (headedFor.get(p) ?? 0) < underpants && !enemyAt.has(p)) {
        target = p;
        best = d;
      }
    }
    if (target >= 0) {
      headedFor.set(target, (headedFor.get(target) ?? 0) + room);
    } else {
      // Explore, leaning towards the middle of the map, where laundry is likelier.
      let bestScore = Infinity;
      const mid = (size - 1) / 2;
      for (let t = 0; t < size * size; t++) {
        const d = fromHere[t];
        const fresh = seenAt[t] > 0 && state.turn - seenAt[t] < STALE_AFTER;
        if (d <= 0 || fresh) continue;
        const tx = t % size, ty = (t - tx) / size;
        const score = d + 0.5 * Math.max(Math.abs(tx - mid), Math.abs(ty - mid));
        if (score >= bestScore) continue;
        const crowded = exploring.some((e) => {
          const ex = e % size, ey = (e - ex) / size;
          return Math.abs(ex - tx) <= 2 * VISION && Math.abs(ey - ty) <= 2 * VISION;
        });
        if (!crowded) [target, bestScore] = [t, score];
      }
      if (target >= 0) exploring.push(target);
    }
    plans.set(g.id, target >= 0 ? choices(k, distances([target], blocked), blocked) : ["stay"]);
  }

  const actions = untangle(order, plans, blocked, enemyAt);

  const clanSize = state.gnomes.length + state.sleeping.length;
  const recruit = clanSize < RECRUIT_UP_TO &&
    state.turn <= state.turns - LAST_RECRUIT_BEFORE_END &&
    state.stashes[state.clan] >= RECRUIT_COST;
  return { actions, recruit };
}
