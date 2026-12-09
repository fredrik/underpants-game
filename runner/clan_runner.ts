// Runs one clan in its own sandboxed Deno process for one game: starts it, asks
// it for orders under the time budget, and restarts it when it times out or dies.
// host.ts is the other end of the pipe and describes the protocol.

import type { ClanTurn, Orders, State, TimeBudget } from "../engine/types.ts";
import { LineReader, TOO_LONG } from "./lines.ts";

export type RunnerOptions = {
  /** The game's seed, for seeding the clan's Math.random. */
  seed: number;
  budget: TimeBudget;
  /** V8 heap cap in MB. Array buffers get a cap of the same size, checked after each turn. */
  memoryMb?: number;
  /** How long a process may take to load the clan and say it is ready. Off the clock. */
  startupMs?: number;
  /** The longest reply line the runner will read. A longer one makes the turn `invalid`. */
  maxReplyBytes?: number;
};

const HOST = new URL("./host.ts", import.meta.url).pathname;
const IMPORT_MAP = new URL("./sandbox_imports.json", import.meta.url).pathname;

const OUT_OF_TIME: ClanTurn = { status: "out-of-time", orders: null, ms: 0 };

export class ClanRunner {
  #file: string;
  #seed: number;
  #budget: TimeBudget;
  #memoryMb: number;
  #startupMs: number;
  #maxReplyBytes: number;

  #bank: number;
  #proc: ClanProcess | null = null;
  /** A restart or shutdown running in the background. The next turn waits for it. */
  #pending: Promise<void> = Promise.resolve();
  /** Turns are taken one at a time, even if `ask` is called again before the last one returned. */
  #queue: Promise<unknown> = Promise.resolve();
  #outOfTime = false;
  #closed = false;
  #restarts = 0;
  #lastError: string | null = null;

  private constructor(file: string, options: RunnerOptions) {
    this.#file = file;
    this.#seed = options.seed >>> 0;
    this.#budget = options.budget;
    this.#memoryMb = options.memoryMb ?? 128;
    this.#startupMs = options.startupMs ?? 5000;
    this.#maxReplyBytes = options.maxReplyBytes ?? 64 * 1024;
    this.#bank = options.budget.bankMs;
  }

  /**
   * Starts the clan's process and waits until it is ready. Start-up is off the clock.
   * Never throws: a clan that cannot start answers every turn with `crash`.
   */
  static async start(file: string, options: RunnerOptions): Promise<ClanRunner> {
    const runner = new ClanRunner(file, options);
    await runner.#launch(runner.#seed);
    return runner;
  }

