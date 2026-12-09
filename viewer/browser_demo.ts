// A made-up game for the browser viewer, served the way a real one would be.
//
//   mise exec -- deno run --allow-net=127.0.0.1 --allow-read=viewer/browser viewer/browser_demo.ts
//
// Options:
//   --clans N      2 to 4 clans (default 4)
//   --turns N      turns to play (default 120)
//   --seconds S    spread the frames over S seconds, like a live game (default 4)
//   --instant      push the whole game before serving it, like a finished one
//   --port P       port to listen on (default 8000, or any free one if it is taken)
//
// The real engine is not used. A rough stand-in below walks gnomes to the
// nearest underpants and home again, sends a fighter after nearby enemies, and
// produces every kind of event the viewer draws. It follows the turn's steps
// from DESIGN.md loosely: moves are settled one gnome at a time, for example.

import { AROUND, nextTo, rotate, STEP } from "../engine/geometry.ts";
import { Rng } from "../engine/rng.ts";
import type { Config, Event, Frame, GameMap, GnomeRef, Pile, Pos } from "../engine/types.ts";
import { GameFeed, serveFeed } from "./stream.ts";

const SIZE = 48;
const TEAMS = ["Sockless Wonders", "The Elastic Band", "Gusset Grabbers", "Drawer Raiders"];

// ---------------------------------------------------------------------------
// The map: clan 0's quarter, turned for the others
// ---------------------------------------------------------------------------

/** Wall blocks in clan 0's quarter (x and y below 24), as [x0, y0, x1, y1] inclusive. */
const QUARTER_WALLS: [number, number, number, number][] = [
  [14, 3, 15, 10],
  [3, 14, 10, 15],
  [18, 18, 20, 20],
  [11, 19, 12, 22],
  [19, 11, 22, 12],
  [4, 4, 5, 5],
  [18, 3, 21, 4],
  [3, 18, 4, 21],
  [8, 19, 8, 22],
];
const BURROW: Pos = { x: 8, y: 8 };

function makeMap(): GameMap {
  const wall: boolean[][] = Array.from(
    { length: SIZE },
    (_, y) =>
      Array.from(
        { length: SIZE },
        (_, x) => x === 0 || y === 0 || x === SIZE - 1 || y === SIZE - 1,
      ),
  );
  for (const [x0, y0, x1, y1] of QUARTER_WALLS) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        for (let q = 0; q < 4; q++) {
          const p = rotate({ x, y }, SIZE, q);
          wall[p.y][p.x] = true;
        }
      }
    }
  }
  return {
    size: SIZE,
    rows: wall.map((row) => row.map((w) => (w ? "#" : ".")).join("")),
    burrows: [0, 1, 2, 3].map((q) => rotate(BURROW, SIZE, q)),
  };
}

// ---------------------------------------------------------------------------
// A rough stand-in for the engine
// ---------------------------------------------------------------------------

type Gnome = Pos & GnomeRef & { hp: number; carrying: boolean; stuck: boolean };
type Sleeper = GnomeRef & { wakes: number };
type Plan = { gnome: Gnome; action: "move" | "stay" | "pickup" | "drop"; to?: Pos };

const k = (p: Pos) => p.y * SIZE + p.x;

class DemoGame {
  readonly map: GameMap;
  readonly config: Config;
  readonly burrows: Pos[];
  readonly #open: boolean[];
  readonly #rng = new Rng(7);
  gnomes: Gnome[] = [];
  sleeping: Sleeper[] = [];
  piles = new Map<number, Pile>();
  stashes: number[];
  turn = 0;
  #nextId: number[];

  constructor(map: GameMap, config: Config) {
    this.map = map;
    this.config = config;
    this.burrows = map.burrows.slice(0, config.clans);
    this.#open = map.rows.flatMap((row) => [...row].map((c) => c === "."));
    for (const b of map.burrows) this.#open[k(b)] = false;
    this.stashes = new Array(config.clans).fill(config.startStash);
    this.#nextId = new Array(config.clans).fill(0);
    // Three gnomes next to each burrow, at spots that match under the rotation.
    for (let clan = 0; clan < config.clans; clan++) {
      const b = this.burrows[clan];
      const quarter = [0, 1, 2, 3].find((q) => {
        const r = rotate(BURROW, SIZE, q);
        return r.x === b.x && r.y === b.y;
      })!;
      for (const d of [{ x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 }]) {
        this.#addGnome(clan, rotate({ x: BURROW.x + d.x, y: BURROW.y + d.y }, SIZE, quarter));
      }
    }
    // Some underpants to start with, in every quarter.
    for (const [x, y, pairs] of [[16, 16, 3], [11, 4, 2], [22, 22, 4], [5, 11, 1]]) {
      this.#laundryAt({ x, y }, pairs, []);
    }
  }

