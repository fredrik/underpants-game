import { assert, assertEquals } from "@std/assert";
import { runGame } from "./runner.ts";

const clan = (name: string) => new URL(name, import.meta.url).pathname;
const starter = clan("../clans/starter.ts");

Deno.test("a game between two processes runs to the end", async () => {
  const r = await runGame([starter, clan("../clans/random.ts")], { seed: 5, turns: 60 });
  assertEquals(r.replay.frames.length, 61);
  assertEquals(r.stats[0].crashes + r.stats[1].crashes, 0);
  assert(r.stats[0].delivered > 0);
});

Deno.test("the same seed replays the same game, clan randomness included", async () => {
  const opts = { timeoutMs: 1000 };
  const a = await runGame([starter, starter], { seed: 11, turns: 40 }, opts);
  const b = await runGame([starter, starter], { seed: 11, turns: 40 }, opts);
  assertEquals(a.replay, b.replay);
});

Deno.test("crashes and timeouts leave gnomes still and are counted", async () => {
  const r = await runGame([clan("testdata/crash.ts"), clan("testdata/slow.ts")], {
    seed: 2,
    turns: 6,
  });
  assertEquals(r.stats[0].crashes, 3);
  assertEquals(r.stats[1].timeouts, 5);
  assertEquals(r.replay.frames[6].gnomes, r.replay.frames[0].gnomes);
});

Deno.test("a clan cannot read files", async () => {
  const r = await runGame([clan("testdata/snoop.ts"), starter], { seed: 3, turns: 2 });
  assertEquals(r.stats[0].crashes, 2);
});
