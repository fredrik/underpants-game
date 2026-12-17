// Measures the runner with a realistic state: the round trip of a trivial clan,
// the start-up time, and how soon `ask` returns after a timeout.
//   deno run --allow-read --allow-run runner/bench.ts

import { DEFAULT_BUDGET } from "../engine/config.ts";
import { Rng } from "../engine/rng.ts";
import type { State } from "../engine/types.ts";
import { ClanRunner } from "./clan_runner.ts";

const clan = (name: string) => new URL(`./testdata/${name}.ts`, import.meta.url).pathname;
const budget = { ...DEFAULT_BUDGET, bankMs: 1e9 };

function realisticState(turn: number): State {
  const rng = new Rng(turn);
  const pos = () => ({ x: rng.int(1, 46), y: rng.int(1, 46) });
  const carry = (carrying: boolean) => ({
    carrying,
    carried: carrying ? rng.int(1, 2) : 0,
    giant: false,
  });
  return {
    size: 48,
    turns: 300,
    clan: 0,
    carryCap: 2,
    burrows: [{ x: 5, y: 5 }, { x: 42, y: 5 }, { x: 42, y: 42 }, { x: 5, y: 42 }],
    game: 1,
    clans: ["a", "b", "c", "d"].map((name) => ({ id: "", name })),
    teams: ["a", "b", "c", "d"],
    turn,
    stashes: [14, 9, 22, 6],
    gnomes: Array.from({ length: 20 }, (_, id) => ({
      id,
      ...pos(),
      hp: rng.int(1, 3),
      ...carry(rng.next() < 0.5),
    })),
    sleeping: [{ id: 20, wakes: turn + 7 }, { id: 21, wakes: turn + 15 }],
    enemies: Array.from({ length: 30 }, (_, i) => ({
      clan: 1 + (i % 3),
      id: i,
      ...pos(),
      ...carry(rng.next() < 0.3),
    })),
    walls: Array.from({ length: 600 }, pos),
    underpants: Array.from({ length: 40 }, () => ({ ...pos(), underpants: rng.int(1, 6) })),
    giants: [{ id: 1, ...pos(), carrier: null }],
  };
}

function summary(label: string, ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(2);
  console.log(
    `${label}: n=${s.length} p50=${at(0.5)} p95=${at(0.95)} max=${s.at(-1)!.toFixed(2)} ms`,
  );
}

console.log(`state: ${JSON.stringify(realisticState(2)).length} bytes of JSON`);

// Round trip of a trivial clan, alone and with four clans thinking at once as in a game.
for (const clans of [1, 4]) {
  const runners = await Promise.all(
    Array.from({ length: clans }, () => ClanRunner.start(clan("steady"), { seed: 1, budget })),
  );
  const times: number[] = [];
  for (let turn = 1; turn <= 300; turn++) {
    const state = realisticState(turn);
    const answers = await Promise.all(runners.map((r) => r.ask(state)));
    for (const a of answers) {
      if (a.status !== "ok") throw new Error(`turn ${turn}: ${a.status}`);
      if (turn > 1) times.push(a.ms);
    }
  }
  await Promise.all(runners.map((r) => r.close()));
  summary(`round trip, ${clans} clan(s) at once, turns 2-300`, times);
}

// Start-up, from spawning to the ready line.
const starts: number[] = [];
for (let i = 0; i < 10; i++) {
  const t0 = performance.now();
  const r = await ClanRunner.start(clan("steady"), { seed: i, budget });
  starts.push(performance.now() - t0);
  await r.close();
}
summary("start until ready", starts);

// remember.ts loops forever on turn 3. Time the failed ask, then the restart
// the next ask waits for before its clock starts.
const afterTimeout: number[] = [];
const restartWait: number[] = [];
for (let i = 0; i < 10; i++) {
  const r = await ClanRunner.start(clan("remember"), { seed: i, budget });
  await r.ask(realisticState(1));
  await r.ask(realisticState(2));
  let t0 = performance.now();
  const failed = await r.ask(realisticState(3));
  afterTimeout.push(performance.now() - t0);
  if (failed.status !== "timeout") throw new Error(`expected a timeout, got ${failed.status}`);
  t0 = performance.now();
  const next = await r.ask(realisticState(4));
  restartWait.push(performance.now() - t0 - next.ms);
  await r.close();
}
summary(`ask returns after a timeout (cap ${budget.turnMs} ms)`, afterTimeout);
summary("next ask waits for the restart", restartWait);
