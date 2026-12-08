// The rules. A Game holds the full state and advances it one turn at a time
// from the clans' orders. It does no I/O, so it is deterministic for a seed.

import type { Dir, Orders, Pos, View } from "./types.ts";
import { burrowAt, type GameMap, generateMap, isWall, NEIGHBOURS_8 } from "./map.ts";
import { Rng } from "./rng.ts";

export interface Config {
  seed: number;
  mapSize: number;
  turns: number;
  startingGnomes: number;
  startingStash: number;
  recruitCost: number;
  vision: number;
  /** Baskets placed (per seat) before the first turn. */
  initialBaskets: number;
  /** A basket appears (per seat) every this many turns. */
  laundryInterval: number;
  basketMin: number;
  basketMax: number;
}

export const DEFAULT_CONFIG: Config = {
  seed: 1,
  mapSize: 48,
  turns: 300,
  startingGnomes: 3,
  startingStash: 6,
  recruitCost: 3,
  vision: 6,
  initialBaskets: 4,
  laundryInterval: 8,
  basketMin: 3,
  basketMax: 6,
};

export interface Gnome {
  id: number;
  clan: number;
  x: number;
  y: number;
  carrying: boolean;
}

export interface ClanStats {
  recruits: number;
  delivered: number;
  stolen: number;
  raided: number;
  gnomesLost: number;
  timeouts: number;
  crashes: number;
  stashHistory: number[];
}

const DIRS: Record<Dir, Pos> = {
  N: { x: 0, y: -1 },
  E: { x: 1, y: 0 },
  S: { x: 0, y: 1 },
  W: { x: -1, y: 0 },
  stay: { x: 0, y: 0 },
};

export class Game {
  readonly config: Config;
  readonly map: GameMap;
  readonly clans: number;
  readonly rng: Rng;
  turn = 0;
  gnomes: Gnome[] = [];
  /** Pairs of underpants lying on each tile. */
  underpants: Int32Array;
  stashes: number[];
  stats: ClanStats[];
  #nextId = 1;

