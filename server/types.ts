// Shared data shapes for the contestant HTTP server.
// Engine rules live in engine/types.ts; these shapes cover teams, uploads,
// preflight checks, rounds, and the rolling ladder.

import type { TeamGameFeedback } from "./feedback.ts";
import type { Orders, TurnStatus } from "../engine/types.ts";

/** One registered team: configured at startup, added by an admin, or self-registered. */
export type TeamConfig = {
  /** URL-safe slug identifying the team on the ladder and in replays. */
  name: string;
  /** Secret bearer token for uploading clans and reading private metadata. */
  token: string;
};

/** Result of running a freshly uploaded clan through one sandboxed test turn. */
export type PreflightResult = {
  ok: boolean;
  status: TurnStatus;
  /** Wall-clock time of the turn-1 preflight call, in ms. */
  ms: number;
  /** How many underpants one gnome could carry during the preflight check. */
  carryCap?: number;
  error?: string;
  hint?: string;
  orders?: Orders | null;
  ignoredOrders?: { unknownGnome: number; invalidAction: number };
};

/** Metadata about one uploaded version of a team's clan (safe to return to that team). */
export type TeamSubmissionMeta = {
  version: number;
  sha256: string;
  bytes: number;
  uploadedAt: string;
  preflight: PreflightResult;
};

/** Internal submission record stored on disk, including the local file name. */
export type StoredSubmission = TeamSubmissionMeta & {
  /** File name inside the team's submission directory, never exposed over HTTP. */
  file: string;
};

/** Persisted submission ledger for one team. */
export type TeamLedger = {
  team: string;
  activeVersion: number;
  history: StoredSubmission[];
};

/** Compact summary of one played game inside a round. */
export type GameSummary = {
  id: string;
  /** The round it was played in. 0 for the backlog played before the first round. */
  round: number;
  /** The game's number, counted up over the whole event. Missing in games from before it. */
  game?: number;
  /** Which laundry the game had. Missing in games from before it: plain. */
  laundry?: "plain" | "pattern";
  /**
   * The seed that made the map. The laundry has a seed of its own, kept only
   * in the replay. Neither is ever served.
   */
  seed: number;
  /** How many underpants one gnome could carry in this game. */
  carryCap: number;
  /** Team names, indexed by seat (0..3). */
  teams: string[];
  /** True for seats filled by a house reference clan when fewer than 4 teams exist. */
  referenceSeats: boolean[];
  /** Submission version that played in each seat. */
  versions: number[];
  /** Final stash per seat, in underpants. */
  stashes: number[];
  /** Rank points per seat (3, 2, 1, 0 with ties shared). */
  points: number[];
  wallMs: number;
};

/**
 * One team's results across its games in a single round: what the ladder needs
 * and nothing more. The rest is in the event archive.
 */
export type TeamRoundSummary = {
  team: string;
  version: number;
  isReference: boolean;
  gamesPlayed: number;
  points: number;
  avgPoints: number;
  avgStash: number;
};

/** Complete summary of one finished round, persisted in rounds/<n>/round.json. */
export type RoundSummary = {
  round: number;
  /** How many underpants one gnome could carry in this round's games. */
  carryCap: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  /** The most eventful game of the round, showcased on the big screen. */
  featuredGameId: string | null;
  games: GameSummary[];
  teams: TeamRoundSummary[];
};

/** One team's feedback for a round: points, rank and final stash per game, and its own errors. */
export type TeamRoundDetail = {
  round: number;
  summary: TeamRoundSummary;
  games: {
    gameId: string;
    game: number | null;
    seat: number;
    teams: string[];
    versions: number[];
    feedback: TeamGameFeedback;
    replayUrl: string;
    archiveUrl: string;
    viewerUrl: string;
  }[];
};

/** One row on the rolling ladder. */
export type LadderEntry = {
  rank: number;
  team: string;
  points: number;
  avgPointsPerGame: number;
  avgStash: number;
  gamesPlayed: number;
  /** Points scored in each round of the window, oldest to newest (null if absent). */
  roundPoints: (number | null)[];
  /** Places climbed since the previous round (+2 means up 2 spots, null if no prior round). */
  trend: number | null;
  activeVersion: number;
  lastUploadAt: string;
};

/** Current rolling ladder plus round clock metadata. */
export type LadderSnapshot = {
  currentRound: number;
  windowRounds: number;
  roundsIncluded: number[];
  /** How many underpants one gnome can carry at once in active rounds. */
  carryCap: number;
  roundInProgress: boolean;
  nextRoundAt: string | null;
  frozen: boolean;
  featuredGameId: string | null;
  standings: LadderEntry[];
};

/** One of a team's games in a round, as the round's summary has it. */
export type TeamProfileGame = {
  gameId: string;
  game: number | null;
  /** The seat the team played in (0..3). */
  seat: number;
  /** By seat. */
  teams: string[];
  versions: number[];
  stashes: number[];
  points: number[];
};

/** One team's public page of facts: where it stands and how its rounds went. */
export type TeamProfile = {
  team: string;
  activeVersion: number;
  lastUploadAt: string;
  /** The team's row on the rolling ladder. */
  ladder: LadderEntry | null;
  /** How many teams the ladder ranks. */
  teamsOnLadder: number;
  currentRound: number;
  /** How many rounds the team has played in all. */
  roundsPlayed: number;
  /** The team's latest rounds, newest first. At most 60 of them. */
  rounds: (TeamRoundSummary & {
    round: number;
    finishedAt: string;
    /** False once the round's replays, events and per-game feedback are gone. */
    retained: boolean;
    games: TeamProfileGame[];
  })[];
};

/** Stored feedback wrapper for a single game. */
export type GameFeedbackDocument = {
  gameId: string;
  round: number;
  game?: number;
  seed: number;
  /** How many underpants one gnome could carry in this game. */
  carryCap: number;
  teams: string[];
  versions: number[];
  clans: TeamGameFeedback[];
};

/** One finished game in the event archive's listing. */
export type ArchiveEntry = {
  /** Position in the listing, counted up in the order games are published. */
  seq: number;
  id: string;
  game: number;
  round: number;
  finishedAt: string;
};
