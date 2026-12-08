// Plays one 1v1 game locally.
//
//   deno task play [options] <clan-a.ts> <clan-b.ts>
//
// Options:
//   --seed N        map and laundry seed (default: random)
//   --turns N       game length (default 300)
//   --timeout MS    time per turn per clan (default 20)
//   --replay FILE   write the replay as JSON
//   --watch MS      draw the board in colour every turn, pausing MS between turns
//   --show          draw the board at the end
//   --view          stream the game live to a browser viewer on localhost
//   --pace MS       with --view, time between frames sent to a viewer (default 100)

import { type Game, render } from "./engine/game.ts";
import { replayHeader, runGame, snapshot } from "./engine/runner.ts";
import { GameFeed, serveGame } from "./engine/stream.ts";
import { renderFrame } from "./engine/terminal.ts";

const usage = "usage: deno task play [--seed N] [--turns N] [--timeout MS] " +
  "[--replay FILE] [--watch MS] [--show] [--view] [--pace MS] <clan-a.ts> <clan-b.ts>";

const flags: Record<string, string | true> = {};
const clans: string[] = [];
for (let i = 0; i < Deno.args.length; i++) {
  const arg = Deno.args[i];
  if (arg === "--show" || arg === "--view" || arg === "--help") flags[arg.slice(2)] = true;
  else if (arg.startsWith("--")) flags[arg.slice(2)] = Deno.args[++i] ?? "";
  else clans.push(arg);
}
if (flags.help || clans.length !== 2) {
  console.error(usage);
  Deno.exit(flags.help ? 0 : 2);
}

const num = (name: string): number | undefined => {
  if (flags[name] === undefined) return undefined;
  const n = Number(flags[name]);
  if (!Number.isFinite(n)) {
    console.error(`--${name} needs a number`);
    Deno.exit(2);
  }
  return n;
};

const seed = num("seed") ?? Math.floor(Math.random() * 2 ** 31);
const turns = num("turns");
const timeoutMs = num("timeout");
const watch = num("watch");
const pace = num("pace");
const paths = clans.map((c) => Deno.realPathSync(c));
let final: Game | undefined;
// With --view, the game is streamed as it is played.
let feed: GameFeed | undefined;
// With --watch, the colour renderer needs the same header object every frame.
let watchHeader: ReturnType<typeof replayHeader> | undefined;
const watchHistory: number[][] = [];

const result = await runGame(
  paths,
  { seed, ...(turns !== undefined && { turns }) },
  {
    ...(timeoutMs !== undefined && { timeoutMs }),
    onTurn: async (game) => {
      final = game;
      if (flags.view) {
        if (!feed) {
          feed = new GameFeed();
          const url = await serveGame(replayHeader(game, paths), feed, {
            ...(pace !== undefined && { paceMs: pace }),
          });
          console.log(`viewer: ${url}  (Ctrl-C to stop)`);
        }
        feed.push(snapshot(game));
      }
      if (watch === undefined) return;
      watchHeader ??= replayHeader(game, paths);
      watchHistory.push([...game.stashes]);
      const frame = renderFrame(watchHeader, snapshot(game), { history: watchHistory });
      console.log(`\x1b[H${frame}\x1b[J`);
      await new Promise((r) => setTimeout(r, watch));
    },
  },
);

if (flags.show && final) console.log(render(final));

console.log(`seed ${seed}`);
result.clans.forEach((c, i) => {
  const s = result.stats[i];
  console.log(
    `${"ab"[i]}  ${String(result.scores[i]).padStart(4)}  ${c}\n` +
      `   recruits ${s.recruits}, delivered ${s.delivered}, stole ${s.stolen}, ` +
      `raided ${s.raided}, gnomes lost ${s.gnomesLost}, ` +
      `timeouts ${s.timeouts}, crashes ${s.crashes}`,
  );
});
console.log(
  result.winner === null
    ? "tie"
    : `winner: ${"ab"[result.winner]} (${result.clans[result.winner]})`,
);

if (typeof flags.replay === "string" && flags.replay) {
  await Deno.writeTextFile(flags.replay, JSON.stringify(result.replay));
  console.log(`replay written to ${flags.replay}`);
}

feed?.finish({ scores: result.scores, winner: result.winner, stats: result.stats });
