// Maps: generation with two-fold rotational symmetry, and parsing from text
// for tests.

import type { Pos } from "./types.ts";
import { Rng } from "./rng.ts";

export interface GameMap {
  width: number;
  height: number;
  /** 1 = wall, 0 = open. Indexed y * width + x. */
  walls: Uint8Array;
  /** Burrow per clan. */
  burrows: Pos[];
  /** Starting gnome tiles per clan. */
  starts: Pos[][];
  /** Maps a tile in clan 0's frame to the same tile in each clan's frame. */
  symmetry: ((p: Pos) => Pos)[];
}

export const NEIGHBOURS_4: Pos[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

export const NEIGHBOURS_8: Pos[] = [
  { x: 0, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
];

export function inside(map: GameMap, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < map.width && y < map.height;
}

export function isWall(map: GameMap, x: number, y: number): boolean {
  return !inside(map, x, y) || map.walls[y * map.width + x] === 1;
}

export function burrowAt(map: GameMap, x: number, y: number): number {
  return map.burrows.findIndex((b) => b.x === x && b.y === y);
}

/**
 * Generates a 1v1 map: border wall, random wall clusters, two burrows. The map
 * looks the same from both seats (rotated 180 degrees), and every open tile is
 * reachable from both burrows.
 */
export function generateMap(
  rng: Rng,
  size: number,
  startingGnomes: number,
): GameMap {
  for (let attempt = 0; attempt < 100; attempt++) {
    const map = tryGenerate(rng, size, startingGnomes);
    if (map) return map;
  }
  throw new Error("could not generate a connected map");
}

function tryGenerate(
  rng: Rng,
  size: number,
  startingGnomes: number,
): GameMap | null {
  const w = size, h = size;
  const walls = new Uint8Array(w * h);
  const rotate = (p: Pos): Pos => ({ x: w - 1 - p.x, y: h - 1 - p.y });
  const set = (x: number, y: number, v: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    walls[y * w + x] = v;
    const r = rotate({ x, y });
    walls[r.y * w + r.x] = v;
  };

  for (let i = 0; i < w; i++) {
    set(i, 0, 1);
    set(0, i, 1);
  }

  // Wall clusters grown by random walks, mirrored.
  const clusters = Math.round((w * h) / 90);
  for (let c = 0; c < clusters; c++) {
    let x = rng.int(1, w - 2), y = rng.int(1, h - 2);
    const length = rng.int(4, 14);
    for (let s = 0; s < length; s++) {
      set(x, y, 1);
      const d = NEIGHBOURS_4[rng.int(0, 3)];
      x = Math.min(w - 2, Math.max(1, x + d.x));
      y = Math.min(h - 2, Math.max(1, y + d.y));
    }
  }

  // Burrow for clan 0 in the north-west quarter, clan 1 opposite.
  const b0 = { x: rng.int(4, w / 2 - 6), y: rng.int(4, h / 2 - 6) };
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) set(b0.x + dx, b0.y + dy, 0);
  }
  const b1 = rotate(b0);

  // Keep only the open region connected to the burrows.
  const reached = new Uint8Array(w * h);
  const queue: Pos[] = [b0];
  reached[b0.y * w + b0.x] = 1;
  while (queue.length) {
    const p = queue.pop()!;
    for (const d of NEIGHBOURS_4) {
      const x = p.x + d.x, y = p.y + d.y;
      const i = y * w + x;
      if (walls[i] || reached[i]) continue;
      reached[i] = 1;
      queue.push({ x, y });
    }
  }
  if (!reached[b1.y * w + b1.x]) return null;
  for (let i = 0; i < w * h; i++) if (!reached[i]) walls[i] = 1;

  const starts0 = NEIGHBOURS_8.slice(0, startingGnomes).map((d) => ({
    x: b0.x + d.x,
    y: b0.y + d.y,
  }));

  return {
    width: w,
    height: h,
    walls,
    burrows: [b0, b1],
    starts: [starts0, starts0.map(rotate)],
    symmetry: [(p) => p, rotate],
  };
}

/**
 * Parses a map from text, for tests. `#` is wall, `.` open, a digit is that
 * clan's burrow, and a letter (a = clan 0, b = clan 1) a starting gnome.
 */
export function parseMap(rows: string[]): GameMap {
  const height = rows.length, width = rows[0].length;
  const walls = new Uint8Array(width * height);
  const burrows: Pos[] = [];
  const starts: Pos[][] = [];
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === "#") walls[y * width + x] = 1;
      else if (/[0-9]/.test(ch)) burrows[Number(ch)] = { x, y };
      else if (/[a-z]/.test(ch)) {
        const clan = ch.charCodeAt(0) - 97;
        (starts[clan] ??= []).push({ x, y });
      }
    });
  });
  for (let c = 0; c < burrows.length; c++) starts[c] ??= [];
  const rotate = (p: Pos): Pos => ({ x: width - 1 - p.x, y: height - 1 - p.y });
  return {
    width,
    height,
    walls,
    burrows,
    starts,
    symmetry: [(p) => p, rotate],
  };
}
