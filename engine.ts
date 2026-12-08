// Underpants Game engine: the rules from DESIGN.md, one game at a time.
// POC: clans run in-process (no sandbox, no time limit).

export type Dir = "N" | "E" | "S" | "W" | "stay";
export type Pos = { x: number; y: number };

export type Orders = { moves: Record<number, Dir>; recruit?: boolean };

export type ClanView = {
  turn: number;
  turns: number;
  me: number;
  width: number;
  height: number;
  stashes: number[]; // public
  burrow: Pos; // own burrow
  gnomes: { id: number; x: number; y: number; carrying: boolean }[];
  // Everything within VISION of any own gnome:
  walls: Pos[];
  underpants: { x: number; y: number; n: number }[];
  enemies: { x: number; y: number; clan: number; carrying: boolean }[];
  burrows: { x: number; y: number; clan: number }[];
  seen: Pos[]; // every tile currently in view
};

export type Clan = (view: ClanView) => Orders;
export type ClanFactory = () => Clan;

export const CONFIG = {
  turns: 300,
  startGnomes: 3,
  startStash: 6,
  recruitCost: 3,
  vision: 6,
  laundryEvery: 10, // turns between baskets
  basketSize: 3,
};

type Gnome = { id: number; clan: number; x: number; y: number; carrying: boolean; alive: boolean };

export type Game = {
  width: number;
  height: number;
  walls: boolean[]; // index y*width+x
  pants: number[]; // pairs per tile
  burrows: Pos[]; // per clan
  laundry: Pos[]; // spots, already symmetric
  stashes: number[];
  gnomes: Gnome[];
  turn: number;
  nextId: number;
  rng: () => number;
  log: string[];
};

const DELTA: Record<Dir, Pos> = { N: { x: 0, y: -1 }, E: { x: 1, y: 0 }, S: { x: 0, y: 1 }, W: { x: -1, y: 0 }, stay: { x: 0, y: 0 } };
const ORTHO = [DELTA.N, DELTA.E, DELTA.S, DELTA.W];

export function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Map legend: # wall, . open, 0/1 burrow of clan 0/1, u underpants, L laundry spot.
export function newGame(map: string, seed: number): Game {
  const rows = map.trim().split("\n").map((r) => r.trim());
  const height = rows.length, width = rows[0].length;
  const g: Game = {
    width, height, walls: [], pants: [], burrows: [], laundry: [], stashes: [], gnomes: [],
    turn: 0, nextId: 1, rng: mulberry32(seed), log: [],
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = rows[y][x];
      g.walls.push(c === "#");
      g.pants.push(c === "u" ? 1 : 0);
      if (c >= "0" && c <= "9") g.burrows[+c] = { x, y };
    }
  }
  // Laundry spots: those in the top half, then their 180° rotations (1v1 symmetry).
  for (let i = 0; i < (width * height) / 2; i++) {
    if (rows[Math.floor(i / width)][i % width] === "L") g.laundry.push({ x: i % width, y: Math.floor(i / width) });
  }
  g.laundry.push(...g.laundry.map((p) => ({ x: width - 1 - p.x, y: height - 1 - p.y })));
  g.stashes = g.burrows.map(() => CONFIG.startStash);
  // Starting gnomes on free open tiles nearest the burrow.
  g.burrows.forEach((b, clan) => {
    const spots = nearestFree(g, b, CONFIG.startGnomes);
    for (const p of spots) g.gnomes.push({ id: g.nextId++, clan, x: p.x, y: p.y, carrying: false, alive: true });
  });
  return g;
}

const idx = (g: Game, x: number, y: number) => y * g.width + x;
const inside = (g: Game, x: number, y: number) => x >= 0 && y >= 0 && x < g.width && y < g.height;
export const isWall = (g: Game, x: number, y: number) => !inside(g, x, y) || g.walls[idx(g, x, y)];
const burrowAt = (g: Game, x: number, y: number) => g.burrows.findIndex((b) => b.x === x && b.y === y);
const alive = (g: Game) => g.gnomes.filter((n) => n.alive);

function nearestFree(g: Game, from: Pos, count: number): Pos[] {
  const out: Pos[] = [];
  const seen = new Set([idx(g, from.x, from.y)]);
  const queue = [from];
  while (queue.length && out.length < count) {
    const p = queue.shift()!;
    for (const d of ORTHO) {
      const x = p.x + d.x, y = p.y + d.y;
      if (isWall(g, x, y) || seen.has(idx(g, x, y))) continue;
      seen.add(idx(g, x, y));
      queue.push({ x, y });
      if (burrowAt(g, x, y) < 0 && out.length < count) out.push({ x, y });
    }
  }
  return out;
}

