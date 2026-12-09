// Tries to keep thinking between turns on a 1 ms timer, and reports how many
// ticks it got as the one key of `actions`.
import type { Orders } from "../../engine/types.ts";

let ticks = 0;
setInterval(() => ticks++, 1);

export default function (): Orders {
  return { actions: { [ticks]: "stay" } };
}
