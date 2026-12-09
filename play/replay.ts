// Plays a replay back through the engine. The replay holds orders, not
// positions, so this is how the frames the viewers show are made.

import { Game } from "../engine/game.ts";
import type { Frame, Replay } from "../engine/types.ts";

/** Every frame of the game: frame 0 for the start, then one per turn. */
export function replayFrames(replay: Replay): Frame[] {
  const game = new Game(replay.map, replay.config, replay.seed);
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
