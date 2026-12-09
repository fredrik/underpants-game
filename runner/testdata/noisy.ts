// Logs, floods stderr and writes stray lines straight to stdout, then answers.
import type { Orders, State } from "../../engine/types.ts";

const junk = new TextEncoder().encode("x".repeat(1024 * 1024) + "\n");

export default function (state: State): Orders {
  console.log("hello from the burrow", state.turn);
  console.log(JSON.stringify({ turn: state.turn, orders: { recruit: "fake" } }));
  console.error("e".repeat(1024 * 1024));
  for (let i = 0; i < 4; i++) {
    try {
      Deno.stderr.writeSync(junk);
    } catch { /* ignore */ }
  }
  const stray = `not json\n{"turn": ${state.turn + 1}, "orders": {}}\n`;
  Deno.stdout.writeSync(new TextEncoder().encode(stray));
  return { actions: { 1: "west" } };
}
