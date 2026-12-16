// The rules engine. DESIGN.md, section "A turn", is the spec; the steps below
// follow it in order.
//
// The engine is pure: the same map, config, seed and orders always give the
// same events and frames. Its only randomness is laundry, drawn from the seed.
//
// Fairness between seats: nothing that decides an outcome depends on the
// order clans or gnomes are processed in. Moves and fights are settled for
// everyone at once, helpers for giant underpants are counted for every carrier
// before anyone moves, no two gnomes can compete for a pickup (one gnome per
// tile), wake and recruit tiles are chosen for every clan before any is
// placed, and every tie-break that refers to a direction is made for clan 0
// and turned with the clan's seat. Clans and gnomes are still always processed
// in a fixed order (clan, then id), which also fixes the order of events.

import { AROUND, rotateOffset, STEP } from "./geometry.ts";
import { type Laundry, plainLaundry } from "./laundry.ts";
import type {
  Action,
  Blocker,
  ClanId,
  ClanName,
  Config,
  Event,
  Frame,
  GameMap,
  Giant,
  GnomeRef,
  Orders,
  Pile,
  Pos,
  State,
} from "./types.ts";

const ACTIONS = new Set<string>(["north", "east", "south", "west", "stay", "pickup", "drop"]);

/**
 * A gnome on the map. `carried` is how many underpants it carries and `giant`
 * the giant underpants it carries, if any. It is carrying when it has either.
 */
type Gnome = GnomeRef & Pos & { hp: number; carried: number; giant: GiantUnderpants | null };

/** Giant underpants, on the ground or carried. A carried one moves with its carrier. */
type GiantUnderpants = Pos & { id: number; carrier: Gnome | null };

/** True if the gnome carries anything. */
function carrying(g: Gnome): boolean {
  return g.carried > 0 || g.giant !== null;
}

/** A knocked-out gnome. It can wake in the Wake step of turn `wakes` or later. */
type Sleeper = GnomeRef & { wakes: number };

/**
 * A hand-made starting position, for tests and tools. When given, it replaces
 * the starting gnomes and stashes; the first laundry batch still follows the
 * config. Gnomes without an id get the next free one for their clan, in the
 * order listed.
 */
export type Setup = {
  /** `giant: true` gives the gnome new giant underpants to carry, instead of any underpants. */
  gnomes?: (Pos & {
    clan: ClanId;
    id?: number;
    hp?: number;
    carrying?: boolean;
    carried?: number;
    giant?: boolean;
  })[];
  sleeping?: Sleeper[];
  underpants?: Pile[];
  /**
   * Giant underpants on the ground. Without ids they count up from 1 in the
   * order listed, then the carried ones in the order their gnomes are listed.
   */
  giants?: (Pos & { id?: number })[];
  stashes?: number[];
};

/** What a game is besides its map, config and seed. */
export type GameOptions = {
  /** Where laundry appears. Plain random laundry from the seed if left out. */
  laundry?: Laundry;
  /** The game's number, which the clans see. 0 if left out. */
  game?: number;
  /** Team names, by clan, which the clans see. Empty names if left out. */
  teams?: string[];
  /** Clan ids and names, by clan, which the clans see. No ids and the team names if left out. */
  clans?: ClanName[];
};

/**
 * The order the 8 tiles around a burrow are tried in for starting gnomes,
 * wakes and recruits, as steps through `AROUND` from the start direction:
 * the start direction first, then its clockwise and anticlockwise neighbours,
 * and so on round to the far side.
 */
const START_ORDER = [0, 1, 7, 2, 6, 3, 5, 4];

export class Game {
  readonly map: GameMap;
  readonly config: Config;
  readonly seed: number;
  /** Every clan's stash, by clan. */
  readonly stashes: number[];