  /** What is left of the bank, in ms. */
  get bankMs(): number {
    return Math.max(0, this.#bank);
  }

  /** How many times the process has been started again after a timeout or a crash. */
  get restarts(): number {
    return this.#restarts;
  }

  /** Why the last failed turn or start failed, for the server's logs. */
  get lastError(): string | null {
    return this.#lastError;
  }

  /** The current process id, or null when no process is running. */
  get pid(): number | null {
    return this.#proc?.pid ?? null;
  }

  /** Asks for this turn's orders. Never throws and never takes much longer than the turn's cap. */
  ask(state: State): Promise<ClanTurn> {
    const turn = this.#queue.then(() => this.#ask(state));
    this.#queue = turn;
    return turn;
  }

  /** Ends the process and anything running in the background. */
  async close(): Promise<void> {
    this.#closed = true;
    const proc = this.#proc;
    this.#proc = null;
    await proc?.close();
    await this.#queue;
    await this.#pending;
    // A start that was under way when close() began closes itself; this is for safety.
    await (this.#proc as ClanProcess | null)?.close();
  }

  async #launch(seed: number): Promise<void> {
    let path: string;
    try {
      // --allow-read is matched against the real path.
      path = Deno.realPathSync(this.#file);
    } catch (e) {
      this.#lastError = `cannot read the clan file: ${e}`;
      return;
    }
    const proc = new ClanProcess(path, seed, this.#memoryMb, this.#maxReplyBytes);
    const failure = await proc.ready(this.#startupMs);
    if (failure || this.#closed) {
      if (failure) this.#lastError = failure;
      await proc.close();
      return;
    }
    proc.pause();
    this.#proc = proc;
  }

  async #ask(state: State): Promise<ClanTurn> {
    if (this.#outOfTime) return OUT_OF_TIME;
    const first = state.turn === 1;
    if (!first && this.#bank <= 0) {
      this.#outOfTime = true;
      return OUT_OF_TIME;
    }
    await this.#pending;
    const proc = this.#proc;
    if (this.#closed || !proc) return { status: "crash", orders: null, ms: 0 };

    const turn = state.turn;
    const cap = first ? this.#budget.firstTurnMs : Math.min(this.#budget.turnMs, this.#bank);
    const start = performance.now();
    const deadline = start + cap;
    proc.reader.clear();
    proc.resume();
    proc.send(JSON.stringify({ turn, state }));

    let status: ClanTurn["status"] | null = null;
    let orders: Orders | null = null;
    let restart = false;
    let error: string | null = null;
    while (status === null) {
      const item = await proc.reader.next(deadline - performance.now());
      if (item === "timeout") {
        status = "timeout";
        restart = true;
        error = `no answer within ${cap} ms`;
      } else if (item === null) {
        status = "crash";
        restart = true;
        error = "the process ended";
      } else if (item === TOO_LONG) {
        status = "invalid";
        error = `the reply is over ${this.#maxReplyBytes} bytes`;
      } else {
        const msg = parse(item);
        // Anything not tagged with this turn is stray output: skip it.
        if (msg?.turn !== turn) continue;
        if ("orders" in msg) {
          orders = shape(msg.orders);
          status = orders ? "ok" : "invalid";
          if (!orders) error = "the reply is not an orders object";
        } else if ("invalid" in msg) {
          status = "invalid";
          error = String(msg.invalid);
        } else if ("error" in msg) {
          // A throw leaves the process sound, so it keeps running and keeps its memory.
          status = "crash";
          error = String(msg.error);
        } else if ("fatal" in msg) {
          status = "crash";
          restart = true;
          error = String(msg.fatal);
        } else {
          status = "invalid";
          error = "the reply has no orders";
        }
      }
    }
    const ms = performance.now() - start;
    if (error) this.#lastError = error;

    if (!first) this.#bank -= status === "timeout" ? cap : Math.min(ms, cap);
    if (this.#closed) {
      // close() is already shutting the process down.
    } else if (!first && this.#bank <= 0) {
      // This was its last turn, so the process is not needed any more.
      this.#outOfTime = true;
      this.#proc = null;
      this.#pending = proc.close();
    } else if (restart) {
      this.#proc = null;
      this.#pending = this.#restart(proc, turn);
    } else {
      proc.pause();
    }
    return { status, orders, ms };
  }

  /** Kills the old process at once and starts a fresh one, in the background. */
  async #restart(old: ClanProcess, turn: number): Promise<void> {
    await old.close();
    if (this.#closed) return;
    this.#restarts++;
    await this.#launch(mixSeed(this.#seed, turn));
  }
}

/** One clan process and the pipes to it. */
class ClanProcess {
  readonly reader: LineReader;
  #child: Deno.ChildProcess;
  #writer: WritableStreamDefaultWriter<Uint8Array>;
  #closing: Promise<void> | null = null;

  constructor(path: string, seed: number, memoryMb: number, maxReplyBytes: number) {
    this.#child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--quiet",
        "--no-prompt",
        // No deno.json or lock file from next to the clan, and no imports from
        // the network or npm. Without --no-remote a few well-known hosts are allowed.
        "--no-config",
        "--no-lock",
        "--no-remote",
        "--no-npm",
        `--import-map=${IMPORT_MAP}`,
        // The host imports the clan at run time, which needs read access to that one file.
        `--allow-read=${path}`,
        `--v8-flags=--max-old-space-size=${memoryMb}`,
        // Seeds crypto.getRandomValues; the host seeds Math.random itself.
        `--seed=${seed}`,
        HOST,
        new URL(`file://${path}`).href,
        String(seed),
        String(memoryMb),
      ],
      stdin: "piped",
      stdout: "piped",
      // Nothing the server needs comes on stderr, and a clan must not flood it.
      stderr: "null",
    }).spawn();
    this.#writer = this.#child.stdin.getWriter();
    this.reader = new LineReader(this.#child.stdout, maxReplyBytes);
  }

  get pid(): number {
    return this.#child.pid;
  }

  /** Waits for the ready line. Returns why it failed, or null when the clan is ready. */
  async ready(ms: number): Promise<string | null> {
    const deadline = performance.now() + ms;
    while (true) {
      const item = await this.reader.next(deadline - performance.now());
      if (item === "timeout") return `the clan did not load within ${ms} ms`;
      if (item === null) return "the process ended while loading the clan";
      if (item === TOO_LONG) continue;
      const msg = parse(item);
      if (msg?.ready === true) return null;
      if (msg && "failed" in msg) return `the clan did not load: ${msg.failed}`;
    }
  }

  send(text: string) {
    // Not awaited: a clan that does not read must not hold up the clock, which
    // the reader's deadline enforces. A write to a dead process just fails.
    this.#writer.write(new TextEncoder().encode(text + "\n")).catch(() => {});
  }

  /**
   * Stops the process between turns, so neither the clan nor anything it started
   * can think off the clock. SIGSTOP cannot be caught or ignored.
   */
  pause() {
    this.#signal("SIGSTOP");
  }

  resume() {
    this.#signal("SIGCONT");
  }

  #signal(signal: Deno.Signal) {
    try {
      this.#child.kill(signal);
    } catch {
      // It has already exited; the reader will see the end of its output.
    }
  }

  /** Kills the process and waits until it and its pipes are gone. Safe to call twice. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      // SIGKILL also ends a stopped process, and a clan cannot catch it.
      this.#signal("SIGKILL");
      await this.#writer.close().catch(() => {});
      await this.#child.status;
      await this.reader.done;
    })();
    return this.#closing;
  }
}

// deno-lint-ignore no-explicit-any
function parse(line: string): any {
  try {
    const v = JSON.parse(line);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The reply as orders, or null if it is not orders-shaped. Only the shape is
 * checked: gnome ids and actions are passed on as they came, for the engine to judge.
 */
export function shape(v: unknown): Orders | null {
  if (!isObject(v)) return null;
  const orders: Orders = {};
  if ("actions" in v) {
    if (!isObject(v.actions)) return null;
    orders.actions = v.actions as Orders["actions"];
  }
  if ("recruit" in v) {
    if (typeof v.recruit !== "boolean") return null;
    orders.recruit = v.recruit;
  }
  return orders;
}

/** The seed for a process started again after failing on `turn`. */
export function mixSeed(seed: number, turn: number): number {
  return (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) + Math.imul(turn, 0xc2b2ae35)) >>> 0;
}
