import { assert, assertEquals } from "@std/assert";
import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { generateMap, validateMap } from "../engine/map.ts";
import { seatClan } from "../engine/testing.ts";
import type { Frame } from "../engine/types.ts";
import { ClanRunner } from "../runner/clan_runner.ts";
import { feedback } from "./feedback.ts";
import { type GameSetup, localPlayer, playGame } from "./play_game.ts";
import { replayFrames } from "./replay.ts";

function setup(seed: number, turns = DEFAULT_CONFIG.turns): GameSetup {
  const config = { ...DEFAULT_CONFIG, turns };
  return {
    seed,
    config,
    budget: DEFAULT_BUDGET,
    map: generateMap(seed, config),
    teams: ["north-west", "north-east", "south-east", "south-west"],
  };
}

Deno.test("every seat is equal: the same clan in all four seats ends level, on generated maps", async () => {
  let delivered = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const game = setup(seed);
    assertEquals(validateMap(game.map), []);
    const players = game.teams.map(() => localPlayer((state) => seatClan(state)));
    const frames: Frame[] = [];
    const replay = await playGame(game, players, (frame) => frames.push(frame));
    const last = frames[frames.length - 1];
    assertEquals(new Set(last.stashes).size, 1, `seed ${seed}: stashes ${last.stashes}`);
    for (const frame of frames) {
      const awake = game.teams.map((_, clan) => frame.gnomes.filter((g) => g.clan === clan).length);
      assertEquals(new Set(awake).size, 1, `seed ${seed}, turn ${frame.turn}: gnomes ${awake}`);
    }
    delivered += feedback(replay, frames)[0].economy.delivered;
  }
  // The test means nothing if the clan never hauled anything.
  assert(delivered > 0, "the clan delivered nothing on any map");
});

Deno.test("a replay plays back to the same frames", async () => {
  const game = setup(7);
  const players = game.teams.map((_, clan) => localPlayer((state) => seatClan(state, 4 + clan)));
  const frames: Frame[] = [];
  const replay = await playGame(game, players, (frame) => frames.push(frame));
  assertEquals(frames.length, game.config.turns + 1);
  // Through JSON, as a replay read from a file.
  assertEquals(replayFrames(JSON.parse(JSON.stringify(replay))), frames);
});

Deno.test("feedback adds up", async () => {
  const game = setup(3);
  const players = game.teams.map((_, clan) => localPlayer((state) => seatClan(state, 3 + clan)));
  const replay = await playGame(game, players);
  const frames = replayFrames(replay);
  const all = feedback(replay, frames);
  assertEquals(all.reduce((sum, clan) => sum + clan.points, 0), 6);
  for (const clan of all) {
    const { delivered, recruits } = clan.economy;
    const { startStash, recruitCost, turns } = game.config;
    assertEquals(clan.stash, startStash + delivered - recruits * recruitCost);
    assertEquals(clan.stashOverTime.length, turns + 1);
    assertEquals(clan.turns.ok, turns);
    assert(clan.movement.gnomeTurns >= clan.movement.idleGnomeTurns);
    assert(clan.movement.gnomeTurns > 0);
  }
});

Deno.test("clans level on stash share their points", async () => {
  const game = setup(5, 3);
  const replay = await playGame(game, game.teams.map(() => localPlayer(() => ({}))));
  const all = feedback(replay, replayFrames(replay));
  assertEquals(all.map((clan) => clan.points), [1.5, 1.5, 1.5, 1.5]);
});

Deno.test("a game with clans in their own processes", async () => {
  const game = setup(11, 40);
  const file = new URL("../runner/testdata/steady.ts", import.meta.url).pathname;
  const players = await Promise.all(
    game.teams.map(() => ClanRunner.start(file, { seed: game.seed, budget: game.budget })),
  );
  try {
    const frames: Frame[] = [];
    const replay = await playGame(game, players, (frame) => frames.push(frame));
    assertEquals(replay.turns.length, 40);
    for (const turn of replay.turns) {
      assertEquals(turn.map((clan) => clan.status), ["ok", "ok", "ok", "ok"]);
    }
    assertEquals(replayFrames(replay), frames);
  } finally {
    await Promise.all(players.map((player) => player.close()));
  }
});
