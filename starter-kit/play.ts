// Plays one game between clan files, each in its own sandboxed process.
//
//   deno task play [clan.ts ...] [--seed N] [--out replay.json] [--watch] [--serve]
//
// Seats left empty are filled with the starter clan.

import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "./engine/config.ts";
import { generateMap } from "./engine/map.ts";
import type { Frame } from "./engine/types.ts";
import { feedback } from "./play/feedback.ts";
import { playGame } from "./play/play_game.ts";
import { writeReplay } from "./play/replay.ts";
import { summary } from "./play/summary.ts";
import { terminalMode, watchInTerminal } from "./play/watch.ts";
import { ClanRunner } from "./runner/clan_runner.ts";
import { GameFeed, serveFeed } from "./viewer/stream.ts";

const STARTER = new URL("./clans/starter.ts", import.meta.url).pathname;

const USAGE = `usage: deno task play [clan.ts ...] [options]

  --seed N       the seed for the map and the laundry (default: random)
  --out FILE     where the replay goes (default: replays/<seed>.json)
  --watch        play the game back in the terminal afterwards
  --fps N        turns per second for --watch (default: 12)
  --plain        no colour in --watch
  --serve        show the game in a browser as it is played
  --port N       the port for --serve (default: 8017)

Up to ${DEFAULT_CONFIG.clans} clan files. Empty seats are filled with clans/starter.ts.`;

function fail(message: string): never {
  console.error(message + "\n\n" + USAGE);
  Deno.exit(2);
}

const files: string[] = [];
const flags = new Map<string, string>();
const args = [...Deno.args];
while (args.length) {
  const arg = args.shift()!;
  if (arg === "--help" || arg === "-h") {
    console.log(USAGE);
    Deno.exit(0);
  } else if (["--watch", "--plain", "--serve"].includes(arg)) {
    flags.set(arg, "yes");
  } else if (["--seed", "--out", "--fps", "--port"].includes(arg)) {
    flags.set(arg, args.shift() ?? fail(`${arg} needs a value`));
  } else if (arg.startsWith("-")) {
    fail(`unknown option ${arg}`);
  } else {
    files.push(arg);
  }
}

const number = (flag: string, fallback: number) => {
  const value = flags.has(flag) ? Number(flags.get(flag)) : fallback;
  return Number.isFinite(value) && value >= 0 ? value : fail(`${flag} needs a number`);
};

const config = DEFAULT_CONFIG;
if (files.length > config.clans) fail(`at most ${config.clans} clans play a game`);
while (files.length < config.clans) files.push(STARTER);
for (const file of files) {
  try {
    await Deno.stat(file);
  } catch {
    fail(`no clan file at ${file}`);
  }
}

// A team is known by its file's name, never its path. Clans sharing a file get numbered.
const teams = files.map((file, seat) => {
  const name = file.split("/").pop()!.replace(/\.ts$/, "");
  const same = files.filter((other) => other === file).length;
  return same > 1 ? `${name} ${files.slice(0, seat + 1).filter((f) => f === file).length}` : name;
});

const seed = Math.floor(number("--seed", Math.floor(Math.random() * 1_000_000)));
const out = flags.get("--out") ?? `replays/${seed}.json`;
const budget = DEFAULT_BUDGET;
const map = generateMap(seed, config);

let feed: GameFeed | undefined;
if (flags.has("--serve")) {
  feed = new GameFeed({ map, teams, config });
  const port = number("--port", 8017);
  serveFeed(feed, { port });
  console.log(`watch at http://127.0.0.1:${port}/  (Ctrl-C to stop)`);
}

const players = await Promise.all(files.map((file) => ClanRunner.start(file, { seed, budget })));
const frames: Frame[] = [];
const started = performance.now();
let replay;
try {
  replay = await playGame({ seed, config, budget, map, teams }, players, (frame) => {
    frames.push(frame);
    feed?.push(frame);
  });
} finally {
  await Promise.all(players.map((player) => player.close()));
}
feed?.end();
const seconds = ((performance.now() - started) / 1000).toFixed(1);
await writeReplay(out, replay);

if (flags.has("--watch")) {
  await watchInTerminal(
    { map, teams, turns: config.turns, maxHp: config.maxHp, giants: config.giant !== undefined },
    frames,
    {
      mode: terminalMode(flags.has("--plain")),
      fps: number("--fps", 12) || 12,
    },
  );
}

console.log(`seed ${seed}, ${config.turns} turns in ${seconds} s, replay in ${out}\n`);
console.log(summary(feedback(replay, frames)));
