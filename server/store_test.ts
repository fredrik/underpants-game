import { assert, assertEquals } from "@std/assert";
import { ServerStore } from "./store.ts";
import type { GameSummary, RoundSummary } from "./types.ts";

const STARTER = new URL("../clans/starter.ts", import.meta.url).pathname;
const TEAMS = [{ name: "gnomads", token: "tok-gnomads" }];

function game(round: number, index: number, number: number): GameSummary {
  return {
    id: `r${round}-g${index}`,
    round,
    game: number,
    laundry: "plain",
    seed: 1,
    carryCap: 1,
    teams: ["a", "b", "c", "d"],
    referenceSeats: [true, true, true, true],
    versions: [0, 0, 0, 0],
    stashes: [0, 0, 0, 0],
    points: [1.5, 1.5, 1.5, 1.5],
    wallMs: 1,
  };
}

function roundSummary(round: number, games: GameSummary[]): RoundSummary {
  return {
    round,
    carryCap: 1,
    startedAt: "",
    finishedAt: "",
    durationMs: 1,
    featuredGameId: null,
    games,
    teams: [],
  };
}

/** Plays a game as far as the store sees it: replay, feedback and archive file. */
async function saveGame(store: ServerStore, summary: GameSummary, body = "{}\n"): Promise<void> {
  // deno-lint-ignore no-explicit-any
  await store.saveGame(summary, {} as any, {} as any);
  await store.saveArchive(summary, body, {});
}

/** Plays `count` games of round `round` and, unless `finish` is false, saves the round. */
async function playRound(
  store: ServerStore,
  round: number,
  count: number,
  finish = true,
): Promise<GameSummary[]> {
  const first = await store.reserveGameNumbers(count);
  const games: GameSummary[] = [];
  for (let i = 0; i < count; i++) {
    const g = game(round, i + 1, first + i);
    await saveGame(store, g, `{"t":"game","g":${g.game}}\n`);
    games.push(g);
  }
  if (finish) await store.saveRound(roundSummary(round, games));
  return games;
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

Deno.test("a round cut short by a restart is taken back and its number is not used again", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    let store = await ServerStore.open(dataDir, TEAMS, STARTER);
    for (let round = 1; round <= 4; round++) {
      assertEquals(await store.reserveRoundNumber(), round);
      await playRound(store, round, 4);
    }
    // Killed during round 5, after three of its games were archived.
    assertEquals(await store.reserveRoundNumber(), 5);
    await playRound(store, 5, 3, false);
    const before = store.listArchive(0, 100).entries;
    assertEquals(before.length, 19);

    store = await ServerStore.open(dataDir, TEAMS, STARTER);
    assertEquals(store.currentRound, 4);
    // The unfinished round's games are gone from the listing and from disk.
    const after = store.listArchive(0, 100);
    assertEquals(
      after.entries.map((e) => e.round),
      new Array(16).fill(0).map((_, i) => 1 + (i >> 2)),
    );
    assertEquals(after.missed, 0);
    for (const file of ["archive/r5-g1.ndjson", "games/r5-g1.replay.json"]) {
      assertEquals(await exists(`${dataDir}/${file}`), false, file);
    }
    assertEquals(await store.readArchiveLines("r5-g1"), null);

    // The next round gets a new number, so no game id is used for two games.
    assertEquals(store.nextRoundNumber, 6);
    assertEquals(await store.reserveRoundNumber(), 6);
    const replayed = await playRound(store, 6, 4);
    const ids = store.listArchive(0, 100).entries.map((e) => e.id);
    assertEquals(new Set(ids).size, ids.length);
    assert(!ids.some((id) => id.startsWith("r5-")));
    // Each listed game's number matches the one in its file.
    for (const g of replayed) {
      const header = JSON.parse((await store.readArchiveLines(g.id))!.split("\n")[0]);
      const entry = store.listArchive(0, 100).entries.find((e) => e.id === g.id)!;
      assertEquals(header.g, entry.game);
    }

    // And it stays that way after another restart.
    store = await ServerStore.open(dataDir, TEAMS, STARTER);
    assertEquals(store.nextRoundNumber, 7);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("a round cut short before any game was archived still leaves its number unused", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    let store = await ServerStore.open(dataDir, TEAMS, STARTER);
    assertEquals(await store.reserveRoundNumber(), 1);
    await playRound(store, 1, 4);
    assertEquals(await store.reserveRoundNumber(), 2);
    // Killed after a game's replay was written but before it reached the archive.
    // deno-lint-ignore no-explicit-any
    await store.saveGame(game(2, 1, 5), {} as any, {} as any);

    store = await ServerStore.open(dataDir, TEAMS, STARTER);
    assertEquals(store.nextRoundNumber, 3);
    assertEquals(await exists(`${dataDir}/games/r2-g1.replay.json`), false);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});
