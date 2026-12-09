import { assertEquals } from "@std/assert";
import { nextTo, rotate, rotateDirection, rotateOffset, STEP } from "./geometry.ts";
import type { Direction } from "./types.ts";

Deno.test("a quarter turn takes the north-west corner to the north-east", () => {
  assertEquals(rotate({ x: 0, y: 0 }, 48), { x: 47, y: 0 });
  assertEquals(rotate({ x: 0, y: 0 }, 48, 2), { x: 47, y: 47 });
  assertEquals(rotate({ x: 0, y: 0 }, 48, 3), { x: 0, y: 47 });
});

Deno.test("four quarter turns bring a tile back", () => {
  const p = { x: 5, y: 17 };
  assertEquals(rotate(p, 48, 4), p);
  assertEquals(rotate(rotate(p, 48, 3), 48, 1), p);
  assertEquals(rotate(p, 48, -1), rotate(p, 48, 3));
});

Deno.test("a step in a turned direction is the turned step", () => {
  const size = 48;
  const p = { x: 5, y: 17 };
  for (const d of ["north", "east", "south", "west"] as Direction[]) {
    for (let q = 0; q < 4; q++) {
      const stepped = rotate({ x: p.x + STEP[d].x, y: p.y + STEP[d].y }, size, q);
      const turned = rotate(p, size, q);
      const step = STEP[rotateDirection(d, q)];
      assertEquals(stepped, { x: turned.x + step.x, y: turned.y + step.y });
      assertEquals(rotateOffset(STEP[d], q), step);
    }
  }
});

Deno.test("next to means the 8 surrounding tiles", () => {
  assertEquals(nextTo({ x: 3, y: 3 }, { x: 4, y: 4 }), true);
  assertEquals(nextTo({ x: 3, y: 3 }, { x: 3, y: 4 }), true);
  assertEquals(nextTo({ x: 3, y: 3 }, { x: 3, y: 3 }), false);
  assertEquals(nextTo({ x: 3, y: 3 }, { x: 5, y: 3 }), false);
});
