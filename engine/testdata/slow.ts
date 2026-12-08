// Busy-waits past the turn deadline after the first turn.
import type { Clan } from "../types.ts";

const turn: Clan = (view) => {
  const until = performance.now() + (view.turn > 1 ? 60 : 0);
  while (performance.now() < until) { /* think hard */ }
  return { moves: {} };
};

export default turn;
