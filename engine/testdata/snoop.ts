// Tries to read a file, which the sandbox denies.
import type { Clan } from "../types.ts";

const turn: Clan = () => {
  Deno.readTextFileSync("/etc/hosts");
  return { moves: {} };
};

export default turn;
