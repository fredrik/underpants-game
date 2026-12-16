import { assert, assertEquals } from "@std/assert";
import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { generateMap } from "../engine/map.ts";
import type { Orders, State } from "../engine/types.ts";
import { localPlayer, playGame } from "../play/play_game.ts";
import { replayFrames } from "../play/replay.ts";
import { clanFeedback, MAX_ERRORS, MAX_QUOTED } from "./feedback.ts";

Deno.test("a clan flooding its orders with bad keys gets 20 short errors and an exact count of the rest", async () => {
  const config = DEFAULT_CONFIG;
  const map = generateMap(11, config);
  // About 9,000 keys that are no gnome's id, one of them very long, every turn.
  const bogus: Record<string, string> = {};
  for (let i = 0; i < 9000; i++) bogus[`bogus-${i}`] = "north";
  bogus["k".repeat(5000)] = "north";
  const flooding = (state: State): Orders => ({
    // The clan's own first gnome gets an action that is not one, and very long.
    actions: { [state.gnomes[0]?.id ?? 1]: "z".repeat(5000), ...bogus },
    recruit: false,
  });
  const idle = (): Orders => ({ actions: {}, recruit: false });
  const players = [flooding, idle, idle, idle].map((clan) => localPlayer(clan));
  const replay = await playGame(
    { seed: 11, config, budget: DEFAULT_BUDGET, map, teams: ["a", "b", "c", "d"] },
    players,
  );
  const frames = replayFrames(replay);

  const started = performance.now();
  const fb = clanFeedback(replay, frames, [[{ turn: 2, status: "crash", message: "boom" }]]);
  const ms = performance.now() - started;

  const flood = fb[0];
  const ignored = flood.ignoredOrders.unknownGnome + flood.ignoredOrders.invalidAction;
  assert(ignored > 9000 * (config.turns - 1), `only ${ignored} ignored orders were counted`);
  assertEquals(flood.errors!.length, MAX_ERRORS);
  // Every error is counted: the crash, and every ignored order the engine saw.
  assertEquals(flood.moreErrors, 1 + ignored - MAX_ERRORS);
  // The first ones in turn order: all from turn 1, before the crash on turn 2.
  assertEquals(flood.errors!.map((e) => e.turn), new Array(MAX_ERRORS).fill(1));
  // A key or action the clan chose is quoted only in part.
  for (const error of flood.errors!) {
    assert(error.message.length < MAX_QUOTED + 120, error.message.slice(0, 200));
  }
  assert(flood.errors!.some((e) => e.kind === "invalid-action" && e.message.includes("...")));
  // Built without going through every bad key: well under a turn's 50 ms on any machine.
  assert(ms < 50, `feedback took ${ms.toFixed(1)} ms`);

  // A clan with nothing wrong has no errors at all.
  assertEquals(fb[1].errors, []);
  assertEquals(fb[1].moreErrors, 0);
});
