// Shared data shapes for the contestant HTTP server.
// Engine rules live in engine/types.ts; these shapes cover teams, clans,
// uploads, preflight checks, rounds, and the rolling rankings.
//
// A team is the people; a clan is what plays. A team has at most one active
// clan, and a clan keeps its games, versions and page after it stops playing.

import type { ClanGameFeedback } from "./feedback.ts";
import type { ClanName, Orders, TurnStatus } from "../engine/types.ts";

/** A team given at startup (`--teams`, `--team` or the demo teams): its name and its token. */
export type TeamConfig = {
  /** The name it goes by while it has no members. */
  name: string;
  /** Secret bearer token, given in the configuration rather than worked out by the server. */
  token: string;
};

/** A team as the server keeps it, in `teams.json`. Never served as it is. */
export type StoredTeam = {
  /** A random id, since the team's name changes with its members. */
  id: string;
  /** The name it was given by the organizer or a development server, used while it has no members. */
  givenName?: string;
  /** Given at startup: its token comes from the configuration, not the secret. */
  configured?: boolean;
  /** Counts up each time the token is replaced. The token is worked out from it. */
  generation: number;
  /** When the current token was made. */
  tokenSince: string;
  createdAt: string;
  /** Who created it on the Your Team page, if anyone. */
  createdBy?: string;
  /** Members by login email, in the order they joined. */
  members: { email: string; joinedAt: string }[];
  /** People invited who have not joined yet. */
  invitations: { email: string; invitedAt: string; invitedBy: string | null }[];
  /** Set when the last member left: the team no longer exists. */
  endedAt?: string;
  /** The team's name when it ended. */
  endedName?: string;
  /** The colours its gnomes wear. Every team has one; a team from before kits gets one when the server starts. */
  kit?: Kit;
};

/** A team's colours as it keeps them: the ids of its hat and tunic colours (see viewer/browser/kits.js). */
export type Kit = { hat: string; tunic: string };

/** A kit as it is drawn: CSS hex colours for the hat and the tunic, and the accent for lines and text. */
export type KitColours = { hat: string; tunic: string; accent: string };

/** Whether a clan plays: active, retired by its team, or abandoned when its team ended. */
export type ClanStatus = "active" | "retired" | "abandoned";

