// A reference clan that goes for giant underpants. Behind the scenes only: it
// shows what giant underpants are worth to a clan that brings them home.
//
// It gathers as the starter clan does. When giant underpants lie on the
// ground and a convoy can bring them home before the game ends, it sends its
// nearest free gnome to carry them and two or three more as helpers, who walk
// next to the carrier and fight for it (see convoy.ts). It recruits more
// gnomes than the starter, so it can spare a convoy and keep gathering.

import type { Action, Orders, OwnGnome, State } from "../../engine/types.ts";
import { Board, Memory, planConvoy, untangle, VISION } from "./convoy.ts";

const RECRUIT_UP_TO = 7;
const LAST_RECRUIT_BEFORE_END = 60;
const RECRUIT_COST = 3;
const STALE_AFTER = 40;

const memory = new Memory();

/** The starter clan's gathering: the nearest pile that still needs a gnome, else exploring. */
export function gather(
  board: Board,
  gnomes: OwnGnome[],
  plans: Map<number, Action[]>,
) {
  const { state, memory, size } = { state: board.state, memory: board.memory, size: board.size };
  const headedFor = new Map<number, number>();
  const exploring: number[] = [];
  for (const g of gnomes) {
    const k = board.key(g);
    if (g.carrying) {
      plans.set(g.id, board.choices(k, board.homeDist));
      continue;
    }
    if (memory.piles.has(k)) {
      plans.set(g.id, ["pickup"]);
      headedFor.set(k, (headedFor.get(k) ?? 0) + 1);
      continue;
    }
    const fromHere = board.distances([k]);
    let target = -1, best = Infinity;
    for (const [p, underpants] of memory.piles) {
      const d = fromHere[p];
      if (d >= 0 && d < best && (headedFor.get(p) ?? 0) < underpants && !board.enemyAt.has(p)) {
        target = p;
        best = d;
      }
    }
    if (target >= 0) {
      headedFor.set(target, (headedFor.get(target) ?? 0) + 1);
    } else {
      for (let t = 0; t < size * size; t++) {
        const d = fromHere[t];
        const fresh = memory.seenAt[t] > 0 && state.turn - memory.seenAt[t] < STALE_AFTER;
        if (d <= 0 || d >= best || fresh) continue;
        const crowded = exploring.some((e) => board.apart(e, t) <= 2 * VISION);
        if (!crowded) {
          target = t;
          best = d;
        }
      }
      if (target >= 0) exploring.push(target);
    }
    plans.set(g.id, target >= 0 ? board.choices(k, board.distances([target])) : ["stay"]);
  }
}

export default function (state: State): Orders {
  memory.remember(state);
  const board = new Board(state, memory);

  const convoy = planConvoy(board);
  const plans = convoy.plans;
  const rest = state.gnomes.filter((g) => !convoy.members.has(g.id))
    .sort((a, b) => Number(b.carrying) - Number(a.carrying) || a.id - b.id);
  gather(board, rest, plans);

  // The convoy's locked moves first, then its other members, then everyone else.
  const order = [
    ...state.gnomes.filter((g) => convoy.locked.has(g.id)),
    ...state.gnomes.filter((g) => convoy.members.has(g.id) && !convoy.locked.has(g.id)),
    ...rest,
  ];
  const actions = untangle(board, order, plans, convoy.locked);

  const clanSize = state.gnomes.length + state.sleeping.length;
  const recruit = clanSize < RECRUIT_UP_TO &&
    state.turn <= state.turns - LAST_RECRUIT_BEFORE_END &&
    state.stashes[state.clan] >= RECRUIT_COST;
  return { actions, recruit };
}
