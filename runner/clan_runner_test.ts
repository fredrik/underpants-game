import { assert, assertEquals, assertNotEquals } from "@std/assert";
import type { ClanTurn, State, TimeBudget } from "../engine/types.ts";
import { ClanRunner, type RunnerOptions, shape } from "./clan_runner.ts";

const clan = (name: string) => new URL(`./testdata/${name}.ts`, import.meta.url).pathname;

/** Wide caps so a busy machine does not turn an answer into a timeout. */
const ROOMY: TimeBudget = { firstTurnMs: 2000, turnMs: 1000, bankMs: 60_000 };

function state(turn: number): State {
  return {
    size: 48,
    turns: 300,
    clan: 0,
    carryCap: 1,
    burrows: [{ x: 5, y: 5 }, { x: 42, y: 5 }, { x: 42, y: 42 }, { x: 5, y: 42 }],
    game: 0,
    clans: ["", "", "", ""].map((name) => ({ id: "", name })),
    teams: ["", "", "", ""],
    turn,
    stashes: [6, 6, 6, 6],
    gnomes: [
      { id: 0, x: 6, y: 6, hp: 3, carrying: false, carried: 0, giant: false },
      { id: 1, x: 4, y: 6, hp: 2, carrying: true, carried: 1, giant: false },
    ],
    sleeping: [{ id: 2, wakes: 30 }],
    enemies: [{ clan: 1, id: 0, x: 9, y: 9, carrying: false, carried: 0, giant: false }],
    walls: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
    underpants: [{ x: 7, y: 7, underpants: 3 }],
    giants: [],
  };
}

async function withRunner(
  name: string,
  options: Partial<RunnerOptions>,
  body: (runner: ClanRunner) => Promise<void>,
) {
  const runner = await ClanRunner.start(clan(name), { seed: 1, budget: ROOMY, ...options });
  try {
    await body(runner);
  } finally {
    await runner.close();
  }
}

/** Plays turns `from` to `to` and returns what each gave. */
async function play(runner: ClanRunner, from: number, to: number): Promise<ClanTurn[]> {
  const out = [];
  for (let t = from; t <= to; t++) out.push(await runner.ask(state(t)));
  return out;
}

/** The one key of `actions`, which the counting test clans use to report a number. */
const reported = (t: ClanTurn) => Object.keys(t.orders?.actions ?? {})[0];

Deno.test("a well-behaved clan answers every turn", async () => {
  await withRunner("steady", {}, async (runner) => {
    const turns = await play(runner, 1, 5);
    for (const t of turns) {
      assertEquals(t.status, "ok");
      assert(t.ms >= 0 && t.ms < 1000);
    }
    assertEquals(turns[1].orders, { actions: { 0: "north", 1: "north" }, recruit: true });
    assertEquals(runner.restarts, 0);
  });
});

Deno.test("an async clan is awaited", async () => {
  await withRunner("async", {}, async (runner) => {
    for (const t of await play(runner, 1, 3)) {
      assertEquals(t, { ...t, status: "ok", orders: { actions: { 0: "east" } } });
    }
  });
});

Deno.test("memory lasts between turns and is lost when an endless loop forces a restart", async () => {
  const budget = { firstTurnMs: 2000, turnMs: 300, bankMs: 60_000 };
  await withRunner("remember", { budget }, async (runner) => {
    const turns = await play(runner, 1, 5);
    assertEquals(turns.map((t) => t.status), ["ok", "ok", "timeout", "ok", "ok"]);
    assertEquals(turns.map(reported), ["1", "2", undefined, "1", "2"]);
    assertEquals(turns[2].orders, null);
    assertEquals(runner.restarts, 1);
  });
});

Deno.test("a slow turn times out, and the clan answers the next turn", async () => {
  const budget = { firstTurnMs: 2000, turnMs: 150, bankMs: 60_000 };
  await withRunner("slow", { budget }, async (runner) => {
    const turns = await play(runner, 1, 3);
    assertEquals(turns.map((t) => t.status), ["ok", "timeout", "ok"]);
    // The failed turn returns once the cap is up, not after the 400 ms of thinking.
    assert(turns[1].ms < 380, `timeout took ${turns[1].ms} ms`);
    assertEquals(runner.bankMs, 60_000 - 150 - Math.min(turns[2].ms, 150));
  });
});

