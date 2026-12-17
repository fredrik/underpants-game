import { assert, assertEquals, assertNotEquals, assertThrows } from "@std/assert";
import { DEFAULT_CONFIG } from "./config.ts";
import { Game } from "./game.ts";
import { rotate } from "./geometry.ts";
import { Rng } from "./rng.ts";
import type { Laundry } from "./laundry.ts";
import {
  at,
  fixture,
  gnome,
  name,
  only,
  parseFixture,
  play,
  seatClan,
  symmetricMap,
  TEST_CONFIG,
} from "./testing.ts";
import type { Config, Event, Frame, GameMap, Orders, Pos } from "./types.ts";

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

const QUARTER = [
  "##########",
  "#.........",
  "#.0.......",
  "#.........",
  "#.....##..",
  "#.....##..",
  "#.........",
  "#.........",
  "#.........",
  "#.........",
];

Deno.test("each clan starts with three gnomes next to its burrow, turned with its seat", () => {
  const map = symmetricMap(QUARTER);
  const game = new Game(map, { ...DEFAULT_CONFIG, size: map.size }, 1);
  const start = game.frame();
  assertEquals(start.turn, 0);
  assertEquals(start.events, []);
  assertEquals(start.stashes, [6, 6, 6, 6]);
  const clan0 = start.gnomes.filter((g) => g.clan === 0);
  assertEquals(clan0.map((g) => g.id), [1, 2, 3]);
  // Towards the middle first, then its clockwise and anticlockwise neighbours.
  assertEquals(clan0.map((g) => [g.x, g.y]), [[3, 3], [2, 3], [3, 2]]);
  for (let c = 1; c < 4; c++) {
    const mine = start.gnomes.filter((g) => g.clan === c);
    assertEquals(mine.map((g) => g.id), [1, 2, 3]);
    mine.forEach((g, i) => assertEquals({ x: g.x, y: g.y }, rotate(clan0[i], map.size, c)));
  }
});

Deno.test("the first laundry batch is out before turn 1, the same in every quarter", () => {
  const map = symmetricMap(QUARTER);
  const game = new Game(map, { ...DEFAULT_CONFIG, size: map.size }, 1);
  const piles = game.frame().underpants;
  assertEquals(piles.length, 4 * DEFAULT_CONFIG.laundry.first);
  const key = (p: { x: number; y: number }) => `${p.x},${p.y}`;
  const set = new Set(piles.map(key));
  for (const p of piles) {
    assertEquals(p.underpants, DEFAULT_CONFIG.laundry.underpants);
    assert(set.has(key(rotate(p, map.size))));
  }
});

Deno.test("the turn counts up and the game is over after the last turn", () => {
  const game = fixture(["#####", "#0.1#", "#...#", "#a.b#", "#####"], { config: { turns: 2 } });
  assertEquals(game.turn, 0);
  assertEquals(game.state(0).turn, 1);
  play(game);
  assertEquals(game.turn, 1);
  assertEquals(game.state(1).turn, 2);
  assertEquals(game.over, false);
  play(game);
  assertEquals(game.over, true);
  assertThrows(() => play(game));
});

// ---------------------------------------------------------------------------
// 1. Orders
// ---------------------------------------------------------------------------

const OPEN = [
  "#########",
  "#0.....1#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#########",
];

/** OPEN with gnomes drawn in: `place(OPEN, { "3,3": "a" })`. */
function place(rows: string[], gnomes: Record<string, string>): string[] {
  const grid = rows.map((r) => [...r]);
  for (const [k, ch] of Object.entries(gnomes)) {
    const [x, y] = k.split(",").map(Number);
    grid[y][x] = ch;
  }
  return grid.map((r) => r.join(""));
}

Deno.test("unknown ids and invalid actions are ignored and counted", () => {
  const game = fixture(place(OPEN, { "2,3": "a", "4,3": "a", "6,5": "b" }), {
    sleeping: [{ clan: 0, id: 7, wakes: 99 }],
  });
  const events = game.step([
    {
      actions: JSON.parse(
        '{"1":"east","2":"fly","99":"north","01":"west","abc":"stay","7":"stay","1.0":"stay"}',
      ),
    },
    { actions: JSON.parse('{"1":5,"2":"north"}') },
  ]);
  assertEquals(only(events, "ignored"), [
    { type: "ignored", clan: 0, reason: "unknown-gnome", count: 5 },
    { type: "ignored", clan: 0, reason: "invalid-action", count: 1 },
    { type: "ignored", clan: 1, reason: "unknown-gnome", count: 1 },
    { type: "ignored", clan: 1, reason: "invalid-action", count: 1 },
  ]);
  assertEquals(at(game, "a1"), [3, 3], "valid entries still count");
  assertEquals(at(game, "a2"), [4, 3], "an invalid action stays");
});

Deno.test("a gnome left out stays, and null orders keep the whole clan still", () => {
  const game = fixture(place(OPEN, { "2,3": "a", "4,3": "a", "6,5": "b" }));
  const events = game.step([{ actions: { 1: "east" } }, null]);
  assertEquals(at(game, "a1"), [3, 3]);
  assertEquals(at(game, "a2"), [4, 3]);
  assertEquals(at(game, "b1"), [6, 5]);
  assertEquals(events, []);
});

Deno.test("garbage orders never throw", () => {
  const game = fixture(place(OPEN, { "2,3": "a", "4,3": "a", "6,5": "b" }), {
    config: { turns: 1000 },
  });
  const hostile = new Proxy({}, {
    get() {
      throw new Error("no");
    },
    ownKeys() {
      throw new Error("no");
    },
  });
  const garbage: unknown[] = [
    undefined,
    null,
    0,
    5,
    "north",
    true,
    [],
    ["north", "east"],
    {},
    { actions: null },
    { actions: "north" },
    { actions: 7 },
    { actions: ["north", "south"] },
    { actions: { 1: {} } },
    { actions: { 1: null, 2: ["east"] } },
    { actions: { "-1": "east", "1e0": "east", "Infinity": "east", "NaN": "east" } },
    { actions: { "99999999999999999999": "east" } },
    JSON.parse('{"actions":{"__proto__":"north","constructor":"east"},"recruit":"yes"}'),
    JSON.parse('{"__proto__":{"recruit":true},"actions":{"1":"toString"}}'),
    { actions: { 1: "North", 2: " east" }, recruit: 1 },
    hostile,
    { actions: hostile },
  ];
  for (const g of garbage) {
    game.step([g as Orders, g as Orders]);
    game.step([g as Orders] as Orders[]);
  }
  // Random JSON-ish values.
  const rng = new Rng(3);
  const value = (depth: number): unknown => {
    switch (rng.int(0, 7)) {
      case 0:
        return null;
      case 1:
        return rng.int(-5, 5);
      case 2:
        return ["north", "east", "south", "west", "stay", "pickup", "drop", "x"][rng.int(0, 7)];
      case 3:
        return rng.next() < 0.5;
      case 4:
        return depth > 2 ? 1 : [value(depth + 1), value(depth + 1)];
      default: {
        if (depth > 2) return "1";
        const o: Record<string, unknown> = {};
        for (let i = rng.int(0, 4); i > 0; i--) o[String(rng.int(-1, 4))] = value(depth + 1);
        if (rng.next() < 0.5) o.actions = value(depth + 1);
        if (rng.next() < 0.3) o.recruit = value(depth + 1);
        return o;
      }
    }
  };
  for (let t = 0; t < 300; t++) game.step([value(0) as Orders, value(0) as Orders]);
  assert(game.turn > 300);
});

