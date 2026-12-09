// Maps: the generator, the validator that holds every map to the rules in DESIGN.md ("World"),
// and a text rendering for terminals and test failures.
//
// The generator draws clan 0's quarter and turns it to make the other three, so the map has
// four-fold rotational symmetry by construction. Every wall is written together with its three
// turned copies, which lets features cross the seams between quarters freely.

import { rotate } from "./geometry.ts";
import { Rng } from "./rng.ts";
import type { Config, GameMap, Pos } from "./types.ts";
import { components, cutSquares, cutTiles, narrowTiles } from "./map_grid.ts";

const CLANS = 4;

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

/** The wall share of the inside (everything but the edge) a finished map must land in. */
export const WALL_SHARE = { min: 0.14, max: 0.26 };

/** How many attempts `generateMap` makes before it gives up. It never needs nearly this many. */
const MAX_ATTEMPTS = 200;

/** A fresh map for a seed. Always passes validateMap. */
export function generateMap(seed: number, config: Config): GameMap {
  return generateMapCounted(seed, config).map;
}

/** `generateMap`, also telling how many attempts it took. For measuring the generator. */
export function generateMapCounted(seed: number, config: Config): {
  map: GameMap;
  attempts: number;
} {
  const size = config.size;
  if (!Number.isInteger(size) || size % 2 !== 0 || size < 20) {
    throw new Error(`map size must be an even whole number of at least 20, not ${size}`);
  }
  if (config.clans !== CLANS) throw new Error(`maps are made for ${CLANS} clans`);

  // Each attempt gets a generator forked from the seed's, so a retry is as reproducible as
  // the first try.
  const root = new Rng(seed);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const map = attemptMap(root.fork(), size);
    if (map && validateMap(map).length === 0) return { map, attempts: attempt };
  }
  throw new Error(`no valid map for seed ${seed} after ${MAX_ATTEMPTS} attempts`);
}

/** The share of the inside, everything but the edge, that is wall. */
export function wallShare(map: GameMap): number {
  let walls = 0;
  for (let y = 1; y < map.size - 1; y++) {
    for (let x = 1; x < map.size - 1; x++) if (map.rows[y][x] === "#") walls++;
  }
  return walls / ((map.size - 2) * (map.size - 2));
}

/** A grid being drawn on, with every write mirrored into all four quarters. */
class Sketch {
  readonly size: number;
  readonly wall: Uint8Array;
  /** Tiles no feature may cover: around the burrows and in the middle of the map. */
  readonly keepOpen: Uint8Array;
  /** The map's edge, which a spur may touch. */
  readonly edge: Uint8Array;
  readonly burrows: Pos[];

  constructor(size: number, burrow: Pos) {
    this.size = size;
    this.wall = new Uint8Array(size * size);
    this.keepOpen = new Uint8Array(size * size);
    this.edge = new Uint8Array(size * size);
    this.burrows = [0, 1, 2, 3].map((q) => rotate(burrow, size, q));
    for (let i = 0; i < size; i++) {
      for (const p of this.orbit(i, 0)) {
        this.wall[p] = 1;
        this.edge[p] = 1;
      }
    }
  }

  /** The tile and its three turned copies, as indices. */
  orbit(x: number, y: number): number[] {
    return [0, 1, 2, 3].map((q) => {
      const p = rotate({ x, y }, this.size, q);
      return p.y * this.size + p.x;
    });
  }

  setWall(i: number, value: 0 | 1): void {
    for (const j of this.orbit(i % this.size, Math.floor(i / this.size))) this.wall[j] = value;
  }

  /** Open and not a burrow. */
  walkable(): Uint8Array {
    const walk = new Uint8Array(this.size * this.size);
    for (let i = 0; i < walk.length; i++) walk[i] = this.wall[i] ? 0 : 1;
    for (const b of this.burrows) walk[b.y * this.size + b.x] = 0;
    return walk;
  }

  /** Walls inside the edge. */
  wallCount(): number {
    let n = 0;
    for (let i = 0; i < this.wall.length; i++) n += this.wall[i] & (this.edge[i] ^ 1);
    return n;
  }

