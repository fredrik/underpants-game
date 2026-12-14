// Where laundry appears.
//
// Spots are drawn in one quarter of the map (the pinwheel quarter below) and
// turned into the other three, so every batch is the same for every seat.
// Which seat sits in which quarter does not matter: all four get the same.

import { AROUND, rotate } from "./geometry.ts";
import type { Config, GameMap, GnomeRef, LaundryConfig, Pile, Pos } from "./types.ts";
import { Rng } from "./rng.ts";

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

// ---------------------------------------------------------------------------
// Laundry sources
// ---------------------------------------------------------------------------

/** What a laundry source may look at: the game as it stands at the Laundry step. */
export type LaundryView = {
  /** The turn just played, or 0 before turn 1. */
  turn: number;
  /** Every awake gnome on the map, by clan and then id. */
  gnomes: readonly (GnomeRef & Pos)[];
};

/**
 * What appears in one Laundry step. `piles` must already be the same in all four
 * quarters. `giants` are spots for new giant underpants, one at a time is fine:
 * fairness for giant underpants comes from rotating the quarter over the game.
 */
export type LaundryBatch = { piles: Pile[]; giants: Pos[] };

/** Decides where laundry appears. The engine asks it once before turn 1 and once every turn. */
export interface Laundry {
  next(view: LaundryView): LaundryBatch;
}

/** Makes the laundry for one game. `game` is the game's number. */
export type LaundryMaker = (map: GameMap, config: Config, seed: number, game: number) => Laundry;

/** Turns on which plain laundry brings giant underpants, one per quarter in turn. */
const PLAIN_GIANT_TURNS = [40, 100, 160, 220];

/**
 * Random laundry, weighted towards the middle and the borders between quarters,
 * as the config says. Giant underpants come on fixed turns at a random spot,
 * one quarter after another starting from a random one. This is the laundry of
 * local games; the server has its own.
 */
export const plainLaundry: LaundryMaker = (map, config, seed) => {
  // The basket draws come first from the seed, as they did before giant
  // underpants, so older replays play back the same.
  const root = new Rng(seed);
  const rng = root.fork();
  const giantRng = root.fork();
  const settings = config.laundry;
  const spots = laundrySpots(map, settings);
  const firstQuarter = giantRng.int(0, 3);
  return {
    next({ turn }) {
      const baskets = turn === 0
        ? settings.first
        : settings.every > 0 && turn % settings.every === 0
        ? settings.baskets
        : 0;
      const piles = baskets > 0
        ? drawLaundry(spots, map.size, baskets, settings.underpants, rng)
        : [];
      const giants: Pos[] = [];
      const i = PLAIN_GIANT_TURNS.indexOf(turn);
      if (config.giant && i >= 0 && spots.length > 0) {
        const spot = spots[giantRng.int(0, spots.length - 1)];
        giants.push(rotate(spot, map.size, firstQuarter + i));
      }
      return { piles, giants };
    },
  };
};
