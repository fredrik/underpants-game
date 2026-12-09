// A clan that gives no orders, so its gnomes stand still all game.
// A baseline to measure other clans against, and a seat filler.

import type { Orders } from "../engine/types.ts";

export default function (): Orders {
  return {};
}
