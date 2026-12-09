// The starter clan. Its gnomes find underpants, pick up as many as they can
// carry from the pile they stand on, carry them home and explore when they
// know of none. It recruits a few gnomes early on.
//
// It gathers and does nothing else: it does not fight, does not keep out of
// fights, does not heal on purpose, and ignores what enemies are up to.
//
// A clan is one function from the turn's state to the turn's orders. It may
// keep memory in module variables between turns, but must cope with losing it:
// a clan that crashes or runs out of time is restarted fresh mid-game.

// ---------------------------------------------------------------------------
// The shapes a clan gets and returns. A clan cannot import them, so they stay
// in this file. They are exported so that your own scripts can use them.
// ---------------------------------------------------------------------------

/** A tile. x grows east and y grows south, from (0, 0) in the north-west corner. */
export type Pos = { x: number; y: number };
export type Direction = "north" | "east" | "south" | "west";
/** `stay`, `pickup` and `drop` keep the gnome on its tile. */
export type Action = Direction | "stay" | "pickup" | "drop";

/** One of your gnomes, awake and on the map. */
export type OwnGnome = Pos & {
  id: number;
  hp: number;
  carrying: boolean;
  /** How many underpants it carries, up to `carryCap`. */
  carried: number;
  /** True while it carries giant underpants. */
  giant: boolean;
};

/** One of your gnomes asleep in the burrow after a knockout. */
export type Sleeper = {
  id: number;
  /** The first turn it can wake. Later if it has to wait for a free tile or its turn. */
  wakes: number;
};

/** Another clan's gnome in view. Its HP is hidden. */
export type EnemyGnome = Pos & {
  clan: number;
  id: number;
  carrying: boolean;
  carried: number;
  /** True while it carries giant underpants. */
  giant: boolean;
};

/** Underpants lying on a tile. */
export type Pile = Pos & { underpants: number };

/** Giant underpants, on the ground (`carrier` null) or carried by a gnome. */
export type Giant = Pos & { id: number; carrier: { clan: number; id: number } | null };

/**
 * Who a clan in the game is: its permanent id, the same in every game it plays,
 * and its name as it was when the game started.
 */
export type ClanName = { id: string; name: string };

export type State = {
  // The same every turn.
  /** The map is `size` × `size` tiles. */
  size: number;
  /** How many turns the game lasts. */
  turns: number;
  /** Your clan's seat, 0 to 3. Lists "by clan" are indexed by it. */
  clan: number;
  /** How many underpants one gnome can carry at once. */
  carryCap: number;
  /** Every clan's burrow, by clan. Yours is `burrows[clan]`. */
  burrows: Pos[];
  /** The game's number. Games are numbered in the order the server plays them. */
  game: number;
  /** Every clan's id and name, by clan. Yours is `clans[clan]`. */
  clans: ClanName[];
  /** The name of the team that plays each clan, by clan. Yours is `teams[clan]`. */
  teams: string[];

  // This turn.
  /** The turn about to be played, counted from 1. */
  turn: number;
  /** Every clan's stash, by clan. */
  stashes: number[];
  gnomes: OwnGnome[];
  sleeping: Sleeper[];

  // In view this turn: the 13 × 13 square around each of your gnomes.
  enemies: EnemyGnome[];
  /** A tile in view that is not listed here is open. */
  walls: Pos[];
  /** A tile in view that is not listed here has no underpants. */
  underpants: Pile[];
  /** Every giant underpants in the game, in view or not. */
  giants: Giant[];
};

export type Orders = {
  /** One action per gnome id. A gnome that is left out stays. */
  actions?: { [gnomeId: number]: Action };
  /** Ask for a new gnome this turn. */
  recruit?: boolean;
};

/** Recruit until the clan has this many gnomes, awake and asleep. */
const RECRUIT_UP_TO = 5;
/** Stop recruiting this many turns before the end: a late gnome cannot pay back its 3 underpants. */
const LAST_RECRUIT_BEFORE_END = 60;
/** Recruiting costs this many underpants from the stash. */
const RECRUIT_COST = 3;
/** A tile not seen for this many turns is worth another look when exploring. */
const STALE_AFTER = 40;
/** Gnomes look this many tiles in every direction (a 13 × 13 square). */
const VISION = 6;

const STEPS: [Direction, number, number][] = [
  ["north", 0, -1],
  ["east", 1, 0],
  ["south", 0, 1],
  ["west", -1, 0],
];

// ---------------------------------------------------------------------------
// Memory. Tiles are numbered y * size + x.
// ---------------------------------------------------------------------------

