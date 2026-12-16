import { assert, assertEquals } from "@std/assert";
import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { generateMap } from "../engine/map.ts";
import { seatClan } from "../engine/testing.ts";
import type { Frame } from "../engine/types.ts";
import { localPlayer, playGame } from "../play/play_game.ts";
import { replayFrames } from "../play/replay.ts";
import { archiveLines, archiveRoster, clanArchiveLines } from "./archive.ts";

async function playedGame(turns: number) {
  const config = { ...DEFAULT_CONFIG, turns };
  const teams = ["a", "b", "c", "d"];
  const replay = await playGame(
    { seed: 5, config, budget: DEFAULT_BUDGET, map: generateMap(5, config), teams, game: 12 },
    teams.map((_, clan) => localPlayer((state) => seatClan(state, 3 + clan))),
  );
  return { replay, frames: replayFrames(replay) };
}

function parse(text: string): Record<string, unknown>[] {
  assert(text.endsWith("\n"));
  return text.trimEnd().split("\n").map((line) => JSON.parse(line));
}

Deno.test("the archive has a header, every clan's orders, every event and every gnome's position", async () => {
  const { replay, frames } = await playedGame(60);
  const lines = parse(archiveLines(replay, frames, { game: 12, round: 3 }));
  assertEquals(lines[0], {
    t: "game",
    g: 12,
    r: 3,
    size: replay.map.size,
    turns: 60,
    clans: 4,
    burrows: replay.map.burrows,
    map: replay.map.rows,
  });

  // Orders as given, one line per clan and turn.
  const orders = lines.filter((l) => l.t === "orders");
  assertEquals(orders.length, 60 * 4);
  assertEquals(orders[5].n, 2);
  assertEquals(orders[5].c, 1);
  assertEquals(orders[5].o, replay.turns[1][1].orders);

  // Every gnome's position after every turn matches the frames.
  for (const frame of [frames[0], frames[30], frames[60]]) {
    const pos = lines.filter((l) => l.t === "pos" && l.n === frame.turn);
    assertEquals(
      pos,
      frame.gnomes.map((g) => ({ t: "pos", n: frame.turn, c: g.clan, id: g.id, x: g.x, y: g.y })),
    );
  }

  // Every engine event of every turn, under its own type.
  const eventLines = lines.filter((l) => !["game", "orders", "pos"].includes(l.t as string));
  const startLaundry = eventLines.filter((l) => l.n === 0);
  assertEquals(startLaundry.length, frames[0].underpants.length);
  assertEquals(
    eventLines.length - startLaundry.length,
    frames.reduce((sum, f) => sum + f.events.length, 0),
  );
  const deliver = eventLines.find((l) => l.t === "deliver");
  assert(deliver, "the clans delivered nothing in 60 turns");
  assertEquals(Object.keys(deliver).sort(), ["c", "id", "k", "n", "t"]);
  const laundry = eventLines.find((l) => l.t === "laundry" && (l.n as number) > 0);
  assertEquals(Object.keys(laundry!).sort(), ["n", "t", "u", "x", "y"]);
});

Deno.test("event types the archive does not know pass through with their fields", () => {
  const replay = {
    version: 1 as const,
    seed: 1,
    config: { ...DEFAULT_CONFIG, turns: 1 },
    budget: DEFAULT_BUDGET,
    map: { size: 2, rows: ["..", ".."], burrows: [] },
    teams: [],
    turns: [[]],
  };
  const start: Frame = {
    turn: 0,
    stashes: [],
    gnomes: [],
    sleeping: [],
    underpants: [],
    giants: [{ id: 1, x: 1, y: 0, carrier: null }],
    events: [],
  };
  const next = {
    ...start,
    turn: 1,
    events: [
      { type: "giant-carry", clan: 2, id: 4, giant: 1, path: [{ x: 1, y: 1 }] },
      {
        type: "knockout",
        clan: 1,
        id: 2,
        x: 0,
        y: 1,
        droppedUnderpants: true,
        dropped: 2,
        wakes: 21,
        by: [0],
      },
    ],
  } as unknown as Frame;
  const lines = parse(archiveLines(replay, [start, next], { game: 1, round: 0 }));
  assertEquals(lines.slice(1), [
    { t: "giant", n: 0, id: 1, x: 1, y: 0 },
    { t: "giant-carry", n: 1, c: 2, id: 4, gi: 1, path: [{ x: 1, y: 1 }] },
    { t: "knockout", n: 1, c: 1, id: 2, x: 0, y: 1, k: 2, w: 21, by: [0] },
  ]);
});

Deno.test("the roster maps clan numbers to clan ids, clan names and team names", () => {
  const clans = [{ id: "id-x", name: "Clan X" }, { id: "id-y", name: "Clan Y" }];
  assertEquals(archiveRoster("r2-g1", { game: 9, round: 2 }, clans, ["x", "y"]), {
    id: "r2-g1",
    game: 9,
    round: 2,
    clans: [
      { c: 0, id: "id-x", name: "Clan X", team: "x" },
      { c: 1, id: "id-y", name: "Clan Y", team: "y" },
    ],
  });
});

Deno.test("a clan's part of the archive holds no other clan's orders, positions or events", async () => {
  const { replay, frames } = await playedGame(60);
  const all = archiveLines(replay, frames, { game: 12, round: 3 });
  const lines = parse(clanArchiveLines(all, [1]));
  const full = parse(all);

  // The map, the laundry and the giant underpants are there as they are.
  assertEquals(lines[0], full[0]);
  const shared = (l: Record<string, unknown>) =>
    ["game", "laundry", "giant"].includes(l.t as string);
  assertEquals(lines.filter(shared), full.filter(shared));

  // Everything else is clan 1's own, or a knockout clan 1 gave.
  for (const line of lines.filter((l) => !shared(l))) {
    const gave = line.t === "knockout" && (line.by as number[]).includes(1);
    assert(line.c === 1 || gave, `another clan's line: ${JSON.stringify(line)}`);
  }
  // And none of clan 1's own lines are missing.
  assertEquals(
    lines.filter((l) => l.c === 1),
    full.filter((l) => l.c === 1),
  );
  assert(lines.some((l) => l.t === "pos" && l.c === 1));
  assert(lines.some((l) => l.t === "orders" && l.c === 1));
  assert(!lines.some((l) => l.t === "pos" && l.c !== 1));
});
