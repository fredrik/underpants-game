import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { DEFAULT_CONFIG } from "./config.ts";
import { nextTo, rotate } from "./geometry.ts";
import { drawLaundry, laundrySpots } from "./laundry.ts";
import { Rng } from "./rng.ts";
import { symmetricMap } from "./testing.ts";
import type { GameMap } from "./types.ts";

const SETTINGS = DEFAULT_CONFIG.laundry;

function map48(): GameMap {
  const rng = new Rng(9);
  const quarter = Array.from({ length: 24 }, (_, y) =>
    Array.from({ length: 24 }, (_, x) => {
      if (x === 0 || y === 0) return "#";
      if (x === 6 && y === 6) return "0";
      return rng.next() < 0.1 ? "#" : ".";
    }).join(""));
  return symmetricMap(quarter);
}

Deno.test("laundry never lands on a wall, a burrow or next to a burrow", () => {
  const map = map48();
  const spots = laundrySpots(map, SETTINGS);
  assert(spots.length > 300);
  for (const s of spots) {
    for (let q = 0; q < 4; q++) {
      const p = rotate(s, map.size, q);
      assertEquals(map.rows[p.y][p.x], ".");
      for (const b of map.burrows) {
        assertNotEquals(p, b);
        assert(!nextTo(p, b));
      }
    }
  }
});

Deno.test("laundry spots lie in one quarter, which turns to cover the map once", () => {
  const map = symmetricMap(
    Array.from({ length: 10 }, (_, y) => y === 2 ? "..0......." : ".........."),
  );
  const spots = laundrySpots(map, SETTINGS);
  const covered = new Set<string>();
  for (const s of spots) {
    for (let q = 0; q < 4; q++) {
      const p = rotate(s, map.size, q);
      const key = `${p.x},${p.y}`;
      assert(!covered.has(key), `${key} twice`);
      covered.add(key);
    }
  }
  // 400 tiles, less the 4 burrows and the 32 tiles next to them.
  assertEquals(covered.size, 400 - 36);
});

Deno.test("laundry is weighted towards the middle and the borders between quarters", () => {
  const spots = laundrySpots(map48(), SETTINGS);
  const weight = (x: number, y: number) => spots.find((s) => s.x === x && s.y === y)?.weight;
  const middle = Math.max(
    ...[[23, 23], [22, 23], [23, 22], [22, 22]].map(([x, y]) => weight(x, y) ?? 0),
  );
  const border = Math.max(
    ...[[23, 4], [23, 5], [22, 4], [22, 5]].map(([x, y]) => weight(x, y) ?? 0),
  );
  const corner = Math.max(...[[3, 3], [3, 4], [4, 3], [4, 4]].map(([x, y]) => weight(x, y) ?? 0));
  assert(middle > border, `middle ${middle}, border ${border}`);
  assert(border > corner, `border ${border}, corner ${corner}`);
  assert(corner >= 1);
});

Deno.test("a batch puts the same baskets in all four quarters, at different spots", () => {
  const map = map48();
  const spots = laundrySpots(map, SETTINGS);
  const piles = drawLaundry(spots, map.size, 5, 3, new Rng(1));
  assertEquals(piles.length, 20);
  const keys = piles.map((p) => `${p.x},${p.y}`);
  assertEquals(new Set(keys).size, 20);
  for (let i = 0; i < piles.length; i += 4) {
    for (let q = 0; q < 4; q++) {
      assertEquals(piles[i + q], { ...rotate(piles[i], map.size, q), underpants: 3 });
    }
  }
});

Deno.test("the same seed draws the same laundry, another seed other laundry", () => {
  const map = map48();
  const spots = laundrySpots(map, SETTINGS);
  const draw = (seed: number) => {
    const rng = new Rng(seed);
    return [1, 2, 3].map(() => drawLaundry(spots, map.size, 2, 3, rng));
  };
  assertEquals(draw(4), draw(4));
  assertNotEquals(draw(4), draw(5));
});

Deno.test("a batch with more baskets than spots stops at the spots", () => {
  const spots = [{ x: 1, y: 1, weight: 1 }];
  assertEquals(drawLaundry(spots, 10, 3, 2, new Rng(1)).length, 4);
  assertEquals(drawLaundry([], 10, 3, 2, new Rng(1)), []);
});
