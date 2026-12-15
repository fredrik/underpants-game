// The feedback a team gets about one game: its points, rank and final stash,
// and what went wrong in its own code. Everything else is in the event archive
// for the teams to work out themselves.

import type { Frame, Replay, TurnStatus } from "../engine/types.ts";
import { feedback } from "../play/feedback.ts";
import type { Player } from "../play/play_game.ts";
import type { ClanRunner } from "../runner/clan_runner.ts";

/** At most this many error messages are kept per team and game. */
export const MAX_ERRORS = 20;

const ACTIONS = ["north", "east", "south", "west", "stay", "pickup", "drop"];

/** At most this many characters of a key or an action are quoted in an error message. */
export const MAX_QUOTED = 40;

/** Cuts text that a clan chose down to `MAX_QUOTED` characters, marking the cut. */
function quoted(text: string): string {
  return text.length > MAX_QUOTED ? `${text.slice(0, MAX_QUOTED)}...` : text;
}

/** One thing that went wrong in a team's clan in one turn. */
export type ClanError = {
  turn: number;
  kind: "timeout" | "crash" | "invalid" | "out-of-time" | "unknown-gnome" | "invalid-action";
  message: string;
};

/** A turn that did not come back `ok`, with the runner's reason. */
export type TurnError = { turn: number; status: TurnStatus; message: string };

export type ClanGameFeedback = {
  /** The seat, 0 to 3. */
  clan: number;
  /** The clan's name and its team's name in this game. */
  name: string;
  team: string;
  /** 3, 2, 1 and 0 by rank. Clans with the same stash share their points. */
  points: number;
  /** 1 for the biggest stash. Clans with the same stash share the best rank among them. */
  rank: number;
  /** Underpants in the stash at the end: the score. */
  stash: number;
  /** How the clan's turns went on the runner's side. */
  turns: { ok: number; invalid: number; timeout: number; crash: number; outOfTime: number };
  /** Parts of the orders the engine could not use. */
  ignoredOrders: { unknownGnome: number; invalidAction: number };
  /**
   * The first errors, in turn order, with their messages. Only the team itself
   * sees them; public feedback leaves this out.
   */
  errors?: ClanError[];
  /** Errors not listed because the list is full. */
  moreErrors?: number;
};

/**
 * Takes the clan's file paths out of an error message, so a stack trace names
 * `clan.ts` and never a place on the server's disk.
 */
export function cleanMessage(message: string): string {
  return message
    .replace(/file:\/\/\/[^\s)'"]*\/([^/\s)'"]+\.ts)/g, "clan.ts")
    .replace(/(?:\/[^\s/)'"]+)+\/[^/\s)'"]+\.ts/g, "clan.ts")
    .slice(0, 2000);
}

/**
 * Wraps a clan runner so every turn that is not `ok` is noted with the
 * runner's reason. A clan out of time is noted once, on the turn it ran out.
 */
export function recordingPlayer(runner: ClanRunner, into: TurnError[]): Player {
  let outOfTime = false;
  return {
    async ask(state) {
      const turn = await runner.ask(state);
      if (turn.status === "out-of-time") {
        if (!outOfTime) {
          outOfTime = true;
          into.push({
            turn: state.turn,
            status: turn.status,
            message: "the clan's time bank is spent, so its gnomes stand still from here on",
          });
        }
      } else if (turn.status !== "ok") {
        into.push({
          turn: state.turn,
          status: turn.status,
          message: cleanMessage(runner.lastError ?? `the turn ended with status "${turn.status}"`),
        });
      }
      return turn;
    },
    close: () => runner.close(),
  };
}

/**
 * The first `limit` ignored parts of one clan's orders, in turn order, with
 * what was wrong with each. It stops there: a clan can send thousands of bad
 * keys every turn, and the engine has counted them all already.
 */
function ignoredOrderErrors(
  replay: Replay,
  frames: Frame[],
  clan: number,
  limit: number,
): ClanError[] {
  const errors: ClanError[] = [];
  for (let t = 0; t < replay.turns.length && errors.length < limit; t++) {
    const actions = replay.turns[t][clan]?.orders?.actions as Record<string, unknown> | undefined;
    if (!actions || typeof actions !== "object") continue;
    const awake = new Set(frames[t].gnomes.filter((g) => g.clan === clan).map((g) => g.id));
    for (const key in actions) {
      if (!Object.hasOwn(actions, key)) continue;
      if (errors.length >= limit) break;
      const value = actions[key];
      const id = /^[1-9][0-9]{0,8}$/.test(key) ? Number(key) : null;
      if (id === null || !awake.has(id)) {
        errors.push({
          turn: t + 1,
          kind: "unknown-gnome",
          message: `"${quoted(key)}" is not the id of one of your gnomes on the map this turn`,
        });
      } else if (typeof value !== "string" || !ACTIONS.includes(value)) {
        errors.push({
          turn: t + 1,
          kind: "invalid-action",
          message: `gnome ${key} got ${quoted(JSON.stringify(value))}, which is not one of ${
            ACTIONS.join(", ")
          }`,
        });
      }
    }
  }
  return errors;
}

/**
 * Feedback for every clan of a game, by clan. `turnErrors[clan]` lists the
 * clan's turns that did not come back `ok`, as `recordingPlayer` noted them.
 */
export function clanFeedback(
  replay: Replay,
  frames: Frame[],
  turnErrors: TurnError[][] = [],
): ClanGameFeedback[] {
  const full = feedback(replay, frames);
  const stashes = full.map((c) => c.stash);
  return full.map((c) => {
    const turnErrs = (turnErrors[c.clan] ?? []).map((e): ClanError => ({
      turn: e.turn,
      kind: e.status === "ok" ? "invalid" : e.status,
      message: e.message,
    }));
    // Both lists are in turn order, so the first MAX_ERRORS of the two
    // together come from the first MAX_ERRORS of each.
    const errors = [...turnErrs, ...ignoredOrderErrors(replay, frames, c.clan, MAX_ERRORS)]
      .sort((a, b) => a.turn - b.turn)
      .slice(0, MAX_ERRORS);
    const total = turnErrs.length + c.ignoredOrders.unknownGnome + c.ignoredOrders.invalidAction;
    return {
      clan: c.clan,
      name: replay.clans?.[c.clan]?.name ?? c.team,
      team: c.team,
      points: c.points,
      rank: 1 + stashes.filter((s) => s > c.stash).length,
      stash: c.stash,
      turns: c.turns,
      ignoredOrders: c.ignoredOrders,
      errors,
      moreErrors: Math.max(0, total - errors.length),
    };
  });
}

/** Feedback as everyone may see it: without the error messages. */
export function publicFeedback(fb: ClanGameFeedback): ClanGameFeedback {
  const { errors: _errors, moreErrors: _more, ...rest } = fb;
  return rest;
}