// ---------------------------------------------------------------------------
// 2. Move
// ---------------------------------------------------------------------------

Deno.test("gnomes move one tile", () => {
  const game = fixture(place(OPEN, { "3,3": "a" }));
  play(game, { a1: "north" });
  assertEquals(at(game, "a1"), [3, 2]);
  play(game, { a1: "east" });
  assertEquals(at(game, "a1"), [4, 2]);
  play(game, { a1: "south" });
  assertEquals(at(game, "a1"), [4, 3]);
  play(game, { a1: "west" });
  assertEquals(at(game, "a1"), [3, 3]);
  for (const a of ["stay", "pickup", "drop"] as const) {
    play(game, { a1: a });
    assertEquals(at(game, "a1"), [3, 3]);
  }
});

Deno.test("a move into a wall or a burrow fails", () => {
  const game = fixture(place(OPEN, { "1,3": "a", "6,1": "b", "1,2": "a" }));
  const events = play(game, { a1: "north", a2: "west", b1: "east" });
  assertEquals(at(game, "a1"), [1, 2]);
  assertEquals(at(game, "a2"), [1, 3]);
  assertEquals(at(game, "b1"), [6, 1]);
  assertEquals(only(events, "blocked"), [
    { type: "blocked", clan: 0, id: 1, by: "burrow" },
    { type: "blocked", clan: 0, id: 2, by: "wall" },
    { type: "blocked", clan: 1, id: 1, by: "burrow" },
  ]);
});

Deno.test("own gnomes wanting the same tile all fail", () => {
  const game = fixture(place(OPEN, { "2,4": "a", "4,4": "a" }));
  const events = play(game, { a1: "east", a2: "west" });
  assertEquals(at(game, "a1"), [2, 4]);
  assertEquals(at(game, "a2"), [4, 4]);
  assertEquals(only(events, "blocked").map((e) => e.by), ["own", "own"]);
});

Deno.test("an enemy wanting the same tile blocks as an enemy", () => {
  const game = fixture(place(OPEN, { "2,4": "a", "4,4": "b" }));
  const events = play(game, { a1: "east", b1: "west" });
  assertEquals(at(game, "a1"), [2, 4]);
  assertEquals(at(game, "b1"), [4, 4]);
  assertEquals(only(events, "blocked").map((e) => e.by), ["enemy", "enemy"]);
});

Deno.test("a collision with both own and enemy gnomes counts as enemy", () => {
  const game = fixture(place(OPEN, { "2,4": "a", "4,4": "a", "3,5": "b" }));
  const events = play(game, { a1: "east", a2: "west", b1: "north" });
  assertEquals(only(events, "blocked"), [
    { type: "blocked", clan: 0, id: 1, by: "enemy" },
    { type: "blocked", clan: 0, id: 2, by: "enemy" },
    { type: "blocked", clan: 1, id: 1, by: "enemy" },
  ]);
});

Deno.test("a move onto a gnome that stays fails", () => {
  const game = fixture(place(OPEN, { "2,4": "a", "3,4": "a", "5,3": "b", "5,4": "a" }));
  const events = play(game, { a1: "east", b1: "south" });
  assertEquals(at(game, "a1"), [2, 4]);
  assertEquals(at(game, "b1"), [5, 3]);
  assertEquals(only(events, "blocked"), [
    { type: "blocked", clan: 0, id: 1, by: "own" },
    { type: "blocked", clan: 1, id: 1, by: "enemy" },
  ]);
});

Deno.test("two gnomes swapping places both fail", () => {
  const game = fixture(place(OPEN, { "2,3": "a", "3,3": "a", "2,5": "a", "3,5": "b" }));
  const events = play(game, { a1: "east", a2: "west", a3: "east", b1: "west" });
  assertEquals(at(game, "a1"), [2, 3]);
  assertEquals(at(game, "a2"), [3, 3]);
  assertEquals(at(game, "a3"), [2, 5]);
  assertEquals(at(game, "b1"), [3, 5]);
  assertEquals(only(events, "blocked"), [
    { type: "blocked", clan: 0, id: 1, by: "own" },
    { type: "blocked", clan: 0, id: 2, by: "own" },
    { type: "blocked", clan: 0, id: 3, by: "enemy" },
    { type: "blocked", clan: 1, id: 1, by: "enemy" },
  ]);
});

Deno.test("a gnome may step onto a tile that another gnome leaves, friend or enemy", () => {
  const game = fixture(place(OPEN, { "2,3": "a", "3,3": "a", "2,5": "a", "3,5": "b" }));
  const events = play(game, { a1: "east", a2: "east", a3: "east", b1: "east" });
  assertEquals(at(game, "a1"), [3, 3]);
  assertEquals(at(game, "a2"), [4, 3]);
  assertEquals(at(game, "a3"), [3, 5]);
  assertEquals(at(game, "b1"), [4, 5]);
  assertEquals(only(events, "blocked"), []);
});

Deno.test("a failed move fails every gnome lined up behind it", () => {
  // a3 walks into the wall; a2 and a1 were following it. b1 follows a4,
  // which runs into b2 standing still.
  const game = fixture(
    place(OPEN, { "5,2": "a", "6,2": "a", "7,2": "a", "2,5": "b", "3,5": "a", "4,5": "b" }),
  );
  const events = play(game, { a1: "east", a2: "east", a3: "east", b1: "east", a4: "east" });
  assertEquals(at(game, "a1"), [5, 2]);
  assertEquals(at(game, "a2"), [6, 2]);
  assertEquals(at(game, "a3"), [7, 2]);
  assertEquals(at(game, "b1"), [2, 5]);
  assertEquals(at(game, "a4"), [3, 5]);
  assertEquals(only(events, "blocked"), [
    { type: "blocked", clan: 0, id: 1, by: "own" },
    { type: "blocked", clan: 0, id: 2, by: "own" },
    { type: "blocked", clan: 0, id: 3, by: "wall" },
    { type: "blocked", clan: 0, id: 4, by: "enemy" },
    { type: "blocked", clan: 1, id: 1, by: "enemy" },
  ]);
});

Deno.test("four gnomes rotate in a ring, whoever they belong to", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "b", "3,4": "a", "4,4": "b" }), {
    hp: { a1: 9, a2: 9, b1: 9, b2: 9 },
  });
  const events = play(game, { a1: "east", b1: "south", b2: "west", a2: "north" });
  assertEquals(at(game, "a1"), [4, 3]);
  assertEquals(at(game, "b1"), [4, 4]);
  assertEquals(at(game, "b2"), [3, 4]);
  assertEquals(at(game, "a2"), [3, 3]);
  assertEquals(only(events, "blocked"), []);
});

Deno.test("a ring with one gnome that stays does not turn", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "a", "3,4": "a", "4,4": "a" }));
  const events = play(game, { a1: "east", a2: "south", a4: "west" });
  assertEquals(at(game, "a1"), [3, 3]);
  assertEquals(at(game, "a2"), [4, 3]);
  assertEquals(at(game, "a4"), [4, 4]);
  assertEquals(only(events, "blocked").length, 3);
});

// ---------------------------------------------------------------------------
// 3. Fight
// ---------------------------------------------------------------------------

