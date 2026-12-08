// Usage: deno task play [colonyA.ts] [colonyB.ts] [--seed N] [--watch] [--delay ms]
import process from "node:process";
import { pathToFileURL } from "node:url";
import { newGame, render, RULES, stateFor, step } from "./engine.ts";
import type { Colony, Orders } from "./types.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.indexOf(name);
const opt = (name: string, def: number) => (flag(name) >= 0 ? Number(args[flag(name) + 1]) : def);
const seed = opt("--seed", Math.floor(Math.random() * 1e9));
const delay = opt("--delay", 60);
const watch = flag("--watch") >= 0;
const files = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
while (files.length < 2) files.push("colonies/starter.ts");

// Each seat gets its own module instance (the query string defeats the import
// cache), so module-level memory is not shared when a colony plays itself.
const colonies: Colony[] = await Promise.all(
  files.map(async (f, seat) => {
    const url = pathToFileURL(f).href + "?seat=" + seat;
    return (await import(url)).default as Colony;
  }),
);

const g = newGame(seed);
const crashes = [0, 0];
const slow = [0, 0];

for (let t = 0; t < RULES.turns; t++) {
  const orders = colonies.map((colony, seat): Orders | null => {
    const state = stateFor(g, seat);
    state.turn = g.turn + 1;
    const start = performance.now();
    try {
      return colony(structuredClone(state));
    } catch (e) {
      if (crashes[seat]++ === 0) console.error(`seat ${seat} crashed on turn ${state.turn}:`, e);
      return null;
    } finally {
      if (performance.now() - start > 20) slow[seat]++;
    }
  });
  step(g, orders);
  if (watch) {
    const ants = [0, 1].map((o) => g.ants.filter((a) => a.owner === o).length);
    process.stdout.write("\x1b[H\x1b[2J" + render(g) + "\n");
    process.stdout.write(
      `turn ${g.turn}/${RULES.turns}   seed ${seed}\n` +
        files.map((f, s) => `\x1b[${s ? 34 : 31}m${f}\x1b[0m stock ${g.stock[s]} ants ${ants[s]}`).join("   ") + "\n",
    );
    await new Promise((r) => setTimeout(r, delay));
  }
}

console.log(`\nseed ${seed}, ${RULES.turns} turns`);
files.forEach((f, s) => {
  const l = g.log;
  console.log(
    `seat ${s} ${f}: score ${g.stock[s]}  ants ${g.ants.filter((a) => a.owner === s).length}` +
      `  hatched ${l.hatched[s]} died ${l.died[s]} banked ${l.banked[s]} stole ${l.stolen[s]}` +
      `  crashes ${crashes[s]} slow ${slow[s]}`,
  );
});
const [a, b] = g.stock;
console.log(a === b ? "draw" : `winner: seat ${a > b ? 0 : 1} (${files[a > b ? 0 : 1]})`);
