// Plays a game between clan files, each in its own sandboxed Deno process.

import { type ClanStats, type Config, Game } from "./game.ts";
import { LineReader } from "./lines.ts";
import type { Orders, View } from "./types.ts";

export interface RunOptions {
  /** Time a clan has to answer each turn. */
  timeoutMs: number;
  /** Time for the first turn, which includes warming up. */
  firstTurnTimeoutMs: number;
  /** Time to start the process and load the clan. */
  startupTimeoutMs: number;
  /** Called after every turn, and once before the first. */
  onTurn?: (game: Game) => void | Promise<void>;
}

export const DEFAULT_RUN_OPTIONS: RunOptions = {
  timeoutMs: 20,
  firstTurnTimeoutMs: 1000,
  startupTimeoutMs: 5000,
};

export interface Replay {
  seed: number;
  config: Config;
  clans: string[];
  width: number;
  height: number;
  walls: string[];
  burrows: { x: number; y: number }[];
  /** Frame 0 is the state before the first turn. */
  frames: {
    turn: number;
    stashes: number[];
    /** [id, clan, x, y, carrying (0 or 1)] */
    gnomes: [number, number, number, number, number][];
    /** [x, y, pairs] */
    underpants: [number, number, number][];
  }[];
}

export interface Result {
  clans: string[];
  scores: number[];
  /** Index of the winning clan, or null for a tie. */
  winner: number | null;
  stats: ClanStats[];
  replay: Replay;
}

type Answer =
  | { kind: "orders"; orders: Orders }
  | { kind: "timeout" }
  | { kind: "crash"; error: string };

class ClanProcess {
  readonly path: string;
  #child: Deno.ChildProcess;
  #writer: WritableStreamDefaultWriter<Uint8Array>;
  #reader: LineReader;
  #dead: string | null = null;

  constructor(path: string, seed: number) {
    this.path = path;
    const host = new URL("./host.ts", import.meta.url).pathname;
    this.#child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--quiet",
        "--no-prompt",
        "--no-config",
        `--allow-read=${path}`,
        host,
        path,
        String(seed),
      ],
      stdin: "piped",
      stdout: "piped",
      stderr: "inherit",
    }).spawn();
    this.#writer = this.#child.stdin.getWriter();
    this.#reader = new LineReader(this.#child.stdout);
  }

  async ready(ms: number): Promise<void> {
    const line = await this.#reader.nextWithin(ms);
    if (line === "timeout") this.#dead = "did not start in time";
    else if (line === null) this.#dead = "exited while starting";
  }

  async ask(turn: number, view: View, ms: number): Promise<Answer> {
    if (this.#dead) return { kind: "crash", error: this.#dead };
    const deadline = performance.now() + ms;
    try {
      await this.#writer.write(
        new TextEncoder().encode(JSON.stringify({ turn, view }) + "\n"),
      );
    } catch {
      this.#dead = "stdin closed";
      return { kind: "crash", error: this.#dead };
    }
    while (true) {
      const line = await this.#reader.nextWithin(deadline - performance.now());
      if (line === "timeout") return { kind: "timeout" };
      if (line === null) {
        this.#dead = "exited";
        return { kind: "crash", error: this.#dead };
      }
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return { kind: "crash", error: `bad output: ${line.slice(0, 200)}` };
      }
      // An answer to an earlier turn arrived late: skip it.
      if (msg.turn !== turn) continue;
      if (msg.error) return { kind: "crash", error: msg.error };
      return { kind: "orders", orders: msg.orders ?? { moves: {} } };
    }
  }

  async close() {
    try {
      await this.#writer.close();
    } catch {
      // already gone
    }
    try {
      this.#child.kill();
    } catch {
      // already exited
    }
    await this.#child.status;
  }
}

/** A replay without its frames: the map and who plays. */
export type ReplayHeader = Omit<Replay, "frames">;
export type Frame = Replay["frames"][number];

export function replayHeader(game: Game, clanPaths: string[]): ReplayHeader {
  return {
    seed: game.config.seed,
    config: game.config,
    clans: clanPaths,
    width: game.map.width,
    height: game.map.height,
    walls: Array.from({ length: game.map.height }, (_, y) =>
      Array.from(
        { length: game.map.width },
        (_, x) => (game.map.walls[y * game.map.width + x] ? "#" : "."),
      ).join("")),
    burrows: game.map.burrows,
  };
}

/** The state of the game now, as a replay frame. */
export function snapshot(game: Game): Frame {
  const underpants: [number, number, number][] = [];
  game.underpants.forEach((n, i) => {
    if (n) underpants.push([i % game.map.width, Math.floor(i / game.map.width), n]);
  });
  return {
    turn: game.turn,
    stashes: [...game.stashes],
    gnomes: game.gnomes.map((g) => [g.id, g.clan, g.x, g.y, g.carrying ? 1 : 0]),
    underpants,
  };
}

export async function runGame(
  clanPaths: string[],
  config: Partial<Config> = {},
  options: Partial<RunOptions> = {},
): Promise<Result> {
  const opts = { ...DEFAULT_RUN_OPTIONS, ...options };
  const game = new Game(config);
  if (clanPaths.length !== game.clans) {
    throw new Error(`the map has ${game.clans} seats, got ${clanPaths.length} clans`);
  }
  const replay: Replay = { ...replayHeader(game, clanPaths), frames: [snapshot(game)] };

  const procs = clanPaths.map((p, c) =>
    new ClanProcess(p, (game.config.seed * 7919 + c + 1) >>> 0)
  );
  try {
    await Promise.all(procs.map((p) => p.ready(opts.startupTimeoutMs)));
    await opts.onTurn?.(game);
    const lastError: (string | undefined)[] = [];
    while (!game.over) {
      const turn = game.turn + 1;
      const ms = turn === 1 ? opts.firstTurnTimeoutMs : opts.timeoutMs;
      // All clans think at the same time.
      const answers = await Promise.all(
        procs.map((p, c) => p.ask(turn, game.view(c), ms)),
      );
      const orders = answers.map((a, c) => {
        if (a.kind === "orders") return a.orders;
        if (a.kind === "timeout") game.stats[c].timeouts++;
        else {
          game.stats[c].crashes++;
          if (a.error !== lastError[c]) {
            console.error(`clan ${c} (${procs[c].path}) turn ${turn}: ${a.error}`);
          }
          lastError[c] = a.error;
        }
        return null;
      });
      game.step(orders);
      replay.frames.push(snapshot(game));
      await opts.onTurn?.(game);
    }
  } finally {
    await Promise.all(procs.map((p) => p.close()));
  }

  const scores = [...game.stashes];
  const best = Math.max(...scores);
  const leaders = scores.flatMap((s, i) => (s === best ? [i] : []));
  return {
    clans: clanPaths,
    scores,
    winner: leaders.length === 1 ? leaders[0] : null,
    stats: game.stats,
    replay,
  };
}
