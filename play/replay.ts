// Plays a replay back through the engine. The replay holds orders, not
// positions, so this is how the frames the viewers show are made.

import { Game } from "../engine/game.ts";
import { type LaundryMaker, plainLaundry } from "../engine/laundry.ts";
import type { Frame, Replay } from "../engine/types.ts";

export type PlaybackOptions = {
  /**
   * The laundry for replays with `laundry: "pattern"`. Only the server has it;
   * without it such a replay cannot be played back and `replayGame` throws.
   */
  patternLaundry?: LaundryMaker;
};

/**
 * The game a replay was played as, set up at its start: the same map, seed,
 * game number, team names and laundry. Replays from before game numbers and
 * laundry kinds play back as game 0 with plain laundry.
 */
export function replayGame(replay: Replay, options: PlaybackOptions = {}): Game {
  const number = replay.game ?? 0;
  const kind = replay.laundry ?? "plain";
  let make: LaundryMaker;
  if (kind === "plain") {
    make = plainLaundry;
  } else if (kind === "pattern") {
    if (!options.patternLaundry) {
      throw new Error(
        `game ${number} was played with the server's own laundry, which only the server can play back`,
      );
    }
    make = options.patternLaundry;
  } else {
    throw new Error(`unknown laundry "${kind}" in the replay`);
  }
  return new Game(replay.map, replay.config, replay.seed, undefined, {
    laundry: make(replay.map, replay.config, replay.seed, number),
    game: number,
    teams: replay.teams,
    clans: replay.clans,
  });
}

/** Every frame of the game: frame 0 for the start, then one per turn. */
export function replayFrames(replay: Replay, options: PlaybackOptions = {}): Frame[] {
  const game = replayGame(replay, options);
  const frames = [game.frame()];
  for (const turn of replay.turns) {
    game.step(turn.map((clan) => clan.orders));
    frames.push(game.frame());
  }
  return frames;
}

export async function readReplay(path: string): Promise<Replay> {
  const replay = JSON.parse(await Deno.readTextFile(path));
  if (replay?.version !== 1) throw new Error(`${path} is not a version 1 replay`);
  return replay;
}

export async function writeReplay(path: string, replay: Replay): Promise<void> {
  const slash = path.lastIndexOf("/");
  if (slash > 0) await Deno.mkdir(path.slice(0, slash), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify(replay));
}
