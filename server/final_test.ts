import { assertEquals } from "@std/assert";
import {
  finalResults,
  type FinalState,
  finalView,
  grandSeating,
  QUALIFIER_WAVES,
  standings,
  type StoredFinalGame,
} from "./final.ts";

function entrant(clan: string, seed: number) {
  return {
    clan,
    name: clan,
    slug: clan,
    team: `${clan}'s team`,
    kit: null,
    kitIds: null,
    version: 1,
    seed,
  };
}

/** A game between clans, best first: 3, 2, 1 and 0 points, with stashes to match unless given. */
function game(id: string, clans: string[], stashes = [40, 30, 20, 10]): StoredFinalGame {
  return {
    id,
    game: 1,
    seats: clans.map((clan, i) => ({
      clan,
      name: clan,
      house: clan.startsWith("house"),
      kit: null,
      stash: stashes[i],
      points: 3 - i,
    })),
  };
}

Deno.test("a final's table goes by points, then underpants hauled home, then the better seed", () => {
  const clans = [entrant("a", 3), entrant("b", 2), entrant("c", 1), entrant("d", 4)];
  const table = standings(clans, [
    game("g1", ["a", "b", "c", "d"], [40, 30, 20, 10]),
    game("g2", ["b", "a", "d", "c"], [45, 30, 20, 10]),
  ]);
  // a and b have 5 points each; b hauled home 75 to a's 70.
  // c and d have 1 point and 30 underpants each; c has the better seed.
  assertEquals(table.map((s) => [s.clan, s.place, s.points, s.stash, s.games]), [
    ["b", 1, 5, 75, 2],
    ["a", 2, 5, 70, 2],
    ["c", 3, 1, 30, 2],
    ["d", 4, 1, 30, 2],
  ]);

  // A house clan takes no place and no row, and a clan that has not played has a row.
  const withHouse = standings([entrant("a", 1), entrant("z", 2)], [
    game("g1", ["house-starter", "a", "house-idle", "house-starter-2"]),
  ]);
  assertEquals(withHouse.map((s) => [s.clan, s.points, s.games]), [["a", 2, 1], ["z", 0, 0]]);
});

Deno.test("over the grand final's four games each clan sits in each seat once", () => {
  const four = ["a", "b", "c", "d"];
  const seatings = [1, 2, 3, 4].map((n) => grandSeating(four, n));
  for (const clan of four) {
    assertEquals(seatings.map((s) => s.indexOf(clan)).sort(), [0, 1, 2, 3], clan);
  }
  for (const seating of seatings) assertEquals([...seating].sort(), four);
});

function playedFinal(): FinalState {
  const clans = ["a", "b", "c", "d", "e", "f"];
  return {
    startedAt: "2026-12-17T10:00:00.000Z",
    waveMs: 1000,
    salt: 7,
    entrants: clans.map((c, i) => entrant(c, i + 1)),
    files: {},
    // Every wave: a beats b beats c beats d, and e beats f beats the two house clans.
    waves: Array.from({ length: QUALIFIER_WAVES }, (_, i) => ({
      wave: i + 1,
      showFrom: new Date(Date.parse("2026-12-17T10:00:10.000Z") + i * 1000).toISOString(),
      games: [
        game(`final-w${i + 1}-g1`, ["a", "b", "c", "d"]),
        game(`final-w${i + 1}-g2`, ["e", "f", "house-starter", "house-idle"]),
      ],
    })),
    finalists: null,
    grand: [],
    resultsAt: null,
  };
}

