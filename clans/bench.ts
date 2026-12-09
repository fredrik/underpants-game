// Plays many games between clan files, each clan in its own process as on the
// server, and prints a table of how every clan did.
//
//   deno run --allow-read --allow-run clans/bench.ts [options] clan.ts [clan.ts ...]
//
// Up to four clan files fill the seats, repeated in order when there are fewer.
// Every seed is played four times, with the seating turned one seat each time,
// so every clan plays every seat on every map.
//
// Options:
//   --seeds N       maps to play (default 8), so 4 × N games
//   --from S        first seed (default 1)
//   --parallel P    games played at once (default 3)
//   --set key=val   change a rule number, e.g. --set laundry.every=5 --set sleepTurns=10

import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { generateMap } from "../engine/map.ts";
import type { Config, Replay } from "../engine/types.ts";
import { type ClanFeedback, feedback } from "../play/feedback.ts";
import { playGame } from "../play/play_game.ts";
import { replayFrames } from "../play/replay.ts";
import { ClanRunner } from "../runner/clan_runner.ts";

export type GameResult = {
  seed: number;
  /** Clan names, by seat. */
  names: string[];
  feedback: ClanFeedback[];
  /** Gnomes each clan has at the end, awake and asleep, by seat. */
  gnomesAtEnd: number[];
  /** Turn times after turn 1 and on turn 1, by seat, in ms. */
  times: number[][];
  firstTurnMs: number[];
  /** Underpants that appeared during the game, the first batch included, and underpants left lying at the end. */
  laundry: number;
  leftLying: number;
  wallMs: number;
  replay: Replay;
};

/** A clan file's name for the table: its file name without `.ts`. */
export function clanName(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1).replace(/\.ts$/, "");
}

/** Plays one game with real clan processes, `files` by seat. */
export async function playOne(files: string[], seed: number, config: Config): Promise<GameResult> {
  const started = performance.now();
  const budget = DEFAULT_BUDGET;
  const map = generateMap(seed, config);
  const names = files.map(clanName);
  const players = await Promise.all(files.map((file) => ClanRunner.start(file, { seed, budget })));
  try {
    const replay = await playGame({ seed, config, budget, map, teams: names }, players);
    const frames = replayFrames(replay);
    const last = frames[frames.length - 1];
    let laundry = frames[0].underpants.reduce((sum, p) => sum + p.underpants, 0);
    for (const frame of frames) {
      for (const e of frame.events) if (e.type === "laundry") laundry += e.underpants;
    }
    return {
      seed,
      names,
      feedback: feedback(replay, frames),
      gnomesAtEnd: files.map((_, clan) =>
        last.gnomes.filter((g) => g.clan === clan).length +
        last.sleeping.filter((g) => g.clan === clan).length
      ),
      times: files.map((_, clan) => replay.turns.slice(1).map((turn) => turn[clan].ms)),
      firstTurnMs: files.map((_, clan) => replay.turns[0][clan].ms),
      laundry,
      leftLying: last.underpants.reduce((sum, p) => sum + p.underpants, 0),
      wallMs: performance.now() - started,
      replay,
    };
  } finally {
    await Promise.all(players.map((player) => player.close()));
  }
}

/** Plays every seed in all four seatings, `parallel` games at a time. */
export async function playMany(
  files: string[],
  seeds: number[],
  config: Config,
  parallel: number,
): Promise<GameResult[]> {
  const seats = Array.from({ length: config.clans }, (_, s) => files[s % files.length]);
  const jobs: { seed: number; files: string[] }[] = [];
  for (const seed of seeds) {
    for (let turn = 0; turn < config.clans; turn++) {
      jobs.push({ seed, files: seats.map((_, s) => seats[(s + turn) % seats.length]) });
    }
  }
  const results: GameResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      results.push(await playOne(job.files, job.seed, config));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, worker));
  return results;
}

/** Applies `key=value` to a copy of the config, where key may be `laundry.every`. */
export function withSetting(config: Config, setting: string): Config {
  const [path, value] = setting.split("=");
  const copy = structuredClone(config) as unknown as Record<string, Record<string, number>>;
  const keys = path.split(".");
  let at: Record<string, unknown> = copy;
  for (const key of keys.slice(0, -1)) at = at[key] as Record<string, unknown>;
  const last = keys[keys.length - 1];
  if (typeof at[last] !== "number") throw new Error(`no rule number called ${path}`);
  at[last] = Number(value);
  return copy as unknown as Config;
}

