// Throws on odd turns.
import type { Clan } from "../types.ts";

const turn: Clan = (view) => {
  if (view.turn % 2) throw new Error("boom");
  return { moves: {} };
};

export default turn;
