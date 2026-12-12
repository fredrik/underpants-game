// How easy the hidden laundry is to guess without cracking it.
//
//   deno task baselines [--games N] [--start G]
//
// Behind the scenes only. Plays games of four starter clans on the server's
// maps and laundry, in this process, and records every basket in the drawing
// quarter, as a team would from the archive. Then, per rule:
//
// - Surface statistics: underpants per quarter, basket sizes, baskets per
//   batch and the gaps between batches. If these differ between rules, games
//   can be grouped by rule without looking at where baskets land.
// - Naive predictors, online within a game: "same spot as the last basket",
//   and "the last basket plus the last displacement" (also on the quarter as a
//   torus, as the walk wraps). A hit is a basket within 2 tiles (Chebyshev) of
//   the guess. "Next time = last time + last gap" is counted the same way.
// - Giant underpants within 2 tiles of the last basket before them.
// - Giant underpants timing: the spread of their turns, how many games share
//   a schedule, and how often the old standalone schedule (before giant
//   underpants followed the rule's turning points) would have named their turn
//   and quarter.
// - The cracked forecast: the rule's formula from the game number alone
//   (`basketTargets`, `giantEvents`), for comparison.

import { generateMap } from "../engine/map.ts";
import { DEFAULT_CONFIG } from "../engine/config.ts";
import { Game } from "../engine/game.ts";
import type { Laundry } from "../engine/laundry.ts";
import * as pattern from "../engine/pattern/laundry.ts";
import type { Orders, Pos, State } from "../engine/types.ts";

const args = new Map<string, string>();
for (let i = 0; i < Deno.args.length; i += 2) args.set(Deno.args[i], Deno.args[i + 1]);
const games = Number(args.get("--games") ?? 96);
const start = Number(args.get("--start") ?? 1000);
const config = structuredClone(DEFAULT_CONFIG);
const size = config.size;
const half = size / 2;

type Basket = Pos & { turn: number; underpants: number };
type Giant = Pos & { turn: number; quarter: number };
type Record = { game: number; rule: string; baskets: Basket[]; giants: Giant[] };

/**
 * The old standalone schedule of giant underpants, an arithmetic sequence from
 * the game number: turns 20 + 5 (g mod 7) + i (35 + 5 (g mod 5)), quarters
 * (g // 4 + i) mod 4. Kept here to measure that it no longer predicts them.
 */
function oldGiantSchedule(game: number): { turns: number[]; quarters: number[] } {
  const mod = (a: number, m: number) => ((a % m) + m) % m;
  const first = 20 + 5 * mod(game, 7), gap = 35 + 5 * mod(game, 5);
  const q = mod(Math.floor(game / 4), 4);
  return {
    turns: [0, 1, 2, 3].map((i) => first + i * gap),
    quarters: [0, 1, 2, 3].map((i) => (q + i) % 4),
  };
}

/** The copy of `p` in the drawing quarter. */
function toQuarter(p: Pos): Pos {
  return rotateBack(p, quarterOf(p));
}

/** The quarter `p` is in: the number of quarter turns that bring it back to the drawing quarter. */
function quarterOf(p: Pos): number {
  for (let q = 0; q < 4; q++) {
    const r = rotateBack(p, q);
    if (r.x < half && r.y < half) return q;
  }
  return 0;
}

function rotateBack(p: Pos, q: number): Pos {
  let { x, y } = p;
  for (let i = 0; i < q; i++) [x, y] = [y, size - 1 - x];
  return { x, y };
}

let copies = 0;
async function starter(): Promise<(s: State) => Orders> {
  const url = new URL(`../clans/starter.ts?copy=${copies++}`, import.meta.url).href;
  return (await import(url)).default;
}

async function play(game: number): Promise<Record> {
  const seed = (Math.imul(game + 1, 0x85ebca77) ^ 0x9e3779b1) >>> 0;
  const map = generateMap(seed, config);
  const inner = pattern.patternLaundry(map, config, seed, game);
  const rec: Record = { game, rule: pattern.ruleOf(game), baskets: [], giants: [] };
  const laundry: Laundry = {
    next(view) {
      const batch = inner.next(view);
      // Piles come spot by spot, each in quarter-turn order, so every fourth is one basket.
      for (let i = 0; i < batch.piles.length; i += 4) {
        const p = batch.piles[i];
        rec.baskets.push({ ...toQuarter(p), turn: view.turn, underpants: p.underpants });
      }
      for (const g of batch.giants) {
        rec.giants.push({ ...toQuarter(g), turn: view.turn, quarter: quarterOf(g) });
      }
      return batch;
    },
  };
  const g = new Game(map, config, seed, undefined, { laundry, game });
  const clans = await Promise.all([0, 1, 2, 3].map(starter));
  while (!g.over) g.step(clans.map((clan, c) => clan(g.state(c))));
  return rec;
}

const cheb = (a: Pos, b: Pos) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
/** The shortest signed difference on a ring of `m`. */
const wrap = (d: number, m: number) => {
  const r = ((d % m) + m) % m;
  return r > m / 2 ? r - m : r;
};
/** The torus guess hits if it does on a ring of the whole quarter or of the quarter inside its wall. */
const torusHit = (p2: Pos, p1: Pos, p: Pos) =>
  [half, half - 1].some((m) => {
    const guess = { x: p1.x + wrap(p1.x - p2.x, m), y: p1.y + wrap(p1.y - p2.y, m) };
    return Math.max(Math.abs(wrap(guess.x - p.x, m)), Math.abs(wrap(guess.y - p.y, m))) <= 2;
  });

