// Streams a saved replay to the browser viewer on localhost.
//
//   deno task view [--pace MS] <replay.json>
//
// Options:
//   --pace MS       time between frames sent to a viewer (default 100)

import type { Replay } from "./engine/runner.ts";
import { GameFeed, serveGame } from "./engine/stream.ts";

const usage = "usage: deno task view [--pace MS] <replay.json>";

const files: string[] = [];
let pace: number | undefined;
for (let i = 0; i < Deno.args.length; i++) {
  const arg = Deno.args[i];
  if (arg === "--pace") pace = Number(Deno.args[++i]);
  else if (arg.startsWith("--")) {
    console.error(usage);
    Deno.exit(2);
  } else files.push(arg);
}
if (files.length !== 1 || (pace !== undefined && !(pace >= 0))) {
  console.error(usage);
  Deno.exit(2);
}

const { frames, ...header }: Replay = JSON.parse(await Deno.readTextFile(files[0]));
const url = await serveGame(header, GameFeed.fromReplay({ ...header, frames }), {
  ...(pace !== undefined && { paceMs: pace }),
});
console.log(`viewer: ${url}  (Ctrl-C to stop)`);