Deno.test("each gnome takes 1 damage for every enemy fighter next to it, diagonals included", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,4": "b", "2,4": "b", "5,5": "b" }));
  const events = play(game);
  assertEquals(gnome(game, "a1")!.hp, 1);
  assertEquals(gnome(game, "b1")!.hp, 2);
  assertEquals(gnome(game, "b2")!.hp, 2);
  assertEquals(gnome(game, "b3")!.hp, 3, "not next to a1; own gnomes do not fight");
  assertEquals(only(events, "hit"), [
    { type: "hit", clan: 0, id: 1, damage: 2, by: [{ clan: 1, id: 1 }, { clan: 1, id: 2 }] },
    { type: "hit", clan: 1, id: 1, damage: 1, by: [{ clan: 0, id: 1 }] },
    { type: "hit", clan: 1, id: 2, damage: 1, by: [{ clan: 0, id: 1 }] },
  ]);
});

Deno.test("fights are settled from where the gnomes stand after the move", () => {
  const game = fixture(place(OPEN, { "2,3": "a", "4,3": "b", "2,5": "a", "4,5": "b" }));
  // a1 steps away as b1 comes closer; a2 and b2 walk into each other's reach.
  const events = play(game, { a1: "west", b1: "west", a2: "east" });
  assertEquals(only(events, "hit").map((e) => name(e.clan, e.id)), ["a2", "b2"]);
});

Deno.test("a carrying gnome deals no damage, even when it drops", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "B", "3,5": "a", "4,5": "B" }));
  const events = play(game, { b2: "drop" });
  assertEquals(only(events, "hit").map((e) => name(e.clan, e.id)), ["b1", "b2"]);
});

Deno.test("a gnome ordering pickup deals no damage but takes it", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "b" }));
  const events = play(game, { b1: "pickup" });
  assertEquals(only(events, "hit").map((e) => name(e.clan, e.id)), ["b1"]);
});

Deno.test("an empty-handed gnome ordering drop fights like one that stays", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "b" }));
  const events = play(game, { b1: "drop" });
  assertEquals(only(events, "hit").map((e) => name(e.clan, e.id)), ["a1", "b1"]);
});

// ---------------------------------------------------------------------------
// 4. Knocked out
// ---------------------------------------------------------------------------

const THREE = [
  "#########",
  "#0.....1#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#2......#",
  "#.......#",
  "#########",
];

Deno.test("a gnome at 0 HP drops its underpants, leaves the map and sleeps", () => {
  const game = fixture(place(THREE, { "3,3": "A", "4,3": "b", "3,4": "c" }), {
    hp: { a1: 2 },
    config: { sleepTurns: 20 },
  });
  const events = play(game);
  assertEquals(gnome(game, "a1"), undefined);
  assertEquals(only(events, "knockout"), [
    {
      type: "knockout",
      clan: 0,
      id: 1,
      x: 3,
      y: 3,
      droppedUnderpants: true,
      dropped: 1,
      wakes: 21,
      by: [1, 2],
    },
  ]);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 1 }]);
  assertEquals(game.frame().sleeping, [{ clan: 0, id: 1, wakes: 21 }]);
  assertEquals(game.state(0).sleeping, [{ id: 1, wakes: 21 }]);
  assertEquals(game.state(0).gnomes, []);
});

Deno.test("knockouts happen at once, so two gnomes can knock each other out", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "b" }), { hp: { a1: 1, b1: 1 } });
  const events = play(game);
  assertEquals(
    only(events, "knockout").map((e) => [name(e.clan, e.id), e.droppedUnderpants, e.by]),
    [
      ["a1", false, [1]],
      ["b1", false, [0]],
    ],
  );
  assertEquals(game.frame().gnomes, []);
});

Deno.test("a knocked-out gnome does not pick up", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "b" }), {
    hp: { a1: 1 },
    underpants: [{ x: 3, y: 3, underpants: 2 }],
  });
  const events = play(game, { a1: "pickup" });
  assertEquals(only(events, "pickup"), []);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 2 }]);
});

// ---------------------------------------------------------------------------
// 5. Carry
// ---------------------------------------------------------------------------

Deno.test("pickup takes one underpants from the tile, until the gnome carries 2", () => {
  const game = fixture(place(OPEN, { "3,3": "a" }), {
    underpants: [{ x: 3, y: 3, underpants: 3 }],
  });
  const events = play(game, { a1: "pickup" });
  assertEquals(only(events, "pickup"), [{ type: "pickup", clan: 0, id: 1 }]);
  assertEquals(gnome(game, "a1")!.carrying, true);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 2 }]);
  assertEquals(only(play(game, { a1: "pickup" }), "pickup").length, 1);
  assertEquals(gnome(game, "a1")!.carried, 2);
  // A gnome carries two underpants at most.
  assertEquals(only(play(game, { a1: "pickup" }), "pickup"), []);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 1 }]);
});

Deno.test("pickup on a tile without underpants does nothing", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "*" }));
  const events = play(game, { a1: "pickup" });
  assertEquals(only(events, "pickup"), []);
  assertEquals(gnome(game, "a1")!.carrying, false);
});

Deno.test("underpants are not picked up without a pickup order", () => {
  const game = fixture(place(OPEN, { "2,3": "a", "3,3": "*" }));
  play(game, { a1: "east" });
  assertEquals(gnome(game, "a1")!.carrying, false);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 1 }]);
});

Deno.test("drop puts the underpants on the tile", () => {
  const game = fixture(place(OPEN, { "3,3": "A" }), {
    underpants: [{ x: 3, y: 3, underpants: 1 }],
  });
  const events = play(game, { a1: "drop" });
  assertEquals(only(events, "drop"), [{ type: "drop", clan: 0, id: 1, count: 1 }]);
  assertEquals(gnome(game, "a1")!.carrying, false);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 2 }]);
  assertEquals(only(play(game, { a1: "drop" }), "drop"), [], "nothing to drop");
});

Deno.test("a carrying gnome next to its own burrow delivers", () => {
  const game = fixture(place(OPEN, { "3,2": "A", "6,3": "B" }));
  const events = play(game, { a1: "west", b1: "west" });
  assertEquals(at(game, "a1"), [2, 2]);
  assertEquals(only(events, "deliver"), [{ type: "deliver", clan: 0, id: 1, count: 1 }]);
  assertEquals(game.stashes, [1, 0]);
  assertEquals(gnome(game, "a1")!.carrying, false);
});

Deno.test("with a carry cap of 3, a gnome picks up one a turn until it holds 3", () => {
  const game = fixture(place(OPEN, { "3,3": "a" }), {
    underpants: [{ x: 3, y: 3, underpants: 5 }],
    config: { carryCap: 3 },
  });
  for (let i = 1; i <= 3; i++) {
    assertEquals(only(play(game, { a1: "pickup" }), "pickup").length, 1);
    assertEquals(gnome(game, "a1")!.carried, i);
  }
  assertEquals(only(play(game, { a1: "pickup" }), "pickup"), [], "the cap is reached");
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 2 }]);
  assertEquals(game.state(0).carryCap, 3);
  assertEquals(game.state(0).gnomes[0].carried, 3);
});