Deno.test("a clan that cannot start answers crash at once, without new processes", async () => {
  for (const name of ["load_loop", "load_throw", "bad_import", "no_default", "no_such_file"]) {
    const started = performance.now();
    await withRunner(name, { startupMs: 1500 }, async (runner) => {
      assert(performance.now() - started < 4000, `${name} took too long to give up`);
      assertEquals(runner.pid, null);
      assert(runner.lastError, `${name} gave no reason`);
      for (const t of await play(runner, 1, 3)) {
        assertEquals(t, { status: "crash", orders: null, ms: 0 });
      }
      assertEquals(runner.pid, null);
    });
  }
});

Deno.test("a throw is a crash that keeps the process and its memory", async () => {
  await withRunner("throws", {}, async (runner) => {
    const pid = runner.pid;
    const turns = await play(runner, 1, 4);
    assertEquals(turns.map((t) => t.status), ["ok", "crash", "crash", "ok"]);
    assertEquals(reported(turns[3]), "4");
    assertEquals(runner.pid, pid);
    assertEquals(runner.restarts, 0);
    assert(runner.lastError?.includes("still confused"));
  });
});

Deno.test("a clan that ends its process is restarted", async () => {
  await withRunner("exits", {}, async (runner) => {
    const pid = runner.pid;
    const turns = await play(runner, 1, 3);
    assertEquals(turns.map((t) => t.status), ["ok", "crash", "ok"]);
    assertNotEquals(runner.pid, pid);
    assertEquals(runner.restarts, 1);
  });
});

Deno.test("files, environment, network, subprocesses, libraries and workers are all denied", async () => {
  await withRunner("snoop", {}, async (runner) => {
    const turns = await play(runner, 1, 17);
    turns.forEach((t, i) => {
      assertEquals(t.status, "ok", `turn ${i + 1}`);
      assertEquals(t.orders, { actions: { 1: "stay" } }, `turn ${i + 1} got out`);
    });
    assertEquals(runner.restarts, 0);
  });
});

