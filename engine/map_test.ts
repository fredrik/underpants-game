import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { DEFAULT_CONFIG } from "./config.ts";
import { rotate } from "./geometry.ts";
import { generateMap, renderMap, validateMap, WALL_SHARE, wallShare } from "./map.ts";
import type { GameMap, Pos } from "./types.ts";

// ---------------------------------------------------------------------------
// Hand-written maps for the validator
// ---------------------------------------------------------------------------

/**
 * A whole map from clan 0's north-west quarter, written as text: `#` wall, `.` open, `0` the
 * burrow. The other three quarters are the quarter turned.
 */
function fromQuarter(quarter: string[]): GameMap {
  const half = quarter.length;
  const size = half * 2;
  const grid = Array.from({ length: size }, () => Array<string>(size).fill("?"));
  let burrow: Pos | null = null;
  quarter.forEach((row, y) => {
    assertEquals(row.length, half, `quarter row ${y} has the wrong length`);
    [...row].forEach((c, x) => {
      if (c === "0") burrow = { x, y };
      for (let q = 0; q < 4; q++) {
        const p = rotate({ x, y }, size, q);
        grid[p.y][p.x] = c === "#" ? "#" : ".";
      }
    });
  });
  assert(burrow, "the quarter needs a burrow");
  return {
    size,
    rows: grid.map((r) => r.join("")),
    burrows: [0, 1, 2, 3].map((q) => rotate(burrow!, size, q)),
  };
}

/** The same map with the given tiles changed, in that one place only. */
function withTiles(map: GameMap, tiles: Pos[], to: "#" | "."): GameMap {
  const rows = map.rows.map((r) => [...r]);
  for (const t of tiles) rows[t.y][t.x] = to;
  return { ...map, rows: rows.map((r) => r.join("")) };
}

/** The rule numbers a map's problems are about, without repeats. */
function rulesBroken(map: GameMap): number[] {
  const rules = validateMap(map).map((p) => Number(p.match(/^Rule (\d+):/)![1]));
  return [...new Set(rules)].sort();
}

// A good 20 × 20 map: a small bar, a pillar where the quarters meet, roomy burrows.
const GOOD = [
  "##########",
  "#.........",
  "#.........",
  "#.........",
  "#...0.....",
  "#.........",
  "#.........",
  "#.....#...",
  "#.....#...",
  "#........#",
];

Deno.test("a good hand-written map has no problems", () => {
  assertEquals(validateMap(fromQuarter(GOOD)), []);
});

Deno.test("rule 1: a map of the wrong shape is reported", () => {
  const map = fromQuarter(GOOD);
  assertEquals(rulesBroken({ ...map, rows: map.rows.slice(1) }), [1]);
  assertEquals(rulesBroken({ ...map, rows: map.rows.map((r, y) => y === 3 ? r + "." : r) }), [1]);
  assertEquals(
    rulesBroken({ ...map, rows: map.rows.map((r, y) => y === 3 ? "x" + r.slice(1) : r) }),
    [
      1,
    ],
  );
});

Deno.test("rule 1: a gap in the edge is reported", () => {
  // A gap three wide in the north edge, turned into all four edges so nothing else breaks.
  const map = fromQuarter([
    "####...###",
    ...GOOD.slice(1),
  ]);
  assertEquals(rulesBroken(map), [1]);
  assert(validateMap(map)[0].includes("gap at (4, 0)"));
});

Deno.test("rule 2: a wall without its turned copies is reported", () => {
  // A wall block on the north edge between clan 0's and clan 1's burrows, in one quarter only.
  const map = withTiles(fromQuarter(GOOD), [
    { x: 9, y: 1 },
    { x: 10, y: 1 },
    { x: 9, y: 2 },
    { x: 10, y: 2 },
  ], "#");
  assertEquals(rulesBroken(map), [2]);
});

Deno.test("rule 3: burrows that are missing or not turned copies are reported", () => {
  const map = fromQuarter(GOOD);
  assertEquals(rulesBroken({ ...map, burrows: map.burrows.slice(0, 3) }), [3]);
  const moved = map.burrows.map((b, clan) => clan === 2 ? { x: b.x - 1, y: b.y } : b);
  assertEquals(rulesBroken({ ...map, burrows: moved }), [3]);
  const onWall = withTiles(map, map.burrows, "#");
  assert(rulesBroken(onWall).includes(3));
});

Deno.test("rule 4: burrows with a tile next to two of them are reported", () => {
  // Burrows in a pinwheel around the middle, two apart.
  const map = fromQuarter([
    "##########",
    "#.........",
    "#.........",
    "#.........",
    "#.........",
    "#.........",
    "#.........",
    "#.........",
    "#.........",
    "#.......0.",
  ]);
  assertEquals(rulesBroken(map), [4]);
});

Deno.test("rule 5: a wall next to a burrow is reported", () => {
  const map = fromQuarter([
    "##########",
    "#.........",
    "#.........",
    "#..#......",
    "#...0.....",
    "#.........",
    "#.........",
    "#.....#...",
    "#.....#...",
    "#........#",
  ]);
  assertEquals(rulesBroken(map), [5]);
});