Deno.test("the pages are shown a wave from its time, and who is through only when the qualifier is over", () => {
  const state = playedFinal();
  const at = (seconds: number) =>
    finalView("final", [], state, Date.parse("2026-12-17T10:00:00.000Z") + seconds * 1000).final!;

  // Played, but not yet shown: nothing of it is given out.
  assertEquals(at(9.9).qualifier.shown.length, 0);
  assertEquals(at(10).qualifier.shown.length, 1);
  assertEquals(at(12.5).qualifier.shown.map((w) => w.wave), [1, 2, 3]);
  // The table after a wave counts that wave and the ones before it, no later one.
  assertEquals(at(12.5).qualifier.shown[1].standings[0], {
    clan: "a",
    place: 1,
    games: 2,
    points: 6,
    stash: 80,
  });
  // The last wave has its time on the screen before anyone is through.
  const lastWave = at(14.9);
  assertEquals(lastWave.qualifier.shown.length, 5);
  assertEquals(lastWave.qualifier.overAt, "2026-12-17T10:00:15.000Z");
  assertEquals([lastWave.qualifier.through, lastWave.grand], [null, null]);
  const over = at(15);
  // a and e took 15 points each: a hauled home more. Then b and f on 10, b the same way.
  assertEquals(over.qualifier.through, ["a", "e", "b", "f"]);
  assertEquals(over.grand!.games, []);
  assertEquals(over.grand!.standings.map((s) => [s.clan, s.points]), [
    ["a", 0],
    ["e", 0],
    ["b", 0],
    ["f", 0],
  ]);
  assertEquals(over.results, null);
});

Deno.test("a grand final game's figures are held back until its result is shown, and the results until the end", () => {
  const state = playedFinal();
  state.finalists = ["a", "e", "b", "f"];
  const game1 = {
    ...game("final-g1", ["f", "b", "e", "a"]),
    n: 1,
    startedAt: "x",
    revealedAt: null,
  };
  state.grand = [game1];
  const now = Date.parse("2026-12-17T11:00:00.000Z");
  let grand = finalView("final", [], state, now).final!.grand!;
  assertEquals(grand.games[0].viewer, "/games/final-g1/");
  assertEquals(grand.games[0].seats.map((s) => [s.clan, s.stash, s.points]), [
    ["f", null, null],
    ["b", null, null],
    ["e", null, null],
    ["a", null, null],
  ]);
  assertEquals(grand.standings.map((s) => s.points), [0, 0, 0, 0]);

  state.grand[0].revealedAt = "2026-12-17T10:59:00.000Z";
  grand = finalView("final", [], state, now).final!.grand!;
  assertEquals(grand.games[0].seats.map((s) => s.points), [3, 2, 1, 0]);
  assertEquals(grand.standings.map((s) => [s.clan, s.place, s.points]), [
    ["f", 1, 3],
    ["b", 2, 2],
    ["e", 3, 1],
    ["a", 4, 0],
  ]);
  assertEquals(finalView("final", [], state, now).final!.results, null);

  // Three more games, all won by a: a 9, then f, b and e on 3 + the rest.
  for (let n = 2; n <= 4; n++) {
    state.grand.push({
      ...game(`final-g${n}`, ["a", "e", "b", "f"]),
      n,
      startedAt: "x",
      revealedAt: "2026-12-17T10:59:30.000Z",
    });
  }
  state.resultsAt = "2026-12-17T10:59:59.000Z";
  // a: 0 + 9. e: 1 + 6. b: 2 + 3. f: 3 + 0. Then c and d from the qualifier, c ahead.
  assertEquals(finalResults(state).map((r) => [r.place, r.clan, r.from, r.points]), [
    [1, "a", "grand-final", 9],
    [2, "e", "grand-final", 7],
    [3, "b", "grand-final", 5],
    [4, "f", "grand-final", 3],
    [5, "c", "qualifier", 5],
    [6, "d", "qualifier", 0],
  ]);
  assertEquals(finalView("results", [], state, now).final!.results!.length, 6);
});

Deno.test("a tie in the grand final goes to the bigger stash, then to the better place in the qualifier", () => {
  const state = playedFinal();
  state.finalists = ["a", "e", "b", "f"];
  // Two games that mirror each other: every clan ends on 3 points.
  state.grand = [
    {
      ...game("final-g1", ["f", "b", "e", "a"], [40, 30, 20, 10]),
      n: 1,
      startedAt: "x",
      revealedAt: "y",
    },
    {
      ...game("final-g2", ["a", "e", "b", "f"], [40, 31, 20, 10]),
      n: 2,
      startedAt: "x",
      revealedAt: "y",
    },
  ];
  // Stashes: e 51, a 50, b 50, f 50. Among the three on 50, the qualifier's order: a, b, f.
  assertEquals(finalResults(state).slice(0, 4).map((r) => r.clan), ["e", "a", "b", "f"]);
});
