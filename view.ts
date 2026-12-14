// Plays a replay file back, in the terminal or in a browser.
//
//   deno task view replays/<seed>.json [--fps N] [--plain] [--serve] [--feedback]

import { feedback } from "./play/feedback.ts";
import { readReplay, replayFrames } from "./play/replay.ts";
import { summary } from "./play/summary.ts";
import { terminalMode, watchInTerminal } from "./play/watch.ts";
import { GameFeed, serveFeed } from "./viewer/stream.ts";

const USAGE = `usage: deno task view REPLAY [options]

  --fps N        turns per second in the terminal (default: 12)
  --plain        no colour
  --serve        show the game in a browser instead of the terminal
  --port N       the port for --serve (default: 8017)
  --feedback     print every clan's feedback figures as JSON and stop`;

function fail(message: string): never {
  console.error(message + "\n\n" + USAGE);
  Deno.exit(2);
}

let path: string | undefined;
const flags = new Map<string, string>();
const args = [...Deno.args];
while (args.length) {
  const arg = args.shift()!;
  if (arg === "--help" || arg === "-h") {
    console.log(USAGE);
    Deno.exit(0);
  } else if (["--plain", "--serve", "--feedback"].includes(arg)) {
    flags.set(arg, "yes");
  } else if (["--fps", "--port"].includes(arg)) {
    flags.set(arg, args.shift() ?? fail(`${arg} needs a value`));
  } else if (arg.startsWith("-") || path) {
    fail(`unexpected ${arg}`);
  } else {
    path = arg;
  }
}
if (!path) fail("which replay?");

const number = (flag: string, fallback: number) => {
  const value = flags.has(flag) ? Number(flags.get(flag)) : fallback;
  return Number.isFinite(value) && value > 0 ? value : fail(`${flag} needs a number`);
};

const replay = await readReplay(path).catch((error) => fail(String(error.message ?? error)));
let frames;
try {
  frames = replayFrames(replay);
} catch (error) {
  fail(String((error as Error).message ?? error));
}
const { map, teams, config } = replay;

if (flags.has("--feedback")) {
  console.log(JSON.stringify(feedback(replay, frames), null, 2));
} else if (flags.has("--serve")) {
  const feed = new GameFeed({ map, teams, config });
  for (const frame of frames) feed.push(frame);
  feed.end();
  const port = number("--port", 8017);
  serveFeed(feed, { port });
  console.log(`watch at http://127.0.0.1:${port}/  (Ctrl-C to stop)`);
} else {
  await watchInTerminal(
    { map, teams, turns: config.turns, maxHp: config.maxHp, giants: config.giant !== undefined },
    frames,
    {
      mode: terminalMode(flags.has("--plain")),
      fps: number("--fps", 12),
    },
  );
  console.log(`seed ${replay.seed}\n`);
  console.log(summary(feedback(replay, frames)));
}