Deno.test("a gnome carrying several delivers, drops and is knocked out with all of them", () => {
  const load = (rows: string[], hp?: Record<string, number>) => {
    const game = fixture(rows, {
      underpants: [{ x: 2, y: 3, underpants: 3 }],
      config: { carryCap: 3 },
      hp,
    });
    play(game, { a1: "pickup" });
    play(game, { a1: "pickup" });
    return game;
  };

  const deliver = load(place(OPEN, { "2,3": "a" }));
  const delivered = play(deliver, { a1: "north" });
  assertEquals(only(delivered, "deliver"), [{ type: "deliver", clan: 0, id: 1, count: 2 }]);
  assertEquals(deliver.stashes, [2, 0]);

  const drop = load(place(OPEN, { "2,3": "a" }));
  assertEquals(only(play(drop, { a1: "drop" }), "drop"), [
    { type: "drop", clan: 0, id: 1, count: 2 },
  ]);
  assertEquals(drop.frame().underpants, [{ x: 2, y: 3, underpants: 3 }]);

  // An enemy fighter next to it takes it from 3 HP to 1 while it loads, then knocks it out.
  const knocked = load(place(OPEN, { "2,3": "a", "3,4": "b" }), { a1: 3 });
  const events = play(knocked);
  assertEquals(only(events, "knockout").map((e) => e.dropped), [2]);
  assertEquals(knocked.frame().underpants, [{ x: 2, y: 3, underpants: 3 }]);
});

Deno.test("a carrying gnome next to another clan's burrow does not deliver", () => {
  const game = fixture(place(OPEN, { "6,2": "A" }));
  const events = play(game);
  assertEquals(only(events, "deliver"), []);
  assertEquals(game.stashes, [0, 0]);
});

Deno.test("underpants picked up next to the burrow are delivered the same turn", () => {
  const game = fixture(place(OPEN, { "2,2": "a" }), {
    underpants: [{ x: 2, y: 2, underpants: 3 }],
  });
  const events = play(game, { a1: "pickup" });
  assertEquals(events.map((e) => e.type), ["pickup", "deliver"]);
  assertEquals(game.stashes, [1, 0]);
  assertEquals(game.frame().underpants, [{ x: 2, y: 2, underpants: 2 }]);
});

Deno.test("a gnome that drops next to its burrow leaves the underpants on the tile", () => {
  const game = fixture(place(OPEN, { "2,2": "A" }));
  const events = play(game, { a1: "drop" });
  assertEquals(events.map((e) => e.type), ["drop"]);
  assertEquals(game.stashes, [0, 0]);
  assertEquals(game.frame().underpants, [{ x: 2, y: 2, underpants: 1 }]);
});

// ---------------------------------------------------------------------------
// 6. Heal
// ---------------------------------------------------------------------------

Deno.test("a gnome next to its own burrow heals up to full HP", () => {
  const game = fixture(place(OPEN, { "2,2": "a", "1,2": "a", "6,2": "a" }), {
    hp: { a1: 1, a3: 1 },
  });
  let events = play(game);
  assertEquals(only(events, "heal"), [{ type: "heal", clan: 0, id: 1 }]);
  assertEquals(gnome(game, "a1")!.hp, 2);
  assertEquals(gnome(game, "a3")!.hp, 1, "another clan's burrow does not heal");
  events = play(game);
  assertEquals(gnome(game, "a1")!.hp, 3);
  events = play(game);
  assertEquals(only(events, "heal"), [], "no heal event at full HP");
  assertEquals(gnome(game, "a1")!.hp, 3);
});

Deno.test("a gnome hit next to its burrow heals in the same turn", () => {
  const game = fixture(place(OPEN, { "2,2": "a", "3,3": "b" }));
  const events = play(game);
  assertEquals(events.map((e) => e.type), ["hit", "hit", "heal"]);
  assertEquals(gnome(game, "a1")!.hp, 3);
  assertEquals(gnome(game, "b1")!.hp, 2);
});

// ---------------------------------------------------------------------------
// 7. Wake
// ---------------------------------------------------------------------------

Deno.test("a knocked-out gnome wakes on its wake turn at full HP next to its burrow", () => {
  const game = fixture(place(OPEN, { "4,3": "a", "5,3": "b" }), {
    hp: { a1: 1 },
    config: { sleepTurns: 3 },
  });
  play(game);
  assertEquals(game.state(0).sleeping, [{ id: 1, wakes: 4 }]);
  play(game, { b1: "east" });
  play(game);
  assertEquals(gnome(game, "a1"), undefined, "still asleep after turn 3");
  const events = play(game);
  assertEquals(only(events, "wake"), [{ type: "wake", clan: 0, id: 1, x: 2, y: 2 }]);
  assertEquals(gnome(game, "a1")!.hp, 3);
  assertEquals(game.state(0).sleeping, []);
});

Deno.test("one gnome wakes per turn: the one that slept longest, then the lowest id", () => {
  const game = fixture(OPEN, {
    sleeping: [
      { clan: 0, id: 4, wakes: 2 },
      { clan: 0, id: 3, wakes: 2 },
      { clan: 0, id: 7, wakes: 1 },
    ],
  });
  const woke = () => only(play(game), "wake").map((e) => e.id);
  assertEquals(woke(), [7]);
  assertEquals(woke(), [3]);
  assertEquals(woke(), [4]);
  assertEquals(woke(), []);
});

// Burrow 0 sits in the corner at (1,1), so only (2,1), (1,2) and (2,2) are
// open next to it. FULL takes those and the tiles around them:
// a1 (2,1), a2 (3,1), a3 (1,2), a4 (2,2), a5 (3,2), a6 (1,3), a7 (2,3), a8 (3,3).
const FULL = place(OPEN, {
  "2,1": "a",
  "3,1": "a",
  "1,2": "a",
  "2,2": "a",
  "3,2": "a",
  "1,3": "a",
  "2,3": "a",
  "3,3": "a",
});

Deno.test("a waking gnome waits while every tile next to the burrow is taken", () => {
  const game = fixture(FULL, { sleeping: [{ clan: 0, id: 20, wakes: 1 }] });
  assertEquals(only(play(game), "wake"), []);
  assertEquals(game.state(0).sleeping, [{ id: 20, wakes: 1 }]);
  // a3 cannot leave while a6 stands behind it.
  assertEquals(only(play(game, { a3: "south" }), "wake"), []);
  // a6 steps away and a3 follows, which frees (1,2).
  const events = play(game, { a6: "south", a3: "south" });
  assertEquals(only(events, "wake"), [{ type: "wake", clan: 0, id: 20, x: 1, y: 2 }]);
});

// ---------------------------------------------------------------------------
// 8. Recruit
// ---------------------------------------------------------------------------

Deno.test("recruiting pays the cost and places a new gnome at full HP", () => {
  const game = fixture(place(OPEN, { "4,4": "a" }), { stashes: [7, 0] });
  const events = play(game, {}, [0]);
  assertEquals(only(events, "recruit"), [{ type: "recruit", clan: 0, id: 2, x: 2, y: 2 }]);
  assertEquals(game.stashes, [4, 0]);
  assertEquals(gnome(game, "a2")!.hp, 3);
  play(game, {}, [0]);
  assertEquals(game.stashes, [1, 0]);
  assertEquals(only(play(game, {}, [0]), "recruit"), [], "too poor");
  assertEquals(game.stashes, [1, 0]);
});

Deno.test("only recruit: true recruits", () => {
  const game = fixture(OPEN, { stashes: [9, 9] });
  game.step([{ recruit: "yes" } as unknown as Orders, { recruit: 1 } as unknown as Orders]);
  assertEquals(game.stashes, [9, 9]);
});

