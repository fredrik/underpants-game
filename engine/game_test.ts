import { assert, assertEquals } from "@std/assert";
import { Game } from "./game.ts";
import { generateMap, isWall, parseMap } from "./map.ts";
import { Rng } from "./rng.ts";
import type { Dir, Orders } from "./types.ts";

// Gnome ids follow the map: clan a's gnomes first, in reading order, then b's.
function game(rows: string[], config = {}) {
  return new Game({ laundryInterval: 1000, startingStash: 0, ...config }, parseMap(rows));
}

function orders(moves: Record<number, Dir>, recruit = false): Orders {
  return { moves, recruit };
}

const pos = (g: Game, id: number) => {
  const gnome = g.gnomes.find((x) => x.id === id);
  return gnome ? [gnome.x, gnome.y] : null;
};

Deno.test("gnomes move, but not into walls or burrows", () => {
  const g = game([
    "#######",
    "#a.#.0#",
    "#...b.#",
    "#1....#",
    "#######",
  ]);
  g.step([orders({ 1: "E" }), orders({ 2: "N" })]);
  assertEquals(pos(g, 1), [2, 1]);
  assertEquals(pos(g, 2), [4, 1]);
  g.step([orders({ 1: "E" }), orders({ 2: "E" })]);
  assertEquals(pos(g, 1), [2, 1], "wall");
  assertEquals(pos(g, 2), [4, 1], "burrow");
});

Deno.test("two gnomes wanting the same tile both stay", () => {
  const g = game([
    "#######",
    "#a.a..#",
    "#.....#",
    "#0...1#",
    "#######",
  ]);
  g.step([orders({ 1: "E", 2: "W" }), orders({})]);
  assertEquals(pos(g, 1), [1, 1]);
  assertEquals(pos(g, 2), [3, 1]);
});

Deno.test("swapping is blocked, following is allowed", () => {
  const g = game([
    "########",
    "#aa....#",
    "#.aa...#",
    "#0....1#",
    "########",
  ]);
  // 1 and 2 try to swap. 3 follows 4 east.
  g.step([orders({ 1: "E", 2: "W", 3: "E", 4: "E" }), orders({})]);
  assertEquals(pos(g, 1), [1, 1]);
  assertEquals(pos(g, 2), [2, 1]);
  assertEquals(pos(g, 3), [3, 2]);
  assertEquals(pos(g, 4), [4, 2]);
});

Deno.test("a blocked move blocks the gnome behind it", () => {
  const g = game([
    "########",
    "#aa#...#",
    "#......#",
    "#0....1#",
    "########",
  ]);
  g.step([orders({ 1: "E", 2: "E" }), orders({})]);
  assertEquals(pos(g, 1), [1, 1]);
  assertEquals(pos(g, 2), [2, 1]);
});

Deno.test("outnumbered gnomes are knocked out, ties are not", () => {
  const g = game([
    "#########",
    "#..b....#",
    "#a.b....#",
    "#....ab.#",
    "#0.....1#",
    "#########",
  ]);
  // Ids: a = 1 (1,2), 2 (5,3); b = 3 (3,1), 4 (3,2), 5 (6,3).
  g.step([orders({}), orders({ 3: "W", 4: "W" })]);
  assertEquals(pos(g, 1), null, "two against one");
  assertEquals(pos(g, 3), [2, 1]);
  assertEquals(pos(g, 4), [2, 2]);
  assertEquals(pos(g, 2), [5, 3], "one against one");
  assertEquals(pos(g, 5), [6, 3]);
  assertEquals(g.stats[0].gnomesLost, 1);
});

Deno.test("a carrier is not a fighter and drops its pair when knocked out", () => {
  const g = game([
    "#######",
    "#ab...#",
    "#.....#",
    "#0...1#",
    "#######",
  ]);
  g.addPairs(1, 1, 1);
  // Fight comes before carry: a is still a fighter this turn, 1 against 1.
  g.step([orders({}), orders({})]);
  assertEquals(g.gnomes[0].carrying, true);
  // Now a carries, so it is outnumbered 1 to 0.
  g.step([orders({}), orders({})]);
  assertEquals(pos(g, 1), null);
  assertEquals(g.pairsAt(1, 1), 1, "the pair stays on the tile");
  assertEquals(pos(g, 2), [2, 1]);
});

Deno.test("pick up, deliver home, and raid", () => {
  const g = game([
    "########",
    "#......#",
    "#.a0.b1#",
    "#......#",
    "########",
  ]);
  g.addPairs(2, 1, 2);
  // a steps onto the pile and picks up one. b reaches burrow 0, which is empty.
  g.step([orders({ 1: "N" }), orders({ 2: "W" })]);
  assertEquals(g.gnomes[0].carrying, true);
  assertEquals(g.pairsAt(2, 1), 1);
  assertEquals(g.gnomes[1].carrying, false);
  // a is next to its burrow and delivers; b steals that pair the same turn.
  g.step([orders({}), orders({})]);
  assertEquals(g.stats[0].delivered, 1);
  assertEquals(g.stashes[0], 0);
  assertEquals(g.gnomes[1].carrying, true);
  assertEquals(g.stats[1].stolen, 1);
  assertEquals(g.stats[0].raided, 1);
});

Deno.test("recruiting costs pairs and needs a free burrow", () => {
  const g = game([
    "#######",
    "#a....#",
    "#.....#",
    "#0...1#",
    "#######",
  ], { startingStash: 4 });
  g.stashes[1] = 2;
  g.step([orders({}, true), orders({}, true)]);
  assertEquals(g.stashes, [1, 2], "b cannot afford it");
  assertEquals(g.gnomes.filter((x) => x.clan === 0).length, 2);
  assertEquals(g.gnomes.filter((x) => x.clan === 1).length, 0);
  g.stashes[0] = 10;
  g.step([orders({}, true), orders({})]);
  assertEquals(g.stashes[0], 10, "the recruit still stands on the burrow");
});

Deno.test("vision covers 6 tiles around own gnomes", () => {
  const g = new Game({ seed: 3 });
  const v = g.view(0);
  for (const p of v.visible) {
    assert(v.gnomes.some((x) => (x.x - p.x) ** 2 + (x.y - p.y) ** 2 <= 36));
  }
  assertEquals(v.enemies.length, 0);
  assertEquals(v.stashes, [6, 6]);
});

Deno.test("generated maps are symmetric and connected", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const map = generateMap(new Rng(seed), 48, 3);
    const rot = map.symmetry[1];
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 48; x++) {
        const r = rot({ x, y });
        assertEquals(isWall(map, x, y), isWall(map, r.x, r.y));
      }
    }
    assertEquals(map.burrows[1], rot(map.burrows[0]));
    for (const s of map.starts.flat()) assert(!isWall(map, s.x, s.y));
  }
});

Deno.test("the same seed gives the same game", () => {
  const a = new Game({ seed: 9 }), b = new Game({ seed: 9 });
  assertEquals(a.map.walls, b.map.walls);
  for (let t = 0; t < 50; t++) {
    a.step([null, null]);
    b.step([null, null]);
  }
  assertEquals(a.underpants, b.underpants);
});
