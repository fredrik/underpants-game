import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { DEFAULT_CONFIG } from "../config.ts";
import { Game } from "../game.ts";
import { nextTo, rotate } from "../geometry.ts";
import type { LaundryBatch, LaundryView } from "../laundry.ts";
import { generateMap } from "../map.ts";
import type { Config, GameMap, Orders, Pos, State } from "../types.ts";
import {
  basketTargets,
  clockParams,
  clotheslineParams,
  giantIndex,
  giantSchedule,
  MACHINE_STATES,
  machineParams,
  machineProgrammes,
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

/** Gnomes wandering the map in a fixed way, to show the laundry pays them no attention. */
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

Deno.test("every rule brings as many underpants per quarter as plain laundry, on the same turns", () => {
  for (const map of MAPS) {
    for (let game = 0; game < 40; game++) {
      const batches = playLaundry(map, 3 * game + 1, game, wanderers(map));
      const total = batches.flatMap((b) => b.piles).reduce((sum, p) => sum + p.underpants, 0) / 4;
      assertEquals(total, PLAIN_TOTAL, `game ${game} (${ruleOf(game)})`);
      batches.forEach((batch, turn) => {
        const baskets = turn === 0 ? 2 : turn % 15 === 0 ? 1 : 0;
        assertEquals(batch.piles.length, 4 * baskets, `game ${game}, turn ${turn}`);
        for (const p of batch.piles) assertEquals(p.underpants, 2);
      });
    }
  }
});

Deno.test("the laundry does not look at the gnomes", () => {
  for (let game = 0; game < 8; game++) {
    const map = MAPS[game % 3];
    assertEquals(playLaundry(map, 9, game, wanderers(map)), playLaundry(map, 9, game));
  }
});

Deno.test("every basket lands near where its rule aims it, from the game number alone", () => {
  let worst = 0;
  for (const map of MAPS) {
    for (let game = 100; game < 140; game++) {
      const aims = basketTargets(game, map.size);
      const baskets = playLaundry(map, game * 7 + 3, game).flatMap((b) =>
        b.piles.filter((_, i) => i % 4 === 0)
      );
      let near = 0;
      baskets.forEach((b, i) => {
        const d = Math.max(
          Math.abs(b.x - Math.round(aims[i].x)),
          Math.abs(b.y - Math.round(aims[i].y)),
        );
        worst = Math.max(worst, d);
        if (d <= 2) near++;
      });
      assert(near >= baskets.length * 0.9, `game ${game} (${ruleOf(game)}): ${near} near`);
    }
  }
  assert(worst <= 5, `${worst} tiles off`);
});

Deno.test("parameters follow from the game number alone", () => {
  for (let game = 0; game < 200; game++) {
    const w = walkParams(game), m = machineParams(game);
    const c = clotheslineParams(game), k = clockParams(game);
    assert(w.step >= 4 && w.step <= 8 && [60, 75, 90].includes(Math.abs(w.turn)));
    assert(m.first >= 0 && m.first < 4 && m.extra >= 0 && m.extra <= 40);
    assert(c.stride >= 3 && c.stride <= 5 && c.b - c.a >= 40 && c.b - c.a <= 100);
    assert(k.length >= 10 && k.length <= 16 && Math.abs(k.pace) >= 36 && Math.abs(k.pace) <= 52);
  }
  // Consecutive games of a rule step through the parameters.
  assertEquals([1, 5, 9, 13, 17].map((g) => walkParams(g).heading), [0, 45, 90, 135, 180]);
  assertEquals([1, 5, 9, 13, 17].map((g) => walkParams(g).step), [5, 4, 8, 7, 6]);
  assertEquals([1, 5, 9, 13].map((g) => Math.sign(walkParams(g).turn)), [1, -1, 1, -1]);
  assertEquals([2, 6, 10, 14, 18].map((g) => machineProgrammes(g, 1)[0]), [
    "wash",
    "spin",
    "dry",
    "fold",
    "wash",
  ]);
});

Deno.test("the washing machine runs its programmes in order, each on its own ring", () => {
  for (let game = 2; game < 40; game += 4) {
    const { first, centre } = machineParams(game);
    const programmes = machineProgrammes(game, 8);
    assertEquals(programmes.slice(0, 4), [0, 1, 2, 3].map((i) => MACHINE_STATES[(first + i) % 4]));
    const radius = basketTargets(game, 48, 8).map((p) =>
      Math.round(Math.hypot(p.x - centre.x, p.y - centre.y) * 10) / 10
    );
    assertEquals(radius.slice(0, 4), radius.slice(4, 8));
    assertEquals(new Set(radius).size, 4);
  }
});

Deno.test("clotheslines hang baskets on two lines in turn", () => {
  for (let game = 3; game < 40; game += 4) {
    const { cross, a, b } = clotheslineParams(game);
    const onLine = (p: Pos, deg: number) => {
      const r = deg * Math.PI / 180;
      // Distance from the line through the crossing at bearing deg.
      return Math.abs((p.x - cross.x) * Math.cos(r) + (p.y - cross.y) * Math.sin(r));
    };
    basketTargets(game, 48, 20).forEach((p, i) => {
      assert(onLine(p, i % 2 === 0 ? a : b) < 1e-6, `game ${game}, basket ${i}`);
    });
  }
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

Deno.test("giant underpants land where the basket after next is aimed", () => {
  const map = MAPS[0];
  for (let game = 0; game < 12; game++) {
    const aims = basketTargets(game, map.size);
    const { turns, quarters } = giantSchedule(game);
    playLaundry(map, game, game).forEach((batch, turn) => {
      for (const g of batch.giants) {
        const i = turns.indexOf(turn);
        const back = rotate(g, map.size, 4 - quarters[i]);
        const aim = aims[giantIndex(turn)];
        const d = Math.max(
          Math.abs(back.x - Math.round(aim.x)),
          Math.abs(back.y - Math.round(aim.y)),
        );
        assert(d <= 4, `game ${game}, turn ${turn}: ${d} tiles off`);
      }
    });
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