Deno.test("a full burrow cannot recruit and nothing is paid", () => {
  const game = fixture(FULL, { stashes: [9, 0] });
  const events = play(game, {}, [0]);
  assertEquals(only(events, "recruit"), []);
  assertEquals(game.stashes, [9, 0]);
});

Deno.test("a gnome that woke may take the last free tile from a recruit", () => {
  // Burrow 0 in the corner has 3 open tiles; two are taken.
  const game = fixture(place(OPEN, { "2,1": "a", "1,2": "a" }), {
    stashes: [9, 0],
    sleeping: [{ clan: 0, id: 9, wakes: 1 }],
  });
  const events = play(game, {}, [0]);
  assertEquals(only(events, "wake").map((e) => [e.x, e.y]), [[2, 2]]);
  assertEquals(only(events, "recruit"), []);
  assertEquals(game.stashes, [9, 0]);
});

Deno.test("ids are counted per clan and never reused", () => {
  const game = fixture(place(OPEN, { "4,4": "a", "4,5": "b", "5,5": "a" }), {
    hp: { a1: 1 },
    stashes: [3, 3],
  });
  play(game, {}, [0, 1]);
  assertEquals(gnome(game, "a1"), undefined);
  const ids = game.frame().gnomes.map((g) => name(g.clan, g.id));
  assertEquals(ids, ["a2", "a3", "b1", "b2"]);
});

Deno.test("a new gnome avoids the tile with the most enemy fighters next to it", () => {
  // Clan 0's burrow is at (2,2); the middle of the map is to the south-east,
  // so its tie-break order starts at (3,3), then (2,3) clockwise.
  const rows = [
    "#########",
    "#.......#",
    "#.0.....#",
    "#.......#",
    "#.......#",
    "#.......#",
    "#......1#",
    "#.......#",
    "#########",
  ];
  let game = fixture(rows, { stashes: [9, 0] });
  assertEquals(only(play(game, {}, [0]), "recruit").map((e) => [e.x, e.y]), [[3, 3]]);

  game = fixture(place(rows, { "4,4": "b" }), { stashes: [9, 0] });
  assertEquals(only(play(game, {}, [0]), "recruit").map((e) => [e.x, e.y]), [[2, 3]]);

  // A carrying enemy is not a fighter.
  game = fixture(place(rows, { "4,4": "B" }), { stashes: [9, 0] });
  assertEquals(only(play(game, {}, [0]), "recruit").map((e) => [e.x, e.y]), [[3, 3]]);
});

// ---------------------------------------------------------------------------
// 9. Laundry
// ---------------------------------------------------------------------------

Deno.test("laundry appears every `every` turns, with events", () => {
  const map = symmetricMap(QUARTER);
  const laundry = { ...DEFAULT_CONFIG.laundry, first: 0, every: 3, baskets: 2, underpants: 4 };
  const game = new Game(map, { ...DEFAULT_CONFIG, size: map.size, laundry }, 5);
  assertEquals(game.frame().underpants, []);
  const none: Orders[] = [{}, {}, {}, {}];
  assertEquals(only(game.step(none), "laundry"), []);
  assertEquals(only(game.step(none), "laundry"), []);
  const events = only(game.step(none), "laundry");
  assertEquals(events.length, 8);
  for (const e of events) assertEquals(e.underpants, 4);
  const total = game.frame().underpants.reduce((s, p) => s + p.underpants, 0);
  assertEquals(total, 32);
});

// ---------------------------------------------------------------------------
// Giant underpants
// ---------------------------------------------------------------------------

/** A laundry source that brings giant underpants on the turns given, and nothing else. */
function giantLaundry(byTurn: Record<number, Pos[]>): Laundry {
  return { next: ({ turn }) => ({ piles: [], giants: byTurn[turn] ?? [] }) };
}

/** OPEN with the given laundry source and config changes. */
function withLaundry(laundry: Laundry, config: Partial<Config> = {}): Game {
  const { map } = parseFixture(OPEN);
  return new Game(map, { ...TEST_CONFIG, clans: 2, ...config }, 1, { stashes: [0, 0] }, {
    laundry,
  });
}

Deno.test("giant underpants appear in the Laundry step, with ids in order of appearance", () => {
  const game = withLaundry(
    giantLaundry({ 0: [{ x: 3, y: 3 }], 2: [{ x: 5, y: 5 }, { x: 4, y: 6 }] }),
  );
  const start = game.frame();
  assertEquals(start.giants, [{ id: 1, x: 3, y: 3, carrier: null }]);
  assertEquals(start.events, [], "no events before turn 1");
  assertEquals(only(play(game), "giant"), []);
  const events = play(game);
  assertEquals(only(events, "giant"), [
    { type: "giant", id: 2, x: 5, y: 5 },
    { type: "giant", id: 3, x: 4, y: 6 },
  ]);
  assertEquals(game.frame().giants!.map((g) => g.id), [1, 2, 3]);
});

Deno.test("without giant underpants in the config, none appear", () => {
  const game = withLaundry(giantLaundry({ 0: [{ x: 3, y: 3 }], 1: [{ x: 5, y: 5 }] }), {
    giant: undefined,
  });
  assertEquals(game.frame().giants, []);
  assertEquals(only(play(game), "giant"), []);
  assertEquals(game.state(0).giants, []);
  const { map, setup } = parseFixture(place(OPEN, { "3,3": "G" }));
  assertThrows(() => new Game(map, { ...TEST_CONFIG, clans: 2, giant: undefined }, 1, setup));
});

Deno.test("plain laundry brings giant underpants only when the config has them", () => {
  const map = symmetricMap(QUARTER);
  const config = { ...DEFAULT_CONFIG, size: map.size, turns: 45 };
  const none: Orders[] = [{}, {}, {}, {}];
  const game = new Game(map, config, 3);
  const old = new Game(map, { ...config, giant: undefined }, 3);
  for (let turn = 1; turn <= 45; turn++) {
    const giants = only(game.step(none), "giant");
    assertEquals(giants.length, turn === 40 ? 1 : 0, `turn ${turn}`);
    assertEquals(only(old.step(none), "giant"), []);
  }
  assertEquals(game.frame().giants!.length, 1);
  assertEquals(old.frame().giants, []);
  assertEquals(old.frame().underpants, game.frame().underpants, "the baskets are the same");
});

Deno.test("an empty-handed gnome picks up giant underpants before underpants on the tile", () => {
  const game = fixture(place(OPEN, { "3,3": "a" }), {
    giants: [{ x: 3, y: 3 }],
    underpants: [{ x: 3, y: 3, underpants: 2 }],
  });
  const events = play(game, { a1: "pickup" });
  assertEquals(only(events, "pickup"), [{ type: "pickup", clan: 0, id: 1, giant: 1 }]);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 2 }]);
  assertEquals(game.frame().giants, [{ id: 1, x: 3, y: 3, carrier: { clan: 0, id: 1 } }]);
  assertEquals(gnome(game, "a1"), {
    clan: 0,
    id: 1,
    x: 3,
    y: 3,
    hp: 3,
    carrying: true,
    carried: 0,
    giant: true,
  });
  // It carries nothing else.
  assertEquals(only(play(game, { a1: "pickup" }), "pickup"), []);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 2 }]);
  assertEquals(gnome(game, "a1")!.carried, 0);
});

