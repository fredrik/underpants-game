import { assertEquals } from "@std/assert";
import { computeRankings, type RankedClanInfo } from "./rankings.ts";
import type { ClanRoundSummary, RoundSummary } from "./types.ts";

function makeClanRound(
  clan: string,
  points: number,
  avgStash: number,
  isReference = false,
  gamesPlayed = 4,
): ClanRoundSummary {
  return {
    clan,
    name: clan,
    team: `${clan}'s team`,
    version: 1,
    isReference,
    gamesPlayed,
    points,
    avgPoints: points / gamesPlayed,
    avgStash,
  };
}

function makeRound(round: number, clans: ClanRoundSummary[]): RoundSummary {
  return {
    round,
    carryCap: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:10.000Z",
    durationMs: 10_000,
    featuredGameId: `r${round}-g1`,
    games: [],
    clans,
  };
}

function info(id: string, activeVersion = 1): RankedClanInfo {
  return {
    id,
    name: id,
    slug: id,
    team: `${id}'s team`,
    activeVersion,
    lastUploadAt: "2026-01-01T00:00:00.000Z",
  };
}

const CLANS: RankedClanInfo[] = [info("alpha", 2), info("beta"), info("gamma")];

Deno.test("computeRankings rolls over the last W rounds and computes rank trends", () => {
  const rounds: RoundSummary[] = [
    makeRound(1, [
      makeClanRound("alpha", 10, 20),
      makeClanRound("beta", 4, 12),
      makeClanRound("gamma", 2, 8),
      makeClanRound("house-starter", 8, 15, true),
    ]),
    makeRound(2, [
      makeClanRound("alpha", 2, 10),
      makeClanRound("beta", 9, 18),
      makeClanRound("gamma", 6, 14),
    ]),
    makeRound(3, [
      makeClanRound("alpha", 2, 10),
      makeClanRound("beta", 11, 22),
      makeClanRound("gamma", 7, 15),
    ]),
  ];

  // Window of 2 includes only rounds 2 and 3 (drops round 1 where alpha dominated).
  const { roundsIncluded, standings } = computeRankings(rounds, CLANS, 2);
  assertEquals(roundsIncluded, [2, 3]);
  assertEquals(standings.map((s) => s.clan), ["beta", "gamma", "alpha"]);
  assertEquals(standings.map((s) => s.name), ["beta", "gamma", "alpha"]);
  assertEquals(standings.map((s) => s.team), ["beta's team", "gamma's team", "alpha's team"]);
  assertEquals(standings.map((s) => s.points), [20, 13, 4]);
  assertEquals(standings.map((s) => s.avgPointsPerGame), [2.5, 1.63, 0.5]);
  assertEquals(standings.map((s) => s.rank), [1, 2, 3]);
  assertEquals(standings[0].roundPoints, [9, 11]);
  // Previous 2-round window (rounds 1..2): beta 13 (#1), alpha 12 (#2), gamma 8 (#3).
  // So gamma climbed +1 (3 -> 2), alpha dropped -1 (2 -> 3), beta stayed 0 (1 -> 1).
  assertEquals(standings.map((s) => s.trend), [0, 1, -1]);
});

Deno.test("computeRankings shares rank on equal points per game and breaks display order by stash", () => {
  const rounds = [
    makeRound(1, [
      makeClanRound("alpha", 8, 15),
      makeClanRound("beta", 8, 22),
      makeClanRound("gamma", 4, 10),
    ]),
  ];
  const { standings } = computeRankings(rounds, CLANS, 5);
  assertEquals(standings.map((s) => s.clan), ["beta", "alpha", "gamma"]);
  assertEquals(standings.map((s) => s.rank), [1, 1, 3]);
  assertEquals(standings.map((s) => s.trend), [null, null, null]);
});

Deno.test("computeRankings ranks a clan with one round as fairly as one with all of them", () => {
  // alpha has played three rounds at 2 points a game; beta, created after round 2,
  // one round at 2.5. Points per game puts beta first, though alpha has more points.
  const rounds = [
    makeRound(1, [makeClanRound("alpha", 8, 15)]),
    makeRound(2, [makeClanRound("alpha", 8, 15)]),
    makeRound(3, [makeClanRound("alpha", 8, 15), makeClanRound("beta", 10, 20)]),
  ];
  const { standings } = computeRankings(rounds, [info("alpha"), info("beta"), info("gamma")], 5);
  assertEquals(standings.map((s) => s.clan), ["beta", "alpha", "gamma"]);
  assertEquals(standings.map((s) => s.points), [10, 24, 0]);
  assertEquals(standings.map((s) => s.roundPoints), [[null, null, 10], [8, 8, 8], [
    null,
    null,
    null,
  ]]);
  // A clan with no games yet comes last, apart from the others.
  assertEquals(standings.map((s) => s.rank), [1, 2, 3]);
  assertEquals(standings[2].gamesPlayed, 0);
});

Deno.test("computeRankings lists only the clans it is given: retired ones are left out", () => {
  const rounds = [
    makeRound(1, [makeClanRound("alpha", 8, 15), makeClanRound("beta", 4, 10)]),
  ];
  const { standings } = computeRankings(rounds, [info("beta")], 5);
  assertEquals(standings.map((s) => s.clan), ["beta"]);
  assertEquals(standings[0].rank, 1);
});