function percentile(values: number[], share: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

function table(rows: (string | number)[][]): string {
  const cells = rows.map((row) => row.map((c) => typeof c === "number" ? fmt(c) : c));
  const widths = cells[0].map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  return cells.map((row) =>
    row.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ")
  ).join("\n");
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(Math.abs(n) < 10 ? 2 : 1);
}

/** The report: one row per clan, then the laundry, the seats and the wall-clock time. */
export function report(results: GameResult[]): string {
  const byName = new Map<
    string,
    { f: ClanFeedback; gnomes: number; times: number[]; t1: number }[]
  >();
  for (const r of results) {
    r.names.forEach((name, seat) => {
      const list = byName.get(name) ?? [];
      list.push({
        f: r.feedback[seat],
        gnomes: r.gnomesAtEnd[seat],
        times: r.times[seat],
        t1: r.firstTurnMs[seat],
      });
      byName.set(name, list);
    });
  }
  const avg = (list: number[]) => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const rows: (string | number)[][] = [[
    "clan",
    "games",
    "stash",
    "points",
    "recruits",
    "gnomes",
    "delivered",
    "KO given",
    "KO taken",
    "KO drops",
    "failed",
    "idle",
    "p95 ms",
    "max ms",
    "t1 max",
    "timeouts",
    "crashes",
    "invalid",
    "ignored",
  ]];
  for (const [name, list] of byName) {
    const times = list.flatMap((x) => x.times);
    const fails = list.map((x) => sum(Object.values(x.f.movement.failedMoves)));
    rows.push([
      name,
      list.length,
      avg(list.map((x) => x.f.stash)),
      avg(list.map((x) => x.f.points)),
      avg(list.map((x) => x.f.economy.recruits)),
      avg(list.map((x) => x.gnomes)),
      avg(list.map((x) => x.f.economy.delivered)),
      avg(list.map((x) => x.f.fights.knockoutsGiven)),
      avg(list.map((x) => x.f.fights.knockoutsTaken)),
      avg(list.map((x) => x.f.economy.droppedOnKnockout)),
      avg(fails),
      `${
        (100 * sum(list.map((x) => x.f.movement.idleGnomeTurns)) /
          Math.max(1, sum(list.map((x) => x.f.movement.gnomeTurns)))).toFixed(0)
      }%`,
      percentile(times, 0.95),
      Math.max(0, ...times),
      Math.max(0, ...list.map((x) => x.t1)),
      sum(list.map((x) => x.f.turns.timeout)),
      sum(list.map((x) => x.f.turns.crash)),
      sum(list.map((x) => x.f.turns.invalid)),
      sum(list.map((x) => x.f.ignoredOrders.unknownGnome + x.f.ignoredOrders.invalidAction)),
    ]);
  }
  const seats = results[0]?.names.length ?? 0;
  const bySeat = Array.from(
    { length: seats },
    (_, s) => avg(results.map((r) => r.feedback[s].stash)),
  );
  const lines = [
    table(rows),
    "",
    `laundry per game: ${fmt(avg(results.map((r) => r.laundry)))} underpants appeared, ` +
    `${fmt(avg(results.map((r) => r.leftLying)))} left lying at the end`,
    `stash by seat: ${bySeat.map(fmt).join(", ")}`,
    `wall-clock per game: ${fmt(avg(results.map((r) => r.wallMs)) / 1000)} s average, ` +
    `${fmt(Math.max(...results.map((r) => r.wallMs)) / 1000)} s max`,
  ];
  return lines.join("\n");
}

if (import.meta.main) {
  let seeds = 8, from = 1, parallel = 3;
  let config: Config = DEFAULT_CONFIG;
  const files: string[] = [];
  const args = [...Deno.args];
  while (args.length) {
    const arg = args.shift()!;
    if (arg === "--seeds") seeds = Number(args.shift());
    else if (arg === "--from") from = Number(args.shift());
    else if (arg === "--parallel") parallel = Number(args.shift());
    else if (arg === "--set") config = withSetting(config, args.shift()!);
    else files.push(arg);
  }
  if (files.length === 0) {
    console.error("usage: bench.ts [--seeds N] [--from S] [--parallel P] [--set k=v] clan.ts ...");
    Deno.exit(2);
  }
  const started = performance.now();
  const results = await playMany(
    files,
    Array.from({ length: seeds }, (_, i) => from + i),
    config,
    parallel,
  );
  console.log(report(results));
  console.log(
    `${results.length} games in ${
      fmt((performance.now() - started) / 1000)
    } s, ${parallel} at a time`,
  );
}
