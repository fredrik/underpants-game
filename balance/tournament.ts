// Plays one game for the balance harness and adds results up.
//
// Behind the scenes only: the harness plays with the server's hidden pattern,
// so it never goes in the starter kit. Games run in this process with no
// sandbox and no time cap, so a clan's speed is measured but not enforced.

import { DEFAULT_CONFIG } from "../engine/config.ts";
import { Game } from "../engine/game.ts";
import { generateMap } from "../engine/map.ts";
import { plainLaundry } from "../engine/laundry.ts";
import { patternLaundry, ruleOf } from "../engine/pattern/laundry.ts";
import { patternMap } from "../engine/pattern/maps.ts";
import type { Config, Orders, Pos, State } from "../engine/types.ts";

/** Everything that decides one game. Plain data, so it can be sent to a worker. */
export type Job = {
  /** The game's number. */
  game: number;
  seed: number;
  /** Clan module URLs, by seat. */
  clans: string[];
  /** Clan names, by seat, as the clans see them and the report shows them. */
  names: string[];
  laundry: "plain" | "pattern";
  map: "plain" | "pattern";
  config: Config;
};

export type SeatResult = {
  name: string;
  seat: number;
  stash: number;
  points: number;
  /** Underpants delivered, giant underpants not included. */
  delivered: number;
  giantsDelivered: number;
  knockoutsGiven: number;
  /** Mean and worst thinking time per turn, in ms. */
  msMean: number;
  msMax: number;
  /** Turns the clan's function threw. */
  crashes: number;
};

export type GameResult = {
  game: number;
  seed: number;
  /** The laundry rule, or "plain". */
  rule: string;
  /** The seat whose quarter got the first giant underpants, or -1. */
  firstGiantSeat: number;
  seats: SeatResult[];
};

type Clan = (state: State) => Orders | Promise<Orders>;

/** Plays one game to the end. Each clan module is loaded fresh, so no memory leaks between games. */
export async function playJob(job: Job): Promise<GameResult> {
  // A fresh module for every game and seat, so no two clans share memory.
  const clans: Clan[] = await Promise.all(job.clans.map(async (url, seat) => {
    const fresh = new URL(url);
    fresh.searchParams.set("seat", String(seat));
    fresh.searchParams.set("game", String(job.game));
    fresh.searchParams.set("seed", String(job.seed));
    return (await import(fresh.href)).default;
  }));
  const config = job.config;
  const map = job.map === "pattern" ? patternMap(job.game, config) : generateMap(job.seed, config);
  const laundry = job.laundry === "pattern"
    ? patternLaundry(map, config, job.seed, job.game)
    : plainLaundry(map, config, job.seed, job.game);
  const game = new Game(map, config, job.seed, undefined, {
    laundry,
    game: job.game,
    teams: job.names,
  });

  const n = clans.length;
  const delivered = new Array(n).fill(0);
  const giants = new Array(n).fill(0);
  const knockouts = new Array(n).fill(0);
  const msSum = new Array(n).fill(0);
  const msMax = new Array(n).fill(0);
  const crashes = new Array(n).fill(0);
  let firstGiant: Pos | null = null;

  while (!game.over) {
    const orders = await Promise.all(clans.map(async (clan, c) => {
      const state = game.state(c);
      const started = performance.now();
      try {
        // Through JSON and back, as orders from a real clan process arrive.
        return JSON.parse(JSON.stringify(await clan(state) ?? null));
      } catch {
        crashes[c]++;
        return null;
      } finally {
        const ms = performance.now() - started;
        msSum[c] += ms;
        msMax[c] = Math.max(msMax[c], ms);
      }
    }));
    for (const e of game.step(orders)) {
      if (e.type === "deliver") {
        if (e.giant) giants[e.clan]++;
        else delivered[e.clan] += e.count;
      } else if (e.type === "knockout") {
        for (const by of e.by) knockouts[by]++;
      } else if (e.type === "giant" && !firstGiant) {
        firstGiant = { x: e.x, y: e.y };
      }
    }
  }

  const points = rankPoints(game.stashes);
  return {
    game: job.game,
    seed: job.seed,
    rule: job.laundry === "pattern" ? ruleOf(job.game) : "plain",
    firstGiantSeat: firstGiant ? nearestBurrow(firstGiant, map.burrows) : -1,
    seats: clans.map((_, c) => ({
      name: job.names[c],
      seat: c,
      stash: game.stashes[c],
      points: points[c],
      delivered: delivered[c],
      giantsDelivered: giants[c],
      knockoutsGiven: knockouts[c],
      msMean: msSum[c] / config.turns,
      msMax: msMax[c],
      crashes: crashes[c],
    })),
  };
}

/** 3, 2, 1 and 0 by rank; clans level on stash share the points of the places they fill. */
export function rankPoints(stashes: number[]): number[] {
  const order = stashes.map((s, c) => ({ s, c })).sort((a, b) => b.s - a.s);
  const points = new Array(stashes.length).fill(0);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j < order.length && order[j].s === order[i].s) j++;
    let sum = 0;
    for (let k = i; k < j; k++) sum += Math.max(0, 3 - k);
    for (let k = i; k < j; k++) points[order[k].c] = sum / (j - i);
    i = j;
  }
  return points;
}