  toMap(): GameMap {
    const rows: string[] = [];
    for (let y = 0; y < this.size; y++) {
      let row = "";
      for (let x = 0; x < this.size; x++) row += this.wall[y * this.size + x] ? "#" : ".";
      rows.push(row);
    }
    return { size: this.size, rows, burrows: this.burrows.map((b) => ({ ...b })) };
  }
}

/** One try at a map. Null when the repairs could not make it good. */
function attemptMap(rng: Rng, size: number): GameMap | null {
  const half = size / 2;

  // Clan 0's burrow sits well inside the north-west quarter: away from the edge, the middle
  // of the map and the seams, so the ground between burrows is contested.
  const lo = Math.max(4, Math.round(size * 0.15));
  const hi = Math.max(lo, Math.round(size * 0.27));
  const sketch = new Sketch(size, { x: rng.int(lo, hi), y: rng.int(lo, hi) });

  // No walls within 3 tiles of a burrow, so the 8 tiles next to it and a ring around those
  // stay open: roomy enough that gnomes can step around each other at home.
  for (const b of sketch.burrows) {
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) sketch.keepOpen[(b.y + dy) * size + b.x + dx] = 1;
    }
  }
  // Open ground in the middle, where the four quarters meet.
  const middle = Math.max(3, size * 0.1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - half, dy = y + 0.5 - half;
      if (dx * dx + dy * dy <= middle * middle) sketch.keepOpen[y * size + x] = 1;
    }
  }
  // Sometimes a pillar right in the middle, which turns into itself.
  if (rng.next() < 0.4) {
    for (const i of sketch.orbit(half - 1, half - 1)) sketch.wall[i] = 1;
  }

  const inside = (size - 2) * (size - 2);
  const target = inside * (0.13 + rng.next() * 0.05);
  let misses = 0;
  while (sketch.wallCount() < target && misses < 400) {
    if (placeFeature(sketch, rng)) misses = 0;
    else misses++;
  }

  if (!repair(sketch)) return null;
  const map = sketch.toMap();
  const share = wallShare(map);
  return share >= WALL_SHARE.min && share <= WALL_SHARE.max ? map : null;
}

/**
 * Adds one wall feature from clan 0's quarter, with its turned copies, if it fits: it may not
 * cover ground kept open, and it keeps at least two open tiles between itself and every other
 * wall so passages start out two wide. A spur may grow out of the edge of the map.
 */
function placeFeature(sketch: Sketch, rng: Rng): boolean {
  const size = sketch.size;
  const half = size / 2;
  const kind = rng.next();
  let tiles: Pos[];
  let spur = false;
  if (kind < 0.15) {
    tiles = spurFrom(rng, size);
    spur = true;
  } else {
    // Of a few candidate spots in the quarter, take the one furthest from any wall, which
    // spreads features out and avoids wide empty plains.
    let anchor = { x: 0, y: 0 }, best = -1;
    for (let k = 0; k < 4; k++) {
      const p = { x: rng.int(1, half - 1), y: rng.int(1, half - 1) };
      const d = distanceToWall(sketch, p, 8);
      if (d > best) [anchor, best] = [p, d];
    }
    tiles = kind < 0.6 ? blob(rng, anchor) : bar(rng, anchor);
  }

  const mine = new Set<number>();
  for (const t of tiles) {
    if (t.x < 1 || t.y < 1 || t.x > size - 2 || t.y > size - 2) return false;
    for (const i of sketch.orbit(t.x, t.y)) mine.add(i);
  }
  // Some features may join walls already there, which grows larger, irregular clusters.
  const join = rng.next() < 0.5;
  for (const i of mine) {
    if (sketch.keepOpen[i]) return false;
    if (join) continue;
    const x = i % size, y = Math.floor(i / size);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const j = ny * size + nx;
        if (!sketch.wall[j] || mine.has(j)) continue;
        if (spur && sketch.edge[j]) continue;
        return false;
      }
    }
  }
  for (const i of mine) sketch.wall[i] = 1;
  return true;
}

