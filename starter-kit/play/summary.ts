// A game's result as a small table for the terminal.

import type { ClanFeedback } from "./feedback.ts";

export function summary(all: ClanFeedback[]): string {
  const rows = [...all].sort((a, b) => b.stash - a.stash).map((clan) => {
    const { turns, ignoredOrders } = clan;
    const problems = [
      turns.timeout && `${turns.timeout} timeouts`,
      turns.crash && `${turns.crash} crashes`,
      turns.invalid && `${turns.invalid} invalid replies`,
      turns.outOfTime && `out of time for ${turns.outOfTime} turns`,
      ignoredOrders.unknownGnome + ignoredOrders.invalidAction &&
      `${ignoredOrders.unknownGnome + ignoredOrders.invalidAction} ignored orders`,
    ].filter(Boolean).join(", ");
    return [
      clan.team,
      `seat ${clan.clan}`,
      String(clan.stash),
      String(clan.points),
      String(clan.economy.delivered),
      String(clan.economy.recruits),
      `${clan.fights.knockoutsGiven}/${clan.fights.knockoutsTaken}`,
      `${clan.timing.p95}/${clan.timing.max}`,
      problems,
    ];
  });
  const head = [
    "team",
    "",
    "stash",
    "points",
    "delivered",
    "recruits",
    "knockouts +/-",
    "ms p95/max",
    "",
  ];
  const table = [head, ...rows];
  const widths = head.map((_, col) => Math.max(...table.map((row) => row[col].length)));
  return table
    .map((row) =>
      row
        // Names and notes line up on the left, figures on the right.
        .map((cell, col) =>
          col < 2 || col === 8 ? cell.padEnd(widths[col]) : cell.padStart(widths[col])
        )
        .join("  ").trimEnd()
    )
    .join("\n");
}
