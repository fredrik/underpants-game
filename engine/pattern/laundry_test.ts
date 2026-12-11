import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { DEFAULT_CONFIG } from "../config.ts";
import { Game } from "../game.ts";
import { nextTo, rotate } from "../geometry.ts";
import type { LaundryBatch, LaundryView } from "../laundry.ts";
import { generateMap } from "../map.ts";
import type { Config, GameMap, GnomeRef, Orders, Pos, State } from "../types.ts";
import {
  clotheslineParams,
  giantSchedule,
  machineParams,
  machineStretches,
  nobodyParams,
  patternLaundry,
  RULE_CYCLE,
  ruleOf,
  walkParams,
} from "./laundry.ts";

const CONFIG: Config = { ...DEFAULT_CONFIG, giant: { value: 8, helpers: 2 } };
const MAPS = [1, 2, 3].map((seed) => generateMap(seed, CONFIG));

/** Underpants per quarter in a game of plain laundry: 2 baskets of 2, then 1 of 2 every 15 turns. */
const PLAIN_TOTAL = 2 * 2 + Math.floor(300 / 15) * 2;

/** Every batch of a whole game, with no gnomes about unless `gnomes` says where they stand. */
function playLaundry(
  map: GameMap,
  seed: number,
  game: number,
  gnomes: (turn: number) => LaundryView["gnomes"] = () => [],
): LaundryBatch[] {
  const laundry = patternLaundry(map, CONFIG, seed, game);
  const out: LaundryBatch[] = [];
  for (let turn = 0; turn <= CONFIG.turns; turn++) {
    out.push(laundry.next({ turn, gnomes: gnomes(turn) }));
  }
  return out;
}

/** Gnomes wandering the map in a fixed way, so the last rule has something to look at. */
function wanderers(map: GameMap): (turn: number) => LaundryView["gnomes"] {
  return (turn) =>
    map.burrows.flatMap((_, clan) =>
      [0, 1, 2].map((id) => {
        const p = rotate(
          { x: 2 + ((turn + 7 * id) % 20), y: 2 + ((turn * (id + 1)) % 20) },
          48,
          clan,
        );
        return { clan, id, ...p };
      })
    ).filter((g) =>
      map.rows[g.y][g.x] !== "#" && !map.burrows.some((b) => b.x === g.x && b.y === g.y)
    );
}

function legal(map: GameMap, p: Pos): boolean {
  return map.rows[p.y]?.[p.x] === "." &&
    map.burrows.every((b) => !(b.x === p.x && b.y === p.y) && !nextTo(b, p));
}

function quarterOf(p: Pos, size: number): number {
  for (let q = 0; q < 4; q++) {
    const back = rotate(p, size, 4 - q);
    if (back.x < size / 2 && back.y < size / 2) return q;
  }
  return -1;
}

Deno.test("any four consecutive game numbers have all four rules", () => {
  for (let g = 0; g < 40; g++) {
    assertEquals(new Set([g, g + 1, g + 2, g + 3].map(ruleOf)).size, 4);
  }
  assertEquals(new Set(RULE_CYCLE).size, 4);
});

Deno.test("the same map, seed and game number give the same laundry; another seed other laundry", () => {
  for (let game = 20; game < 24; game++) {
    const map = MAPS[0];
    const a = playLaundry(map, 5, game, wanderers(map));
    assertEquals(a, playLaundry(map, 5, game, wanderers(map)));
    assertNotEquals(a, playLaundry(map, 6, game, wanderers(map)));
  }
});

Deno.test("every batch is the same in all four quarters and lands only on legal spots", () => {
  for (const map of MAPS) {
    for (let game = 0; game < 12; game++) {
      for (const batch of playLaundry(map, 11 + game, game, wanderers(map))) {
        assertEquals(batch.piles.length % 4, 0);
        for (let i = 0; i < batch.piles.length; i += 4) {
          for (let q = 0; q < 4; q++) {
            const pile = batch.piles[i + q];
            assertEquals(pile, {
              ...rotate(batch.piles[i], map.size, q),
              underpants: pile.underpants,
            });
            assert(pile.underpants > 0);
            assert(legal(map, pile), `${ruleOf(game)}: (${pile.x}, ${pile.y})`);
          }
        }
        for (const g of batch.giants) assert(legal(map, g), `${ruleOf(game)} giant`);
      }
    }
  }
});

Deno.test("every rule brings about as many underpants per quarter as plain laundry", () => {
  for (const map of MAPS) {
    for (let game = 0; game < 40; game++) {
      const total = playLaundry(map, 3 * game + 1, game, wanderers(map))
        .flatMap((b) => b.piles)
        .reduce((sum, p) => sum + p.underpants, 0) / 4;
      assert(
        Math.abs(total - PLAIN_TOTAL) <= PLAIN_TOTAL * 0.15,
        `game ${game} (${ruleOf(game)}): ${total} underpants per quarter`,
      );
    }
  }
});