function nearestBurrow(p: Pos, burrows: Pos[]): number {
  let best = 0, bestD = Infinity;
  burrows.forEach((b, c) => {
    const d = Math.abs(b.x - p.x) + Math.abs(b.y - p.y);
    if (d < bestD) [best, bestD] = [c, d];
  });
  return best;
}

/** The settings a balance run may change. */
export type ConfigOverrides = { giantValue?: number; helpers?: number; noGiants?: boolean };

export function configWith(o: ConfigOverrides): Config {
  const config: Config = structuredClone(DEFAULT_CONFIG);
  if (o.noGiants) delete config.giant;
  else {
    config.giant = {
      value: o.giantValue ?? config.giant!.value,
      helpers: o.helpers ?? config.giant!.helpers,
    };
  }
  return config;
}

// ---------------------------------------------------------------------------
// Adding up
// ---------------------------------------------------------------------------

export type Stat = { n: number; mean: number; se: number };

export function stat(values: number[]): Stat {
  const n = values.length;
  if (n === 0) return { n, mean: NaN, se: NaN };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? values.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean, se: Math.sqrt(variance / n) };
}

function fmt(s: Stat, digits = 2): string {
  return Number.isNaN(s.mean) ? "-" : `${s.mean.toFixed(digits)} ±${s.se.toFixed(digits)}`;
}

function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r: string[]) =>
    r.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ");
  return [line(header), widths.map((w) => "-".repeat(w)).join("  "), ...rows.map(line)].join("\n");
}

/** A readable report: per clan, per seat, per rule, and the first giant underpants' seat. */
export function report(results: GameResult[]): string {
  const seats = results.flatMap((r) =>
    r.seats.map((s) => ({ ...s, rule: r.rule, first: r.firstGiantSeat }))
  );
  const names = [...new Set(seats.map((s) => s.name))];
  const rules = [...new Set(results.map((r) => r.rule))].sort();
  const pick = (
    f: (s: (typeof seats)[number]) => boolean,
    v: (s: (typeof seats)[number]) => number,
  ) => stat(seats.filter(f).map(v));

  const out: string[] = [];
  out.push(`${results.length} games. Means with standard errors; points are 3, 2, 1, 0 by rank.\n`);

  out.push("Per clan");
  out.push(table(
    [
      "clan",
      "games",
      "points",
      "stash",
      "delivered",
      "giants",
      "knockouts",
      "ms/turn",
      "max ms",
      "crashes",
    ],
    names.map((name) => {
      const mine = seats.filter((s) => s.name === name);
      const of = (v: (s: (typeof seats)[number]) => number) => stat(mine.map(v));
      return [
        name,
        String(mine.length),
        fmt(of((s) => s.points)),
        fmt(of((s) => s.stash), 1),
        fmt(of((s) => s.delivered), 1),
        fmt(of((s) => s.giantsDelivered)),
        fmt(of((s) => s.knockoutsGiven), 1),
        of((s) => s.msMean).mean.toFixed(2),
        Math.max(...mine.map((s) => s.msMax)).toFixed(1),
        String(mine.reduce((a, s) => a + s.crashes, 0)),
      ];
    }),
  ));

  out.push("\nPoints per seat (all clans)");
  out.push(table(
    ["seat", "points", "stash"],
    [0, 1, 2, 3].map((seat) => [
      String(seat),
      fmt(pick((s) => s.seat === seat, (s) => s.points)),
      fmt(pick((s) => s.seat === seat, (s) => s.stash), 1),
    ]),
  ));

  if (rules.length > 1 || rules[0] !== "plain") {
    out.push("\nPoints per laundry rule");
    out.push(table(
      ["clan", ...rules],
      names.map((name) => [
        name,
        ...rules.map((rule) =>
          fmt(pick((s) => s.name === name && s.rule === rule, (s) => s.points))
        ),
      ]),
    ));
    out.push("\nStash per laundry rule (all clans)");
    out.push(table(
      ["", ...rules],
      [["stash", ...rules.map((rule) => fmt(pick((s) => s.rule === rule, (s) => s.stash), 1))]],
    ));
  }

  if (results.some((r) => r.firstGiantSeat >= 0)) {
    out.push("\nFirst giant underpants in your quarter?");
    out.push(table(
      ["", "points", "stash"],
      [
        [
          "yes",
          fmt(pick((s) => s.first === s.seat, (s) => s.points)),
          fmt(pick((s) => s.first === s.seat, (s) => s.stash), 1),
        ],
        [
          "no",
          fmt(pick((s) => s.first >= 0 && s.first !== s.seat, (s) => s.points)),
          fmt(pick((s) => s.first >= 0 && s.first !== s.seat, (s) => s.stash), 1),
        ],
      ],
    ));
  }
  return out.join("\n");
}
