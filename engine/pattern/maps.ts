// Predictable maps: built from a fixed catalogue of blocks that the game number picks, so a team
// that cracks the rule knows the next map before the game starts. Server only: none of this goes
// in the starter kit. docs/pattern-maps.md explains the catalogue, the rule and how to crack it.
//
// Like the random generator, this draws clan 0's quarter and turns it to make the other three.
// The quarter is a 3 × 3 grid of cells, 7 × 7 tiles each. A cell's outer ring is always open and
// its 5 × 5 core holds a block. The burrow's cell, in the middle, is always open. Along the map's
// edge and the seams between quarters runs an open strip, so every core has open ground at least
// two tiles wide on all four sides, and any mix of blocks passes validateMap.

import { rotate } from "../geometry.ts";
import type { Config, GameMap, Pos } from "../types.ts";

/** A block: 5 rows of 5 tiles, `#` wall and `.` open, drawn as it appears unturned. */
export type Block = { name: string; rows: string[] };

/** Tiles along a block's side. */
export const CORE = 5;
/** Tiles along a cell's side: the core and an open ring. */
export const CELL = CORE + 2;
/** The first tile of the first cell, after the edge wall and an open strip along it. */
export const ORIGIN = 2;
/** The size these maps are made for. Larger maps get a wider open strip along the seams. */
export const MIN_SIZE = 48;
/** Clan 0's burrow: the middle of the middle cell. */
export const BURROW: Pos = { x: ORIGIN + CELL + 3, y: ORIGIN + CELL + 3 };
/** The burrow's cell number. Cells are numbered 3 · row + column, from 0 in the corner. */
export const BURROW_CELL = 4;

/** The catalogue. A block's number is its place here. */
export const CATALOGUE: Block[] = [
  { name: "field", rows: ["##...", ".....", "..##.", "..##.", "....."] },
  { name: "pillar", rows: [".....", ".####", ".####", ".####", "....."] },
  { name: "twin pillars", rows: ["###..", "##...", ".....", "..###", "..###"] },
  { name: "spur", rows: ["..###", ".####", ".####", "...##", "....."] },
  { name: "corner", rows: ["#####", "#....", "#....", "#..##", "#..##"] },
  { name: "bastion", rows: ["##...", "##...", "##...", "#####", "#####"] },
  { name: "bracket room", rows: ["###..", "#....", "#...#", "#..##", "..###"] },
  { name: "diamond", rows: ["..#..", ".###.", "#####", ".###.", "..#.."] },
  { name: "stair", rows: ["##...", "###..", ".###.", "..###", "...#."] },
  { name: "gate", rows: ["##..#", "##..#", "##..#", "##..#", "...##"] },
  { name: "teeth", rows: ["#..##", "#..##", "#..##", "#..##", "#...."] },
  { name: "hall", rows: ["###..", "#....", ".....", "...##", "#..##"] },
  { name: "wall", rows: [".....", "#...#", "#####", "#####", "....."] },
];

/**
 * The parameters of the rule that picks a block and its turn for cell `c` in game `g`:
 *
 *   block = (q·c² + (a + d·c)·g + e·⌊g / period⌋) mod catalogue size
 *   turns = (f·g + h·c) mod 4, quarter turns clockwise
 */
export type Rule = {
  q: number;
  a: number;
  d: number;
  e: number;
  period: number;
  f: number;
  h: number;
};

export const RULE: Rule = { q: 1, a: 4, d: 1, e: 5, period: 13, f: 1, h: 3 };

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** The block number and quarter turns for cell `c` in game `g`. */
export function pick(g: number, c: number, rule: Rule = RULE): { block: number; turns: number } {
  const n = CATALOGUE.length;
  const block = mod(
    rule.q * c * c + (rule.a + rule.d * c) * g + rule.e * Math.floor(g / rule.period),
    n,
  );
  const turns = mod(rule.f * g + rule.h * c, 4);
  return { block, turns };
}

/** A block's rows turned clockwise a number of quarter turns. */
export function turnBlock(rows: string[], turns: number): string[] {
  let out = rows;
  for (let t = mod(turns, 4); t > 0; t--) {
    out = out.map((_, y) => out.map((_, x) => out[CORE - 1 - x][y]).join(""));
  }
  return out;
}

/** The map for a game number. The same number always gives the same map. */
export function patternMap(game: number, config: Config): GameMap {
  const size = config.size;
  if (!Number.isInteger(game)) {
    throw new Error(`the game number must be a whole number, not ${game}`);
  }
  if (!Number.isInteger(size) || size % 2 !== 0 || size < MIN_SIZE) {
    throw new Error(`pattern maps need an even size of at least ${MIN_SIZE}, not ${size}`);
  }
  if (config.clans !== 4) throw new Error("maps are made for 4 clans");

  const wall = new Uint8Array(size * size);
  const set = (x: number, y: number) => {
    for (let q = 0; q < 4; q++) {
      const p = rotate({ x, y }, size, q);
      wall[p.y * size + p.x] = 1;
    }
  };
  for (let i = 0; i < size; i++) set(i, 0);

  for (let c = 0; c < 9; c++) {
    if (c === BURROW_CELL) continue;
    const { block, turns } = pick(game, c);
    const rows = turnBlock(CATALOGUE[block].rows, turns);
    const x0 = ORIGIN + (c % 3) * CELL + 1, y0 = ORIGIN + Math.floor(c / 3) * CELL + 1;
    for (let y = 0; y < CORE; y++) {
      for (let x = 0; x < CORE; x++) if (rows[y][x] === "#") set(x0 + x, y0 + y);
    }
  }

  const rows: string[] = [];
  for (let y = 0; y < size; y++) {
    let row = "";
    for (let x = 0; x < size; x++) row += wall[y * size + x] ? "#" : ".";
    rows.push(row);
  }
  return { size, rows, burrows: [0, 1, 2, 3].map((q) => rotate(BURROW, size, q)) };
}
