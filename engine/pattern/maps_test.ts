import { assert, assertEquals, assertNotEquals, assertThrows } from "@std/assert";
import { DEFAULT_CONFIG } from "../config.ts";
import { rotate } from "../geometry.ts";
import { renderMap, validateMap, WALL_SHARE, wallShare } from "../map.ts";
import type { GameMap } from "../types.ts";
import {
  BURROW,
  BURROW_CELL,
  CATALOGUE,
  CELL,
  CORE,
  ORIGIN,
  patternMap,
  pick,
  turnBlock,
} from "./maps.ts";

const CELLS = [0, 1, 2, 3, 5, 6, 7, 8];

/** The 5 × 5 core of cell `c` in clan 0's quarter, read back from a map. */
function coreOf(map: GameMap, c: number): string[] {
  const x0 = ORIGIN + (c % 3) * CELL + 1, y0 = ORIGIN + Math.floor(c / 3) * CELL + 1;
  return map.rows.slice(y0, y0 + CORE).map((row) => row.slice(x0, x0 + CORE));
}

Deno.test("pattern maps are good for game numbers 0 to 3000", () => {
  for (let game = 0; game <= 3000; game++) {
    const map = patternMap(game, DEFAULT_CONFIG);
    assertEquals(validateMap(map), [], `game ${game}:\n${renderMap(map)}`);
  }
});

Deno.test("pattern maps are good at larger sizes and refused at smaller ones", () => {
  for (const size of [50, 64]) {
    for (let game = 0; game < 60; game++) {
      assertEquals(validateMap(patternMap(game, { ...DEFAULT_CONFIG, size })), []);
    }
  }
  assertThrows(() => patternMap(1, { ...DEFAULT_CONFIG, size: 32 }));
  assertThrows(() => patternMap(1, { ...DEFAULT_CONFIG, size: 49 }));
  assertThrows(() => patternMap(1.5, DEFAULT_CONFIG));
});

Deno.test("the same game number always gives the same map", () => {
  for (const game of [0, 1, 17, 168, 2999]) {
    assertEquals(patternMap(game, DEFAULT_CONFIG), patternMap(game, DEFAULT_CONFIG));
  }
});

Deno.test("pattern maps have four-fold symmetry and a fixed burrow", () => {
  const size = DEFAULT_CONFIG.size;
  for (let game = 0; game < 100; game++) {
    const map = patternMap(game, DEFAULT_CONFIG);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const p = rotate({ x, y }, size);
        assertEquals(map.rows[y][x], map.rows[p.y][p.x]);
      }
    }
    assertEquals(map.burrows[0], BURROW);
    map.burrows.forEach((b, clan) => assertEquals(b, rotate(BURROW, size, clan)));
  }
});

Deno.test("the burrow's cell is open and every other cell holds the picked block", () => {
  for (let game = 0; game < 200; game++) {
    const map = patternMap(game, DEFAULT_CONFIG);
    assertEquals(coreOf(map, BURROW_CELL).join(""), ".".repeat(CORE * CORE));
    for (const c of CELLS) {
      const { block, turns } = pick(game, c);
      assertEquals(coreOf(map, c), turnBlock(CATALOGUE[block].rows, turns), `game ${game}`);
    }
  }
});

Deno.test("the catalogue's blocks are 5 × 5 and tell apart in every turn", () => {
  const shapes = new Map<string, number>();
  CATALOGUE.forEach((block, n) => {
    assertEquals(block.rows.length, CORE);
    for (const row of block.rows) assert(/^[#.]{5}$/.test(row), `${block.name}: ${row}`);
    for (let t = 0; t < 4; t++) {
      const key = turnBlock(block.rows, t).join("");
      const other = shapes.get(key);
      assert(other === undefined || other === n, `${block.name} looks like block ${other}`);
      shapes.set(key, n);
    }
  });
  assertEquals(turnBlock(CATALOGUE[0].rows, 4), CATALOGUE[0].rows);
});

Deno.test("every block shows up in every cell and every turn", () => {
  const seen = new Set<string>();
  for (let game = 0; game < 676; game++) {
    for (const c of CELLS) {
      const { block, turns } = pick(game, c);
      seen.add(`${c}/${block}/${turns}`);
    }
  }
  assertEquals(seen.size, CELLS.length * CATALOGUE.length * 4);
});

Deno.test("different game numbers give different maps until the rule comes round again", () => {
  const seen = new Set<string>();
  for (let game = 0; game < 676; game++) seen.add(patternMap(game, DEFAULT_CONFIG).rows.join(""));
  assertEquals(seen.size, 676);
  assertEquals(patternMap(676 + 5, DEFAULT_CONFIG), patternMap(5, DEFAULT_CONFIG));
  assertNotEquals(patternMap(5, DEFAULT_CONFIG), patternMap(6, DEFAULT_CONFIG));
});

Deno.test("the rule is the formula in docs/pattern-maps.md", () => {
  for (let g = 0; g <= 3000; g++) {
    for (const c of CELLS) {
      const block = (c * c + (c + 4) * g + 5 * Math.floor(g / 13)) % 13;
      const turns = (g + 3 * c) % 4;
      assertEquals(pick(g, c), { block, turns }, `game ${g}, cell ${c}`);
    }
  }
});

Deno.test("pattern maps have a wall share like the random maps", () => {
  let total = 0;
  for (let game = 0; game < 676; game++) {
    const share = wallShare(patternMap(game, DEFAULT_CONFIG));
    assert(share >= 0.14 && share <= WALL_SHARE.max, `game ${game}: share ${share}`);
    total += share;
  }
  const average = total / 676;
  assert(average >= 0.17 && average <= 0.21, `average wall share ${average}`);
});
