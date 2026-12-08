// Watches a streamed game in the terminal, in colour.
//
//   deno task watch [URL]
//
// URL is the viewer address printed by `play --view` or `view`
// (default http://127.0.0.1:8000/).

import { LineReader } from "./engine/lines.ts";
import type { Frame, ReplayHeader } from "./engine/runner.ts";
import type { GameEnd } from "./engine/stream.ts";
import { renderFrame } from "./engine/terminal.ts";

const base = Deno.args[0] ?? "http://127.0.0.1:8000/";
const res = await fetch(new URL("events", base.endsWith("/") ? base : base + "/"));
if (!res.ok || !res.body) {
  console.error(`could not connect to ${base}: ${res.status}`);
  Deno.exit(1);
}

const write = (s: string) => Deno.stdout.writeSync(new TextEncoder().encode(s));
const restore = () => write("\x1b[?25h\n");
Deno.addSignalListener("SIGINT", () => {
  restore();
  Deno.exit(130);
});
write("\x1b[?25l\x1b[2J"); // hide the cursor, clear once

let header: ReplayHeader | undefined;
const history: number[][] = [];
const lines = new LineReader(res.body);
let event = "message";
for (let line; (line = await lines.next()) !== null;) {
  if (line.startsWith("event:")) event = line.slice(6).trim();
  else if (line.startsWith("data:")) {
    const data = JSON.parse(line.slice(5));
    if (event === "start") header = data;
    else if (event === "frame" && header) {
      const frame: Frame = data;
      history.push(frame.stashes);
      write(`\x1b[H${renderFrame(header, frame, { history })}\x1b[J`);
    } else if (event === "end") {
      const end: GameEnd = data;
      const names = (header?.clans ?? []).map((c) => c.split("/").at(-1));
      write(
        `\n\n${
          end.winner === null ? "tie" : `${names[end.winner] ?? `clan ${end.winner}`} wins`
        }  (${end.scores.join(" : ")})`,
      );
      break;
    }
  } else if (line === "") event = "message";
}
restore();
Deno.exit(0);
