import { assert, assertEquals } from "@std/assert";
import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { generateMap } from "../engine/map.ts";
import type { Orders, State } from "../engine/types.ts";
import { type ClanFeedback, feedback } from "../play/feedback.ts";
import { localPlayer, type Player, playGame } from "../play/play_game.ts";
import { replayFrames } from "../play/replay.ts";
import { playOne } from "./bench.ts";
import type { Orders as StarterOrders, State as StarterState } from "./starter.ts";

type Clan = (state: State) => Orders;

// The starter clan stands on its own: it is handed to the teams as it is, so it
// declares the shapes it gets and returns instead of importing them. These
// lines stop compiling when its copy and the engine's types no longer agree.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _starterState: Same<State, StarterState> = true;
const _starterOrders: Same<Orders, StarterOrders> = true;
const path = (name: string) => new URL(`./${name}.ts`, import.meta.url).pathname;

/**
 * A fresh copy of a clan module, with memory of its own. Four seats in one
 * process need four copies, as four processes would each have their own.
 */
let copies = 0;
async function fresh(name: string): Promise<Clan> {
  const url = new URL(`./${name}.ts?copy=${copies++}`, import.meta.url).href;
  return (await import(url)).default;
}

/** Plays a game in this process and returns every clan's feedback, by seat. */
async function playLocal(seed: number, players: Player[]): Promise<ClanFeedback[]> {
  const config = DEFAULT_CONFIG;
  const replay = await playGame(
    {
      seed,
      config,
      budget: DEFAULT_BUDGET,
      map: generateMap(seed, config),
      teams: players.map((_, i) => `${i}`),
    },
    players,
  );
  return feedback(replay, replayFrames(replay));
}

function assertClean(f: ClanFeedback, label: string) {
  assertEquals(f.turns.ok, DEFAULT_CONFIG.turns, `${label}: turns ${JSON.stringify(f.turns)}`);
  assertEquals(f.ignoredOrders, { unknownGnome: 0, invalidAction: 0 }, `${label}: ignored orders`);
}

for (const name of ["starter", "fighter", "insular"]) {
  Deno.test(`${name} out-gathers idle and delivers a healthy number of underpants`, async () => {
    for (const seed of [1, 2, 3]) {
      const players = [
        localPlayer(await fresh(name)),
        localPlayer(await fresh("idle")),
        localPlayer(await fresh(name)),
        localPlayer(await fresh("idle")),
      ];
      const all = await playLocal(seed, players);
      for (const seat of [0, 2]) {
        assertClean(all[seat], `${name}, seed ${seed}`);
        assert(all[seat].stash > all[seat + 1].stash, `seed ${seed}: ${all[seat].stash}`);
        assert(all[seat].economy.delivered >= 35, `seed ${seed}: ${all[seat].economy.delivered}`);
      }
    }
  });

  Deno.test(`${name} still gathers after its memory is wiped mid-game`, async () => {
    // As after a restart: from turn 100 on, and again from 200, a fresh copy answers.
    const wiped = async (): Promise<Player> => {
      const copies = [await fresh(name), await fresh(name), await fresh(name)];
      return localPlayer((state) => copies[Math.floor((state.turn - 1) / 100)](state));
    };
    const plain = await playLocal(
      4,
      await Promise.all([0, 1, 2, 3].map(() => fresh(name).then(localPlayer))),
    );
    const after = await playLocal(4, await Promise.all([0, 1, 2, 3].map(wiped)));
    for (let seat = 0; seat < 4; seat++) {
      assertClean(after[seat], `seat ${seat}`);
      // Delivered in the last 100 turns, by the third copy alone.
      const late = after[seat].stashOverTime[300] - after[seat].stashOverTime[200];
      assert(late >= 4, `seat ${seat}: ${late} underpants in the last 100 turns`);
      assert(
        after[seat].stash >= 0.75 * plain[seat].stash,
        `seat ${seat}: ${after[seat].stash} with wipes, ${plain[seat].stash} without`,
      );
    }
  });
}

Deno.test("starter and fighter play cleanly and the same twice in their own processes", async () => {
  const files = [path("starter"), path("fighter"), path("starter"), path("fighter")];
  const config = DEFAULT_CONFIG;
  const first = await playOne(files, 6, config);
  const second = await playOne(files, 6, config);
  first.feedback.forEach((f, seat) => {
    assertClean(f, `seat ${seat}`);
    assertEquals(f.turns.timeout + f.turns.crash + f.turns.invalid, 0);
    assert(f.economy.delivered >= 30, `seat ${seat}: ${f.economy.delivered} delivered`);
  });
  const orders = (r: typeof first) => r.replay.turns.map((turn) => turn.map((c) => c.orders));
  assertEquals(orders(second), orders(first));
});

Deno.test("the fighter knocks out enemy gnomes", async () => {
  let knockouts = 0;
  for (const seed of [1, 2, 3]) {
    const players = [
      localPlayer(await fresh("fighter")),
      localPlayer(await fresh("starter")),
      localPlayer(await fresh("starter")),
      localPlayer(await fresh("starter")),
    ];
    knockouts += (await playLocal(seed, players))[0].fights.knockoutsGiven;
  }
  assert(knockouts >= 3, `${knockouts} knockouts in three games`);
});

Deno.test("starter, fighter and insular mostly carry home as many underpants as the cap allows", async () => {
  const config = DEFAULT_CONFIG;
  for (const name of ["starter", "fighter", "insular"]) {
    const players = await Promise.all([0, 1, 2, 3].map(() => fresh(name).then(localPlayer)));
    const replay = await playGame(
      {
        seed: 5,
        config,
        budget: DEFAULT_BUDGET,
        map: generateMap(5, config),
        teams: players.map((_, i) => `${i}`),
      },
      players,
    );
    const loads = replayFrames(replay).flatMap((frame) => frame.events)
      .flatMap((e) => e.type === "deliver" ? [e.count] : []);
    const full = loads.filter((count) => count === config.carryCap).length;
    assert(full > 0.75 * loads.length, `${name}: ${full} full loads of ${loads.length}`);
  }
});
