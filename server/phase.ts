// The phases of the event: rounds, last rounds, last call, frozen, the final,
// results. What each means is in DESIGN.md under "The final". The round
// coordinator moves the event from one to the next; this file holds what a
// phase is, how it is kept on disk, and how it is told to the teams.

import type { EventState, Phase, PhaseStatus } from "./types.ts";

/** Every phase, in the order the event goes through them. */
export const PHASES: readonly Phase[] = [
  "rounds",
  "last-rounds",
  "last-call",
  "frozen",
  "final",
  "results",
];

/** What the organizer calls each phase. */
export const PHASE_NAMES: Record<Phase, string> = {
  "rounds": "Rounds",
  "last-rounds": "Last rounds",
  "last-call": "Last call",
  "frozen": "Frozen",
  "final": "The final",
  "results": "Results",
};

/** How many more rounds are played once the organizer ends the rounds, unless changed. */
export const DEFAULT_LAST_ROUNDS = 3;
/** How many minutes the last call is, unless changed. */
export const DEFAULT_LAST_CALL_MINUTES = 2;
/** The most the organizer can ask for, so that a slip of the finger does little harm. */
export const MAX_LAST_ROUNDS = 30;
export const MAX_LAST_CALL_MINUTES = 60;

/** A server that has never been told otherwise plays rounds. */
export function firstEventState(): EventState {
  return {
    phase: "rounds",
    roundsLeft: null,
    lastCallMs: null,
    uploadsCloseAt: null,
    frozenAt: null,
  };
}

/** True once uploads are closed for the final. */
export function isFrozen(phase: Phase): boolean {
  return phase === "frozen" || phase === "final" || phase === "results";
}

/** True while rounds are played: before the last call. */
export function roundsArePlayed(phase: Phase): boolean {
  return phase === "rounds" || phase === "last-rounds";
}

/** Reads a state back from disk. Throws if it is not one, since guessing could unfreeze the clans. */
export function parseEventState(raw: unknown): EventState {
  const bad = (what: string) => new Error(`not an event state: ${what}`);
  if (raw === null || typeof raw !== "object") throw bad("not an object");
  const r = raw as Record<string, unknown>;
  if (!PHASES.includes(r.phase as Phase)) throw bad(`unknown phase ${JSON.stringify(r.phase)}`);
  const count = (key: string): number | null => {
    const v = r[key];
    if (v === null || v === undefined) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw bad(`${key} is not a count`);
    return v;
  };
  const time = (key: string): string | null => {
    const v = r[key];
    if (v === null || v === undefined) return null;
    if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw bad(`${key} is not a time`);
    return v;
  };
  const state: EventState = {
    phase: r.phase as Phase,
    roundsLeft: count("roundsLeft"),
    lastCallMs: count("lastCallMs"),
    uploadsCloseAt: time("uploadsCloseAt"),
    frozenAt: time("frozenAt"),
  };
  if (state.phase === "last-call" && state.uploadsCloseAt === null) {
    throw bad("a last call without the time uploads close");
  }
  return state;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Minutes as people say them: "2 minutes", "90 seconds". */
export function sayMinutes(ms: number): string {
  const minutes = ms / 60_000;
  if (Number.isInteger(minutes)) return plural(minutes, "minute", "minutes");
  return plural(Math.round(ms / 1000), "second", "seconds");
}

/** The phase as the API tells it, with a sentence an agent can pass on to its team. */
export function phaseStatus(event: EventState): PhaseStatus {
  const lastCall = event.lastCallMs === null ? null : sayMinutes(event.lastCallMs);
  let note: string;
  switch (event.phase) {
    case "rounds":
      note = "Rounds are being played. Upload whenever the clan is better.";
      break;
    case "last-rounds": {
      const left = event.roundsLeft ?? 0;
      note =
        (left === 0
          ? "The rounds are ending: the round being played now is the last."
          : `The rounds are ending: ${plural(left, "more round is", "more rounds are")} played.`) +
        ` Then comes the last call, ${
          lastCall ?? "a few minutes"
        } with no rounds and uploads still open, and then the clans are frozen for the final.`;
      break;
    }
    case "last-call":
      note =
        `Last call: no more rounds are played, and uploads close at ${event.uploadsCloseAt}. ` +
        "The version the clan has then plays the final, so make sure it is the team's best.";
      break;
    case "frozen":
      note =
        "The clans are frozen: uploads are closed, and the version each clan has now plays the final.";
      break;
    case "final":
      note = "The final is being played, on the big screen. Uploads are closed.";
      break;
    case "results":
      note = "The final has been played and the results are out. Uploads are closed.";
      break;
  }
  return {
    phase: event.phase,
    roundsLeft: event.phase === "last-rounds" ? event.roundsLeft ?? 0 : null,
    lastCallMinutes: (event.phase === "last-rounds" || event.phase === "last-call") &&
        event.lastCallMs !== null
      ? Math.round(event.lastCallMs / 600) / 100
      : null,
    uploadsCloseAt: event.phase === "last-call" ? event.uploadsCloseAt : null,
    frozen: isFrozen(event.phase),
    phaseNote: note,
  };
}