Deno.test("of several giant underpants on a tile, the lowest id is picked up", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "5,5": "a" }), {
    giants: [{ x: 5, y: 5 }, { x: 3, y: 3 }, { x: 3, y: 3 }],
  });
  const events = play(game, { a1: "pickup" });
  assertEquals(only(events, "pickup"), [{ type: "pickup", clan: 0, id: 1, giant: 2 }]);
  assertEquals(game.frame().giants!.map((g) => g.carrier), [null, { clan: 0, id: 1 }, null]);
});

Deno.test("a gnome carrying underpants cannot pick up giant underpants", () => {
  const game = fixture(place(OPEN, { "3,3": "A", "5,5": "a" }), {
    giants: [{ x: 3, y: 3 }, { x: 5, y: 5 }],
    underpants: [{ x: 5, y: 5, underpants: 1 }],
    config: { carryCap: 3 },
  });
  assertEquals(only(play(game, { a1: "pickup" }), "pickup"), []);
  assertEquals(gnome(game, "a1")!.giant, false);
  assertEquals(game.frame().giants!.map((g) => g.carrier), [null, null]);
  // With room for more, it picks up the ordinary underpants instead.
  const more = fixture(place(OPEN, { "3,3": "A" }), {
    giants: [{ x: 3, y: 3 }],
    underpants: [{ x: 3, y: 3, underpants: 1 }],
    config: { carryCap: 3 },
  });
  assertEquals(only(play(more, { a1: "pickup" }), "pickup"), [{ type: "pickup", clan: 0, id: 1 }]);
  assertEquals(gnome(more, "a1")!.carried, 2);
  assertEquals(more.frame().giants![0].carrier, null);
});

Deno.test("a gnome carrying giant underpants cannot pick up underpants", () => {
  const game = fixture(place(OPEN, { "3,3": "a" }), {
    carriers: ["a1"],
    underpants: [{ x: 3, y: 3, underpants: 1 }],
    config: { carryCap: 3 },
  });
  assertEquals(only(play(game, { a1: "pickup" }), "pickup"), []);
  assertEquals(gnome(game, "a1")!.carried, 0);
  assertEquals(game.frame().underpants, [{ x: 3, y: 3, underpants: 1 }]);
});

Deno.test("a gnome carrying giant underpants moves only with two of its clan next to it", () => {
  // a1 carries; a2 is next to it on a diagonal; b1 is an enemy next to it.
  const rows = place(OPEN, { "4,4": "a", "3,5": "a", "4,3": "b" });
  const config = { maxHp: 9 };
  let game = fixture(rows, { carriers: ["a1"], config });
  let events = play(game, { a1: "east" });
  assertEquals(at(game, "a1"), [4, 4]);
  assertEquals(only(events, "blocked"), [{ type: "blocked", clan: 0, id: 1, by: "heavy" }]);

  // Two of its own, diagonals included, are enough. It takes the giant underpants along.
  game = fixture(place(rows, { "5,5": "a" }), { carriers: ["a1"], config });
  events = play(game, { a1: "east" });
  assertEquals(at(game, "a1"), [5, 4]);
  assertEquals(only(events, "blocked"), []);
  assertEquals(game.frame().giants, [{ id: 1, x: 5, y: 4, carrier: { clan: 0, id: 1 } }]);

  // The number of helpers comes from the config.
  game = fixture(rows, {
    carriers: ["a1"],
    config: { ...config, giant: { value: 8, helpers: 1 } },
  });
  play(game, { a1: "east" });
  assertEquals(at(game, "a1"), [5, 4]);

  // Staying, picking up and dropping need no helpers and are not blocked.
  game = fixture(rows, { carriers: ["a1"], config });
  assertEquals(only(play(game, { a1: "stay" }), "blocked"), []);
});

Deno.test("helpers are counted where they stand at the start of the turn", () => {
  // a2 carries; a1 and a3 stand next to it and walk away as it moves.
  let game = fixture(place(OPEN, { "3,3": "a", "4,4": "a", "3,5": "a" }), { carriers: ["a2"] });
  let events = play(game, { a1: "north", a2: "east", a3: "south" });
  assertEquals(only(events, "blocked"), []);
  assertEquals(at(game, "a2"), [5, 4]);

  // a1 and a3 walk up to it as it moves: too late for this turn.
  game = fixture(place(OPEN, { "2,3": "a", "4,4": "a", "2,5": "a" }), { carriers: ["a2"] });
  events = play(game, { a1: "east", a2: "east", a3: "east" });
  assertEquals(only(events, "blocked"), [{ type: "blocked", clan: 0, id: 2, by: "heavy" }]);
  assertEquals(at(game, "a1"), [3, 3]);
  assertEquals(at(game, "a2"), [4, 4]);
  events = play(game, { a2: "east" });
  assertEquals(only(events, "blocked"), []);
  assertEquals(at(game, "a2"), [5, 4]);
});

Deno.test("a carrier without helpers fails every gnome lined up behind it", () => {
  // a2 carries and walks east with a1 behind it, a1's only helper. b1 follows a1.
  const game = fixture(place(OPEN, { "2,4": "b", "3,4": "a", "4,4": "a" }), {
    carriers: ["a2"],
  });
  const events = play(game, { a1: "east", a2: "east", b1: "east" });
  assertEquals(at(game, "a1"), [3, 4]);
  assertEquals(at(game, "a2"), [4, 4]);
  assertEquals(at(game, "b1"), [2, 4]);
  assertEquals(only(events, "blocked"), [
    { type: "blocked", clan: 0, id: 1, by: "own" },
    { type: "blocked", clan: 0, id: 2, by: "heavy" },
    { type: "blocked", clan: 1, id: 1, by: "enemy" },
  ]);
});

Deno.test("a convoy moves together when the carrier has its helpers", () => {
  // a2 carries; a1 behind it and a3 beside it all walk east.
  const game = fixture(place(OPEN, { "3,4": "a", "4,4": "a", "4,5": "a" }), {
    carriers: ["a2"],
  });
  const events = play(game, { a1: "east", a2: "east", a3: "east" });
  assertEquals(only(events, "blocked"), []);
  assertEquals([at(game, "a1"), at(game, "a2"), at(game, "a3")], [[4, 4], [5, 4], [5, 5]]);
});

Deno.test("a gnome carrying giant underpants deals no damage, and its helpers fight", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "b", "4,4": "a" }), {
    carriers: ["a1"],
  });
  const events = play(game);
  assertEquals(only(events, "hit"), [
    { type: "hit", clan: 0, id: 1, damage: 1, by: [{ clan: 1, id: 1 }] },
    { type: "hit", clan: 0, id: 2, damage: 1, by: [{ clan: 1, id: 1 }] },
    { type: "hit", clan: 1, id: 1, damage: 1, by: [{ clan: 0, id: 2 }] },
  ]);
});

Deno.test("a carrier ordering drop puts the giant underpants on its tile", () => {
  const game = fixture(place(OPEN, { "3,3": "a" }), { carriers: ["a1"] });
  const events = play(game, { a1: "drop" });
  assertEquals(only(events, "drop"), [{ type: "drop", clan: 0, id: 1, count: 0, giant: 1 }]);
  assertEquals(game.frame().giants, [{ id: 1, x: 3, y: 3, carrier: null }]);
  assertEquals(gnome(game, "a1")!.carrying, false);
  assertEquals(gnome(game, "a1")!.giant, false);
  assertEquals(game.frame().underpants, []);
  // Empty-handed again, it fights, and can step off and pick it up again later.
  play(game, { a1: "east" });
  assertEquals(game.frame().giants, [{ id: 1, x: 3, y: 3, carrier: null }]);
  play(game, { a1: "west" });
  assertEquals(only(play(game, { a1: "pickup" }), "pickup"), [
    { type: "pickup", clan: 0, id: 1, giant: 1 },
  ]);
});

