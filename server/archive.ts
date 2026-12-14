// The raw event archive: one NDJSON file per finished game, with one line per
// raw fact and no figures worked out from them. The whole map is in it, with
// no fog of war. Clans are named by number only; the roster maps clan numbers
// to clan ids, clan names and team names.
//
// Lines, in order:
//
//   {"t":"game","g":17,"r":3,"size":48,"turns":300,"clans":4,
//    "burrows":[{"x":5,"y":5},...],"map":["####...",...]}
//     (a practice game has "practice":true here, and the g and r of the game
//     whose map and laundry it was played on; it is never in the archive)
//   {"t":"laundry","n":0,"x":20,"y":21,"u":2}           laundry before turn 1
//   {"t":"pos","n":0,"c":0,"id":1,"x":6,"y":6}           gnomes before turn 1
//   then for every turn n:
//   {"t":"orders","n":1,"c":0,"s":"ok","ms":3.12,"o":{"actions":{"1":"east"},"recruit":false}}
//   {"t":"blocked","n":1,"c":2,"id":1,"by":"own"}         every engine event of the turn
//   {"t":"pos","n":1,"c":0,"id":1,"x":7,"y":6}           every gnome on the map after the turn
//
// Engine events keep their type as `t` and their fields under short keys;
// fields this file does not know pass through under their own names, so new
// event types reach the archive without changes here.

import type { ClanName, Frame, Replay } from "../engine/types.ts";

/** Short keys for the engine's event fields. Anything not listed keeps its name. */
const SHORT_KEYS: Record<string, string> = {
  clan: "c",
  damage: "dmg",
  count: "k",
  dropped: "k",
  underpants: "u",
  wakes: "w",
  reason: "why",
  giant: "gi",
  carrier: "car",
};

/** Fields left out because they repeat another field. */
const SKIPPED_KEYS = new Set(["type", "droppedUnderpants"]);

function shorten(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shorten);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (SKIPPED_KEYS.has(key)) continue;
    out[SHORT_KEYS[key] ?? key] = shorten(v);
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** One game's archive as NDJSON text, from its replay and the frames it plays back to. */
export function archiveLines(
  replay: Replay,
  frames: Frame[],
  meta: { game: number; round: number; practice?: boolean },
): string {
  const lines: string[] = [];
  const put = (line: Record<string, unknown>) => lines.push(JSON.stringify(line));

  put({
    t: "game",
    g: meta.game,
    r: meta.round,
    ...(meta.practice ? { practice: true } : {}),
    size: replay.map.size,
    turns: replay.config.turns,
    clans: replay.config.clans,
    burrows: replay.map.burrows.map(({ x, y }) => ({ x, y })),
    map: replay.map.rows,
  });

  const putEvents = (n: number, events: readonly unknown[]) => {
    for (const event of events) {
      const { type } = event as { type: string };
      put({ t: type, n, ...(shorten(event) as Record<string, unknown>) });
    }
  };
  const putPositions = (frame: Frame) => {
    for (const g of frame.gnomes) {
      put({ t: "pos", n: frame.turn, c: g.clan, id: g.id, x: g.x, y: g.y });
    }
  };

  // Before turn 1. The engine reports no events for the start, so the laundry
  // and giant underpants already lying there are listed as if they had just appeared.
  const start = frames[0];
  if (start.events.length > 0) {
    putEvents(0, start.events);
  } else {
    for (const pile of start.underpants) {
      put({ t: "laundry", n: 0, x: pile.x, y: pile.y, u: pile.underpants });
    }
    for (const giant of start.giants ?? []) {
      put({ t: "giant", n: 0, id: giant.id, x: giant.x, y: giant.y });
    }
  }
  putPositions(start);

  replay.turns.forEach((turn, i) => {
    const n = i + 1;
    turn.forEach((clanTurn, c) => {
      put({ t: "orders", n, c, s: clanTurn.status, ms: round2(clanTurn.ms), o: clanTurn.orders });
    });
    const frame = frames[n];
    if (!frame) return;
    putEvents(n, frame.events);
    putPositions(frame);
  });

  return lines.join("\n") + "\n";
}

/**
 * Which clan played which clan number in an archived game: its id, its name
 * and its team's name as they were when the game started.
 */
export type ArchiveRoster = {
  id: string;
  game: number;
  round: number;
  clans: { c: number; id: string; name: string; team: string }[];
};

export function archiveRoster(
  id: string,
  meta: { game: number; round: number },
  clans: ClanName[],
  teams: string[],
): ArchiveRoster {
  return {
    id,
    game: meta.game,
    round: meta.round,
    clans: clans.map((clan, c) => ({ c, id: clan.id, name: clan.name, team: teams[c] })),
  };
}

/**
 * Lines about no clan in particular: the map, the laundry and the giant
 * underpants, which every clan sees wherever they are.
 */
const SHARED_LINES = new Set(["game", "laundry", "giant"]);

/**
 * One clan's part of a game's archive, for the team that played it: the map,
 * the laundry, the giant underpants, and that clan's own orders, positions and
 * events. Other clans' orders and positions are left out, so a team cannot
 * study how another team's gnomes move. A knockout the clan gave is kept: it
 * happened next to one of its own gnomes, in plain view.
 */
export function clanArchiveLines(lines: string, clans: readonly number[]): string {
  const mine = new Set(clans);
  const kept: string[] = [];
  for (const text of lines.split("\n")) {
    if (text === "") continue;
    const line = JSON.parse(text) as { t: string; c?: number; by?: unknown };
    const own = typeof line.c === "number" && mine.has(line.c);
    const gave = line.t === "knockout" && Array.isArray(line.by) &&
      line.by.some((c) => mine.has(c as number));
    if (SHARED_LINES.has(line.t) || own || gave) kept.push(text);
  }
  return kept.join("\n") + "\n";
}