  frame(events: Event[]): Frame {
    return {
      turn: this.turn,
      stashes: [...this.stashes],
      gnomes: this.gnomes.map(({ x, y, clan, id, hp, carrying }) => ({
        x,
        y,
        clan,
        id,
        hp,
        carrying,
      })),
      sleeping: this.sleeping.map(({ clan, id, wakes }) => ({ clan, id, wakes })),
      underpants: [...this.piles.values()].map((p) => ({ ...p })),
      events,
    };
  }

  /** Plays one turn and returns its events, in the order of the turn's steps. */
  play(): Event[] {
    this.turn++;
    const events: Event[] = [];
    const plans = this.gnomes.map((g) => this.#plan(g));

    // Move, one gnome at a time in a shuffled order.
    const taken = new Map(this.gnomes.map((g) => [k(g), g]));
    for (const plan of this.#shuffle(plans)) {
      const g = plan.gnome;
      g.stuck = false;
      if (plan.action !== "move" || !plan.to) continue;
      const other = taken.get(k(plan.to));
      if (other) {
        g.stuck = true;
        events.push({
          type: "blocked",
          clan: g.clan,
          id: g.id,
          by: other.clan === g.clan ? "own" : "enemy",
        });
        continue;
      }
      taken.delete(k(g));
      g.x = plan.to.x;
      g.y = plan.to.y;
      taken.set(k(g), g);
    }

    // Fight, all at once from where everyone stands now.
    const fighter = (p: Plan) => !p.gnome.carrying && p.action !== "pickup";
    const hits = plans.map((p) =>
      plans.filter((o) => o.gnome.clan !== p.gnome.clan && fighter(o) && nextTo(o.gnome, p.gnome))
    );
    plans.forEach((p, i) => {
      if (!hits[i].length) return;
      p.gnome.hp -= hits[i].length;
      events.push({
        type: "hit",
        clan: p.gnome.clan,
        id: p.gnome.id,
        damage: hits[i].length,
        by: hits[i].map((o) => ({ clan: o.gnome.clan, id: o.gnome.id })),
      });
    });

    // Knocked out.
    const out = new Set<Gnome>();
    plans.forEach((p, i) => {
      const g = p.gnome;
      if (g.hp > 0) return;
      out.add(g);
      const droppedPair = g.carrying;
      if (droppedPair) this.#dropAt(g);
      const wakes = this.turn + this.config.sleepTurns;
      this.sleeping.push({ clan: g.clan, id: g.id, wakes });
      events.push({
        type: "knockout",
        clan: g.clan,
        id: g.id,
        x: g.x,
        y: g.y,
        droppedPair,
        wakes,
        by: [...new Set(hits[i].map((o) => o.gnome.clan))],
      });
    });
    this.gnomes = this.gnomes.filter((g) => !out.has(g));
    const standing = plans.filter((p) => !out.has(p.gnome));

    // Carry: pick up, drop, deliver.
    for (const { gnome: g, action } of standing) {
      const pile = this.piles.get(k(g));
      if (action === "pickup" && !g.carrying && pile) {
        g.carrying = true;
        if (--pile.pairs === 0) this.piles.delete(k(g));
        events.push({ type: "pickup", clan: g.clan, id: g.id });
      }
    }
    for (const { gnome: g, action } of standing) {
      if (action === "drop" && g.carrying) {
        this.#dropAt(g);
        events.push({ type: "drop", clan: g.clan, id: g.id });
      }
    }
    for (const { gnome: g } of standing) {
      if (g.carrying && nextTo(g, this.burrows[g.clan])) {
        g.carrying = false;
        this.stashes[g.clan]++;
        events.push({ type: "deliver", clan: g.clan, id: g.id });
      }
    }

    // Heal.
    for (const g of this.gnomes) {
      if (g.hp < this.config.maxHp && nextTo(g, this.burrows[g.clan])) {
        g.hp = Math.min(this.config.maxHp, g.hp + this.config.healing);
        events.push({ type: "heal", clan: g.clan, id: g.id });
      }
    }

    // Wake, the one that has slept longest first, one per clan.
    for (let clan = 0; clan < this.config.clans; clan++) {
      const due = this.sleeping
        .filter((s) => s.clan === clan && s.wakes <= this.turn)
        .sort((a, b) => a.wakes - b.wakes || a.id - b.id)[0];
      const spot = due && this.#freeSpot(clan);
      if (!due || !spot) continue;
      this.sleeping = this.sleeping.filter((s) => s !== due);
      this.gnomes.push({
        ...spot,
        clan,
        id: due.id,
        hp: this.config.maxHp,
        carrying: false,
        stuck: false,
      });
      events.push({ type: "wake", clan, id: due.id, ...spot });
    }

    // Recruit while the clan is small and can spare the pairs.
    for (let clan = 0; clan < this.config.clans; clan++) {
      const size = this.#count(clan);
      if (size >= 6 || this.stashes[clan] < this.config.recruitCost + 3) continue;
      const spot = this.#freeSpot(clan);
      if (!spot) continue;
      this.stashes[clan] -= this.config.recruitCost;
      const g = this.#addGnome(clan, spot);
      events.push({ type: "recruit", clan, id: g.id, ...spot });
    }

    // Laundry: a basket in every quarter, every eighth turn, toward the middle.
    if (this.turn % 8 === 0) {
      for (let tries = 0; tries < 50; tries++) {
        // Every other basket lands close to the middle, where the quarters meet.
        const lo = this.turn % 16 === 0 ? 19 : 11;
        const spot = { x: this.#rng.int(lo, 23), y: this.#rng.int(lo, 23) };
        if (!this.#open[k(spot)]) continue;
        this.#laundryAt(spot, this.#rng.int(2, 4), events);
        break;
      }
    }

    // Now and then a clan sends an order the engine cannot use.
    if (this.turn % 37 === 5) {
      events.push({
        type: "ignored",
        clan: this.turn % this.config.clans,
        reason: "invalid-action",
        count: 1,
      });
    }
    return events;
  }

  #plan(g: Gnome): Plan {
    const home = this.burrows[g.clan];
    if (g.carrying) {
      // A badly hurt carrier with an enemy beside it lets go of its pair, in
      // clans 0 and 2. The others hold on and risk losing it in a knockout.
      const threatened = this.gnomes.some((o) => o.clan !== g.clan && nextTo(o, g));
      if (g.hp === 1 && threatened && g.clan % 2 === 0) return { gnome: g, action: "drop" };
      // And now and then clan 0's first carrier just puts its pair down, so every game shows a drop.
      if (this.turn % 30 === 20 && this.gnomes.find((o) => o.clan === 0 && o.carrying) === g) {
        return { gnome: g, action: "drop" };
      }
      if (nextTo(g, home)) return { gnome: g, action: "stay" };
      // A hurt carrier staggers, so a fighter can catch it.
      if (g.hp < this.config.maxHp && this.turn % 2) return { gnome: g, action: "stay" };
      return this.#toward(g, (p) => nextTo(p, home));
    }
    // Every third gnome is a fighter: it hunts enemy carriers, takes on anyone
    // close by, and stands its ground next to an enemy.
    if (g.id % 3 === 1 && g.hp > 1) {
      const within = (o: Gnome, r: number) =>
        o.clan !== g.clan && Math.max(Math.abs(o.x - g.x), Math.abs(o.y - g.y)) <= r;
      const prey = this.gnomes.filter((o) => within(o, 8) && o.carrying);
      const enemies = prey.length ? prey : this.gnomes.filter((o) => within(o, 4));
      if (enemies.some((o) => nextTo(o, g))) return { gnome: g, action: "stay" };
      if (enemies.length) return this.#toward(g, (p) => enemies.some((o) => nextTo(o, p)));
      // With nobody near, it heads for the middle of the map to look for trouble.
      const mid = (SIZE - 1) / 2;
      const far = (p: Pos) => Math.max(Math.abs(p.x - mid), Math.abs(p.y - mid));
      if (far(g) > 4) return this.#toward(g, (p) => far(p) <= 4);
    }
    // A hurt gnome goes home to heal.
    if (g.hp === 1) {
      if (nextTo(g, home)) return { gnome: g, action: "stay" };
      return this.#toward(g, (p) => nextTo(p, home));
    }
    if (this.piles.has(k(g))) return { gnome: g, action: "pickup" };
    return this.#toward(g, (p) => this.piles.has(k(p)));
  }

  /** The first step on a shortest path to a tile that passes `goal`, or a random step when stuck. */
  #toward(g: Gnome, goal: (p: Pos) => boolean): Plan {
    const steps = Object.values(STEP);
    if (g.stuck && this.#rng.next() < 0.5) {
      const d = steps[this.#rng.int(0, 3)];
      const to = { x: g.x + d.x, y: g.y + d.y };
      if (this.#open[k(to)]) return { gnome: g, action: "move", to };
    }
    // Paths go around standing gnomes, so a crowd does not form a queue.
    const occupied = new Set(this.gnomes.map(k));
    const first = new Map<number, Pos>();
    const queue: Pos[] = [];
    for (const d of steps) {
      const p = { x: g.x + d.x, y: g.y + d.y };
      if (!this.#open[k(p)] || occupied.has(k(p))) continue;
      first.set(k(p), p);
      queue.push(p);
    }
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i];
      if (goal(p)) return { gnome: g, action: "move", to: first.get(k(p)) };
      for (const d of steps) {
        const n = { x: p.x + d.x, y: p.y + d.y };
        if (!this.#open[k(n)] || occupied.has(k(n)) || first.has(k(n))) continue;
        first.set(k(n), first.get(k(p))!);
        queue.push(n);
      }
    }
    return { gnome: g, action: "stay" };
  }

  #addGnome(clan: number, p: Pos): Gnome {
    const g = {
      ...p,
      clan,
      id: this.#nextId[clan]++,
      hp: this.config.maxHp,
      carrying: false,
      stuck: false,
    };
    this.gnomes.push(g);
    return g;
  }

  #count(clan: number): number {
    return [...this.gnomes, ...this.sleeping].filter((g) => g.clan === clan).length;
  }

  #freeSpot(clan: number): Pos | undefined {
    const b = this.burrows[clan];
    return AROUND.map((d) => ({ x: b.x + d.x, y: b.y + d.y }))
      .find((p) => this.#open[k(p)] && !this.gnomes.some((g) => g.x === p.x && g.y === p.y));
  }

  #dropAt(g: Gnome) {
    g.carrying = false;
    const pile = this.piles.get(k(g));
    if (pile) pile.pairs++;
    else this.piles.set(k(g), { x: g.x, y: g.y, pairs: 1 });
  }

