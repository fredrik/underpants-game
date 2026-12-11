import { assert, assertEquals } from "@std/assert";
import { Game } from "../engine/game.ts";
import { symmetricMap, TEST_CONFIG } from "../engine/testing.ts";
import type { Event, Orders, State } from "../engine/types.ts";

type Clan = (state: State) => Orders;

/** A fresh copy of a clan module, with memory of its own. */
let copies = 0;
async function fresh(name: string): Promise<Clan> {
  return (await import(new URL(`./clans/${name}.ts?copy=${copies++}`, import.meta.url).href))
    .default;
}

// Clan 0's quarter: the giant underpants lie at the far end of a corridor two
// tiles wide, which turns twice on the way to the burrow.
const QUARTER = [
  "################",
  "#...............",
  "#...............",
  "#..#############",
  "#..#############",
  "#..#############",
  "#..#############",
  "#..#############",
  "#..#############",
  "#..#############",
  "#...............",
  "#...............",
  "#..0............",
  "#...............",
  "#...............",
  "#...............",
];

/** Clan 0 with three gnomes next to giant underpants; the other clans have nobody. */
function haulGame(): Game {
  const map = symmetricMap(QUARTER);
  return new Game(map, { ...TEST_CONFIG, size: map.size }, 1, {
    gnomes: [{ clan: 0, x: 13, y: 1 }, { clan: 0, x: 13, y: 2 }, { clan: 0, x: 14, y: 1 }],
    giants: [{ x: 12, y: 1 }],
    stashes: [0, 0, 0, 0],
  });
}

/** Plays clan 0 until the giant underpants are home or `turns` run out. */
function play(game: Game, clanAt: (turn: number) => Clan, turns: number): Event[] {
  const events: Event[] = [];
  for (let turn = 1; turn <= turns && game.stashes[0] === 0; turn++) {
    events.push(...game.step([clanAt(turn)(game.state(0)), {}, {}, {}]));
  }
  return events;
}

Deno.test("a hauler convoy brings giant underpants home through a narrow corridor", async () => {
  const hauler = await fresh("hauler");
  const game = haulGame();
  const events = play(game, () => hauler, 60);
  assertEquals(game.stashes[0], TEST_CONFIG.giant!.value);
  assert(events.some((e) => e.type === "deliver" && e.giant === 1));
  // The carrier never tried to move without its helpers.
  assertEquals(events.filter((e) => e.type === "blocked"), []);
});

Deno.test("a hauler restarted mid-haul picks the convoy up again", async () => {
  const before = await fresh("hauler"), after = await fresh("hauler");
  const game = haulGame();
  const events = play(game, (turn) => (turn < 12 ? before : after), 60);
  assertEquals(game.stashes[0], TEST_CONFIG.giant!.value);
  assertEquals(events.filter((e) => e.type === "blocked" && e.by === "helpers"), []);
});

Deno.test("the hauler picks up giant underpants again after its carrier is knocked out", async () => {
  // A raider hits the carrier: the clan is left with the giant underpants on
  // the ground, and two gnomes, then three when the carrier wakes.
  const hauler = await fresh("hauler");
  const map = symmetricMap(QUARTER);
  const game = new Game(map, { ...TEST_CONFIG, size: map.size, sleepTurns: 5 }, 1, {
    gnomes: [
      { clan: 0, x: 13, y: 1, hp: 1, giant: true },
      { clan: 0, x: 13, y: 2 },
      { clan: 0, x: 14, y: 2 },
      { clan: 1, x: 12, y: 2 },
    ],
    stashes: [0, 0, 0, 0],
  });
  // Clan 1's gnome stays and fights; it knocks out the carrier on turn 1, and
  // the helpers next to it knock it out in turn.
  const events = play(game, () => hauler, 80);
  assert(events.some((e) => e.type === "knockout" && e.clan === 0 && e.giant === 1));
  assertEquals(game.stashes[0], TEST_CONFIG.giant!.value);
});