/** A clan's names: what the archive, the state and the server go by, and what people see. */
export type ClanRef = {
  /** Permanent random UUID. */
  id: string;
  /** Display name, chosen by the team. */
  name: string;
  /** Dashed name for URLs, made from the display name. */
  slug: string;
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

/** Metadata about one uploaded version of a clan (safe to return to its team). */
export type SubmissionMeta = {
  version: number;
  sha256: string;
  bytes: number;
  uploadedAt: string;
  /** The models the team's agent said built it. Its own word, not checked. */
  models: string[];
  preflight: PreflightResult;
};

/** Internal submission record stored on disk, including the local file name. */
export type StoredSubmission = SubmissionMeta & {
  /** File name inside the clan's directory, never exposed over HTTP. */
  file: string;
  /** The User-Agent the upload came with, for the organizer only. Missing in uploads from before it. */
  userAgent?: string;
};

/** One upload as the organizer sees it on the admin page's list of uploads. */
export type AdminUpload = SubmissionMeta & {
  clan: ClanRef & { status: ClanStatus; activeVersion: number };
  team: { id: string; name: string; members: { email: string; name: string }[] };
  userAgent: string | null;
};

/** A clan as the server keeps it, in `clans/<id>/meta.json`. */
export type StoredClan = ClanRef & {
  /** The id of the team that plays it. */
  team: string;
  /** Dashed names it had before a rename. They stay reserved and lead to its page. */
  oldSlugs: string[];
  status: ClanStatus;
  createdAt: string;
  /** When it was retired or abandoned. */
  endedAt?: string;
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
  /** Clan ids and names as they were when the game started, by seat (0..3). */
  clans: ClanName[];
  /** Team names as they were when the game started, by seat. */
  teams: string[];
  /** True for seats filled by a house reference clan when fewer than 4 clans exist. */
  referenceSeats: boolean[];
  /** The colours each seat wore. Missing in games from before kits: the seat colours. */
  kits?: KitColours[];
  /** Submission version that played in each seat. */
  versions: number[];
  /** Final stash per seat, in underpants. */
  stashes: number[];
  /** Rank points per seat (3, 2, 1, 0 with ties shared). */
  points: number[];
  wallMs: number;
};

/**
 * One clan's results across its games in a single round: what the rankings need
 * and nothing more. The rest is in the event archive.
 */
export type ClanRoundSummary = {
  /** The clan's id. */
  clan: string;
  /** Its name and its team's name in the round's games. */
  name: string;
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
  clans: ClanRoundSummary[];
};

/** One clan's feedback for a round: points, rank and final stash per game, and its own errors. */
export type ClanRoundDetail = {
  round: number;
  summary: ClanRoundSummary;
  games: {
    gameId: string;
    game: number | null;
    seat: number;
    clans: ClanName[];
    teams: string[];
    versions: number[];
    feedback: ClanGameFeedback;
    archiveUrl: string;
    viewerUrl: string;
  }[];
};

/** One row in the rolling rankings: an active clan. */
export type RankingEntry = {
  rank: number;
  /** The clan's id, name and dashed name. */
  clan: string;
  name: string;
  slug: string;
  /** The name of the team that plays it, as it is now. */
  team: string;
  /** What it is ranked by: points per game over the window. */
  avgPointsPerGame: number;
  /** Points over the window. */
  points: number;
  avgStash: number;
  gamesPlayed: number;
  /** Points scored in each round of the window, oldest to newest (null if absent). */
  roundPoints: (number | null)[];
  /** Places climbed since the previous round (+2 means up 2 spots, null if no prior round). */
  trend: number | null;
  activeVersion: number;
  lastUploadAt: string;
  /** The colours the team's gnomes wear in every game. */
  kit?: KitColours;
};

/**
 * Where the event is. The organizer moves it on by hand, always in this order:
 * rounds, last rounds, last call, frozen, the final, results.
 */
export type Phase = "rounds" | "last-rounds" | "last-call" | "frozen" | "final" | "results";

/** The phase and what goes with it, as kept in the data directory. */
export type EventState = {
  phase: Phase;
  /** In the last rounds: how many are still to be played. */
  roundsLeft: number | null;
  /** From the last rounds on: how long the last call is, in milliseconds. */
  lastCallMs: number | null;
  /** In the last call: when uploads close. */
  uploadsCloseAt: string | null;
  /** Once frozen: when the clans were frozen. */
  frozenAt: string | null;
};

/** The phase as every status answer of the API gives it. */
export type PhaseStatus = {
  phase: Phase;
  /** In the last rounds: how many more start, not counting one being played. Null otherwise. */
  roundsLeft: number | null;
  /** In the last rounds and the last call: how many minutes the last call is. */
  lastCallMinutes: number | null;
  /** In the last call: when uploads close. Null otherwise. */
  uploadsCloseAt: string | null;
  /** True once uploads are closed for the final. */
  frozen: boolean;
  /** The same in a sentence, for an agent to pass on to its team. */
  phaseNote: string;
};

/** Current rolling rankings plus round clock metadata. */
export type RankingsSnapshot = PhaseStatus & {
  currentRound: number;
  windowRounds: number;
  roundsIncluded: number[];
  /** How many underpants one gnome can carry at once in active rounds. */
  carryCap: number;
  roundInProgress: boolean;
  nextRoundAt: string | null;
  featuredGameId: string | null;
  standings: RankingEntry[];
};

/** One of a clan's games in a round, as the round's summary has it. */
export type ClanProfileGame = {
  gameId: string;
  game: number | null;
  /** The seat the clan played in (0..3). */
  seat: number;
  /** By seat. */
  clans: ClanName[];
  teams: string[];
  /** The colours each seat wore. Missing in games from before kits. */
  kits?: KitColours[];
  versions: number[];
  stashes: number[];
  points: number[];
};

/** One version of a clan, as its public page shows it. */
export type PublicVersion = { version: number; uploadedAt: string; models: string[] };

/** One clan's public page of facts: who it is, where it stands and how its rounds went. */
export type ClanProfile = ClanRef & {
  status: ClanStatus;
  createdAt: string;
  endedAt: string | null;
  /** Dashed names it had before, which lead here. */
  oldSlugs: string[];
  /** The name of the team that plays it, or played it if the team has ended. */
  team: string;
  /** The colours its team's gnomes wear. */
  kit?: KitColours;
  activeVersion: number;
  lastUploadAt: string;
  /** Its place in the final, once the results have been shown. Null before, and for a clan not in it. */
  final: { place: number; of: number; decidedIn: "grand-final" | "qualifier" } | null;
  versions: PublicVersion[];
  /** The clan's row in the rolling rankings, while it is active. */
  ranking: RankingEntry | null;
  /** How many clans are in the rankings. */
  clansRanked: number;
  currentRound: number;
  /** How many rounds the clan has played in all. */
  roundsPlayed: number;
  /** The clan's latest rounds, newest first. At most 60 of them. */
  rounds: (ClanRoundSummary & {
    round: number;
    finishedAt: string;
    /** False once the round's replays, events and per-game feedback are gone. */
    retained: boolean;
    games: ClanProfileGame[];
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
  clans: ClanName[];
  teams: string[];
  versions: number[];
  /** Each seat's feedback, by seat. */
  feedback: ClanGameFeedback[];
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
