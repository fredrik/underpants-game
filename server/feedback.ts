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

/** One thing that went wrong in a team's clan in one turn. */
export type ClanError = {
  turn: number;
  kind: "timeout" | "crash" | "invalid" | "out-of-time" | "unknown-gnome" | "invalid-action";
  message: string;
};

/** A turn that did not come back `ok`, with the runner's reason. */
export type TurnError = { turn: number; status: TurnStatus; message: string };

export type TeamGameFeedback = {
  clan: number;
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

/** The ignored parts of one clan's orders in one turn, with what was wrong with each. */
function ignoredOrderErrors(
  replay: Replay,
  frames: Frame[],
  clan: number,
): ClanError[] {
  const errors: ClanError[] = [];
  replay.turns.forEach((turn, t) => {
    const actions = turn[clan]?.orders?.actions as Record<string, unknown> | undefined;
    if (!actions || typeof actions !== "object") return;
    const awake = new Set(frames[t].gnomes.filter((g) => g.clan === clan).map((g) => g.id));
    for (const [key, value] of Object.entries(actions)) {
      const id = /^[1-9][0-9]{0,8}$/.test(key) ? Number(key) : null;
      if (id === null || !awake.has(id)) {
        errors.push({
          turn: t + 1,
          kind: "unknown-gnome",
          message: `"${key}" is not the id of one of your gnomes on the map this turn`,
        });
      } else if (typeof value !== "string" || !ACTIONS.includes(value)) {
        errors.push({
          turn: t + 1,
          kind: "invalid-action",
          message: `gnome ${key} got ${JSON.stringify(value)}, which is not one of ${
            ACTIONS.join(", ")
          }`,
        });
      }
    }
  });
  return errors;
}

/**
 * Feedback for every clan of a game, by clan. `turnErrors[clan]` lists the
 * clan's turns that did not come back `ok`, as `recordingPlayer` noted them.
 */
export function teamFeedback(
  replay: Replay,
  frames: Frame[],
  turnErrors: TurnError[][] = [],
): TeamGameFeedback[] {
  const full = feedback(replay, frames);
  const stashes = full.map((c) => c.stash);
  return full.map((c) => {
    const errors: ClanError[] = [
      ...(turnErrors[c.clan] ?? []).map((e): ClanError => ({
        turn: e.turn,
        kind: e.status === "ok" ? "invalid" : e.status,
        message: e.message,
      })),
      ...ignoredOrderErrors(replay, frames, c.clan),
    ].sort((a, b) => a.turn - b.turn);
    return {
      clan: c.clan,
      team: c.team,
      points: c.points,
      rank: 1 + stashes.filter((s) => s > c.stash).length,
      stash: c.stash,
      turns: c.turns,
      ignoredOrders: c.ignoredOrders,
      errors: errors.slice(0, MAX_ERRORS),
      moreErrors: Math.max(0, errors.length - MAX_ERRORS),
    };
  });
}

/** Feedback as everyone may see it: without the error messages. */
export function publicFeedback(fb: TeamGameFeedback): TeamGameFeedback {
  const { errors: _errors, moreErrors: _more, ...rest } = fb;
  return rest;
}
