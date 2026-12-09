// Computes the rolling ladder over the last W rounds.
// Pure function so it is trivial to test and reason about.

import type { LadderEntry, RoundSummary } from "./types.ts";

export type LadderTeamInfo = {
  name: string;
  activeVersion: number;
  lastUploadAt: string;
};

type ScoreRow = {
  team: string;
  points: number;
  avgPointsPerGame: number;
  avgStash: number;
  gamesPlayed: number;
  knockoutsGiven: number;
  roundPoints: (number | null)[];
  activeVersion: number;
  lastUploadAt: string;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function rankWindow(rounds: RoundSummary[], teams: LadderTeamInfo[]): Map<string, number> {
  const rows = scoreWindow(rounds, teams);
  const ranks = new Map<string, number>();
  let rank = 1;
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && rows[i].points !== rows[i - 1].points) {
      rank = i + 1;
    }
    ranks.set(rows[i].team, rank);
  }
  return ranks;
}

function scoreWindow(rounds: RoundSummary[], teams: LadderTeamInfo[]): ScoreRow[] {
  const rows: ScoreRow[] = teams.map((info) => {
    let points = 0;
    let gamesPlayed = 0;
    let stashSum = 0;
    let knockoutsGiven = 0;
    const roundPoints: (number | null)[] = [];

    for (const round of rounds) {
      const entry = round.teams.find((t) => !t.isReference && t.team === info.name);
      if (!entry) {
        roundPoints.push(null);
        continue;
      }
      points += entry.points;
      gamesPlayed += entry.gamesPlayed;
      stashSum += entry.avgStash * entry.gamesPlayed;
      knockoutsGiven += entry.fights.knockoutsGiven;
      roundPoints.push(round2(entry.points));
    }

    return {
      team: info.name,
      points: round2(points),
      avgPointsPerGame: gamesPlayed > 0 ? round2(points / gamesPlayed) : 0,
      avgStash: gamesPlayed > 0 ? round2(stashSum / gamesPlayed) : 0,
      gamesPlayed,
      knockoutsGiven,
      roundPoints,
      activeVersion: info.activeVersion,
      lastUploadAt: info.lastUploadAt,
    };
  });

  rows.sort((a, b) =>
    b.points - a.points ||
    b.avgStash - a.avgStash ||
    b.knockoutsGiven - a.knockoutsGiven ||
    a.team.localeCompare(b.team)
  );
  return rows;
}

/** Computes ranked ladder entries over the last `windowRounds` rounds, plus rank trends. */
export function computeLadder(
  allRounds: RoundSummary[],
  teams: LadderTeamInfo[],
  windowRounds: number,
): { roundsIncluded: number[]; standings: LadderEntry[] } {
  const window = allRounds.slice(-windowRounds);
  const rows = scoreWindow(window, teams);
  const prevRanks = allRounds.length >= 2
    ? rankWindow(allRounds.slice(0, -1).slice(-windowRounds), teams)
    : null;

  const standings: LadderEntry[] = [];
  let rank = 1;
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && rows[i].points !== rows[i - 1].points) {
      rank = i + 1;
    }
    const row = rows[i];
    const prev = prevRanks?.get(row.team) ?? null;
    standings.push({
      rank,
      team: row.team,
      points: row.points,
      avgPointsPerGame: row.avgPointsPerGame,
      avgStash: row.avgStash,
      gamesPlayed: row.gamesPlayed,
      roundPoints: row.roundPoints,
      trend: prev === null ? null : prev - rank,
      activeVersion: row.activeVersion,
      lastUploadAt: row.lastUploadAt,
    });
  }

  return {
    roundsIncluded: window.map((r) => r.round),
    standings,
  };
}