  constructor(config: Partial<Config> = {}, map?: GameMap) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.rng = new Rng(this.config.seed);
    this.map = map ??
      generateMap(this.rng, this.config.mapSize, this.config.startingGnomes);
    this.clans = this.map.burrows.length;
    this.underpants = new Int32Array(this.map.width * this.map.height);
    this.stashes = Array(this.clans).fill(this.config.startingStash);
    this.stats = Array.from({ length: this.clans }, () => ({
      recruits: 0,
      delivered: 0,
      stolen: 0,
      raided: 0,
      gnomesLost: 0,
      timeouts: 0,
      crashes: 0,
      stashHistory: [],
    }));
    this.map.starts.forEach((starts, clan) => {
      for (const p of starts) this.#spawn(clan, p);
    });
    if (!map) {
      for (let i = 0; i < this.config.initialBaskets; i++) this.#laundry();
    }
  }

  get over(): boolean {
    return this.turn >= this.config.turns;
  }

  pairsAt(x: number, y: number): number {
    return this.underpants[y * this.map.width + x];
  }

  addPairs(x: number, y: number, n: number) {
    this.underpants[y * this.map.width + x] += n;
  }

  /** What `clan` sees before the next turn. */
  view(clan: number): View {
    const { width, height } = this.map;
    const own = this.gnomes.filter((g) => g.clan === clan);
    const seen = new Uint8Array(width * height);
    const r = this.config.vision;
    for (const g of own) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const x = g.x + dx, y = g.y + dy;
          if (dx * dx + dy * dy > r * r) continue;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          seen[y * width + x] = 1;
        }
      }
    }
    const visible: Pos[] = [], walls: Pos[] = [];
    const underpants: View["underpants"] = [];
    for (let i = 0; i < seen.length; i++) {
      if (!seen[i]) continue;
      const x = i % width, y = Math.floor(i / width);
      visible.push({ x, y });
      if (this.map.walls[i]) walls.push({ x, y });
      if (this.underpants[i]) underpants.push({ x, y, count: this.underpants[i] });
    }
    const isSeen = (p: Pos) => seen[p.y * width + p.x] === 1;
    return {
      turn: this.turn + 1,
      turns: this.config.turns,
      me: clan,
      width,
      height,
      stashes: [...this.stashes],
      recruitCost: this.config.recruitCost,
      burrow: { ...this.map.burrows[clan] },
      gnomes: own.map(({ id, x, y, carrying }) => ({ id, x, y, carrying })),
      visible,
      walls,
      underpants,
      enemies: this.gnomes
        .filter((g) => g.clan !== clan && isSeen(g))
        .map(({ clan, x, y, carrying }) => ({ clan, x, y, carrying })),
      enemyBurrows: this.map.burrows
        .map((b, c) => ({ ...b, clan: c }))
        .filter((b) => b.clan !== clan && isSeen(b)),
    };
  }

  /** Plays one turn. A null order (timeout, crash) leaves that clan still. */
  step(orders: (Orders | null)[]) {
    if (this.over) throw new Error("game is over");
    this.turn++;
    this.#move(orders);
    this.#fight();
    this.#carry();
    this.#recruit(orders);
    if (this.turn % this.config.laundryInterval === 0) this.#laundry();
    this.stashes.forEach((s, c) => this.stats[c].stashHistory.push(s));
  }

  #spawn(clan: number, p: Pos): Gnome {
    const g = { id: this.#nextId++, clan, x: p.x, y: p.y, carrying: false };
    this.gnomes.push(g);
    return g;
  }

  #move(orders: (Orders | null)[]) {
    const n = this.gnomes.length;
    const tx = new Int32Array(n), ty = new Int32Array(n);
    this.gnomes.forEach((g, i) => {
      const raw = orders[g.clan]?.moves?.[g.id];
      const d = typeof raw === "string" && raw in DIRS ? DIRS[raw as Dir] : DIRS.stay;
      let x = g.x + d.x, y = g.y + d.y;
      if (isWall(this.map, x, y) || burrowAt(this.map, x, y) >= 0) {
        x = g.x;
        y = g.y;
      }
      tx[i] = x;
      ty[i] = y;
    });

    // Cancel conflicting moves until none are left. A cancelled move can
    // block another, so repeat.
    const w = this.map.width;
    let changed = true;
    while (changed) {
      changed = false;
      const claims = new Map<number, number[]>();
      for (let i = 0; i < n; i++) {
        const k = ty[i] * w + tx[i];
        const list = claims.get(k);
        if (list) list.push(i);
        else claims.set(k, [i]);
      }
      const from = new Map<number, number>();
      this.gnomes.forEach((g, i) => from.set(g.y * w + g.x, i));
      for (let i = 0; i < n; i++) {
        const g = this.gnomes[i];
        if (tx[i] === g.x && ty[i] === g.y) continue;
        const target = ty[i] * w + tx[i];
        // Two gnomes want the same tile, or the tile holds a gnome that stays.
        let cancel = claims.get(target)!.length > 1;
        // Two gnomes want to swap places.
        const j = from.get(target);
        if (j !== undefined && tx[j] === g.x && ty[j] === g.y) cancel = true;
        if (cancel) {
          tx[i] = g.x;
          ty[i] = g.y;
          changed = true;
        }
      }
    }
    this.gnomes.forEach((g, i) => {
      g.x = tx[i];
      g.y = ty[i];
    });
  }

  #fight() {
    const w = this.map.width;
    const at = new Map<number, Gnome>();
    for (const g of this.gnomes) at.set(g.y * w + g.x, g);
    const out = new Set<Gnome>();
    for (const g of this.gnomes) {
      let friends = g.carrying ? 0 : 1, enemies = 0;
      for (const d of NEIGHBOURS_8) {
        const o = at.get((g.y + d.y) * w + g.x + d.x);
        if (!o || o.carrying) continue;
        if (o.clan === g.clan) friends++;
        else enemies++;
      }
      if (enemies > friends) out.add(g);
    }
    for (const g of out) {
      if (g.carrying) this.addPairs(g.x, g.y, 1);
      this.stats[g.clan].gnomesLost++;
    }
    this.gnomes = this.gnomes.filter((g) => !out.has(g));
  }

  #carry() {
    const nextTo = (g: Gnome) =>
      NEIGHBOURS_8.map((d) => burrowAt(this.map, g.x + d.x, g.y + d.y)).filter(
        (c) => c >= 0,
      );
    // Deliveries first, so a burrow can be raided for what just arrived.
    for (const g of this.gnomes) {
      if (g.carrying && nextTo(g).includes(g.clan)) {
        g.carrying = false;
        this.stashes[g.clan]++;
        this.stats[g.clan].delivered++;
      }
    }
    for (const g of this.gnomes) {
      if (g.carrying || this.pairsAt(g.x, g.y) === 0) continue;
      this.addPairs(g.x, g.y, -1);
      g.carrying = true;
    }
    // Raids, in gnome id order.
    for (const g of this.gnomes) {
      if (g.carrying) continue;
      const victim = nextTo(g).find((c) => c !== g.clan && this.stashes[c] > 0);
      if (victim === undefined) continue;
      this.stashes[victim]--;
      g.carrying = true;
      this.stats[g.clan].stolen++;
      this.stats[victim].raided++;
    }
  }

  #recruit(orders: (Orders | null)[]) {
    for (let clan = 0; clan < this.clans; clan++) {
      if (!orders[clan]?.recruit) continue;
      if (this.stashes[clan] < this.config.recruitCost) continue;
      const b = this.map.burrows[clan];
      if (this.gnomes.some((g) => g.x === b.x && g.y === b.y)) continue;
      this.stashes[clan] -= this.config.recruitCost;
      this.stats[clan].recruits++;
      this.#spawn(clan, b);
    }
  }

  /** Drops a basket at one random spot, repeated in every seat. */
  #laundry() {
    const { width, height } = this.map;
    for (let tries = 0; tries < 1000; tries++) {
      const p = { x: this.rng.int(1, width - 2), y: this.rng.int(1, height - 2) };
      const spots = this.map.symmetry.map((f) => f(p));
      const ok = spots.every((s) =>
        !isWall(this.map, s.x, s.y) && burrowAt(this.map, s.x, s.y) < 0
      );
      if (!ok) continue;
      const n = this.rng.int(this.config.basketMin, this.config.basketMax);
      for (const s of spots) this.addPairs(s.x, s.y, n);
      return;
    }
  }
}

/** Plain-text picture of the board. Digits are burrows, lowercase letters
 * gnomes, uppercase letters gnomes carrying, `*` underpants. */
export function render(game: Game): string {
  const { width, height } = game.map;
  const rows: string[][] = [];
  for (let y = 0; y < height; y++) {
    const row: string[] = [];
    for (let x = 0; x < width; x++) {
      const b = burrowAt(game.map, x, y);
      row.push(
        b >= 0 ? String(b) : isWall(game.map, x, y) ? "#" : game.pairsAt(x, y) > 0 ? "*" : ".",
      );
    }
    rows.push(row);
  }
  for (const g of game.gnomes) {
    const ch = String.fromCharCode(97 + g.clan);
    rows[g.y][g.x] = g.carrying ? ch.toUpperCase() : ch;
  }
  return rows.map((r) => r.join("")).join("\n");
}
