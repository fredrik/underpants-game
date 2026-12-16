// Computes the rolling rankings over the last W rounds.
// Pure function so it is trivial to test and reason about.
//
// The rankings list the active clans and rank them by points per game over the
// window, so a clan created a minute ago, with one round behind it, is ranked
// as fairly as one that has played all of them. A clan with no games yet comes
// last.

import type { ClanRef, KitColours, RankingEntry, RoundSummary } from "./types.ts";

export type RankedClanInfo = ClanRef & {
  /** The name of the team that plays it, as it is now. */
  team: string;
  activeVersion: number;
  lastUploadAt: string;
  /** The colours its team's gnomes wear. */
  kit?: KitColours;
};

type ScoreRow = Omit<RankingEntry, "rank" | "trend">;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Same rank for the same points per game. */
function sameRank(a: ScoreRow, b: ScoreRow): boolean {
  return a.avgPointsPerGame === b.avgPointsPerGame && (a.gamesPlayed > 0) === (b.gamesPlayed > 0);
}

function ranks(rows: ScoreRow[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    out.push(i > 0 && sameRank(rows[i], rows[i - 1]) ? out[i - 1] : i + 1);
  }
  return out;
}

function rankWindow(rounds: RoundSummary[], clans: RankedClanInfo[]): Map<string, number> {
  const rows = scoreWindow(rounds, clans);
  const r = ranks(rows);
  return new Map(rows.map((row, i) => [row.clan, r[i]]));
}

function scoreWindow(rounds: RoundSummary[], clans: RankedClanInfo[]): ScoreRow[] {
  const rows: ScoreRow[] = clans.map((info) => {
    let points = 0;
    let gamesPlayed = 0;
    let stashSum = 0;
    const roundPoints: (number | null)[] = [];

    for (const round of rounds) {
      const entry = round.clans.find((t) => !t.isReference && t.clan === info.id);
      if (!entry) {
        roundPoints.push(null);
        continue;
      }
      points += entry.points;
      gamesPlayed += entry.gamesPlayed;
      stashSum += entry.avgStash * entry.gamesPlayed;
      roundPoints.push(round2(entry.points));
    }

    return {
      clan: info.id,
      name: info.name,
      slug: info.slug,
      team: info.team,
      avgPointsPerGame: gamesPlayed > 0 ? round2(points / gamesPlayed) : 0,
      points: round2(points),
      avgStash: gamesPlayed > 0 ? round2(stashSum / gamesPlayed) : 0,
      gamesPlayed,
      roundPoints,
      activeVersion: info.activeVersion,
      lastUploadAt: info.lastUploadAt,
      ...(info.kit ? { kit: info.kit } : {}),
    };
  });

  rows.sort((a, b) =>
    Number(b.gamesPlayed > 0) - Number(a.gamesPlayed > 0) ||
    b.avgPointsPerGame - a.avgPointsPerGame ||
    b.avgStash - a.avgStash ||
    a.name.localeCompare(b.name) ||
    a.clan.localeCompare(b.clan)
  );
  return rows;
}

/** Computes ranked entries over the last `windowRounds` rounds, plus rank trends. */
export function computeRankings(
  allRounds: RoundSummary[],
  clans: RankedClanInfo[],
  windowRounds: number,
): { roundsIncluded: number[]; standings: RankingEntry[] } {
  const window = allRounds.slice(-windowRounds);
  const rows = scoreWindow(window, clans);
  const rowRanks = ranks(rows);
  const prevRanks = allRounds.length >= 2
    ? rankWindow(allRounds.slice(0, -1).slice(-windowRounds), clans)
    : null;

  const standings: RankingEntry[] = rows.map((row, i) => {
    const prev = prevRanks?.get(row.clan) ?? null;
    return { rank: rowRanks[i], ...row, trend: prev === null ? null : prev - rowRanks[i] };
  });

  return {
    roundsIncluded: window.map((r) => r.round),
    standings,
  };
}
