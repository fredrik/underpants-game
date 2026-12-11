import { assertEquals } from "@std/assert";
import { computeLadder, type LadderTeamInfo } from "./ladder.ts";
import type { RoundSummary, TeamRoundSummary } from "./types.ts";

function makeTeamRound(
  team: string,
  points: number,
  avgStash: number,
  knockoutsGiven = 0,
  isReference = false,
): TeamRoundSummary {
  return {
    team,
    version: 1,
    isReference,
    gamesPlayed: 4,
    points,
    avgPoints: points / 4,
    avgStash,
    economy: { pickedUp: 10, delivered: 10, dropped: 0, droppedOnKnockout: 0, recruits: 2 },
    movement: {
      gnomeTurns: 100,
      idleGnomeTurns: 10,
      idleRate: 0.1,
      failedMoves: { wall: 0, burrow: 0, own: 0, enemy: 0, helpers: 0 },
    },
    fights: { hitsGiven: 0, hitsTaken: 0, knockoutsGiven, knockoutsTaken: 0 },
    ignoredOrders: { unknownGnome: 0, invalidAction: 0 },
    timing: { p50: 1, p95: 2, max: 3 },
    turns: { ok: 1200, invalid: 0, timeout: 0, crash: 0, outOfTime: 0 },
    games: [],
  };
}

function makeRound(round: number, teams: TeamRoundSummary[]): RoundSummary {
  return {
    round,
    carryCap: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:10.000Z",
    durationMs: 10_000,
    featuredGameId: `r${round}-g1`,
    games: [],
    teams,
  };
}

const TEAMS: LadderTeamInfo[] = [
  { name: "alpha", activeVersion: 2, lastUploadAt: "2026-01-01T00:00:00.000Z" },
  { name: "beta", activeVersion: 1, lastUploadAt: "2026-01-01T00:00:00.000Z" },
  { name: "gamma", activeVersion: 0, lastUploadAt: "2026-01-01T00:00:00.000Z" },
];

Deno.test("computeLadder rolls over the last W rounds and computes rank trends", () => {
  const rounds: RoundSummary[] = [
    makeRound(1, [
      makeTeamRound("alpha", 10, 20),
      makeTeamRound("beta", 4, 12),
      makeTeamRound("gamma", 2, 8),
      makeTeamRound("house-starter", 8, 15, 0, true),
    ]),
    makeRound(2, [
      makeTeamRound("alpha", 2, 10),
      makeTeamRound("beta", 9, 18),
      makeTeamRound("gamma", 6, 14),
    ]),
    makeRound(3, [
      makeTeamRound("alpha", 2, 10),
      makeTeamRound("beta", 11, 22),
      makeTeamRound("gamma", 7, 15),
    ]),
  ];

  // Window of 2 includes only rounds 2 and 3 (drops round 1 where alpha dominated).
  const { roundsIncluded, standings } = computeLadder(rounds, TEAMS, 2);
  assertEquals(roundsIncluded, [2, 3]);
  assertEquals(standings.map((s) => s.team), ["beta", "gamma", "alpha"]);
  assertEquals(standings.map((s) => s.points), [20, 13, 4]);
  assertEquals(standings.map((s) => s.rank), [1, 2, 3]);
  assertEquals(standings[0].roundPoints, [9, 11]);
  // Previous 2-round window (rounds 1..2): beta 13 (#1), alpha 12 (#2), gamma 8 (#3).
  // So gamma climbed +1 (3 -> 2), alpha dropped -1 (2 -> 3), beta stayed 0 (1 -> 1).
  assertEquals(standings.map((s) => s.trend), [0, 1, -1]);
});

Deno.test("computeLadder shares rank on equal points and breaks display order by stash", () => {
  const rounds = [
    makeRound(1, [
      makeTeamRound("alpha", 8, 15),
      makeTeamRound("beta", 8, 22),
      makeTeamRound("gamma", 4, 10),
    ]),
  ];
  const { standings } = computeLadder(rounds, TEAMS, 5);
  assertEquals(standings.map((s) => s.team), ["beta", "alpha", "gamma"]);
  assertEquals(standings.map((s) => s.rank), [1, 1, 3]);
  assertEquals(standings.map((s) => s.trend), [null, null, null]);
});