Deno.test("a clan is stopped between turns, so it cannot think off the clock", async () => {
  // The clan's 1 ms timer never ends, so the test's sanitizers do not apply to
  // it; close() kills it with the process.
  await withRunner("background", {}, async (runner) => {
    const ticks = [];
    for (let t = 1; t <= 3; t++) {
      ticks.push(Number(reported(await runner.ask(state(t)))));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    // Running freely it would tick a couple of hundred times between turns.
    assert(ticks[2] - ticks[1] < 60, `ticked ${ticks[2] - ticks[1]} times between turns`);
  });
});

Deno.test("a clan that fills the heap is stopped and restarted", async () => {
  const budget = { firstTurnMs: 2000, turnMs: 3000, bankMs: 60_000 };
  await withRunner("hog", { budget, memoryMb: 32 }, async (runner) => {
    const turns = await play(runner, 1, 3);
    assertEquals(turns[0].status, "ok");
    assert(["crash", "timeout"].includes(turns[1].status), turns[1].status);
    assertEquals(turns[2].status, "ok");
    assertEquals(runner.restarts, 1);
  });
});

Deno.test("a clan that keeps array buffers over the cap is restarted", async () => {
  await withRunner("buffer_hog", { memoryMb: 64 }, async (runner) => {
    const turns = await play(runner, 1, 3);
    assertEquals(turns.map((t) => t.status), ["ok", "crash", "ok"]);
    assertEquals(runner.restarts, 1);
  });
});

Deno.test("logging, a flooded stderr and stray stdout lines do not disturb the answers", async () => {
  await withRunner("noisy", {}, async (runner) => {
    for (const t of await play(runner, 1, 4)) {
      assertEquals(t.status, "ok");
      assertEquals(t.orders, { actions: { 1: "west" } });
    }
  });
});

Deno.test("replies that are not orders-shaped are invalid, without a restart", async () => {
  await withRunner("shapes", {}, async (runner) => {
    const turns = await play(runner, 1, 15);
    assertEquals(
      turns.map((t) => t.status),
      [...Array(12).fill("invalid"), "ok", "ok", "ok"],
    );
    for (const t of turns.slice(0, 12)) assertEquals(t.orders, null);
    assertEquals(turns[13].orders, { recruit: true });
    // Actions pass through unchecked; the engine judges them. Extra keys are dropped.
    assertEquals(turns[14].orders, {
      actions: { 3: "north", 99: "dance" as never },
      recruit: false,
    });
    assertEquals(runner.restarts, 0);
  });
});

Deno.test("an oversized reply is invalid and the next turn still works", async () => {
  await withRunner("huge", { maxReplyBytes: 16 * 1024 }, async (runner) => {
    const turns = await play(runner, 1, 3);
    assertEquals(turns.map((t) => t.status), ["invalid", "invalid", "invalid"]);
    assertEquals(runner.restarts, 0);
  });
});

Deno.test("turn 1 has its own cap and does not draw on the bank", async () => {
  const budget = { firstTurnMs: 2000, turnMs: 1000, bankMs: 5000 };
  await withRunner("busy", { budget }, async (runner) => {
    const first = await runner.ask(state(1));
    assertEquals(first.status, "ok");
    assert(first.ms >= 300);
    assertEquals(runner.bankMs, 5000);
    const second = await runner.ask(state(2));
    assertEquals(second.status, "ok");
    assert(runner.bankMs <= 5000 - 40);
  });
});

Deno.test("a spent bank means out-of-time for the rest of the game", async () => {
  // 40 ms a turn against a 150 ms bank: three or four turns, then the bank is gone.
  const budget = { firstTurnMs: 2000, turnMs: 1000, bankMs: 150 };
  await withRunner("busy", { budget }, async (runner) => {
    const turns = await play(runner, 1, 12);
    const firstOut = turns.findIndex((t) => t.status === "out-of-time");
    assert(firstOut >= 3 && firstOut <= 6, `out of time at index ${firstOut}`);
    for (const t of turns.slice(1, firstOut)) assert(["ok", "timeout"].includes(t.status));
    for (const t of turns.slice(firstOut)) {
      assertEquals(t, { status: "out-of-time", orders: null, ms: 0 });
    }
    assertEquals(runner.bankMs, 0);
    assertEquals(runner.pid, null);
  });
});

Deno.test("Math.random and crypto follow the game's seed", async () => {
  const draws = async (seed: number) => {
    const runner = await ClanRunner.start(clan("random"), { seed, budget: ROOMY });
    try {
      return (await play(runner, 1, 3)).map((t) => Object.keys(t.orders!.actions!));
    } finally {
      await runner.close();
    }
  };
  const a = await draws(7);
  assertEquals(await draws(7), a);
  assertNotEquals(await draws(8), a);
  assertNotEquals(a[0], a[1]);
});

Deno.test("close leaves no process behind", async () => {
  const runner = await ClanRunner.start(clan("remember"), { seed: 1, budget: ROOMY });
  const pid = runner.pid!;
  assertEquals((await runner.ask(state(1))).status, "ok");
  await runner.close();
  assertEquals(runner.pid, null);
  assertEquals((await runner.ask(state(2))).status, "crash");
  // `kill -0` fails once the process is gone.
  const probe = await new Deno.Command("kill", { args: ["-0", String(pid)], stderr: "null" })
    .output();
  assert(!probe.success, `process ${pid} is still alive`);
});

Deno.test("close during a turn and during a restart leaves nothing behind", async () => {
  const budget = { firstTurnMs: 2000, turnMs: 100, bankMs: 60_000 };
  const runner = await ClanRunner.start(clan("remember"), { seed: 1, budget });
  await play(runner, 1, 2);
  const looping = runner.ask(state(3));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await runner.close();
  assertEquals((await looping).orders, null);

  const second = await ClanRunner.start(clan("remember"), { seed: 1, budget });
  await play(second, 1, 3); // the timeout on turn 3 starts a restart in the background
  await second.close();
  assertEquals(second.pid, null);
});

Deno.test("shape accepts orders and nothing else", () => {
  assertEquals(shape({}), {});
  assertEquals(shape({ actions: {}, recruit: false }), { actions: {}, recruit: false });
  assertEquals(shape({ actions: [] }), null);
  assertEquals(shape({ recruit: null }), null);
  assertEquals(shape([]), null);
  assertEquals(shape("orders"), null);
});