export function viewFor(g: Game, clan: number): ClanView {
  const mine = alive(g).filter((n) => n.clan === clan);
  const V = CONFIG.vision;
  const seenSet = new Set<number>();
  for (const n of mine) {
    for (let dy = -V; dy <= V; dy++) {
      for (let dx = -V; dx <= V; dx++) {
        const x = n.x + dx, y = n.y + dy;
        if (inside(g, x, y)) seenSet.add(idx(g, x, y));
      }
    }
  }
  const seen = [...seenSet].map((i) => ({ x: i % g.width, y: Math.floor(i / g.width) }));
  return {
    turn: g.turn,
    turns: CONFIG.turns,
    me: clan,
    width: g.width,
    height: g.height,
    stashes: [...g.stashes],
    burrow: { ...g.burrows[clan] },
    gnomes: mine.map((n) => ({ id: n.id, x: n.x, y: n.y, carrying: n.carrying })),
    walls: seen.filter((p) => g.walls[idx(g, p.x, p.y)]),
    underpants: seen.filter((p) => g.pants[idx(g, p.x, p.y)] > 0).map((p) => ({ ...p, n: g.pants[idx(g, p.x, p.y)] })),
    enemies: alive(g).filter((n) => n.clan !== clan && seenSet.has(idx(g, n.x, n.y)))
      .map((n) => ({ x: n.x, y: n.y, clan: n.clan, carrying: n.carrying })),
    burrows: g.burrows.map((b, c) => ({ ...b, clan: c })).filter((b) => seenSet.has(idx(g, b.x, b.y))),
    seen,
  };
}

/** Plays one turn. `orders[clan]` is null when the clan crashed: its gnomes stand still. */
export function step(g: Game, orders: (Orders | null)[]) {
  g.turn++;
  const live = alive(g);

  // 2. Move. Illegal targets (wall, burrow) mean stay. Then resolve conflicts until stable.
  const target = new Map<Gnome, Pos>();
  for (const n of live) {
    const dir = orders[n.clan]?.moves?.[n.id] ?? "stay";
    const d = DELTA[dir] ?? DELTA.stay;
    const x = n.x + d.x, y = n.y + d.y;
    const ok = (d.x || d.y) && !isWall(g, x, y) && burrowAt(g, x, y) < 0;
    target.set(n, ok ? { x, y } : { x: n.x, y: n.y });
  }
  for (let changed = true; changed;) {
    changed = false;
    const claims = new Map<number, Gnome[]>();
    for (const n of live) {
      const t = target.get(n)!;
      const k = idx(g, t.x, t.y);
      claims.set(k, [...(claims.get(k) ?? []), n]);
    }
    for (const n of live) {
      const t = target.get(n)!;
      if (t.x === n.x && t.y === n.y) continue;
      const contested = claims.get(idx(g, t.x, t.y))!.length > 1;
      const other = live.find((m) => m !== n && m.x === t.x && m.y === t.y);
      const swap = other && target.get(other)!.x === n.x && target.get(other)!.y === n.y;
      if (contested || swap) {
        target.set(n, { x: n.x, y: n.y });
        if (swap) target.set(other!, { x: other!.x, y: other!.y });
        changed = true;
      }
    }
  }
  for (const n of live) Object.assign(n, target.get(n));

  // 3. Fight: knocked out if enemy fighters around outnumber friendly fighters (incl. itself).
  const fighter = (n: Gnome) => !n.carrying;
  const out: Gnome[] = [];
  for (const n of live) {
    let enemies = 0, friends = fighter(n) ? 1 : 0;
    for (const m of live) {
      if (m === n || !fighter(m) || Math.max(Math.abs(m.x - n.x), Math.abs(m.y - n.y)) !== 1) continue;
      if (m.clan === n.clan) friends++; else enemies++;
    }
    if (enemies > friends) out.push(n);
  }
  // 4. Drop.
  for (const n of out) {
    n.alive = false;
    if (n.carrying) g.pants[idx(g, n.x, n.y)]++;
    g.log.push(`t${g.turn} clan ${n.clan} gnome ${n.id} knocked out`);
  }

  // 5. Carry: deliver, pick up, steal.
  for (const n of alive(g)) {
    const adj = ORTHO.map((d) => burrowAt(g, n.x + d.x, n.y + d.y)).filter((c) => c >= 0);
    if (n.carrying) {
      if (adj.includes(n.clan)) { n.carrying = false; g.stashes[n.clan]++; }
      continue;
    }
    const i = idx(g, n.x, n.y);
    if (g.pants[i] > 0) { g.pants[i]--; n.carrying = true; continue; }
    const victim = adj.find((c) => c !== n.clan && g.stashes[c] > 0);
    if (victim !== undefined) {
      g.stashes[victim]--; n.carrying = true;
      g.log.push(`t${g.turn} clan ${n.clan} stole from clan ${victim}`);
    }
  }

  // 6. Recruit.
  g.burrows.forEach((b, clan) => {
    if (!orders[clan]?.recruit || g.stashes[clan] < CONFIG.recruitCost) return;
    if (alive(g).some((n) => n.x === b.x && n.y === b.y)) return;
    g.stashes[clan] -= CONFIG.recruitCost;
    g.gnomes.push({ id: g.nextId++, clan, x: b.x, y: b.y, carrying: false, alive: true });
  });

  // 7. Laundry: one random spot index per basket, same spot in every quarter/half.
  if (g.turn % CONFIG.laundryEvery === 0 && g.laundry.length) {
    const perSide = g.laundry.length / g.burrows.length;
    const k = Math.floor(g.rng() * perSide);
    for (let s = 0; s < g.burrows.length; s++) {
      const p = g.laundry[s * perSide + k];
      g.pants[idx(g, p.x, p.y)] += CONFIG.basketSize;
    }
  }
}

export const over = (g: Game) => g.turn >= CONFIG.turns;