Deno.test("parameters follow from the game number alone", () => {
  for (let game = 0; game < 200; game++) {
    const w = walkParams(game), m = machineParams(game);
    const c = clotheslineParams(game), n = nobodyParams(game);
    assert(w.step >= 3 && w.step <= 7 && w.heading >= 0 && w.heading < 8);
    assert([15, 20, 25].includes(m.length) && m.first >= 0 && m.first < 4);
    assert([-3, -1, 1, 3].includes(c.offset) && c.stride >= 2 && c.stride <= 6);
    assert(n.window >= 10 && n.window <= 50 && n.reach >= 1 && n.reach <= 3);
  }
  // Consecutive games of a rule step through the parameters.
  assertEquals([1, 5, 9, 13, 17].map((g) => walkParams(g).heading), [0, 1, 2, 3, 4]);
  assertEquals([1, 5, 9, 13, 17].map((g) => walkParams(g).step), [4, 3, 7, 6, 5]);
});

Deno.test("four giant underpants per game, one in each quarter, none after turn 220", () => {
  for (const map of MAPS) {
    for (let game = 0; game < 40; game++) {
      const { turns, quarters } = giantSchedule(game);
      assertEquals(new Set(quarters).size, 4);
      assert(turns.every((t, i) => t > 0 && t <= 220 && (i === 0 || t > turns[i - 1])));
      const seen: number[] = [];
      playLaundry(map, game + 3, game).forEach((batch, turn) => {
        for (const g of batch.giants) {
          assert(turns.includes(turn));
          seen.push(quarterOf(g, map.size));
        }
      });
      assertEquals(seen, quarters);
    }
  }
});

Deno.test("no giant underpants when the config has none", () => {
  const config = { ...CONFIG, giant: undefined };
  const laundry = patternLaundry(MAPS[0], config, 1, 2);
  for (let turn = 0; turn <= 300; turn++) {
    assertEquals(laundry.next({ turn, gnomes: [] }).giants, []);
  }
});

Deno.test("the washing machine's states take turns, each about its length", () => {
  for (let game = 2; game < 40; game += 4) {
    const { length, first } = machineParams(game);
    const stretches = machineStretches(MAPS[1], CONFIG, game, game);
    assertEquals(stretches[0].state, ["wash", "spin", "dry", "fold"][first]);
    for (const s of stretches) {
      assert(Math.abs(s.to - s.from - length) <= length * 0.2 + 0.5);
    }
    // Nothing lands while the machine is drying.
    const batches = playLaundry(MAPS[1], game, game);
    for (const s of stretches.filter((s) => s.state === "dry")) {
      for (let t = s.from; t < s.to && t < batches.length; t++) assertEquals(batches[t].piles, []);
    }
  }
});

Deno.test("where nobody looks: baskets land away from where the gnomes stand", () => {
  const map = MAPS[2];
  // Gnomes on every open tile of the map except the north-west corner of each quarter.
  const lonely = (p: Pos) => {
    for (let q = 0; q < 4; q++) {
      const back = rotate(p, map.size, 4 - q);
      if (back.x < 24 && back.y < 24) return back.x < 9 && back.y < 9;
    }
    return false;
  };
  const crowd: (GnomeRef & Pos)[] = [];
  for (let y = 0; y < map.size; y++) {
    for (let x = 0; x < map.size; x++) {
      if (map.rows[y][x] === "." && !lonely({ x, y })) {
        crowd.push({ clan: 0, id: crowd.length, x, y });
      }
    }
  }
  for (const game of [4, 8, 12]) {
    const { reach } = nobodyParams(game);
    const batches = playLaundry(map, game, game, () => crowd);
    let baskets = 0;
    for (const batch of batches) {
      for (const p of batch.piles) {
        const back = rotate(p, map.size, 4 - quarterOf(p, map.size));
        assert(back.x < 9 && back.y < 9, `game ${game}, reach ${reach}: (${back.x}, ${back.y})`);
        baskets++;
      }
    }
    assert(baskets > 0);
  }
});

/** A fresh copy of a house clan, with memory of its own, as its own process would have. */
let copies = 0;
async function houseClan(name: string): Promise<(state: State) => Orders> {
  const url = new URL(`../../clans/${name}.ts?copy=${copies++}`, import.meta.url).href;
  return (await import(url)).default;
}

Deno.test("house clans play a whole game under every rule and bring underpants home", async () => {
  for (let game = 40; game < 44; game++) {
    const map = MAPS[game % 3];
    const laundry = patternLaundry(map, CONFIG, game, game);
    const g = new Game(map, CONFIG, game, undefined, { laundry, game });
    const clans = await Promise.all(["starter", "fighter", "starter", "insular"].map(houseClan));
    let delivered = 0;
    while (!g.over) {
      for (const e of g.step(clans.map((clan, c) => clan(g.state(c))))) {
        if (e.type === "deliver") delivered += e.count;
      }
    }
    // Plain laundry brings 4 × 44 underpants; the clans should bring home most of them.
    assert(delivered >= 100, `${ruleOf(game)}: ${delivered} delivered`);
  }
});
