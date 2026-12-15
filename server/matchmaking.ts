// Fair 4-seat matchmaking for a round.
//
// Every entered clan plays once in each of the 4 seats on 4 fresh maps.
// With N >= 4 teams, that produces N games forming a randomized N × 4 Latin
// rectangle: no clan faces itself, every team sees every seat once, and
// opponents are mixed via randomized bipartite matching (guaranteed to succeed
// by Hall's marriage theorem). Below 4 teams, house reference clans fill the
// remaining seats so every real team still gets 4 fair games.

import { Rng } from "../engine/rng.ts";
import type { Kit } from "./types.ts";

export type MatchEntrant = {
  /** Unique within the round: the clan's id, or a house clan's name. */
  name: string;
  /** The clan's display name, and the name of the team that plays it. */
  display: string;
  team: string;
  /** The colours its team's gnomes wear. House clans have none. */
  kit?: Kit;
  file: string;
  version: number;
  isReference: boolean;
};

export type ScheduledGame = {
  seed: number;
  entrants: MatchEntrant[];
};

function shuffle<T>(list: T[], rng: Rng): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Deterministic positive 31-bit seed for one game inside a round. */
export function gameSeed(seedBase: number, round: number, index: number): number {
  let h = (seedBase ^ Math.imul(round, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca77)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return (h % 2_000_000_000) + 1;
}

/**
 * Builds a randomized `n × seats` Latin rectangle over `0 .. n - 1` (for `n >= seats`).
 * Each column is a permutation of `0 .. n - 1`, and each row has `seats` distinct values.
 */
export function latinRectangle(n: number, seats: number, rng: Rng): number[][] {
  if (n < seats) throw new Error(`need at least ${seats} entrants, got ${n}`);
  const grid: number[][] = Array.from({ length: n }, () => new Array<number>(seats));
  const first = shuffle(Array.from({ length: n }, (_, i) => i), rng);
  for (let r = 0; r < n; r++) grid[r][0] = first[r];

  for (let col = 1; col < seats; col++) {
    // Allowed entrants for each row: everyone not yet placed in this row, in random order.
    const candidates: number[][] = Array.from({ length: n }, (_, r) => {
      const used = new Set(grid[r].slice(0, col));
      const allowed: number[] = [];
      for (let e = 0; e < n; e++) if (!used.has(e)) allowed.push(e);
      return shuffle(allowed, rng);
    });

    // Standard Kuhn augmenting-path matching: regular bipartite graph => perfect matching exists.
    const matchEntrant = new Int32Array(n).fill(-1);
    const tryMatch = (row: number, visited: Uint8Array): boolean => {
      for (const e of candidates[row]) {
        if (visited[e]) continue;
        visited[e] = 1;
        if (matchEntrant[e] === -1 || tryMatch(matchEntrant[e], visited)) {
          matchEntrant[e] = row;
          return true;
        }
      }
      return false;
    };

    const rowOrder = shuffle(Array.from({ length: n }, (_, r) => r), rng);
    for (const r of rowOrder) {
      const visited = new Uint8Array(n);
      if (!tryMatch(r, visited)) {
        throw new Error(`failed to match seat ${col} for row ${r}`);
      }
    }
    for (let e = 0; e < n; e++) {
      grid[matchEntrant[e]][col] = e;
    }
  }
  return grid;
}

/**
 * Schedules every game for one round.
 *
 * - 0 real teams -> 0 games.
 * - 1..3 real teams -> house reference clans fill seats up to 4, then 4 games.
 * - 4+ real teams -> N games, no house clans needed.
 */
export function scheduleRound(
  teams: MatchEntrant[],
  references: MatchEntrant[],
  roundNumber: number,
  seedBase: number,
  seats = 4,
): ScheduledGame[] {
  if (teams.length === 0) return [];
  const pool: MatchEntrant[] = [...teams];

  if (pool.length < seats) {
    if (references.length === 0) {
      throw new Error(`fewer than ${seats} teams entered and no reference clans configured`);
    }
    const usedNames = new Set(pool.map((e) => e.name));
    let refIndex = 0;
    while (pool.length < seats) {
      const ref = references[refIndex % references.length];
      let name = ref.name;
      let suffix = 2;
      while (usedNames.has(name)) {
        name = `${ref.name}-${suffix++}`;
      }
      usedNames.add(name);
      pool.push({ ...ref, name, display: name, isReference: true });
      refIndex++;
    }
  }

  const rng = new Rng(gameSeed(seedBase, roundNumber, 0));
  const table = latinRectangle(pool.length, seats, rng);
  return table.map((row, index) => ({
    seed: gameSeed(seedBase, roundNumber, index + 1),
    entrants: row.map((i) => pool[i]),
  }));
}