/** Chebyshev distance from a tile to the nearest wall, up to `cap`. */
function distanceToWall(sketch: Sketch, p: Pos, cap: number): number {
  const size = sketch.size;
  for (let r = 0; r < cap; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = p.x + dx, y = p.y + dy;
        if (x < 0 || y < 0 || x >= size || y >= size || sketch.wall[y * size + x]) return r;
      }
    }
  }
  return cap;
}

const STEPS: Pos[] = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];

/** A clump grown by a wandering walk that mostly keeps its heading, sometimes two tiles thick. */
function blob(rng: Rng, start: Pos): Pos[] {
  const tiles: Pos[] = [];
  let { x, y } = start;
  let heading = rng.int(0, 3);
  const length = rng.int(4, 14);
  const thick = rng.next() < 0.5;
  for (let s = 0; s < length; s++) {
    tiles.push({ x, y });
    if (thick) tiles.push({ x: x + 1, y }, { x, y: y + 1 }, { x: x + 1, y: y + 1 });
    if (rng.next() < 0.35) heading = (heading + (rng.next() < 0.5 ? 1 : 3)) % 4;
    x += STEPS[heading].x;
    y += STEPS[heading].y;
  }
  return tiles;
}

/** A longer barrier: a straight wall, one or two thick, that may bend once. */
function bar(rng: Rng, start: Pos): Pos[] {
  const tiles: Pos[] = [];
  let { x, y } = start;
  let heading = rng.int(0, 3);
  const length = rng.int(6, 13);
  const bendAt = rng.next() < 0.4 ? rng.int(3, length - 3) : -1;
  const thick = rng.next() < 0.4;
  for (let s = 0; s < length; s++) {
    tiles.push({ x, y });
    if (thick) {
      const side = STEPS[(heading + 1) % 4];
      tiles.push({ x: x + side.x, y: y + side.y });
    }
    if (s === bendAt) heading = (heading + (rng.next() < 0.5 ? 1 : 3)) % 4;
    x += STEPS[heading].x;
    y += STEPS[heading].y;
  }
  return tiles;
}

/** A barrier growing straight in from the north edge of clan 0's quarter. */
function spurFrom(rng: Rng, size: number): Pos[] {
  const x = rng.int(3, size / 2 - 2);
  const length = rng.int(3, Math.round(size * 0.18));
  const thick = rng.next() < 0.5;
  const tiles: Pos[] = [];
  for (let y = 1; y <= length; y++) {
    tiles.push({ x, y });
    if (thick) tiles.push({ x: x + 1, y });
  }
  return tiles;
}

/**
 * Fills in whatever breaks rules 6 to 8 until nothing does: tiles in no open 2 × 2 block,
 * ground that cannot be reached, and dead ends hanging off the map by a single passage.
 * Gives up (false) when a burrow would be cut off or a dead end is too big to fill.
 */
function repair(sketch: Sketch): boolean {
  const size = sketch.size;
  const biggestFill = Math.round((size * size) / 60);
  const rings = sketch.burrows.map((b) => (b.y - 1) * size + b.x);

  for (let round = 0; round < 20; round++) {
    let changed = false;

    // Rule 7: a tile in no open 2 × 2 block becomes wall. That can strand its neighbours, so
    // repeat until it settles. Tiles around a burrow are never touched: the 7 × 7 ground kept
    // open around it gives each of them a block.
    for (;;) {
      const narrow = narrowTiles(size, sketch.walkable());
      if (narrow.length === 0) break;
      for (const i of narrow) sketch.setWall(i, 1);
      changed = true;
    }

    // Rule 6: everything out of reach of clan 0's burrow becomes wall. The other burrows must
    // be in reach, or the attempt is lost.
    const walk = sketch.walkable();
    const comps = components(size, walk);
    const home = comps.label[rings[0]];
    if (rings.some((r) => comps.label[r] !== home)) return false;
    for (let i = 0; i < walk.length; i++) {
      if (walk[i] && comps.label[i] !== home) {
        sketch.wall[i] = 1;
        changed = true;
      }
    }
    if (changed) continue;

    // Rule 8: a dead end that a 2 × 2 square closes off is filled, unless it holds a burrow
    // or is too big, in which case the attempt is lost.
    for (const cut of cutSquares(size, walk, comps)) {
      for (const part of cut.parts.slice(1)) {
        if (part.length > biggestFill) return false;
        if (part.some((i) => rings.includes(i) || isNextToBurrow(sketch, i))) return false;
        for (const i of part) sketch.setWall(i, 1);
        changed = true;
      }
    }
    if (!changed) return cutTiles(size, walk).length === 0;
  }
  return false;
}

