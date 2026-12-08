import type { Dir, Orders, Pos, State } from "./types.ts";

export const RULES = {
  size: 32, // 1v1 map; the 4-player design says 48
  turns: 300,
  startAnts: 3,
  startStock: 6,
  hatchCost: 3,
  vision: 6,
  growEvery: 8, // turns between food piles
  pileSize: 3,
  startPiles: 4, // per half
};

// --- seeded RNG (mulberry32) ---
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Ant extends Pos {
  id: number;
  owner: number;
  carrying: boolean;
}

export interface Game {
  size: number;
  wall: boolean[]; // index y * size + x
  food: number[];
  nests: Pos[];
  stock: number[];
  ants: Ant[];
  turn: number;
  nextId: number;
  rand: () => number;
  log: { died: number[]; banked: number[]; stolen: number[]; hatched: number[] };
}

const DIRS: Record<Dir, [number, number]> = {
  N: [0, -1],
  E: [1, 0],
  S: [0, 1],
  W: [-1, 0],
  "-": [0, 0],
};

// --- map: two seats, 180° rotational symmetry ---
export function newGame(seed: number): Game {
  const rand = rng(seed);
  const n = RULES.size;
  const mirror = (x: number, y: number): Pos => ({ x: n - 1 - x, y: n - 1 - y });
  const nests = [{ x: 5, y: 5 }, mirror(5, 5)];

  for (;;) {
    const wall = new Array(n * n).fill(false);
    const set = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= n || y >= n) return;
      wall[y * n + x] = true;
      const m = mirror(x, y);
      wall[m.y * n + m.x] = true;
    };
    for (let i = 0; i < n; i++) {
      set(i, 0);
      set(0, i);
    }
    // random short wall segments
    for (let k = 0; k < 40; k++) {
      const x = 1 + Math.floor(rand() * (n - 2));
      const y = 1 + Math.floor(rand() * (n - 2));
      const len = 2 + Math.floor(rand() * 4);
      const horiz = rand() < 0.5;
      for (let j = 0; j < len; j++) set(horiz ? x + j : x, horiz ? y : y + j);
    }
    // keep the area around each nest open
    for (const nest of nests) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) wall[(nest.y + dy) * n + nest.x + dx] = false;
      }
    }
    // fill tiles not reachable from nest 0; retry if nest 1 is cut off
    const seen = flood(wall, n, nests[0]);
    if (!seen[nests[1].y * n + nests[1].x]) continue;
    for (let i = 0; i < n * n; i++) if (!seen[i]) wall[i] = true;

    const g: Game = {
      size: n,
      wall,
      food: new Array(n * n).fill(0),
      nests,
      stock: nests.map(() => RULES.startStock),
      ants: [],
      turn: 0,
      nextId: 1,
      rand,
      log: { died: [0, 0], banked: [0, 0], stolen: [0, 0], hatched: [0, 0] },
    };
    for (let i = 0; i < RULES.startPiles; i++) growFood(g);
    for (let owner = 0; owner < nests.length; owner++) {
      // start ants on open tiles next to the nest
      const spots = around(nests[owner]).filter((p) => !wall[p.y * n + p.x]);
      for (let i = 0; i < RULES.startAnts; i++) {
        g.ants.push({ id: g.nextId++, owner, carrying: false, ...spots[i] });
      }
    }
    return g;
  }
}

function flood(wall: boolean[], n: number, from: Pos): boolean[] {
  const seen = new Array(n * n).fill(false);
  const queue = [from];
  seen[from.y * n + from.x] = true;
  while (queue.length) {
    const p = queue.shift()!;
    for (const d of ["N", "E", "S", "W"] as Dir[]) {
      const x = p.x + DIRS[d][0];
      const y = p.y + DIRS[d][1];
      const i = y * n + x;
      if (!wall[i] && !seen[i]) {
        seen[i] = true;
        queue.push({ x, y });
      }
    }
  }
  return seen;
}

function around(p: Pos): Pos[] {
  const out: Pos[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) if (dx || dy) out.push({ x: p.x + dx, y: p.y + dy });
  }
  return out;
}

const isNest = (g: Game, x: number, y: number) => g.nests.some((s) => s.x === x && s.y === y);

function growFood(g: Game) {
  const n = g.size;
  for (let tries = 0; tries < 100; tries++) {
    const x = Math.floor(g.rand() * n);
    const y = Math.floor(g.rand() * n);
    if (g.wall[y * n + x] || isNest(g, x, y)) continue;
    g.food[y * n + x] += RULES.pileSize;
    const mx = n - 1 - x;
    const my = n - 1 - y;
    if (mx !== x || my !== y) g.food[my * n + mx] += RULES.pileSize;
    return;
  }
}

// --- what a colony sees ---
export function stateFor(g: Game, me: number): State {
  const n = g.size;
  const r = RULES.vision;
  const visible = new Set<number>();
  const mine = g.ants.filter((a) => a.owner === me);
  for (const eye of [...mine, g.nests[me]]) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = eye.x + dx;
        const y = eye.y + dy;
        if (x >= 0 && y >= 0 && x < n && y < n) visible.add(y * n + x);
      }
    }
  }
  const s: State = {
    turn: g.turn,
    turns: RULES.turns,
    size: n,
    me,
    nest: { ...g.nests[me] },
    stock: [...g.stock],
    ants: mine.map((a) => ({ id: a.id, x: a.x, y: a.y, carrying: a.carrying })),
    walls: [],
    food: [],
    enemies: [],
    nests: [],
  };
  for (const i of visible) {
    const x = i % n;
    const y = Math.floor(i / n);
    if (g.wall[i]) s.walls.push({ x, y });
    if (g.food[i]) s.food.push({ x, y, amount: g.food[i] });
  }
  for (const a of g.ants) {
    if (a.owner !== me && visible.has(a.y * n + a.x)) {
      s.enemies.push({ x: a.x, y: a.y, owner: a.owner, carrying: a.carrying });
    }
  }
  g.nests.forEach((p, owner) => {
    if (owner !== me && visible.has(p.y * n + p.x)) s.nests.push({ ...p, owner });
  });
  return s;
}

