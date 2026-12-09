// Plays one game: asks every clan for orders each turn, steps the engine and
// records what the engine was given, which is all a replay needs.

import { Game } from "../engine/game.ts";
import type {
  ClanTurn,
  Config,
  Frame,
  GameMap,
  Orders,
  Replay,
  State,
  TimeBudget,
} from "../engine/types.ts";

/** Whatever answers for a clan. `ClanRunner` is one; `localPlayer` is another. */
export type Player = {
  ask(state: State): Promise<ClanTurn>;
  close(): Promise<void>;
};

export type GameSetup = {
  seed: number;
  config: Config;
  budget: TimeBudget;
  map: GameMap;
  /** Team names, by clan. */
  teams: string[];
};

/**
 * Plays the game to the end and returns its replay. `onFrame` gets frame 0 and
 * then one frame per turn, as they happen. The caller closes the players.
 */
export async function playGame(
  setup: GameSetup,
  players: Player[],
  onFrame?: (frame: Frame) => void,
): Promise<Replay> {
  const { seed, config, budget, map, teams } = setup;
  if (players.length !== config.clans || teams.length !== config.clans) {
    throw new Error(`a game needs ${config.clans} clans`);
  }
  const game = new Game(map, config, seed);
  const turns: ClanTurn[][] = [];
  onFrame?.(game.frame());
  while (!game.over) {
    // The clans think at the same time, each on its own clock.
    const asked = await Promise.all(players.map((player, clan) => player.ask(game.state(clan))));
    game.step(asked.map((turn) => turn.orders));
    turns.push(asked);
    onFrame?.(game.frame());
  }
  return { version: 1, seed, config, budget, map, teams, turns };
}

/**
 * A clan function played in this process, with no sandbox and no time cap.
 * For tests and for trying clans out quickly; real games use `ClanRunner`.
 */
export function localPlayer(clan: (state: State) => Orders | Promise<Orders>): Player {
  return {
    async ask(state) {
      const started = performance.now();
      try {
        // Through JSON and back, as orders from a real clan process arrive.
        const orders = JSON.parse(JSON.stringify(await clan(state) ?? null));
        const ms = performance.now() - started;
        if (orders === null || typeof orders !== "object" || Array.isArray(orders)) {
          return { status: "invalid", orders: null, ms };
        }
        return { status: "ok", orders, ms };
      } catch {
        return { status: "crash", orders: null, ms: performance.now() - started };
      }
    },
    close: () => Promise.resolve(),
  };
}
