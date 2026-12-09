import { assertEquals } from "@std/assert";
import type { FrameGnome } from "../engine/types.ts";
import { IN_VIEW, inView, NEVER, REMEMBERED, Sight, UNKNOWN } from "./browser/sight.js";

const gnome = (clan: number, x: number, y: number, id = 0): FrameGnome => ({
  clan,
  id,
  x,
  y,
  hp: 3,
  carrying: false,
});

/** The tiles in view as a set of "x,y". */
function tiles(view: Uint8Array, size: number): Set<string> {
  const out = new Set<string>();
  view.forEach((v, k) => v && out.add(`${k % size},${Math.floor(k / size)}`));
  return out;
}

Deno.test("a gnome in the open sees the 13 x 13 square around it", () => {
  const view = inView({ gnomes: [gnome(0, 20, 20)] }, 0, 48, 6);
  const seen = tiles(view, 48);
  assertEquals(seen.size, 169);
  for (const p of ["14,14", "26,26", "14,26", "26,14", "20,20"]) assertEquals(seen.has(p), true, p);
  for (const p of ["13,20", "27,20", "20,13", "20,27", "13,13"]) {
    assertEquals(seen.has(p), false, p);
  }
});

Deno.test("sight is clipped at the map's edges and corners", () => {
  assertEquals(tiles(inView({ gnomes: [gnome(0, 0, 0)] }, 0, 48, 6), 48).size, 7 * 7);
  assertEquals(tiles(inView({ gnomes: [gnome(0, 47, 47)] }, 0, 48, 6), 48).size, 7 * 7);
  assertEquals(tiles(inView({ gnomes: [gnome(0, 2, 30)] }, 0, 48, 6), 48).size, 9 * 13);
  const corner = tiles(inView({ gnomes: [gnome(0, 47, 0)] }, 0, 48, 6), 48);
  assertEquals(corner.has("41,6"), true);
  assertEquals(corner.has("40,0"), false);
  assertEquals(corner.has("47,7"), false);
});

Deno.test("overlapping squares count each tile once, and other clans' gnomes see nothing for it", () => {
  const frame = { gnomes: [gnome(1, 10, 10), gnome(1, 12, 10, 1), gnome(2, 40, 40)] };
  assertEquals(tiles(inView(frame, 1, 48, 6), 48).size, 15 * 13);
  assertEquals(tiles(inView(frame, 2, 48, 6), 48).size, 13 * 13);
  assertEquals(tiles(inView(frame, 3, 48, 6), 48).size, 0);
});

Deno.test("a clan with no gnome awake sees nothing", () => {
  assertEquals(tiles(inView({ gnomes: [] }, 0, 48, 6), 48).size, 0);
});

Deno.test("Sight remembers the first frame each tile was in view", () => {
  const size = 10;
  const sight = new Sight(size, 1, 2);
  sight.add(0, { gnomes: [gnome(0, 1, 1)] });
  sight.add(1, { gnomes: [gnome(0, 2, 1)] });
  sight.add(1, { gnomes: [gnome(0, 8, 8)] }); // resent: ignored
  sight.add(3, { gnomes: [gnome(0, 8, 8)] }); // skips ahead: ignored
  sight.add(2, { gnomes: [] });
  assertEquals(sight.frames, 3);
  const first = sight.firstSeen[0];
  assertEquals(first[1 * size + 1], 0);
  assertEquals(first[1 * size + 3], 1);
  assertEquals(first[8 * size + 8], NEVER);
  assertEquals(sight.firstSeen[1].every((v) => v === NEVER), true);
});

Deno.test("levels tell in view, remembered and unknown, also going backwards", () => {
  const size = 10;
  const frames = [{ gnomes: [gnome(0, 1, 1)] }, { gnomes: [gnome(0, 5, 1)] }, { gnomes: [] }];
  const sight = new Sight(size, 1, 1);
  frames.forEach((f, i) => sight.add(i, f));
  const at = (levels: Uint8Array, x: number, y: number) => levels[y * size + x];

  const now = sight.levels(0, 1, frames[1]);
  assertEquals(at(now, 5, 1), IN_VIEW);
  assertEquals(at(now, 1, 1), REMEMBERED);
  assertEquals(at(now, 8, 8), UNKNOWN);

  // Back on frame 0, the tiles first seen in frame 1 are unknown again.
  const before = sight.levels(0, 0, frames[0]);
  assertEquals(at(before, 1, 1), IN_VIEW);
  assertEquals(at(before, 5, 1), UNKNOWN);

  // With no gnome awake, nothing is in view but the memory stays.
  const asleep = sight.levels(0, 2, frames[2]);
  assertEquals(at(asleep, 1, 1), REMEMBERED);
  assertEquals(at(asleep, 5, 1), REMEMBERED);
  assertEquals([...asleep].includes(IN_VIEW), false);
});
