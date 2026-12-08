// Runs one clan in its own process. The runner starts it with read access to
// the clan file only, and the game seed. Protocol, one JSON object per line:
//   host -> runner: {"ready": true}            once the clan is loaded
//   runner -> host: {"turn": n, "view": View}
//   host -> runner: {"turn": n, "orders": Orders} or {"turn": n, "error": "..."}

import { LineReader } from "./lines.ts";
import { Rng } from "./rng.ts";
import type { Clan } from "./types.ts";

// stdout carries the protocol, so clan logging goes to stderr.
console.log = console.error;
console.info = console.error;

const encoder = new TextEncoder();
const send = async (msg: unknown) => {
  const bytes = encoder.encode(JSON.stringify(msg) + "\n");
  for (let n = 0; n < bytes.length;) n += await Deno.stdout.write(bytes.subarray(n));
};

// Math.random is seeded per game and seat, so a seed replays a game exactly.
const [path, seed] = Deno.args;
const rng = new Rng(Number(seed));
Math.random = () => rng.next();

const mod = await import(new URL(path, `file://${Deno.cwd()}/`).href);
const clan: Clan = mod.default;
if (typeof clan !== "function") {
  throw new Error(`${path} has no default export function`);
}
await send({ ready: true });

const lines = new LineReader(Deno.stdin.readable);
for (let line; (line = await lines.next()) !== null;) {
  if (!line.trim()) continue;
  const { turn, view } = JSON.parse(line);
  try {
    await send({ turn, orders: clan(view) });
  } catch (e) {
    await send({ turn, error: String(e instanceof Error ? e.stack : e) });
  }
}
