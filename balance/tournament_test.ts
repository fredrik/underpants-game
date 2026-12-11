import { assertEquals } from "@std/assert";
import { configWith, playJob, rankPoints } from "./tournament.ts";

Deno.test("points are 3, 2, 1, 0 by rank, shared on a tie", () => {
  assertEquals(rankPoints([10, 30, 20, 0]), [1, 3, 2, 0]);
  assertEquals(rankPoints([20, 20, 5, 5]), [2.5, 2.5, 0.5, 0.5]);
  assertEquals(rankPoints([7, 7, 7, 7]), [1.5, 1.5, 1.5, 1.5]);
});

Deno.test("a fair clan plays the same game from every seat", async () => {
  const fair = new URL("./fair.ts", import.meta.url);
  fair.searchParams.set("inner", new URL("../clans/starter.ts", import.meta.url).href);
  const result = await playJob({
    game: 7,
    seed: 7,
    clans: [fair.href, fair.href, fair.href, fair.href],
    names: ["a", "b", "c", "d"],
    laundry: "plain",
    map: "plain",
    config: configWith({ noGiants: true }),
  });
  const stashes = result.seats.map((s) => s.stash);
  assertEquals(new Set(stashes).size, 1, `stashes differ: ${stashes}`);
});
