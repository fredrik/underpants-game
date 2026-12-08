// Eyeball the colour renderer: plays a short in-process game with random
// orders and draws each frame from replay-shaped data, as a viewer would.
//
//   deno run engine/terminal_demo.ts [turns] [fps]
//
// Set COLORTERM=truecolor for 24-bit colour, NO_COLOR=1 for the plain board.

import { Game } from "./game.ts";
import { Rng } from "./rng.ts";
import { type Frame, replayHeader, snapshot } from "./runner.ts";
import { renderFrame } from "./terminal.ts";
import type { Dir, Orders } from "./types.ts";

const turns = Number(Deno.args[0] ?? 120);
const fps = Number(Deno.args[1] ?? 20);
const game = new Game({ seed: 7, turns });
const rng = new Rng(99); // own stream, so the game's laundry is unaffected
const dirs: Dir[] = ["N", "E", "S", "W", "stay"];

const header = replayHeader(game, ["clans/wanderer.ts", "clans/drifter.ts"]);

const history: number[][] = [];
const draw = async (frame: Frame) => {
  history.push(frame.stashes);
  console.log(`\x1b[H\x1b[2J${renderFrame(header, frame, { history })}`);
  if (fps > 0) await new Promise((r) => setTimeout(r, 1000 / fps));
};

await draw(snapshot(game));
while (!game.over) {
  const orders: Orders[] = Array.from({ length: game.clans }, (_, clan) => {
    const moves: Record<number, Dir> = {};
    for (const g of game.gnomes) if (g.clan === clan) moves[g.id] = dirs[rng.int(0, 4)];
    return { moves, recruit: rng.int(0, 9) === 0 };
  });
  game.step(orders);
  await draw(snapshot(game));
}
