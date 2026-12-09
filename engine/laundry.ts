// Where laundry appears.
//
// Spots are drawn in one quarter of the map (the pinwheel quarter below) and
// turned into the other three, so every batch is the same for every seat.
// Which seat sits in which quarter does not matter: all four get the same.

import { AROUND, rotate } from "./geometry.ts";
import type { GameMap, LaundryConfig, Pile, Pos } from "./types.ts";
import type { Rng } from "./rng.ts";

/** A tile in the drawing quarter and how likely a basket is to land there. */
export type Spot = Pos & { weight: number };

/**
 * The quarter spots are drawn from: x < floor(size / 2) and y < ceil(size / 2).
 * Its four quarter turns cover every tile once, except the middle tile of an
 * odd-sized map, which turns into itself and never gets laundry.
 */
function inQuarter(p: Pos, size: number): boolean {
  return p.x < Math.floor(size / 2) && p.y < Math.ceil(size / 2);
}

/**
 * Every tile laundry can land on, with its weight. A spot is left out if it or
 * any of its turned copies is a wall, a burrow or next to a burrow (a basket
 * there would be delivered without a walk).
 */
export function laundrySpots(map: GameMap, settings: LaundryConfig): Spot[] {
  const { size } = map;
  const banned = new Set<number>();
  for (const b of map.burrows) {
    banned.add(b.y * size + b.x);
    for (const d of AROUND) banned.add((b.y + d.y) * size + b.x + d.x);
  }
  const open = (p: Pos) =>
    p.x >= 0 && p.y >= 0 && p.x < size && p.y < size && map.rows[p.y][p.x] !== "#" &&
    !banned.has(p.y * size + p.x);

  const mid = (size - 1) / 2;
  const spots: Spot[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = { x, y };
      if (!inQuarter(p, size)) continue;
      if (![0, 1, 2, 3].every((q) => open(rotate(p, size, q)))) continue;
      const dx = Math.abs(x - mid), dy = Math.abs(y - mid);
      const center = 1 - Math.max(dx, dy) / mid;
      const border = 1 - Math.min(dx, dy) / mid;
      const weight = 1 + settings.center * center ** settings.sharpness +
        settings.border * border ** settings.sharpness;
      spots.push({ x, y, weight });
    }
  }
  return spots;
}

/**
 * Draws `baskets` different spots by weight and puts a basket of `underpants` on
 * each, turned into all four quarters. Piles come spot by spot, each in
 * quarter-turn order.
 */
export function drawLaundry(
  spots: Spot[],
  size: number,
  baskets: number,
  underpants: number,
  rng: Rng,
): Pile[] {
  const left = spots.slice();
  const piles: Pile[] = [];
  for (let i = 0; i < baskets && left.length > 0 && underpants > 0; i++) {
    let total = 0;
    for (const s of left) total += s.weight;
    let r = rng.next() * total;
    let k = 0;
    while (k < left.length - 1 && r >= left[k].weight) r -= left[k++].weight;
    const [spot] = left.splice(k, 1);
    for (let q = 0; q < 4; q++) piles.push({ ...rotate(spot, size, q), underpants });
  }
  return piles;
}
