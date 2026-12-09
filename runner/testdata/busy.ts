// Busy for 300 ms on turn 1 and for 40 ms on every later turn.
import type { Orders, State } from "../../engine/types.ts";

export default function (state: State): Orders {
  const until = performance.now() + (state.turn === 1 ? 300 : 40);
  while (performance.now() < until) { /* think */ }
  return {};
}