function isNextToBurrow(sketch: Sketch, i: number): boolean {
  const x = i % sketch.size, y = Math.floor(i / sketch.size);
  return sketch.burrows.some((b) => Math.abs(b.x - x) <= 1 && Math.abs(b.y - y) <= 1);
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Every way the map breaks the rules, as readable sentences. Empty when the map is good. */
export function validateMap(map: GameMap): string[] {
  const problems: string[] = [];
  const { size, rows } = map;
  const at = (i: number) => `(${i % size}, ${Math.floor(i / size)})`;
  const andMore = (n: number, what: string) => (n > 1 ? ` (and ${n - 1} more ${what})` : "");

  // Rule 1: square, with a wall around the edge. Without the right shape nothing else can be
  // checked.
  if (!Number.isInteger(size) || size < 1) {
    return [`Rule 1: the size must be a positive whole number, not ${size}.`];
  }
  if (rows.length !== size) {
    problems.push(`Rule 1: the map should have ${size} rows but has ${rows.length}.`);
  }
  rows.forEach((row, y) => {
    if (row.length !== size) {
      problems.push(`Rule 1: row ${y} should be ${size} tiles long but is ${row.length}.`);
    } else if (/[^#.]/.test(row)) {
      problems.push(`Rule 1: row ${y} holds something other than "#" and ".".`);
    }
  });
  if (problems.length > 0) return problems;

  const wall = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) wall[y * size + x] = rows[y][x] === "#" ? 1 : 0;
  }
  const gaps: number[] = [];
  for (let i = 0; i < size * size; i++) {
    const x = i % size, y = Math.floor(i / size);
    const onEdge = x === 0 || y === 0 || x === size - 1 || y === size - 1;
    if (onEdge && !wall[i]) gaps.push(i);
  }
  if (gaps.length > 0) {
    problems.push(
      `Rule 1: the edge has a gap at ${at(gaps[0])}${andMore(gaps.length, "open edge tiles")}.`,
    );
  }

  // Rule 2: a tile is a wall exactly when its quarter turn is.
  const unturned: number[] = [];
  for (let i = 0; i < size * size; i++) {
    const p = rotate({ x: i % size, y: Math.floor(i / size) }, size);
    if (wall[i] !== wall[p.y * size + p.x]) unturned.push(i);
  }
  if (unturned.length > 0) {
    const i = unturned[0];
    const p = rotate({ x: i % size, y: Math.floor(i / size) }, size);
    problems.push(
      `Rule 2: the map is not the same after a quarter turn: ${at(i)} is ${
        wall[i] ? "a wall" : "open"
      } but its turn (${p.x}, ${p.y}) is not${andMore(unturned.length, "such tiles")}.`,
    );
  }

  // Rule 3: four burrows, each the one before turned a quarter clockwise, on open tiles.
  const burrows: Pos[] = [];
  if (map.burrows.length !== CLANS) {
    problems.push(`Rule 3: there should be ${CLANS} burrows but there are ${map.burrows.length}.`);
  }
  map.burrows.forEach((b, clan) => {
    const onMap = Number.isInteger(b.x) && Number.isInteger(b.y) && b.x >= 0 && b.y >= 0 &&
      b.x < size && b.y < size;
    if (!onMap) {
      problems.push(`Rule 3: clan ${clan}'s burrow at (${b.x}, ${b.y}) is off the map.`);
      return;
    }
    burrows.push(b);
    if (wall[b.y * size + b.x]) {
      problems.push(`Rule 3: clan ${clan}'s burrow at (${b.x}, ${b.y}) is on a wall.`);
    }
    const expected = rotate(map.burrows[0], size, clan);
    if (clan > 0 && (expected.x !== b.x || expected.y !== b.y)) {
      problems.push(
        `Rule 3: clan ${clan}'s burrow is at (${b.x}, ${b.y}), but clan 0's turned ${clan} ` +
          `quarter${clan > 1 ? "s" : ""} is (${expected.x}, ${expected.y}).`,
      );
    }
  });

  // Rule 4: no tile next to two burrows, which is to say burrows at least 3 apart either way.
  for (let a = 0; a < burrows.length; a++) {
    for (let b = a + 1; b < burrows.length; b++) {
      const apart = Math.max(
        Math.abs(burrows[a].x - burrows[b].x),
        Math.abs(burrows[a].y - burrows[b].y),
      );
      if (apart <= 2) {
        problems.push(
          `Rule 4: the burrows at (${burrows[a].x}, ${burrows[a].y}) and ` +
            `(${burrows[b].x}, ${burrows[b].y}) are too close: a tile is next to both.`,
        );
      }
    }
  }

  // Rule 5: the 8 tiles next to a burrow are open.
  for (const b of burrows) {
    const shut: string[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const x = b.x + dx, y = b.y + dy;
        if (x < 0 || y < 0 || x >= size || y >= size || wall[y * size + x]) {
          shut.push(`(${x}, ${y})`);
        }
      }
    }
    if (shut.length > 0) {
      problems.push(
        `Rule 5: the burrow at (${b.x}, ${b.y}) has walls next to it, at ${shut.join(", ")}.`,
      );
    }
  }

  // Rules 6 to 8 are about walking, where burrows are as good as walls.
  const walk = new Uint8Array(size * size);
  for (let i = 0; i < walk.length; i++) walk[i] = wall[i] ? 0 : 1;
  for (const b of burrows) walk[b.y * size + b.x] = 0;

  // Rule 6: every open tile reachable from every other.
  const comps = components(size, walk);
  if (comps.sizes.length > 1) {
    const main = comps.sizes.indexOf(Math.max(...comps.sizes));
    const stranded: number[] = [];
    for (let i = 0; i < walk.length; i++) {
      if (walk[i] && comps.label[i] !== main) stranded.push(i);
    }
    problems.push(
      `Rule 6: the open ground falls apart into ${comps.sizes.length} pieces: ` +
        `${stranded.length} open tiles, such as ${at(stranded[0])}, ` +
        `cannot be reached from the rest.`,
    );
  }

  // Rule 7: every open tile part of an open 2 × 2 block.
  const narrow = narrowTiles(size, walk);
  if (narrow.length > 0) {
    problems.push(
      `Rule 7: ${at(narrow[0])} is in no open 2 × 2 block, so the way there is one tile ` +
        `wide${andMore(narrow.length, "such tiles")}.`,
    );
  }

  // Rule 8: more than one way into every area. No single tile, and no 2 × 2 square (a passage
  // two wide), may be the only way between two parts of the map.
  const cuts = cutTiles(size, walk);
  if (cuts.length > 0) {
    problems.push(
      `Rule 8: blocking the single tile ${at(cuts[0])} would cut the map in two` +
        `${andMore(cuts.length, "such tiles")}.`,
    );
  }
  const squares = cutSquares(size, walk, comps);
  if (squares.length > 0) {
    const s = squares[0];
    const cutOff = s.parts.slice(1).reduce((n, p) => n + p.length, 0);
    problems.push(
      `Rule 8: blocking the 2 × 2 square at (${s.x}, ${s.y}) would cut off ${cutOff} open ` +
        `tile${cutOff === 1 ? "" : "s"}, a dead end with a single way in` +
        `${andMore(squares.length, "such squares")}.`,
    );
  }

  return problems;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** The map as text for a terminal or a test failure: walls, open tiles and burrows. */
export function renderMap(map: GameMap): string {
  const rows = map.rows.map((row) => [...row]);
  map.burrows.forEach((b, clan) => {
    if (rows[b.y]?.[b.x] !== undefined) rows[b.y][b.x] = String(clan);
  });
  return rows.map((row) => row.join("")).join("\n");
}
