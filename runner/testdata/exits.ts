// Ends its own process on turn 2.
import type { Orders, State } from "../../engine/types.ts";

export default function (state: State): Orders {
  if (state.turn === 2) Deno.exit(3);
  return {};
}
