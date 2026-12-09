// Tiles, directions and the map's four-fold symmetry.
//
// Clan n's quarter is clan 0's quarter turned n quarter turns clockwise, so
// everything that has to be fair between seats is made for clan 0 and rotated.

import type { Direction, Pos } from "./types.ts";

const CLOCKWISE: Direction[] = ["north", "east", "south", "west"];

/** The step each direction takes. North is up, towards y = 0. */
export const STEP: Record<Direction, Pos> = {
  north: { x: 0, y: -1 },
  east: { x: 1, y: 0 },
  south: { x: 0, y: 1 },
  west: { x: -1, y: 0 },
};

/** The 8 offsets to the tiles next to a tile, clockwise from north. */
export const AROUND: Pos[] = [
  { x: 0, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
];

function quarterTurns(quarters: number): number {
  return ((quarters % 4) + 4) % 4;
}

/** A tile turned clockwise around the middle of a `size` × `size` map. */
export function rotate(p: Pos, size: number, quarters = 1): Pos {
  let { x, y } = p;
  for (let i = quarterTurns(quarters); i > 0; i--) [x, y] = [size - 1 - y, x];
  return { x, y };
}

/** An offset between tiles turned clockwise. It matches `rotate` on the tiles themselves. */
export function rotateOffset(d: Pos, quarters = 1): Pos {
  let { x, y } = d;
  for (let i = quarterTurns(quarters); i > 0; i--) [x, y] = [-y, x];
  return { x, y };
}

/** A direction turned clockwise: north becomes east. */
export function rotateDirection(d: Direction, quarters = 1): Direction {
  return CLOCKWISE[(CLOCKWISE.indexOf(d) + quarterTurns(quarters)) % 4];
}

/** True if the tiles are next to each other, diagonals included. A tile is not next to itself. */
export function nextTo(a: Pos, b: Pos): boolean {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  return dx <= 1 && dy <= 1 && dx + dy > 0;
}