let size = 0;
let lastTurn = 0;
/** 1 for a tile known to be a wall. Unknown tiles are taken to be open. */
let wall = new Uint8Array(0);
/** The last turn each tile was in view, 0 if never. */
let seenAt = new Int32Array(0);
/** Underpants seen and not since seen gone: tile to how many. */
let piles = new Map<number, number>();
/** Each gnome's tile and move last turn, to notice a move that failed. */
let lastMoves = new Map<number, { at: number; action: Action }>();

/** Adds what the gnomes see this turn to memory. Starts over in a new game or after a restart. */
function remember(state: State) {
  if (state.size !== size || state.turn !== lastTurn + 1) {
    size = state.size;
    wall = new Uint8Array(size * size);
    seenAt = new Int32Array(size * size);
    piles = new Map();
    lastMoves = new Map();
  }
  lastTurn = state.turn;
  // A tile in view that is not listed in `walls` or `underpants` is open and empty.
  for (const g of state.gnomes) {
    for (let y = Math.max(0, g.y - VISION); y <= Math.min(size - 1, g.y + VISION); y++) {
      for (let x = Math.max(0, g.x - VISION); x <= Math.min(size - 1, g.x + VISION); x++) {
        seenAt[y * size + x] = state.turn;
        piles.delete(y * size + x);
      }
    }
  }
  for (const w of state.walls) wall[w.y * size + w.x] = 1;
  for (const p of state.underpants) piles.set(p.y * size + p.x, p.underpants);
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/**
 * Steps needed from every tile to the nearest of `targets`, -1 where it cannot
 * be reached. Nobody can step onto a wall or a burrow, so those are blocked.
 */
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

/**
 * The moves worth trying from `k` on a distance map, best first: steps that
 * get closer, then steps that keep the distance (to sidestep a gnome in the
 * way), then `stay`.
 */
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

// ---------------------------------------------------------------------------
// The turn
// ---------------------------------------------------------------------------

export default function (state: State): Orders {
  remember(state);
  const home = state.burrows[state.clan];

  // Walls and burrows can never be stepped onto.
  const blocked = wall.slice();
  for (const b of state.burrows) blocked[b.y * size + b.x] = 1;
  // Tiles where an enemy stands right now: do not walk into them this turn.
  const enemyAt = new Set(state.enemies.map((e) => e.y * size + e.x));

  // A carrying gnome delivers by standing on any of the 8 tiles next to its own burrow.
  const doorstep: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx !== 0 || dy !== 0) doorstep.push((home.y + dy) * size + home.x + dx);
    }
  }
  const homeDist = distances(doorstep, blocked);

  // Every gnome gets a list of moves to try, best first.
  const plans = new Map<number, Action[]>();
  /** Underpants at each pile already spoken for by a gnome headed there, as many as it has room for. */
  const headedFor = new Map<number, number>();
  /** Where exploring gnomes are headed, so they spread out instead of following each other. */
  const exploring: number[] = [];

  // Carriers plan first so that they get the right of way.
  const gnomes = [...state.gnomes].sort((a, b) =>
    Number(b.carrying) - Number(a.carrying) || a.id - b.id
  );
  for (const g of gnomes) {
    const k = g.y * size + g.x;
    // How many more underpants this gnome can carry.
    const room = state.carryCap - g.carried;
    // A carrying gnome goes home, unless it has room and stands on more underpants.
    if (g.carrying && (room <= 0 || !piles.has(k))) {
      plans.set(g.id, choices(k, homeDist, blocked));
      continue;
    }
    // Pick up takes one underpants a turn, and only from the tile the gnome stands on.
    if (piles.has(k)) {
      plans.set(g.id, ["pickup"]);
      headedFor.set(k, (headedFor.get(k) ?? 0) + room);
      continue;
    }

    // The nearest pile that still needs a gnome, else the nearest tile worth exploring.
    const fromHere = distances([k], blocked);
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
      for (let t = 0; t < size * size; t++) {
        const d = fromHere[t];
        const fresh = seenAt[t] > 0 && state.turn - seenAt[t] < STALE_AFTER;
        if (d <= 0 || d >= best || fresh) continue;
        const tx = t % size, ty = (t - tx) / size;
        const crowded = exploring.some((e) => {
          const ex = e % size, ey = (e - ex) / size;
          return Math.abs(ex - tx) <= 2 * VISION && Math.abs(ey - ty) <= 2 * VISION;
        });
        if (!crowded) {
          target = t;
          best = d;
        }
      }
      if (target >= 0) exploring.push(target);
    }
    plans.set(g.id, target >= 0 ? choices(k, distances([target], blocked), blocked) : ["stay"]);
  }

  const actions = untangle(gnomes, plans, blocked, enemyAt);

  const clanSize = state.gnomes.length + state.sleeping.length;
  const recruit = clanSize < RECRUIT_UP_TO &&
    state.turn <= state.turns - LAST_RECRUIT_BEFORE_END &&
    state.stashes[state.clan] >= RECRUIT_COST;
  return { actions, recruit };
}
