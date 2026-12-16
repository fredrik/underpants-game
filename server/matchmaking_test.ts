import { assert, assertEquals } from "@std/assert";
import { type MatchEntrant, scheduleRound } from "./matchmaking.ts";

function entrant(name: string, isReference = false): MatchEntrant {
  return {
    name,
    display: name,
    team: isReference ? "house" : `${name}'s team`,
    file: `/fake/${name}.ts`,
    version: isReference ? 0 : 1,
    isReference,
  };
}

const REFS = [
  entrant("house-starter", true),
  entrant("house-fighter", true),
  entrant("house-insular", true),
];

Deno.test("scheduleRound gives every team 4 games, one per seat, with no self-play (N = 4..10)", () => {
  for (const n of [4, 5, 6, 7, 10]) {
    const teams = Array.from({ length: n }, (_, i) => entrant(`team-${i}`));
    const games = scheduleRound(teams, REFS, 1, 777);
    assertEquals(games.length, n, `N=${n}`);

    const seatCounts = new Map<string, number[]>(
      teams.map((t) => [t.name, [0, 0, 0, 0]]),
    );
    const seeds = new Set<number>();
    for (const game of games) {
      assertEquals(game.entrants.length, 4);
      seeds.add(game.seed);
      const inGame = new Set(game.entrants.map((e) => e.name));
      assertEquals(inGame.size, 4, `duplicate team in a game for N=${n}`);
      game.entrants.forEach((e, seat) => {
        assert(!e.isReference, `reference clan should not be used when N=${n}`);
        seatCounts.get(e.name)![seat]++;
      });
    }
    assertEquals(seeds.size, n, `duplicate seed in round for N=${n}`);
    for (const [name, counts] of seatCounts) {
      assertEquals(counts, [1, 1, 1, 1], `${name} seats for N=${n}`);
    }
  }
});

Deno.test("scheduleRound fills empty seats with reference clans when fewer than 4 teams exist", () => {
  for (const n of [1, 2, 3]) {
    const teams = Array.from({ length: n }, (_, i) => entrant(`real-${i}`));
    const games = scheduleRound(teams, REFS, 2, 99);
    assertEquals(games.length, 4, `N=${n}`);
    for (const t of teams) {
      const seats = [0, 0, 0, 0];
      for (const game of games) {
        const seat = game.entrants.findIndex((e) => e.name === t.name);
        assert(seat >= 0, `${t.name} missing from a game when N=${n}`);
        seats[seat]++;
      }
      assertEquals(seats, [1, 1, 1, 1]);
    }
  }
});

Deno.test("scheduleRound returns no games when 0 teams are registered", () => {
  assertEquals(scheduleRound([], REFS, 1, 1), []);
});

Deno.test("scheduleRound is deterministic per round and generates fresh seeds each round", () => {
  const teams = Array.from({ length: 5 }, (_, i) => entrant(`team-${i}`));
  const r1a = scheduleRound(teams, REFS, 1, 1234);
  const r1b = scheduleRound(teams, REFS, 1, 1234);
  const r2 = scheduleRound(teams, REFS, 2, 1234);
  assertEquals(r1a, r1b);
  const seeds1 = new Set(r1a.map((g) => g.seed));
  for (const g of r2) {
    assert(!seeds1.has(g.seed), "round 2 should not reuse a round 1 seed");
  }
});