  /** The same basket in all four quarters. */
  #laundryAt(p: Pos, pairs: number, events: Event[]) {
    for (let q = 0; q < 4; q++) {
      const at = rotate(p, SIZE, q);
      const pile = this.piles.get(k(at));
      if (pile) pile.pairs += pairs;
      else this.piles.set(k(at), { ...at, pairs });
      events.push({ type: "laundry", ...at, pairs });
    }
  }

  #shuffle<T>(items: T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.#rng.int(0, i);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Serving it
// ---------------------------------------------------------------------------

function option(name: string): string | undefined {
  const i = Deno.args.indexOf(`--${name}`);
  return i >= 0 ? Deno.args[i + 1] : undefined;
}

const clans = Number(option("clans") ?? 4);
const turns = Number(option("turns") ?? 120);
const seconds = Number(option("seconds") ?? 4);
const instant = Deno.args.includes("--instant");
const port = Number(option("port") ?? 8000);
if (!(clans >= 2 && clans <= 4) || !(turns >= 1) || !(seconds >= 0) || !(port >= 0)) {
  console.error(
    "usage: browser_demo.ts [--clans 2-4] [--turns N] [--seconds S] [--instant] [--port P]",
  );
  Deno.exit(2);
}

const map = makeMap();
// With two clans, they sit across from each other.
if (clans === 2) map.burrows = [map.burrows[0], map.burrows[2]];
else map.burrows = map.burrows.slice(0, clans);
const config: Config = {
  size: SIZE,
  clans,
  turns,
  startGnomes: 3,
  startStash: 6,
  recruitCost: 3,
  maxHp: 3,
  healing: 1,
  // Shorter than the real 20 so that gnomes wake within the demo.
  sleepTurns: 12,
  vision: 6,
};

const demo = new DemoGame(map, config);
const frames = [demo.frame([])];
for (let t = 1; t <= turns; t++) {
  const events = demo.play();
  frames.push(demo.frame(events));
}

const counts = new Map<string, number>();
for (const f of frames) for (const e of f.events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
console.log(
  `made up ${frames.length} frames:`,
  [...counts].map(([type, n]) => `${n} ${type}`).join(", "),
);
console.log(`final stashes: ${frames.at(-1)!.stashes.join(", ")}`);

const feed = new GameFeed({ map, teams: TEAMS.slice(0, clans), config });
if (instant) {
  for (const f of frames) feed.push(f);
  feed.end();
}

let server: Deno.HttpServer<Deno.NetAddr>;
try {
  server = serveFeed(feed, { port });
} catch (e) {
  if (!(e instanceof Deno.errors.AddrInUse)) throw e;
  server = serveFeed(feed);
}
console.log(`viewer: http://127.0.0.1:${server.addr.port}/  (Ctrl-C to stop)`);

if (!instant) {
  for (const f of frames) {
    feed.push(f);
    await new Promise((r) => setTimeout(r, (seconds * 1000) / frames.length));
  }
  feed.end();
  console.log("game over; the server stays up for late viewers");
}