Deno.test("a knocked-out carrier drops the giant underpants on its tile", () => {
  const game = fixture(place(OPEN, { "3,3": "a", "4,3": "b" }), {
    carriers: ["a1"],
    hp: { a1: 1 },
  });
  const events = play(game);
  assertEquals(only(events, "knockout"), [
    {
      type: "knockout",
      clan: 0,
      id: 1,
      x: 3,
      y: 3,
      droppedUnderpants: true,
      dropped: 0,
      wakes: 1 + TEST_CONFIG.sleepTurns,
      by: [1],
      giant: 1,
    },
  ]);
  assertEquals(game.frame().giants, [{ id: 1, x: 3, y: 3, carrier: null }]);
  assertEquals(game.frame().underpants, []);
  // The enemy takes it.
  play(game, { b1: "west" });
  assertEquals(only(play(game, { b1: "pickup" }), "pickup"), [
    { type: "pickup", clan: 1, id: 1, giant: 1 },
  ]);
  assertEquals(game.frame().giants, [{ id: 1, x: 3, y: 3, carrier: { clan: 1, id: 1 } }]);
});

Deno.test("a carrier next to its own burrow delivers the giant underpants for their value", () => {
  // a1 carries and steps next to the burrow with a2 and a3 beside it.
  const game = fixture(place(OPEN, { "2,3": "a", "3,3": "a", "3,4": "a" }), {
    carriers: ["a1"],
    giants: [{ x: 5, y: 5 }],
    config: { giant: { value: 5, helpers: 2 } },
  });
  const events = play(game, { a1: "north" });
  assertEquals(at(game, "a1"), [2, 2]);
  assertEquals(only(events, "deliver"), [
    { type: "deliver", clan: 0, id: 1, count: 5, giant: 2 },
  ]);
  assertEquals(game.stashes, [5, 0]);
  assertEquals(game.frame().giants, [{ id: 1, x: 5, y: 5, carrier: null }], "it is gone");
  assertEquals(gnome(game, "a1")!.carrying, false);
  assertEquals(gnome(game, "a1")!.giant, false);
});

Deno.test("giant underpants are worth 5 by default and picked up next to the burrow go home at once", () => {
  const game = fixture(place(OPEN, { "2,2": "a" }), { giants: [{ x: 2, y: 2 }] });
  const events = play(game, { a1: "pickup" });
  assertEquals(events.map((e) => e.type), ["pickup", "deliver"]);
  assertEquals(only(events, "deliver"), [{ type: "deliver", clan: 0, id: 1, count: 5, giant: 1 }]);
  assertEquals(game.stashes, [5, 0]);
  assertEquals(game.frame().giants, []);
});

Deno.test("a carrier next to another clan's burrow does not deliver", () => {
  const game = fixture(place(OPEN, { "6,2": "a" }), { carriers: ["a1"] });
  assertEquals(only(play(game), "deliver"), []);
  assertEquals(game.stashes, [0, 0]);
  assertEquals(game.frame().giants![0].carrier, { clan: 0, id: 1 });
});

Deno.test("every clan sees every giant underpants, in view or not", () => {
  const game = new Game(openMap(24), VISION_CONFIG, 1, {
    gnomes: [
      { clan: 0, x: 3, y: 3 },
      { clan: 1, x: 20, y: 3, giant: true },
      { clan: 1, x: 5, y: 4, giant: true },
    ],
    giants: [{ x: 12, y: 20 }],
  });
  const giants = [
    { id: 1, x: 12, y: 20, carrier: null },
    { id: 2, x: 20, y: 3, carrier: { clan: 1, id: 1 } },
    { id: 3, x: 5, y: 4, carrier: { clan: 1, id: 2 } },
  ];
  for (let c = 0; c < 4; c++) assertEquals(game.state(c).giants, giants);
  // Only the carrier in view is among the enemies.
  assertEquals(game.state(0).enemies, [
    { x: 5, y: 4, clan: 1, id: 2, carrying: true, carried: 0, giant: true },
  ]);
  assertEquals(game.state(1).gnomes.map((g) => [g.id, g.carrying, g.carried, g.giant]), [
    [1, true, 0, true],
    [2, true, 0, true],
  ]);
  assertEquals(game.frame().giants, giants);
});

Deno.test("an enemy carrying giant underpants is not counted against a spawn tile", () => {
  const rows = [
    "#########",
    "#.......#",
    "#.0.....#",
    "#.......#",
    "#.......#",
    "#.......#",
    "#......1#",
    "#.......#",
    "#########",
  ];
  const game = fixture(place(rows, { "4,4": "b" }), { stashes: [9, 0], carriers: ["b1"] });
  assertEquals(only(play(game, {}, [0]), "recruit").map((e) => [e.x, e.y]), [[3, 3]]);
});

// ---------------------------------------------------------------------------
// Vision
// ---------------------------------------------------------------------------

function openMap(size: number): GameMap {
  const rows = Array.from(
    { length: size },
    (_, y) =>
      Array.from(
        { length: size },
        (_, x) => x === 0 || y === 0 || x === size - 1 || y === size - 1 ? "#" : ".",
      ).join(""),
  );
  return {
    size,
    rows,
    burrows: [{ x: 1, y: 1 }, { x: size - 2, y: 1 }, { x: size - 2, y: size - 2 }, {
      x: 1,
      y: size - 2,
    }],
  };
}

function withWalls(map: GameMap, walls: [number, number][]): GameMap {
  const grid = map.rows.map((r) => [...r]);
  for (const [x, y] of walls) grid[y][x] = "#";
  return { ...map, rows: grid.map((r) => r.join("")) };
}

const VISION_CONFIG = {
  ...DEFAULT_CONFIG,
  size: 24,
  startStash: 0,
  laundry: { ...DEFAULT_CONFIG.laundry, first: 0, every: 0 },
};

Deno.test("a clan sees the 13 x 13 square around each of its gnomes", () => {
  const map = withWalls(openMap(24), [[16, 16], [17, 10], [12, 4], [12, 16]]);
  const game = new Game(map, VISION_CONFIG, 1, {
    gnomes: [
      { clan: 0, x: 10, y: 10 },
      { clan: 0, x: 12, y: 10 },
      { clan: 1, x: 16, y: 4 },
      { clan: 1, x: 19, y: 4 },
      { clan: 2, x: 4, y: 16, carrying: true },
    ],
    underpants: [{ x: 4, y: 4, underpants: 2 }, { x: 3, y: 4, underpants: 1 }, {
      x: 18,
      y: 10,
      underpants: 5,
    }],
  });
  const s = game.state(0);
  // Gnomes at (10,10) and (12,10) together see x 4..18, y 4..16.
  assertEquals(s.walls, [{ x: 12, y: 4 }, { x: 17, y: 10 }, { x: 12, y: 16 }, { x: 16, y: 16 }]);
  assertEquals(s.underpants, [{ x: 4, y: 4, underpants: 2 }, { x: 18, y: 10, underpants: 5 }]);
  assertEquals(s.enemies, [
    { x: 16, y: 4, clan: 1, id: 1, carrying: false, carried: 0, giant: false },
    { x: 4, y: 16, clan: 2, id: 1, carrying: true, carried: 1, giant: false },
  ]);
  assertEquals(s.gnomes, [
    { id: 1, x: 10, y: 10, hp: 3, carrying: false, carried: 0, giant: false },
    { id: 2, x: 12, y: 10, hp: 3, carrying: false, carried: 0, giant: false },
  ]);
});