// --- one turn ---
export function step(g: Game, orders: (Orders | null)[]) {
  const n = g.size;
  const key = (x: number, y: number) => y * n + x;
  g.turn++;

  // 1. Move: all at once. Blocked by walls and nests; same target or swap -> neither moves.
  const target = new Map<Ant, number>();
  for (const a of g.ants) {
    const d = orders[a.owner]?.moves?.[a.id] ?? "-";
    const [dx, dy] = DIRS[d] ?? [0, 0];
    const x = a.x + dx;
    const y = a.y + dy;
    const ok = (dx || dy) && !g.wall[key(x, y)] && !isNest(g, x, y);
    target.set(a, ok ? key(x, y) : key(a.x, a.y));
  }
  for (let changed = true; changed; ) {
    changed = false;
    const count = new Map<number, number>();
    const from = new Map<number, Ant>();
    for (const a of g.ants) {
      count.set(target.get(a)!, (count.get(target.get(a)!) ?? 0) + 1);
      from.set(key(a.x, a.y), a);
    }
    for (const a of g.ants) {
      const here = key(a.x, a.y);
      const t = target.get(a)!;
      if (t === here) continue;
      const other = from.get(t);
      const swap = other && target.get(other) === here;
      if (count.get(t)! > 1 || swap) {
        target.set(a, here);
        changed = true;
      }
    }
  }
  for (const a of g.ants) {
    const t = target.get(a)!;
    a.x = t % n;
    a.y = Math.floor(t / n);
  }

  // 2. Fight: die if enemy fighters around outnumber friendly fighters around (incl. self).
  const at = new Map<number, Ant>();
  for (const a of g.ants) at.set(key(a.x, a.y), a);
  const dead = new Set<Ant>();
  for (const a of g.ants) {
    let enemies = 0;
    let friends = a.carrying ? 0 : 1;
    for (const p of around(a)) {
      const b = at.get(key(p.x, p.y));
      if (!b || b.carrying) continue;
      if (b.owner === a.owner) friends++;
      else enemies++;
    }
    if (enemies > friends) dead.add(a);
  }
  // 3. Drop
  for (const a of dead) {
    if (a.carrying) g.food[key(a.x, a.y)]++;
    g.log.died[a.owner]++;
  }
  g.ants = g.ants.filter((a) => !dead.has(a));

  // 4. Carry: bank, pick up, steal.
  const nextTo = (a: Pos, p: Pos) => Math.max(Math.abs(a.x - p.x), Math.abs(a.y - p.y)) === 1;
  for (const a of g.ants) {
    if (a.carrying && nextTo(a, g.nests[a.owner])) {
      a.carrying = false;
      g.stock[a.owner]++;
      g.log.banked[a.owner]++;
    } else if (!a.carrying && g.food[key(a.x, a.y)] > 0) {
      a.carrying = true;
      g.food[key(a.x, a.y)]--;
    } else if (!a.carrying) {
      const victim = g.nests.findIndex((p, o) => o !== a.owner && nextTo(a, p) && g.stock[o] > 0);
      if (victim >= 0) {
        g.stock[victim]--;
        a.carrying = true;
        g.log.stolen[a.owner]++;
      }
    }
  }

  // 5. Hatch
  orders.forEach((o, owner) => {
    const nest = g.nests[owner];
    const free = !g.ants.some((a) => a.x === nest.x && a.y === nest.y);
    if (o?.hatch && free && g.stock[owner] >= RULES.hatchCost) {
      g.stock[owner] -= RULES.hatchCost;
      g.ants.push({ id: g.nextId++, owner, carrying: false, x: nest.x, y: nest.y });
      g.log.hatched[owner]++;
    }
  });

  // 6. Grow
  if (g.turn % RULES.growEvery === 0) growFood(g);
}

// --- terminal rendering ---
const COLOR = ["\x1b[31m", "\x1b[34m"];
const RESET = "\x1b[0m";

export function render(g: Game): string {
  const n = g.size;
  const rows: string[] = [];
  const antAt = new Map<number, Ant>();
  for (const a of g.ants) antAt.set(a.y * n + a.x, a);
  for (let y = 0; y < n; y++) {
    let row = "";
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const a = antAt.get(i);
      const nest = g.nests.findIndex((p) => p.x === x && p.y === y);
      if (a) row += COLOR[a.owner] + (a.carrying ? "A" : "a") + RESET + " ";
      else if (nest >= 0) row += COLOR[nest] + "@" + RESET + " ";
      else if (g.wall[i]) row += "\x1b[90m#\x1b[0m ";
      else if (g.food[i]) row += "\x1b[33m" + (g.food[i] > 9 ? "+" : g.food[i]) + RESET + " ";
      else row += "· ";
    }
    rows.push(row);
  }
  return rows.join("\n");
}
