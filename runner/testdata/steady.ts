// Sends every gnome north and recruits on even turns.
import type { Orders, State } from "../../engine/types.ts";

export default function (state: State): Orders {
  const actions: Orders["actions"] = {};
  for (const g of state.gnomes) actions[g.id] = "north";
  return { actions, recruit: state.turn % 2 === 0 };
}
