// Busy for 400 ms on turn 2, quick on every other turn.
import type { Orders, State } from "../../engine/types.ts";

export default function (state: State): Orders {
  if (state.turn === 2) {
    const until = performance.now() + 400;
    while (performance.now() < until) { /* think */ }
  }
  return { recruit: false };
}
