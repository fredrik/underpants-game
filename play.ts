// Play one 1v1 game in the terminal.
//   deno run --allow-read play.ts [clanA.ts] [clanB.ts] [--seed N] [--delay MS] [--quiet]
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { type ClanFactory, CONFIG, newGame, type Orders, over, step, viewFor } from "./engine.ts";
import { DUEL } from "./maps.ts";

const args = parseArgs(Deno.args, { string: ["seed", "delay"], boolean: ["quiet"] });
const paths = args._.length ? args._.map(String) : ["clans/gatherer.ts", "clans/raider.ts"];
const seed = Number(args.seed ?? Date.now() % 100000);
const delay = Number(args.delay ?? 60);

const factories: ClanFactory[] = await Promise.all(
  paths.map(async (p) => (await import(new URL(p, `file://${Deno.cwd()}/`).href)).default),
);
const clans = factories.map((f) => f());
const g = newGame(DUEL, seed);

const COLORS = ["\x1b[38;5;33m", "\x1b[38;5;202m"];
const RESET = "\x1b[0m", DIM = "\x1b[2m", BOLD = "\x1b[1m";

function render() {
  const lines: string[] = [];
  for (let y = 0; y < g.height; y++) {
    let line = "";
    for (let x = 0; x < g.width; x++) {
      const i = y * g.width + x;
      const gnome = g.gnomes.find((n) => n.alive && n.x === x && n.y === y);
      const b = g.burrows.findIndex((p) => p.x === x && p.y === y);
      if (gnome) line += COLORS[gnome.clan] + BOLD + (gnome.carrying ? "@" : "g") + RESET + " ";
      else if (b >= 0) line += COLORS[b] + "▣" + RESET + " ";
      else if (g.walls[i]) line += DIM + "█" + "█" + RESET;
      else if (g.pants[i]) line += "\x1b[38;5;226m" + (g.pants[i] > 9 ? "+" : g.pants[i]) + RESET + " ";
      else line += DIM + "·" + RESET + " ";
    }
    lines.push(line);
  }
  const status = g.burrows.map((_, c) => {
    const n = g.gnomes.filter((m) => m.alive && m.clan === c).length;
    return `${COLORS[c]}${BOLD}${paths[c]}${RESET} stash ${g.stashes[c]}  gnomes ${n}`;
  }).join("   ");
  const log = g.log.slice(-3).join("\n");
  return `\x1b[H\x1b[2J turn ${g.turn}/${CONFIG.turns}  seed ${seed}\n ${status}\n${lines.join("\n")}\n${log}\n` +
    `${DIM}g gnome  @ carrying  ▣ burrow  digits underpants${RESET}`;
}

while (!over(g)) {
  const orders: (Orders | null)[] = clans.map((clan, c) => {
    try {
      return clan(viewFor(g, c));
    } catch (e) {
      g.log.push(`t${g.turn} clan ${c} crashed: ${e}`);
      return null;
    }
  });
  step(g, orders);
  if (!args.quiet) {
    console.log(render());
    await new Promise((r) => setTimeout(r, delay));
  }
}

const ranked = g.stashes.map((s, c) => ({ s, c })).sort((a, b) => b.s - a.s);
console.log(`\nFinal (seed ${seed}):`);
for (const { s, c } of ranked) console.log(`  ${paths[c]}: ${s}`);
console.log(ranked[0].s === ranked[1].s ? "Draw." : `Winner: ${paths[ranked[0].c]}`);