Deno.test("vision is clipped to the map and walls are listed once", () => {
  const game = new Game(openMap(24), VISION_CONFIG, 1, {
    gnomes: [{ clan: 0, x: 2, y: 2 }, { clan: 0, x: 3, y: 2 }],
  });
  const walls = game.state(0).walls;
  // x 0..9, y 0..8: the north wall (10 tiles) and the west wall (9 tiles), sharing a corner.
  assertEquals(walls.length, 18);
  assertEquals(new Set(walls.map((w) => `${w.x},${w.y}`)).size, 18);
  const sorted = [...walls].sort((a, b) => a.y - b.y || a.x - b.x);
  assertEquals(walls, sorted);
});

Deno.test("a clan with no gnomes awake sees nothing but still gets the facts", () => {
  const game = new Game(openMap(24), VISION_CONFIG, 1, {
    gnomes: [{ clan: 1, x: 5, y: 5 }],
    sleeping: [{ clan: 0, id: 2, wakes: 30 }],
    underpants: [{ x: 3, y: 3, underpants: 1 }],
    stashes: [4, 5, 6, 7],
  });
  const s = game.state(0);
  assertEquals(s.walls, []);
  assertEquals(s.enemies, []);
  assertEquals(s.underpants, []);
  assertEquals(s.gnomes, []);
  assertEquals(s.sleeping, [{ id: 2, wakes: 30 }]);
  assertEquals(s.stashes, [4, 5, 6, 7]);
  assertEquals(s.size, 24);
  assertEquals(s.turns, 300);
  assertEquals(s.clan, 0);
  assertEquals(s.burrows.length, 4);
});

// ---------------------------------------------------------------------------
// Fairness and determinism
// ---------------------------------------------------------------------------

/** A frame with every clan moved `q` seats on and every tile turned to match. */
function turnFrame(f: Frame, size: number, q: number) {
  const seat = (c: number) => (c + q) % 4;
  const turn = <T extends { x: number; y: number }>(p: T): T => ({ ...p, ...rotate(p, size, q) });
  const stashes = [0, 0, 0, 0];
  f.stashes.forEach((s, c) => (stashes[seat(c)] = s));
  return {
    stashes,
    gnomes: f.gnomes.map((g) => turn({ ...g, clan: seat(g.clan) }))
      .sort((a, b) => a.clan - b.clan || a.id - b.id),
    sleeping: f.sleeping.map((s) => ({ ...s, clan: seat(s.clan) }))
      .sort((a, b) => a.clan - b.clan || a.id - b.id),
    underpants: f.underpants.map(turn).sort((a, b) => a.y - b.y || a.x - b.x),
    events: f.events.map((e) => JSON.stringify(turnEvent(e, size, q))).sort(),
  };
}

function turnEvent(e: Event, size: number, q: number): Event {
  const out = { ...e };
  if ("clan" in out) out.clan = (out.clan + q) % 4;
  if ("x" in out) Object.assign(out, rotate(out, size, q));
  if (out.type === "hit") {
    out.by = out.by.map((r) => ({ clan: (r.clan + q) % 4, id: r.id }))
      .sort((a, b) => a.clan - b.clan || a.id - b.id);
  }
  if (out.type === "knockout") out.by = out.by.map((c) => (c + q) % 4).sort();
  return out;
}

Deno.test("every seat plays the same game when every clan plays the same way", () => {
  const map = symmetricMap(QUARTER);
  // Giant underpants come to one quarter at a time, so they are left out here.
  const config = {
    ...DEFAULT_CONFIG,
    giant: undefined,
    size: map.size,
    turns: 150,
    sleepTurns: 6,
    laundry: { ...DEFAULT_CONFIG.laundry, first: 3, every: 4, baskets: 1, underpants: 2 },
  };
  const game = new Game(map, config, 11);
  const seen = new Map<string, number>();
  while (!game.over) {
    const orders = [0, 1, 2, 3].map((c) => seatClan(game.state(c)));
    const events = game.step(orders);
    for (const e of events) seen.set(e.type, (seen.get(e.type) ?? 0) + 1);
    const f = game.frame();
    const counts = [0, 1, 2, 3].map((c) => f.gnomes.filter((g) => g.clan === c).length);
    assertEquals(new Set(f.stashes).size, 1, `stashes differ on turn ${game.turn}`);
    assertEquals(new Set(counts).size, 1, `gnome counts differ on turn ${game.turn}`);
    const base = turnFrame(f, map.size, 0);
    for (let q = 1; q < 4; q++) assertEquals(turnFrame(f, map.size, q), base);
  }
  // The script has to have exercised every step for this to mean much.
  for (
    const type of ["blocked", "hit", "knockout", "pickup", "deliver", "heal", "wake", "recruit"]
  ) {
    assert((seen.get(type) ?? 0) > 0, `no ${type} in the scripted game`);
  }
});

/** A 48 x 48 four-fold symmetric map with some walls. */
function bigMap(seed: number): GameMap {
  const rng = new Rng(seed);
  const quarter = Array.from({ length: 24 }, (_, y) =>
    Array.from({ length: 24 }, (_, x) => {
      if (x === 0 || y === 0) return "#";
      if (x === 5 && y === 5) return "0";
      if (Math.abs(x - 5) <= 2 && Math.abs(y - 5) <= 2) return ".";
      return rng.next() < 0.08 ? "#" : ".";
    }).join(""));
  return symmetricMap(quarter);
}

function playOut(map: GameMap, seed: number, cap = 6) {
  const game = new Game(map, DEFAULT_CONFIG, seed);
  const frames = [JSON.stringify(game.frame())];
  while (!game.over) {
    game.step([0, 1, 2, 3].map((c) => seatClan(game.state(c), cap)));
    frames.push(JSON.stringify(game.frame()));
  }
  return frames;
}

Deno.test("the same seed and orders give the same game", () => {
  const map = bigMap(1);
  const a = playOut(map, 42);
  const b = playOut(map, 42);
  assertEquals(a.length, 301);
  assertEquals(a, b);
  const c = playOut(map, 43);
  assertNotEquals(JSON.parse(a[0]).underpants, JSON.parse(c[0]).underpants);
});

Deno.test("a 300-turn game with 40-odd gnomes is fast", () => {
  const map = bigMap(2);
  const game = new Game(map, DEFAULT_CONFIG, 7);
  let engineMs = 0;
  let most = 0;
  while (!game.over) {
    let t = performance.now();
    const states = [0, 1, 2, 3].map((c) => game.state(c));
    engineMs += performance.now() - t;
    const orders = states.map((s) => seatClan(s, 12));
    t = performance.now();
    game.step(orders);
    game.frame();
    engineMs += performance.now() - t;
    most = Math.max(most, game.frame().gnomes.length);
  }
  console.log(`300 turns, up to ${most} gnomes: ${engineMs.toFixed(0)} ms in the engine`);
  assert(most >= 36, `only ${most} gnomes`);
  assert(engineMs < 1000);
});