  #turn = 0;
  #size: number;
  #wall: Uint8Array;
  /** Clan + 1 on a burrow's tile, else 0. */
  #burrow: Int8Array;
  #underpants: Int32Array;
  /** Every giant underpants in the game, by id. */
  #giants: GiantUnderpants[] = [];
  #nextGiant = 1;
  /** The gnome on each tile. */
  #at: (Gnome | undefined)[];
  /** By clan, sorted by id. */
  #gnomes: Gnome[][];
  #sleeping: Sleeper[][];
  #nextId: number[];
  /** By clan: the 8 tiles next to its burrow in spawn tie-break order. */
  #ring: number[][];
  #events: Event[] = [];
  #laundrySource: Laundry;
  #number: number;
  #teams: string[];
  #clans: ClanName[];
  #seen: Uint32Array;
  #seenMark = 0;

  constructor(
    map: GameMap,
    config: Config,
    seed: number,
    setup?: Setup,
    options: GameOptions = {},
  ) {
    const size = map.size;
    if (map.rows.length !== size || map.rows.some((r) => r.length !== size)) {
      throw new Error("map rows do not match its size");
    }
    if (map.burrows.length !== config.clans) {
      throw new Error(`map has ${map.burrows.length} burrows for ${config.clans} clans`);
    }
    this.map = map;
    this.config = config;
    this.seed = seed;
    this.#size = size;
    this.#wall = new Uint8Array(size * size);
    this.#burrow = new Int8Array(size * size);
    this.#underpants = new Int32Array(size * size);
    this.#at = new Array(size * size).fill(undefined);
    this.#seen = new Uint32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (map.rows[y][x] === "#") this.#wall[y * size + x] = 1;
    }
    map.burrows.forEach((b, c) => (this.#burrow[b.y * size + b.x] = c + 1));

    // The start direction points from clan 0's burrow towards the middle of
    // the map (a diagonal on an even-sized map) and is turned for each seat.
    const mid = (size - 1) / 2;
    const b0 = map.burrows[0];
    const toMiddle = { x: Math.sign(mid - b0.x), y: Math.sign(mid - b0.y) };
    const first = Math.max(0, AROUND.findIndex((d) => d.x === toMiddle.x && d.y === toMiddle.y));
    this.#ring = map.burrows.map((b, c) =>
      START_ORDER.map((k) => {
        const d = rotateOffset(AROUND[(first + k) % 8], c);
        return (b.y + d.y) * size + b.x + d.x;
      })
    );

    const clans = config.clans;
    this.#gnomes = Array.from({ length: clans }, () => []);
    this.#sleeping = Array.from({ length: clans }, () => []);
    this.#nextId = new Array(clans).fill(1);
    this.stashes = new Array(clans).fill(config.startStash);

    if (setup) {
      for (const s of setup.sleeping ?? []) {
        this.#sleeping[s.clan].push({ ...s });
        this.#nextId[s.clan] = Math.max(this.#nextId[s.clan], s.id + 1);
      }
      for (const g of setup.gnomes ?? []) {
        if (g.id !== undefined) this.#nextId[g.clan] = Math.max(this.#nextId[g.clan], g.id + 1);
      }
      const carriers = (setup.gnomes ?? []).filter((g) => g.giant);
      if ((carriers.length > 0 || (setup.giants ?? []).length > 0) && !config.giant) {
        throw new Error("giant underpants need config.giant");
      }
      for (const p of setup.giants ?? []) {
        if (p.id !== undefined) this.#nextGiant = Math.max(this.#nextGiant, p.id + 1);
      }
      for (const p of setup.giants ?? []) {
        this.#addGiant({ id: p.id ?? this.#nextGiant++, x: p.x, y: p.y, carrier: null });
      }
      for (const g of setup.gnomes ?? []) {
        const id = g.id ?? this.#nextId[g.clan]++;
        const gnome: Gnome = {
          clan: g.clan,
          id,
          x: g.x,
          y: g.y,
          hp: g.hp ?? config.maxHp,
          carried: g.giant ? 0 : g.carried ?? (g.carrying ? 1 : 0),
          giant: null,
        };
        if (g.giant) {
          gnome.giant = { id: this.#nextGiant++, x: g.x, y: g.y, carrier: gnome };
          this.#addGiant(gnome.giant);
        }
        this.#place(gnome);
      }
      for (const p of setup.underpants ?? []) this.#underpants[p.y * size + p.x] += p.underpants;
      setup.stashes?.forEach((s, c) => (this.stashes[c] = s));
    } else {
      for (let c = 0; c < clans; c++) {
        for (let i = 0; i < config.startGnomes && i < 8; i++) {
          const k = this.#ring[c][i];
          if (this.#at[k] || this.#wall[k]) continue;
          this.#place(this.#newGnome(c, k));
        }
      }
    }

    this.#number = options.game ?? 0;
    this.#teams = options.teams?.slice() ?? new Array(clans).fill("");
    this.#clans = options.clans?.map((c) => ({ id: c.id, name: c.name })) ??
      this.#teams.map((name) => ({ id: "", name }));
    this.#laundrySource = options.laundry ?? plainLaundry(map, config, seed, this.#number);
    this.#laundry();
  }

  /** Turns played so far; 0 at the start. */
  get turn(): number {
    return this.#turn;
  }

  /** True once every turn has been played. */
  get over(): boolean {
    return this.#turn >= this.config.turns;
  }

  /** What `clan` is told for the turn about to be played. */
  state(clan: ClanId): State {
    const size = this.#size;
    const v = this.config.vision;
    const own = this.#gnomes[clan];

    // Mark every tile in view once, then list what is on them in reading order.
    const mark = ++this.#seenMark;
    const tiles: number[] = [];
    for (const g of own) {
      const y0 = Math.max(0, g.y - v), y1 = Math.min(size - 1, g.y + v);
      const x0 = Math.max(0, g.x - v), x1 = Math.min(size - 1, g.x + v);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const k = y * size + x;
          if (this.#seen[k] !== mark) {
            this.#seen[k] = mark;
            tiles.push(k);
          }
        }
      }
    }
    tiles.sort((a, b) => a - b);

    const walls: Pos[] = [];
    const underpants: Pile[] = [];
    const enemies: State["enemies"] = [];
    for (const k of tiles) {
      const x = k % size, y = (k - x) / size;
      if (this.#wall[k]) walls.push({ x, y });
      if (this.#underpants[k] > 0) underpants.push({ x, y, underpants: this.#underpants[k] });
      const g = this.#at[k];
      if (g && g.clan !== clan) {
        enemies.push({
          x,
          y,
          clan: g.clan,
          id: g.id,
          carrying: carrying(g),
          carried: g.carried,
          giant: g.giant !== null,
        });
      }
    }

    return {
      size,
      turns: this.config.turns,
      clan,
      carryCap: this.config.carryCap ?? 1,
      burrows: this.map.burrows.map((b) => ({ x: b.x, y: b.y })),
      game: this.#number,
      clans: this.#clans.map((c) => ({ id: c.id, name: c.name })),
      teams: this.#teams.slice(),
      turn: this.#turn + 1,
      stashes: this.stashes.slice(),
      gnomes: own.map((g) => ({
        id: g.id,
        x: g.x,
        y: g.y,
        hp: g.hp,
        carrying: carrying(g),
        carried: g.carried,
        giant: g.giant !== null,
      })),
      sleeping: this.#sleeping[clan]
        .map((s) => ({ id: s.id, wakes: s.wakes }))
        .sort((a, b) => a.id - b.id),
      enemies,
      walls,
      underpants,
      giants: this.#giantList(),
    };
  }

  /** The whole game as it stands, with the events of the turn just played. */
  frame(): Frame {
    const size = this.#size;
    const underpants: Pile[] = [];
    for (let k = 0; k < size * size; k++) {
      if (this.#underpants[k] > 0) {
        const x = k % size;
        underpants.push({ x, y: (k - x) / size, underpants: this.#underpants[k] });
      }
    }
    return {
      turn: this.#turn,
      stashes: this.stashes.slice(),
      gnomes: this.#gnomes.flat().map((g) => ({
        clan: g.clan,
        id: g.id,
        x: g.x,
        y: g.y,
        hp: g.hp,
        carrying: carrying(g),
        carried: g.carried,
        giant: g.giant !== null,
      })),
      sleeping: this.#sleeping
        .flatMap((list) => list.slice().sort((a, b) => a.id - b.id))
        .map(({ clan, id, wakes }) => ({ clan, id, wakes })),
      underpants,
      giants: this.#giantList(),
      events: this.#events.slice(),
    };
  }

  /**
   * Plays one turn. `orders[clan]` is that clan's orders, straight from its
   * parsed JSON; null (or missing) means the whole clan stands still. Bad
   * orders never throw: what cannot be used is ignored and reported.
   */
  step(orders: (Orders | null)[]): Event[] {
    if (this.over) throw new Error("the game is over");
    const turn = ++this.#turn;
    const size = this.#size;
    const cfg = this.config;
    const events: Event[] = [];
    this.#events = events;

    const all = this.#gnomes.flat();
    const n = all.length;
    const slot = new Map<Gnome, number>();
    all.forEach((g, i) => slot.set(g, i));

    // 1. Orders.
    const action: Action[] = new Array(n).fill("stay");
    const recruit: boolean[] = [];
    let offset = 0;
    for (let c = 0; c < cfg.clans; c++) {
      recruit.push(this.#read(orders[c], c, offset, action, events));
      offset += this.#gnomes[c].length;
    }

    // 2. Move.
    //
    // Every gnome claims a tile: its target if it moves, else its own. A move
    // fails if another gnome claims the same tile (several want it, or the
    // gnome there is not leaving) or if the gnome there wants this gnome's
    // tile (a swap). Failed moves turn into claims on their own tiles, which
    // can make more moves fail, so this repeats until nothing more fails.
    // What is left all happens, so followers and rings go through.
    //
    // A gnome carrying giant underpants cannot move at all unless enough
    // other gnomes of its clan stood next to it at the start of the turn,
    // counted for every carrier before anyone moves. Its move fails like a
    // move into a wall.
    //
    // Who was in the way: a carrier without its helpers is `heavy`, a
    // move into a wall or a burrow is `wall` or `burrow`. Otherwise the move failed in some round against the gnomes
    // that claimed the same tile in that round, plus the swap partner; it is
    // `enemy` if any of them is another clan's, else `own`.
    const from = new Int32Array(n);
    const to = new Int32Array(n);
    const blocked: (Blocker | undefined)[] = new Array(n);
    const helpers = cfg.giant?.helpers ?? 0;
    for (let i = 0; i < n; i++) {
      const g = all[i];
      from[i] = to[i] = g.y * size + g.x;
      const a = action[i];
      if (a !== "north" && a !== "east" && a !== "south" && a !== "west") continue;
      const x = g.x + STEP[a].x, y = g.y + STEP[a].y;
      const k = y * size + x;
      if (g.giant && this.#ownNextTo(g) < helpers) blocked[i] = "heavy";
      else if (x < 0 || y < 0 || x >= size || y >= size || this.#wall[k]) blocked[i] = "wall";
      else if (this.#burrow[k]) blocked[i] = "burrow";
      else to[i] = k;
    }
    for (;;) {
      const claims = new Map<number, number[]>();
      for (let i = 0; i < n; i++) {
        const list = claims.get(to[i]);
        if (list) list.push(i);
        else claims.set(to[i], [i]);
      }
      const failed: [number, Blocker][] = [];
      for (let i = 0; i < n; i++) {
        if (to[i] === from[i]) continue;
        const others = claims.get(to[i])!.filter((j) => j !== i);
        const there = this.#at[to[i]];
        if (there) {
          const j = slot.get(there)!;
          if (to[j] === from[i]) others.push(j);
        }
        if (others.length === 0) continue;
        const enemy = others.some((j) => all[j].clan !== all[i].clan);
        failed.push([i, enemy ? "enemy" : "own"]);
      }
      if (failed.length === 0) break;
      for (const [i, by] of failed) {
        to[i] = from[i];
        blocked[i] = by;
      }
    }
    for (let i = 0; i < n; i++) {
      const by = blocked[i];
      if (by) events.push({ type: "blocked", clan: all[i].clan, id: all[i].id, by });
    }
    for (let i = 0; i < n; i++) if (to[i] !== from[i]) this.#at[from[i]] = undefined;
    for (let i = 0; i < n; i++) {
      if (to[i] === from[i]) continue;
      const g = all[i];
      g.x = to[i] % size;
      g.y = (to[i] - g.x) / size;
      this.#at[to[i]] = g;
      if (g.giant) {
        g.giant.x = g.x;
        g.giant.y = g.y;
      }
    }

    // 3. Fight. A fighter is empty-handed and did not order `pickup`; an
    // empty-handed `drop` is a plain stay, so that gnome fights. A gnome
    // carrying giant underpants is not empty-handed.
    const fighter = all.map((g, i) => !carrying(g) && action[i] !== "pickup");
    const attackers: Gnome[][] = all.map((g) => {
      const by: Gnome[] = [];
      for (const d of AROUND) {
        const o = this.#gnomeAt(g.x + d.x, g.y + d.y);
        if (o && o.clan !== g.clan && fighter[slot.get(o)!]) by.push(o);
      }
      return by.sort(byClanAndId);
    });
    for (let i = 0; i < n; i++) {
      const by = attackers[i];
      if (by.length === 0) continue;
      const g = all[i];
      g.hp -= by.length;
      events.push({
        type: "hit",
        clan: g.clan,
        id: g.id,
        damage: by.length,
        by: by.map((o) => ({ clan: o.clan, id: o.id })),
      });
    }

    // 4. Knocked out.
    let knocked = false;
    for (let i = 0; i < n; i++) {
      const g = all[i];
      if (g.hp > 0) continue;
      knocked = true;
      const k = g.y * size + g.x;
      const dropped = g.carried;
      this.#underpants[k] += dropped;
      g.carried = 0;
      const giant = g.giant;
      if (giant) {
        giant.carrier = null;
        g.giant = null;
      }
      this.#at[k] = undefined;
      const wakes = turn + cfg.sleepTurns;
      this.#sleeping[g.clan].push({ clan: g.clan, id: g.id, wakes });
      const by = [...new Set(attackers[i].map((o) => o.clan))];
      events.push({
        type: "knockout",
        clan: g.clan,
        id: g.id,
        x: g.x,
        y: g.y,
        droppedUnderpants: dropped > 0 || giant !== null,
        dropped,
        wakes,
        by,
        ...(giant ? { giant: giant.id } : {}),
      });
    }
    if (knocked) {
      for (let c = 0; c < cfg.clans; c++) this.#gnomes[c] = this.#gnomes[c].filter((g) => g.hp > 0);
    }
    const awake = knocked ? this.#gnomes.flat() : all;

    // 5. Carry: pick up one underpants, then drop all, then deliver all.
    // An empty-handed gnome picks up giant underpants before any underpants
    // on the same tile. A gnome carrying giant underpants carries nothing
    // else, and a gnome carrying underpants cannot pick up giant underpants.
    const cap = cfg.carryCap ?? 1;
    for (const g of awake) {
      if (action[slot.get(g)!] !== "pickup" || g.giant) continue;
      const k = g.y * size + g.x;
      const giant = g.carried === 0 && cfg.giant ? this.#giantOnGround(g) : undefined;
      if (giant) {
        giant.carrier = g;
        g.giant = giant;
        events.push({ type: "pickup", clan: g.clan, id: g.id, giant: giant.id });
      } else if (g.carried < cap && this.#underpants[k] > 0) {
        this.#underpants[k]--;
        g.carried++;
        events.push({ type: "pickup", clan: g.clan, id: g.id });
      }
    }
    for (const g of awake) {
      if (action[slot.get(g)!] !== "drop") continue;
      if (g.giant) {
        events.push({ type: "drop", clan: g.clan, id: g.id, count: 0, giant: g.giant.id });
        g.giant.carrier = null;
        g.giant = null;
      } else if (g.carried > 0) {
        this.#underpants[g.y * size + g.x] += g.carried;
        events.push({ type: "drop", clan: g.clan, id: g.id, count: g.carried });
        g.carried = 0;
      }
    }
    for (const g of awake) {
      if (!this.#nextToBurrow(g)) continue;
      if (g.giant) {
        const value = cfg.giant?.value ?? 0;
        this.stashes[g.clan] += value;
        events.push({ type: "deliver", clan: g.clan, id: g.id, count: value, giant: g.giant.id });
        this.#giants = this.#giants.filter((p) => p !== g.giant);
        g.giant = null;
      } else if (g.carried > 0) {
        this.stashes[g.clan] += g.carried;
        events.push({ type: "deliver", clan: g.clan, id: g.id, count: g.carried });
        g.carried = 0;
      }
    }

    // 6. Heal.
    for (const g of awake) {
      if (g.hp < cfg.maxHp && this.#nextToBurrow(g)) {
        g.hp = Math.min(cfg.maxHp, g.hp + cfg.healing);
        events.push({ type: "heal", clan: g.clan, id: g.id });
      }
    }

    // 7. Wake: per clan, the gnome that has slept longest (the earliest
    // `wakes`), then the lowest id. Tiles are chosen for every clan before
    // any gnome is placed.
    const waking: [Sleeper, number][] = [];
    for (let c = 0; c < cfg.clans; c++) {
      let next: Sleeper | undefined;
      for (const s of this.#sleeping[c]) {
        if (s.wakes > turn) continue;
        if (!next || s.wakes < next.wakes || (s.wakes === next.wakes && s.id < next.id)) next = s;
      }
      if (!next) continue;
      const k = this.#spawnTile(c);
      if (k >= 0) waking.push([next, k]);
    }
    for (const [s, k] of waking) {
      this.#sleeping[s.clan] = this.#sleeping[s.clan].filter((o) => o !== s);
      const g = this.#tileGnome(s.clan, s.id, k);
      this.#place(g);
      events.push({ type: "wake", clan: g.clan, id: g.id, x: g.x, y: g.y });
    }

    // 8. Recruit: at most one per clan, chosen for every clan before any is placed.
    const recruits: [ClanId, number][] = [];
    for (let c = 0; c < cfg.clans; c++) {
      if (!recruit[c] || this.stashes[c] < cfg.recruitCost) continue;
      const k = this.#spawnTile(c);
      if (k >= 0) recruits.push([c, k]);
    }
    for (const [c, k] of recruits) {
      this.stashes[c] -= cfg.recruitCost;
      const g = this.#newGnome(c, k);
      this.#place(g);
      events.push({ type: "recruit", clan: c, id: g.id, x: g.x, y: g.y });
    }

    // 9. Laundry, then giant underpants.
    const batch = this.#laundry();
    for (const p of batch.piles) events.push({ type: "laundry", ...p });
    for (const p of batch.giants) events.push({ type: "giant", id: p.id, x: p.x, y: p.y });

    return events;
  }

  /**
   * Reads one clan's orders into `action` (indexed from `offset` for this
   * clan) and returns the recruit flag. Only `recruit: true` recruits. Keys
   * must be a gnome id written the canonical way ("3", not "03" or "3.0");
   * any other key, or the id of a gnome that is not awake, is an unknown
   * gnome. A value that is not one of the seven actions is an invalid action.
   * An `actions` that is not an object is ignored as a whole.
   */
  #read(raw: unknown, clan: ClanId, offset: number, action: Action[], events: Event[]): boolean {
    if (raw === null || typeof raw !== "object") return false;
    const own = this.#gnomes[clan];
    const index = new Map<number, number>();
    own.forEach((g, i) => index.set(g.id, offset + i));
    const chosen: [number, Action][] = [];
    let recruit = false, unknown = 0, invalid = 0;
    try {
      const o = raw as Record<string, unknown>;
      recruit = o.recruit === true;
      const actions = o.actions;
      if (actions !== null && typeof actions === "object") {
        for (const key of Object.keys(actions)) {
          const i = /^[1-9][0-9]{0,8}$/.test(key) ? index.get(Number(key)) : undefined;
          if (i === undefined) {
            unknown++;
            continue;
          }
          const v = (actions as Record<string, unknown>)[key];
          if (typeof v === "string" && ACTIONS.has(v)) chosen.push([i, v as Action]);
          else invalid++;
        }
      }
    } catch {
      // Only a hostile object (a getter or proxy that throws) gets here, never
      // parsed JSON. Treat it as no orders.
      return false;
    }
    for (const [i, a] of chosen) action[i] = a;
    if (unknown > 0) {
      events.push({ type: "ignored", clan, reason: "unknown-gnome", count: unknown });
    }
    if (invalid > 0) {
      events.push({ type: "ignored", clan, reason: "invalid-action", count: invalid });
    }
    return recruit;
  }

  #gnomeAt(x: number, y: number): Gnome | undefined {
    const size = this.#size;
    return x < 0 || y < 0 || x >= size || y >= size ? undefined : this.#at[y * size + x];
  }

  #nextToBurrow(g: Gnome): boolean {
    const b = this.map.burrows[g.clan];
    const dx = Math.abs(g.x - b.x), dy = Math.abs(g.y - b.y);
    return dx <= 1 && dy <= 1 && dx + dy > 0;
  }

  /**
   * Where a waking or recruited gnome appears: the free tile next to the
   * burrow with the fewest enemy fighters next to it, else the first in the
   * clan's turned tie-break order, or -1 if all 8 are taken. An enemy fighter
   * here is an enemy gnome on the map that is empty-handed at that moment.
   */
  #spawnTile(clan: ClanId): number {
    const size = this.#size;
    let best = -1, fewest = Infinity;
    for (const k of this.#ring[clan]) {
      if (this.#at[k] || this.#wall[k]) continue;
      const x = k % size, y = (k - x) / size;
      let count = 0;
      for (const d of AROUND) {
        const o = this.#gnomeAt(x + d.x, y + d.y);
        if (o && o.clan !== clan && !carrying(o)) count++;
      }
      if (count < fewest) {
        best = k;
        fewest = count;
      }
    }
    return best;
  }

  #newGnome(clan: ClanId, k: number): Gnome {
    return this.#tileGnome(clan, this.#nextId[clan]++, k);
  }

  #tileGnome(clan: ClanId, id: number, k: number): Gnome {
    const x = k % this.#size;
    return { clan, id, x, y: (k - x) / this.#size, hp: this.config.maxHp, carried: 0, giant: null };
  }

  #place(g: Gnome) {
    const k = g.y * this.#size + g.x;
    if (this.#at[k]) throw new Error(`two gnomes on (${g.x}, ${g.y})`);
    this.#at[k] = g;
    const list = this.#gnomes[g.clan];
    list.push(g);
    list.sort((a, b) => a.id - b.id);
  }

  /**
   * Asks the laundry source what appears now, puts the piles and any giant
   * underpants down and returns them. Giant underpants are only placed when
   * the config has them.
   */
  #laundry(): { piles: Pile[]; giants: GiantUnderpants[] } {
    const gnomes = this.#gnomes.flat().map(({ clan, id, x, y }) => ({ clan, id, x, y }));
    const batch = this.#laundrySource.next({ turn: this.#turn, gnomes });
    for (const p of batch.piles) this.#underpants[p.y * this.#size + p.x] += p.underpants;
    const giants: GiantUnderpants[] = [];
    if (this.config.giant) {
      for (const p of batch.giants ?? []) {
        const giant = { id: this.#nextGiant++, x: p.x, y: p.y, carrier: null };
        this.#addGiant(giant);
        giants.push(giant);
      }
    }
    return { piles: batch.piles, giants };
  }

  #addGiant(giant: GiantUnderpants) {
    if (this.#giants.some((p) => p.id === giant.id)) {
      throw new Error(`two giant underpants with id ${giant.id}`);
    }
    this.#giants.push(giant);
    this.#giants.sort((a, b) => a.id - b.id);
  }

  /** The giant underpants with the lowest id on the ground under a gnome, if any. */
  #giantOnGround(g: Gnome): GiantUnderpants | undefined {
    return this.#giants.find((p) => p.carrier === null && p.x === g.x && p.y === g.y);
  }

  /** How many other gnomes of its clan stand next to a gnome. */
  #ownNextTo(g: Gnome): number {
    let count = 0;
    for (const d of AROUND) if (this.#gnomeAt(g.x + d.x, g.y + d.y)?.clan === g.clan) count++;
    return count;
  }

  /** Every giant underpants, by id, as the state and the frames show them. */
  #giantList(): Giant[] {
    return this.#giants.map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      carrier: p.carrier ? { clan: p.carrier.clan, id: p.carrier.id } : null,
    }));
  }
}

function byClanAndId(a: GnomeRef, b: GnomeRef): number {
  return a.clan - b.clan || a.id - b.id;
}
