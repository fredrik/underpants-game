// Throws on turn 2, and counts the turns it has played as the one key of `actions`.
import type { Orders, State } from "../../engine/types.ts";

let played = 0;

export default function (state: State): Orders {
  played++;
  if (state.turn === 2) throw new Error("the gnomes are confused");
  if (state.turn === 3) return Promise.reject(new Error("still confused")) as never;
  return { actions: { [played]: "stay" } };
}
