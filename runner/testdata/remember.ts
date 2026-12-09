// Counts the turns it has played in module memory, and loops forever on turn 3.
// The count comes back as the one key of `actions`.
import type { Orders, State } from "../../engine/types.ts";

let played = 0;

export default function (state: State): Orders {
  if (state.turn === 3) { while (true) { /* think forever */ } }
  played++;
  return { actions: { [played]: "stay" } };
}
