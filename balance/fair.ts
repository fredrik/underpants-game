// Makes any clan play the same from every seat, for measuring the game's own
// fairness. The clan always sees the game as clan 0 does: the state is turned
// so its burrow is where clan 0's is, clans are renumbered from its own, and
// lists come in the order clan 0 would get them. Its moves are turned back.
//
// Four copies of a fair clan play one game four times over, once from each
// seat, so any difference in their results comes from the game, not the clan.
//
// The clan to wrap comes in this module's URL: `fair.ts?inner=<url>`. It is
// loaded with the same query, so each game gets a fresh copy of its memory.

import { rotate, rotateDirection } from "../engine/geometry.ts";
import type { Action, Direction, Orders, Pos, State } from "../engine/types.ts";

const self = new URL(import.meta.url);
const inner = self.searchParams.get("inner");
if (!inner) throw new Error("fair.ts needs ?inner=<clan url>");
const innerUrl = new URL(inner);
for (const [k, v] of self.searchParams) if (k !== "inner") innerUrl.searchParams.set(k, v);
const clan: (state: State) => Orders | Promise<Orders> = (await import(innerUrl.href)).default;

const DIRECTIONS = new Set(["north", "east", "south", "west"]);

/** By-clan lists start from the clan's own entry. */
function fromSeat<T>(list: T[], seat: number): T[] {
  return list.map((_, k) => list[(k + seat) % list.length]);
}

function byReadingOrder(a: Pos, b: Pos): number {
  return a.y - b.y || a.x - b.x;
}

export default async function fair(state: State): Promise<Orders> {
  const seat = state.clan;
  const n = state.burrows.length;
  const turn = <T extends Pos>(p: T): T => ({ ...p, ...rotate(p, state.size, -seat) });
  const renumber = (c: number) => (c - seat + n) % n;

  const seen: State = {
    ...state,
    clan: 0,
    burrows: fromSeat(state.burrows, seat).map(turn),
    clans: fromSeat(state.clans, seat),
    teams: fromSeat(state.teams, seat),
    stashes: fromSeat(state.stashes, seat),
    gnomes: state.gnomes.map(turn),
    enemies: state.enemies.map((e) => ({ ...turn(e), clan: renumber(e.clan) })).sort(
      byReadingOrder,
    ),
    walls: state.walls.map(turn).sort(byReadingOrder),
    underpants: state.underpants.map(turn).sort(byReadingOrder),
    giants: state.giants.map((g) => ({
      ...turn(g),
      carrier: g.carrier && { clan: renumber(g.carrier.clan), id: g.carrier.id },
    })),
  };

  const orders = await clan(seen);
  if (!orders || typeof orders !== "object" || !orders.actions) return orders;
  const actions: Record<number, Action> = {};
  for (const [id, a] of Object.entries(orders.actions)) {
    actions[Number(id)] = DIRECTIONS.has(a) ? rotateDirection(a as Direction, seat) : a;
  }
  return { ...orders, actions };
}