const records: Record[] = [];
for (let game = start; game < start + games; game++) {
  records.push(await play(game));
  Deno.stderr.writeSync(new TextEncoder().encode(`\r${records.length}/${games} games`));
}
Deno.stderr.writeSync(new TextEncoder().encode("\n"));

const pct = (hits: number, n: number) => n === 0 ? "-" : `${Math.round((100 * hits) / n)}%`;
const rules = [...new Set(records.map((r) => r.rule))].sort();
const targets = (pattern as { basketTargets?: (g: number, size: number) => Pos[] }).basketTargets;

/** Turns as "min–max (mean)", with the mean of each of the four in order. */
const spread = (turns: number[]) => {
  if (turns.length === 0) return "-";
  const mean = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
  const nth = [0, 1, 2, 3].map((j) => mean(turns.filter((_, i) => i % 4 === j)));
  return `${Math.min(...turns)}–${Math.max(...turns)} (${nth.join(", ")})`;
};

const rows: string[][] = [];
for (const rule of rules) {
  const mine = records.filter((r) => r.rule === rule);
  let n = 0, last = 0, naive = 0, torus = 0, time = 0, timeN = 0, cracked = 0, crackedN = 0;
  let giantNear = 0, giantN = 0, oldTurn = 0, oldBoth = 0, giantCracked = 0;
  const giantTurns: number[] = [];
  const schedules = new Set<string>();
  const sizes = new Map<number, number>();
  const gaps = new Map<number, number>();
  let perBatch = 0, batches = 0, total = 0;
  for (const r of mine) {
    const b = r.baskets;
    total += b.reduce((s, x) => s + x.underpants, 0);
    for (const x of b) sizes.set(x.underpants, (sizes.get(x.underpants) ?? 0) + 1);
    const turns = [...new Set(b.map((x) => x.turn))];
    batches += turns.length;
    perBatch += b.length;
    for (let i = 1; i < turns.length; i++) {
      const gap = turns[i] - turns[i - 1];
      gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
      if (i >= 2) {
        timeN++;
        if (turns[i] === turns[i - 1] + (turns[i - 1] - turns[i - 2])) time++;
      }
    }
    for (let i = 2; i < b.length; i++) {
      const [p2, p1, p] = [b[i - 2], b[i - 1], b[i]];
      n++;
      if (cheb(p1, p) <= 2) last++;
      if (cheb({ x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y }, p) <= 2) naive++;
      if (torusHit(p2, p1, p)) torus++;
    }
    if (targets) {
      const plan = targets(r.game, size);
      b.forEach((x, i) => {
        if (i >= plan.length) return;
        crackedN++;
        if (cheb({ x: Math.round(plan[i].x), y: Math.round(plan[i].y) }, x) <= 2) cracked++;
      });
    }
    const old = oldGiantSchedule(r.game);
    const events = pattern.giantEvents(r.game, size);
    schedules.add(r.giants.map((gi) => gi.turn).join(","));
    for (const gi of r.giants) {
      giantTurns.push(gi.turn);
      const i = old.turns.indexOf(gi.turn);
      if (i >= 0) oldTurn++;
      if (i >= 0 && old.quarters[i] === gi.quarter) oldBoth++;
      const e = events.find((e) => e.turn === gi.turn && e.quarter === gi.quarter);
      if (e && cheb({ x: Math.round(e.aim.x), y: Math.round(e.aim.y) }, gi) <= 2) giantCracked++;
      const before = b.filter((x) => x.turn <= gi.turn).at(-1);
      if (!before) continue;
      giantN++;
      if (cheb(before, gi) <= 2) giantNear++;
    }
  }
  const dist = (m: Map<number, number>) =>
    [...m].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(" ");
  rows.push([
    rule,
    String(mine.length),
    (total / mine.length).toFixed(1),
    dist(sizes),
    (perBatch / batches).toFixed(2),
    dist(gaps),
    pct(last, n),
    pct(naive, n),
    pct(torus, n),
    pct(time, timeN),
    pct(giantNear, giantN),
    targets ? pct(cracked, crackedN) : "-",
    spread(giantTurns),
    `${schedules.size}/${mine.length}`,
    `${pct(oldTurn, giantTurns.length)} / ${pct(oldBoth, giantTurns.length)}`,
    pct(giantCracked, giantTurns.length),
  ]);
}

const header = [
  "rule",
  "games",
  "underpants",
  "basket sizes",
  "per batch",
  "gaps",
  "same spot",
  "naive",
  "naive torus",
  "naive time",
  "giant near last",
  "cracked",
  "giant turns (mean 1st–4th)",
  "giant schedules",
  "old formula: turn / and quarter",
  "giant cracked",
];
console.log(
  `${records.length} games from ${start}, four starters. Location hits: within 2 tiles.\n`,
);
console.log("| " + header.join(" | ") + " |");
console.log("|" + header.map(() => "---").join("|") + "|");
for (const r of rows) console.log("| " + r.join(" | ") + " |");