Deno.test("rule 6: open ground that cannot be reached is reported", () => {
  // A walled-in room in each quarter, 2 × 2 inside.
  const map = fromQuarter([
    "##########",
    "#.........",
    "#.........",
    "#.........",
    "#...0.....",
    "#.........",
    "#.........",
    "#.....####",
    "#.....#..#",
    "#.....#..#",
  ]);
  assertEquals(rulesBroken(map), [6]);
});

Deno.test("rule 7: a tile in no open 2 x 2 block is reported", () => {
  // A one-tile slot between two walls, with open ground all around it.
  const map = fromQuarter([
    "##########",
    "#.........",
    "#.........",
    "#.........",
    "#...0.....",
    "#.........",
    "#.........",
    "#.....#.#.",
    "#.........",
    "#........#",
  ]);
  assertEquals(rulesBroken(map), [7]);
});

Deno.test("rule 8: a dead end behind a passage two wide is reported", () => {
  // Against the west edge, a room two wide and two deep whose only way in is from the north.
  const map = fromQuarter([
    "##########",
    "#.........",
    "#.........",
    "#.........",
    "#...0.....",
    "#.........",
    "#.........",
    "#..#......",
    "#..#......",
    "####.....#",
  ]);
  assertEquals(rulesBroken(map), [8]);
  assert(validateMap(map)[0].includes("a dead end with a single way in"));
});

Deno.test("rule 8: a single tile that is the only way somewhere is reported", () => {
  // The same room, reached through a one-tile slot, which breaks rule 7 as well.
  const map = fromQuarter([
    "##########",
    "#.........",
    "#.........",
    "#.........",
    "#...0.....",
    "#.........",
    "#.........",
    "##.#......",
    "#..#......",
    "####.....#",
  ]);
  assertEquals(rulesBroken(map), [7, 8]);
  assert(validateMap(map).some((p) => p.includes("blocking the single tile")));
});

Deno.test("rule 8: two ways into a room is enough", () => {
  const map = fromQuarter([
    "##########",
    "#.........",
    "#.........",
    "#.........",
    "#...0.....",
    "#.........",
    "#.........",
    "#..#......",
    "#..#......",
    "#..#.....#",
  ]);
  assertEquals(validateMap(map), []);
});

Deno.test("renderMap shows walls, open tiles and burrows by clan", () => {
  const lines = renderMap(fromQuarter(GOOD)).split("\n");
  assertEquals(lines.length, 20);
  assertEquals(lines[4], "#...0..........1...#");
  assertEquals(lines[15], "#...3..........2...#");
});

// ---------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------

function config(size: number) {
  return { ...DEFAULT_CONFIG, size };
}

function assertValid(map: GameMap, seed: number) {
  const problems = validateMap(map);
  assertEquals(problems, [], `seed ${map.size}/${seed}:\n${renderMap(map)}`);
}

Deno.test("generated maps at the default size are good", () => {
  for (let seed = 0; seed < 300; seed++) assertValid(generateMap(seed, DEFAULT_CONFIG), seed);
});

Deno.test("generated maps at other sizes are good", () => {
  for (const size of [24, 32, 64]) {
    for (let seed = 1000; seed < 1040; seed++) assertValid(generateMap(seed, config(size)), seed);
  }
});

Deno.test("the same seed gives the same map, and different seeds different maps", () => {
  assertEquals(generateMap(42, DEFAULT_CONFIG), generateMap(42, DEFAULT_CONFIG));
  const seen = new Set<string>();
  for (let seed = 0; seed < 50; seed++) {
    seen.add(generateMap(seed, DEFAULT_CONFIG).rows.join("\n"));
  }
  assertEquals(seen.size, 50);
  assertNotEquals(generateMap(1, DEFAULT_CONFIG).burrows, generateMap(2, DEFAULT_CONFIG).burrows);
});

Deno.test("generated maps have a fair share of wall and burrows well inside their quarter", () => {
  const size = DEFAULT_CONFIG.size;
  let total = 0;
  for (let seed = 0; seed < 100; seed++) {
    const map = generateMap(seed, DEFAULT_CONFIG);
    const share = wallShare(map);
    assert(share >= WALL_SHARE.min && share <= WALL_SHARE.max, `seed ${seed}: share ${share}`);
    total += share;
    // Clan 0's burrow is in the north-west quarter, a good walk from the middle and the seams.
    const b = map.burrows[0];
    const fromMiddle = Math.hypot(b.x + 0.5 - size / 2, b.y + 0.5 - size / 2);
    assert(fromMiddle >= size * 0.25 && fromMiddle <= size * 0.5, `seed ${seed}: ${fromMiddle}`);
    assert(size / 2 - b.x >= 8 && size / 2 - b.y >= 8, `seed ${seed}: burrow near a seam`);
  }
  const average = total / 100;
  assert(average >= 0.16 && average <= 0.23, `average wall share ${average}`);
});

Deno.test("generateMap refuses sizes and clan counts it cannot make", () => {
  let thrown = 0;
  for (const bad of [config(25), config(10), { ...DEFAULT_CONFIG, clans: 2 }]) {
    try {
      generateMap(1, bad);
    } catch {
      thrown++;
    }
  }
  assertEquals(thrown, 3);
});
