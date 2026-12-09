// Fills the heap on turn 2 until it runs out.
import type { Orders, State } from "../../engine/types.ts";

const hoard: unknown[] = [];

export default function (state: State): Orders {
  if (state.turn === 2) {
    while (true) {
      hoard.push({
        underpants: [hoard.length, hoard.length + 1],
        name: "underpants" + hoard.length,
      });
    }
  }
  return {};
}
