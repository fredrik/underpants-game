// Coordinates rounds: schedules games, runs them in parallel under real
// ClanRunner sandboxes, saves each game's replay, feedback and archive file,
// plays the backlog on first start, and manages the minute clock.

import { generateMap } from "../engine/map.ts";
import type { ClanName, Config, Frame, GameMap, Replay, TimeBudget } from "../engine/types.ts";
import { type LaundryChoice, PLAIN_LAUNDRY, playGame } from "../play/play_game.ts";
import { replayFrames } from "../play/replay.ts";
import { ClanRunner } from "../runner/clan_runner.ts";
import { archiveLines, archiveRoster } from "./archive.ts";
import {
  clanFeedback,
  type ClanGameFeedback,
  recordingPlayer,
  type TurnError,
} from "./feedback.ts";
import { gameSeed, type MatchEntrant, type ScheduledGame, scheduleRound } from "./matchmaking.ts";
import type { ServerStore } from "./store.ts";
import { seatKits } from "../viewer/browser/kits.js";
import {
  type FinalEntrant,
  finalists,
  type FinalState,
  type FinalView,
  finalView,
  GRAND_GAMES,
  grandSeating,
  QUALIFIER_WAVES,
  qualifierOverAt,
  type StoredFinalGame,
  WAVE_MS,
} from "./final.ts";
import { isFrozen, phaseStatus, roundsArePlayed } from "./phase.ts";
import type {
  ClanRoundSummary,
  EventState,
  GameFeedbackDocument,
  GameSummary,
  KitColours,
  Phase,
  PhaseStatus,
  RoundSummary,
} from "./types.ts";

/** A fresh seed for a clan's Math.random, unrelated to the game's seed. */
function clanSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * A fresh seed for a game's laundry. The game's own seed makes its map, which
 * the archive publishes in full, so a team could work that seed out from the
 * map and with it the noise on every basket. This one is drawn at random and
 * kept only in the replay on the server's disk, which is all playing the game
 * back needs.
 */
function laundrySeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/** Makes the map for a game from its number and seed. */
export type MapMaker = (game: number, seed: number, config: Config) => GameMap;

/** Random maps from the seed, as in local games. */
export const plainMap: MapMaker = (_game, seed, config) => generateMap(seed, config);

/** The games played with house clans before the first round. */
export type BacklogOptions = {
  /** How many games. 0 plays none. */
  games: number;
  /** House clans with different styles. Seat s of game i gets clan (i + s) mod the count. */
  clans: { name: string; file: string }[];
};

/** Practice games: one team's clan against its live version and a house clan, kept nowhere. */
export type PracticeOptions = {
  /** How many practice games run side by side. */
  parallel: number;
  /** The house clan in the seats left over. */
  rival: { name: string; file: string };
};

/** A clan in a practice game: its id and name, its team's name, and its file. */
export type PracticeEntrant = { clan: ClanName; team: string; file: string };

/** A practice game as it was played. Nothing of it is saved. */
export type PracticeGame = {
  replay: Replay;
  frames: Frame[];
  feedback: ClanGameFeedback[];
  /** Time spent waiting for a free slot, and for a round to finish. */
  waitedMs: number;
  wallMs: number;
};

/**
 * No practice game starts this close to the next round, so that it is over
 * when the round begins. A game takes at most the turn-1 budget plus the time
 * bank, and well under a second between clans that answer fast.
 */
const PRACTICE_LEAD_MS = 5000;

export type RoundCoordinatorOptions = {
  store: ServerStore;
  config: Config;
  budget: TimeBudget;
  /** Reference clan files used only when fewer than 4 clans are active. */
  references: { name: string; file: string }[];
  /** How many games run side by side inside a round. */
  parallel: number;
  /** Milliseconds between rounds. 0 disables automatic scheduling (manual trigger only). */
  intervalMs: number;
  /** Base seed for deterministic map/matchmaking generation across rounds. */
  seedBase: number;
  /** Where laundry appears in every game. Plain random laundry if left out. */
  laundry?: LaundryChoice;
  /** Makes every game's map. Random maps from the seed if left out. */
  map?: MapMaker;
  /** Games played with house clans on first start, before any round. None if left out. */
  backlog?: BacklogOptions;
  /** Practice games, played on request between rounds. None if left out. */
  practice?: PracticeOptions;
  /** How long a wave of the qualifier is on the big screen at least. 15 seconds if left out. */
  waveMs?: number;
  /** Optional hook called whenever a round finishes (for logging). */
  onRoundComplete?: (round: RoundSummary) => void;
  /** Optional hook called whenever the event changes phase (for logging). */
  onPhaseChange?: (event: EventState, before: Phase) => void;
  /** Optional hook called on unexpected scheduler error. */
  onError?: (error: unknown) => void;
};

type PlayedGame = {
  summary: GameSummary;
  feedback: ClanGameFeedback[];
  /** Knockouts and underpants delivered, for picking the featured game. */
  knockouts: number;
  delivered: number;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pickFeaturedGame(played: PlayedGame[]): string | null {
  if (played.length === 0) return null;
  let bestId = played[0].summary.id;
  let bestScore = -Infinity;
  for (const game of played) {
    const sorted = [...game.summary.stashes].sort((a, b) => b - a);
    const gap = sorted.length >= 2 ? sorted[0] - sorted[1] : 0;
    const closeness = Math.max(0, 20 - gap);
    const realClans = game.summary.referenceSeats.filter((r) => !r).length;
    const score = realClans * 50 + game.knockouts * 3 + game.delivered + closeness;
    if (score > bestScore) {
      bestScore = score;
      bestId = game.summary.id;
    }
  }
  return bestId;
}

function aggregateClans(played: PlayedGame[]): ClanRoundSummary[] {
  const buckets = new Map<string, ClanRoundSummary & { stashSum: number }>();
  for (const game of played) {
    game.summary.clans.forEach((clan, seat) => {
      const bucket = buckets.get(clan.id) ?? {
        clan: clan.id,
        name: clan.name,
        team: game.summary.teams[seat],
        version: game.summary.versions[seat],
        isReference: game.summary.referenceSeats[seat],
        gamesPlayed: 0,
        points: 0,
        avgPoints: 0,
        avgStash: 0,
        stashSum: 0,
      };
      bucket.gamesPlayed++;
      bucket.points += game.feedback[seat].points;
      bucket.stashSum += game.feedback[seat].stash;
      buckets.set(clan.id, bucket);
    });
  }
  const summaries = [...buckets.values()].map(({ stashSum, ...t }): ClanRoundSummary => ({
    ...t,
    points: round2(t.points),
    avgPoints: t.gamesPlayed > 0 ? round2(t.points / t.gamesPlayed) : 0,
    avgStash: t.gamesPlayed > 0 ? round2(stashSum / t.gamesPlayed) : 0,
  }));
  summaries.sort((a, b) =>
    Number(a.isReference) - Number(b.isReference) ||
    b.avgPoints - a.avgPoints ||
    b.avgStash - a.avgStash ||
    a.name.localeCompare(b.name)
  );
  return summaries;
}

/** Seats for backlog game `index`: the house clans turned one seat per game, with unique names. */
function backlogSeats(
  clans: BacklogOptions["clans"],
  index: number,
  seats: number,
): MatchEntrant[] {
  const used = new Map<string, number>();
  return Array.from({ length: seats }, (_, seat) => {
    const clan = clans[(index + seat) % clans.length];
    const seen = used.get(clan.name) ?? 0;
    used.set(clan.name, seen + 1);
    const name = seen === 0 ? clan.name : `${clan.name}-${seen + 1}`;
    return {
      name,
      display: name,
      team: "house",
      file: clan.file,
      version: 0,
      isReference: true,
    };
  });
}

/**
 * The final's games are scheduled as rounds no round will ever have the number
 * of, so that their maps are ones nobody has played.
 */
const FINAL_ROUND = 1_000_000;

/** What the organizer can do to the phase before the final starts. */
export type PhaseAction =
  /** Rounds: this many more are played, then a last call this long. */
  | { do: "end-rounds"; rounds: number; lastCallMs: number }
  /** Last rounds: one more. Last call: back to the last rounds for one more, then the last call again. */
  | { do: "add-round" }
  /** Last rounds: a minute more of last call to come. Last call: uploads close a minute later. */
  | { do: "add-minute" }
  /** Before the freeze: the clans are frozen now. */
  | { do: "freeze" }
  /** Frozen: uploads open again for a last call this long. */
  | { do: "reopen"; lastCallMs: number }
  /** Before the final: rounds are played again, as if they had not been ended. */
  | { do: "back-to-rounds" };

export class RoundCoordinator {
  readonly #options: RoundCoordinatorOptions;
  #inFlight: Promise<RoundSummary | null> | null = null;
  /** The phase and what goes with it. The store keeps it across restarts. */
  #event: EventState;
  #eventSaved: Promise<void> = Promise.resolve();
  /** Closes the last call when its minutes run out. */
  #lastCallTimer: ReturnType<typeof setTimeout> | null = null;
  /** How many times the rounds have been ended: which last rounds a round belongs to. */
  #endings = 0;
  /** The last rounds that the round being played is one of, or null if it is not one. */
  #countedRound: number | null = null;
  #schedulerStarted = false;
  /** The final, once it has started. The store keeps it across restarts. */
  #final: FinalState | null;
  /** The qualifier's waves being played, one after another. */
  #qualifierRun: Promise<void> | null = null;
  /** Why the qualifier stopped before its last wave, if it did. */
  #qualifierProblem: string | null = null;
  /** The grand final game being played, if one is. */
  #grandGameRun: Promise<unknown> | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #nextRoundAt: number | null = null;
  #stopped = false;
  #backlogRun: Promise<GameSummary[]> | null = null;
  #backlogPlaying = false;
  /** Practice games being played, and how many slots they and those just let in hold. */
  #practiceRunning = new Set<Promise<unknown>>();
  #practiceSlots = 0;
  #practiceWaiting: ((go: "go" | "frozen" | "stopped") => void)[] = [];
  #practiceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: RoundCoordinatorOptions) {
    this.#options = options;
    this.#event = options.store.eventState;
    this.#final = options.store.finalState;
  }

  get roundInProgress(): boolean {
    return this.#inFlight !== null;
  }

  // -------------------------------------------------------------------------
  // The phase of the event
  // -------------------------------------------------------------------------

  /** The phase and what goes with it. */
  get event(): EventState {
    this.#closeLastCallIfDue();
    return { ...this.#event };
  }

  get phase(): Phase {
    return this.event.phase;
  }

  /** True once uploads are closed for the final. */
  get frozen(): boolean {
    return isFrozen(this.phase);
  }

  /** True while rounds are played: before the last call. */
  get roundsArePlayed(): boolean {
    return roundsArePlayed(this.phase);
  }

  /**
   * The phase as the API and the pages tell it. In the last rounds `roundsLeft`
   * is how many more rounds start: one being played is not left.
   */
  get status(): PhaseStatus {
    const event = this.event;
    if (event.phase === "last-rounds" && this.#countedRound === this.#endings) {
      event.roundsLeft = Math.max(0, (event.roundsLeft ?? 0) - 1);
    }
    return phaseStatus(event);
  }

  /**
   * True if another round starts after the one being played, if any: while
   * rounds are simply played, and in the last rounds until the last has begun.
   */
  get anotherRoundStarts(): boolean {
    const status = this.status;
    return status.phase === "rounds" ||
      (status.phase === "last-rounds" && (status.roundsLeft ?? 0) > 0);
  }

  /** Done when the phase as it is now has been written to disk. */
  get eventSaved(): Promise<void> {
    return this.#eventSaved;
  }

  /** Freezes the clans, or goes back to rounds. Does nothing where that cannot be done. */
  setFrozen(frozen: boolean): void {
    if (frozen !== this.frozen) this.organize({ do: frozen ? "freeze" : "back-to-rounds" });
  }

  /**
   * Does what the organizer asks, or answers why it cannot be done in this
   * phase. Everything here can be undone; starting the final cannot, and is
   * not done here.
   */
  organize(action: PhaseAction): string | null {
    const event = this.event;
    const { phase } = event;
    if (phase === "final" || phase === "results") {
      return "The final has started, and there is no way back from it.";
    }
    const now = Date.now();
    switch (action.do) {
      case "end-rounds": {
        if (phase !== "rounds") return "The rounds have been ended already.";
        const rounds = Math.floor(action.rounds);
        if (!(rounds >= 0) || !(action.lastCallMs >= 0)) {
          return "Say how many more rounds are played and how long the last call is.";
        }
        // A round in play now belongs to no last rounds, these or earlier ones.
        this.#endings++;
        this.#setEvent({
          ...event,
          phase: "last-rounds",
          roundsLeft: rounds,
          lastCallMs: action.lastCallMs,
        });
        // With no more rounds to play, the last call starts once the round in play is over.
        if (rounds === 0 && !this.#inFlight) this.#beginLastCall();
        return null;
      }
      case "add-round":
        if (phase === "last-rounds") {
          this.#setEvent({ ...event, roundsLeft: (event.roundsLeft ?? 0) + 1 });
          return null;
        }
        if (phase === "last-call") {
          this.#setEvent({ ...event, phase: "last-rounds", roundsLeft: 1, uploadsCloseAt: null });
          return null;
        }
        return "A round can be added only in the last rounds and the last call.";
      case "add-minute":
        if (phase === "last-rounds") {
          this.#setEvent({ ...event, lastCallMs: (event.lastCallMs ?? 0) + 60_000 });
          return null;
        }
        if (phase === "last-call") {
          const closes = Date.parse(event.uploadsCloseAt!) + 60_000;
          this.#setEvent({ ...event, uploadsCloseAt: new Date(closes).toISOString() });
          return null;
        }
        return "A minute can be added only in the last rounds and the last call.";
      case "freeze":
        if (phase === "frozen") return "The clans are frozen already.";
        this.#freeze(now);
        return null;
      case "reopen":
        if (phase !== "frozen") return "Uploads are open: the clans are not frozen.";
        if (!(action.lastCallMs > 0)) return "Say how long uploads are open for.";
        this.#setEvent({
          ...event,
          phase: "last-call",
          roundsLeft: null,
          uploadsCloseAt: new Date(now + action.lastCallMs).toISOString(),
          frozenAt: null,
        });
        return null;
      case "back-to-rounds":
        if (phase === "rounds") return "Rounds are being played already.";
        this.#setEvent({
          phase: "rounds",
          roundsLeft: null,
          lastCallMs: null,
          uploadsCloseAt: null,
          frozenAt: null,
        });
        return null;
    }
  }

  #freeze(now: number): void {
    this.#setEvent({
      ...this.#event,
      phase: "frozen",
      roundsLeft: null,
      uploadsCloseAt: null,
      frozenAt: new Date(now).toISOString(),
    });
  }

  /** The last round is over and its results are out: the last call starts now. */
  #beginLastCall(): void {
    const now = Date.now();
    const lastCallMs = this.#event.lastCallMs ?? 0;
    if (lastCallMs <= 0) return this.#freeze(now);
    this.#setEvent({
      ...this.#event,
      phase: "last-call",
      roundsLeft: null,
      uploadsCloseAt: new Date(now + lastCallMs).toISOString(),
    });
  }

  /**
   * Freezes the clans if the last call's minutes have run out. Asked before
   * every look at the phase, so the deadline holds to the millisecond and does
   * not wait for a timer.
   */
  #closeLastCallIfDue(): void {
    const { phase, uploadsCloseAt } = this.#event;
    if (phase !== "last-call" || uploadsCloseAt === null) return;
    const closes = Date.parse(uploadsCloseAt);
    if (Date.now() >= closes) this.#freeze(closes);
  }

  /** A round is over. In the last rounds that is one fewer to play, and after the last the last call. */
  #roundOver(counted: boolean): void {
    if (this.#event.phase !== "last-rounds") return;
    let left = this.#event.roundsLeft ?? 0;
    if (counted && left > 0) left--;
    if (left > 0) this.#setEvent({ ...this.#event, roundsLeft: left });
    else this.#beginLastCall();
  }

  #setEvent(next: EventState): void {
    const before = this.#event.phase;
    this.#event = next;
    this.#eventSaved = this.#options.store.saveEventState(next).catch((err) => {
      this.#options.onError?.(err);
    });
    this.#arm();
    if (isFrozen(next.phase)) this.#turnPracticeAway("frozen");
    else this.#startWaitingPractice();
    if (next.phase !== before) this.#options.onPhaseChange?.({ ...next }, before);
  }

  /** Sets the timers the phase needs: the next round's, or the end of the last call's. */
  #arm(): void {
    if (this.#lastCallTimer !== null) {
      clearTimeout(this.#lastCallTimer);
      this.#lastCallTimer = null;
    }
    if (this.#stopped) return;
    const { phase, uploadsCloseAt } = this.#event;
    if (phase === "last-call" && uploadsCloseAt !== null) {
      const left = Math.max(0, Date.parse(uploadsCloseAt) - Date.now());
      this.#lastCallTimer = setTimeout(() => {
        this.#lastCallTimer = null;
        this.#closeLastCallIfDue();
      }, left + 5);
    }
    if (roundsArePlayed(phase)) {
      if (this.#schedulerStarted && this.#timer === null) {
        this.#scheduleNext(this.#options.intervalMs);
      }
    } else if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
      this.#nextRoundAt = null;
    }
  }

  get nextRoundAt(): string | null {
    return this.#nextRoundAt === null ? null : new Date(this.#nextRoundAt).toISOString();
  }

  /**
   * Starts the clock: the periodic round loop (if `intervalMs > 0`) while
   * rounds are played, or the end of the last call if the server was stopped
   * in one.
   */
  startScheduler(): void {
    if (this.#stopped) return;
    this.#schedulerStarted = this.#options.intervalMs > 0;
    this.#resumeFinal();
    this.#closeLastCallIfDue();
    // Stopped after the last round and before the last call was written down:
    // there is no round left to wait for.
    if (
      this.#event.phase === "last-rounds" && (this.#event.roundsLeft ?? 0) === 0 && !this.#inFlight
    ) {
      this.#beginLastCall();
    }
    this.#arm();
  }

  /** Stops future scheduled rounds and waits for any running round to finish. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#nextRoundAt = null;
    if (this.#lastCallTimer !== null) {
      clearTimeout(this.#lastCallTimer);
      this.#lastCallTimer = null;
    }
    if (this.#practiceTimer !== null) {
      clearTimeout(this.#practiceTimer);
      this.#practiceTimer = null;
    }
    this.#turnPracticeAway("stopped");
    if (this.#inFlight) {
      await this.#inFlight.catch(() => {});
    }
    await Promise.allSettled([...this.#practiceRunning]);
    if (this.#qualifierRun) await this.#qualifierRun;
    if (this.#grandGameRun) await this.#grandGameRun.catch(() => {});
    await this.#eventSaved;
  }

  #scheduleNext(delayMs: number): void {
    if (this.#stopped || this.#options.intervalMs <= 0) return;
    if (!this.roundsArePlayed) return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#nextRoundAt = Date.now() + delayMs;
    this.#timer = setTimeout(async () => {
      this.#timer = null;
      this.#nextRoundAt = null;
      const started = Date.now();
      try {
        await this.runRoundNow();
      } catch (err) {
        this.#options.onError?.(err);
      }
      if (!this.#stopped) {
        // Keep a steady cadence: if the round took 12 s out of 60 s, wait 48 s;
        // if it took longer than the interval, leave a brief breather before starting again.
        const elapsed = Date.now() - started;
        const remaining = Math.max(2000, this.#options.intervalMs - elapsed);
        this.#scheduleNext(remaining);
      }
    }, delayMs);
  }

  /**
   * Runs one full round right now. If a round is already running, returns the
   * in-flight round promise instead of overlapping games on the same CPU cores.
   */
  runRoundNow(): Promise<RoundSummary | null> {
    if (this.#inFlight) return this.#inFlight;
    // No rounds from the last call on.
    if (!this.roundsArePlayed) return Promise.resolve(null);
    // A round counts as one of the last rounds if it starts in them.
    const lastRounds = this.#event.phase === "last-rounds" ? this.#endings : null;
    this.#countedRound = lastRounds;
    let played = false;
    const task = this.#executeRound().then((summary) => {
      played = true;
      return summary;
    }).finally(() => {
      this.#inFlight = null;
      this.#countedRound = null;
      this.#roundOver(played && lastRounds === this.#endings);
      this.#startWaitingPractice();
    });
    this.#inFlight = task;
    return task;
  }

  /** Plays games `parallel` at a time and returns them in the order given. */
  async #playAll(
    games: { id: string; round: number; number: number; game: ScheduledGame }[],
    parallel: number,
  ): Promise<PlayedGame[]> {
    const played: PlayedGame[] = new Array(games.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < games.length) {
        const index = cursor++;
        const { id, round, number, game } = games[index];
        played[index] = await this.#playScheduledGame(id, round, number, game);
      }
    };
    const workerCount = Math.max(1, Math.min(parallel, games.length));
    await Promise.all(Array.from({ length: workerCount }, worker));
    return played;
  }

  /**
   * Plays the backlog if it has not been played yet: a few games between house
   * clans, numbered before every round's games, archived as round 0 and kept
   * for the whole event. Rounds wait for it.
   */
  ensureBacklog(): Promise<GameSummary[]> {
    if (this.#backlogRun) return this.#backlogRun;
    const run = this.#playBacklog();
    this.#backlogRun = run;
    return run;
  }

  async #playBacklog(): Promise<GameSummary[]> {
    const { store, backlog } = this.#options;
    if (store.hasBacklog || !backlog || backlog.games <= 0 || backlog.clans.length === 0) {
      return store.backlogGames();
    }
    this.#backlogPlaying = true;
    try {
      return await this.#playBacklogGames(backlog);
    } finally {
      this.#backlogPlaying = false;
      this.#startWaitingPractice();
    }
  }

  async #playBacklogGames(backlog: BacklogOptions): Promise<GameSummary[]> {
    const { store, config, parallel, seedBase } = this.#options;
    await store.discardUnfinishedBacklog();
    const firstNumber = await store.reserveGameNumbers(backlog.games);
    const played = await this.#playAll(
      Array.from({ length: backlog.games }, (_, index) => ({
        id: `r0-g${index + 1}`,
        round: 0,
        number: firstNumber + index,
        game: {
          seed: gameSeed(seedBase, 0, index + 1),
          entrants: backlogSeats(backlog.clans, index, config.clans),
        },
      })),
      parallel,
    );
    const games = played.map((p) => p.summary);
    await store.saveBacklog(games);
    return games;
  }

  /** Every frame of a game this server played, including games with its own laundry. */
  frames(replay: Replay): Frame[] {
    const laundry = this.#options.laundry ?? PLAIN_LAUNDRY;
    return replayFrames(replay, {
      patternLaundry: laundry.kind === "pattern" ? laundry.make : undefined,
    });
  }

  async #executeRound(): Promise<RoundSummary | null> {
    if (this.#backlogRun) await this.#backlogRun.catch(() => {});
    // A practice game still being played has the cores a round's games need.
    // None starts from here on: this round is in flight.
    await Promise.allSettled([...this.#practiceRunning]);
    const { store, config, references, parallel, seedBase } = this.#options;
    // The organizer may have frozen the clans or started the last call while
    // this round waited: then it is not played. One that has started is played
    // to its end.
    if (!this.roundsArePlayed) return null;
    const snapshots = store.snapshotActiveClans();
    if (snapshots.length === 0) return null;

    // Taken right after the snapshot, with no wait between, so an upload is
    // either in this round or told it plays from the next one.
    const roundNumber = await store.reserveRoundNumber();
    const startedAt = new Date().toISOString();
    const roundStartMs = performance.now();

    const realEntrants: MatchEntrant[] = snapshots.map((s) => ({
      name: s.clan.id,
      display: s.clan.name,
      team: s.team,
      kit: s.kit,
      file: s.filePath,
      version: s.version,
      isReference: false,
    }));
    const refEntrants: MatchEntrant[] = references.map((r) => ({
      name: r.name,
      display: r.name,
      team: "house",
      file: r.file,
      version: 0,
      isReference: true,
    }));

    const schedule = scheduleRound(realEntrants, refEntrants, roundNumber, seedBase, config.clans);
    // The games of a round get consecutive numbers, in schedule order.
    const firstNumber = await store.reserveGameNumbers(schedule.length);
    const played = await this.#playAll(
      schedule.map((game, index) => ({
        id: `r${roundNumber}-g${index + 1}`,
        round: roundNumber,
        number: firstNumber + index,
        game,
      })),
      parallel,
    );

    const summary: RoundSummary = {
      round: roundNumber,
      carryCap: config.carryCap,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - roundStartMs),
      featuredGameId: pickFeaturedGame(played),
      games: played.map((p) => p.summary),
      clans: aggregateClans(played),
    };

    await store.saveRound(summary);
    this.#options.onRoundComplete?.(summary);
    return summary;
  }

  async #playScheduledGame(
    gameId: string,
    round: number,
    number: number,
    scheduled: ScheduledGame,
  ): Promise<PlayedGame> {
    const { config, store } = this.#options;
    const laundry = this.#options.laundry ?? PLAIN_LAUNDRY;
    const makeMap = this.#options.map ?? plainMap;
    const started = performance.now();
    const map = makeMap(number, scheduled.seed, config);
    const clans = scheduled.entrants.map((e) => ({ id: e.name, name: e.display }));
    const teams = scheduled.entrants.map((e) => e.team);
    const versions = scheduled.entrants.map((e) => e.version);
    const referenceSeats = scheduled.entrants.map((e) => e.isReference);
    const kits = seatKits(scheduled.entrants.map((e) => e.kit));

    // The replay records the laundry's seed as its seed, and the map in full.
    const { replay, frames, feedback: clansFeedback } = await this.#play(
      scheduled.entrants.map((e) => e.file),
      { seed: laundrySeed(), map, teams, clans, game: number },
    );
    const wallMs = Math.round(performance.now() - started);

    const summary: GameSummary = {
      id: gameId,
      round,
      game: number,
      laundry: laundry.kind,
      seed: scheduled.seed,
      carryCap: config.carryCap,
      clans,
      teams,
      referenceSeats,
      kits,
      versions,
      stashes: clansFeedback.map((c) => c.stash),
      points: clansFeedback.map((c) => c.points),
      wallMs,
    };
    const feedbackDoc: GameFeedbackDocument = {
      gameId,
      round,
      game: number,
      seed: scheduled.seed,
      carryCap: config.carryCap,
      clans,
      teams,
      versions,
      feedback: clansFeedback,
    };
    await store.saveGame(summary, replay, feedbackDoc);
    const meta = { game: number, round };
    await store.saveArchive(
      summary,
      archiveLines(replay, frames, meta),
      archiveRoster(gameId, meta, clans, teams),
    );

    let knockouts = 0;
    let delivered = 0;
    for (const frame of frames) {
      for (const event of frame.events) {
        if (event.type === "knockout") knockouts++;
        if (event.type === "deliver") delivered += event.count ?? 1;
      }
    }
    return { summary, feedback: clansFeedback, knockouts, delivered };
  }

  /**
   * Plays one game between clan files, each in a sandboxed process of its own,
   * and plays it back. Saves nothing.
   */
  async #play(
    files: string[],
    setup: { seed: number; map: GameMap; teams: string[]; clans: ClanName[]; game: number },
  ): Promise<{ replay: Replay; frames: Frame[]; feedback: ClanGameFeedback[] }> {
    const { config, budget } = this.#options;
    const laundry = this.#options.laundry ?? PLAIN_LAUNDRY;
    const runners = await Promise.all(
      // Clans get a random number generator of their own, not seeded from the game's seed,
      // so a clan cannot learn the seed from Math.random.
      files.map((file) => ClanRunner.start(file, { seed: clanSeed(), budget })),
    );
    const turnErrors: TurnError[][] = runners.map(() => []);
    const players = runners.map((runner, seat) => recordingPlayer(runner, turnErrors[seat]));
    try {
      const replay = await playGame({ ...setup, config, budget, laundry }, players);
      // Played back, as the viewer and anyone with the replay would see it.
      const frames = this.frames(replay);
      return { replay, frames, feedback: clanFeedback(replay, frames, turnErrors) };
    } finally {
      await Promise.all(players.map((p) => p.close()));
    }
  }

  // -------------------------------------------------------------------------
  // The final
  // -------------------------------------------------------------------------

  /** The final as it stands, or null if none has started. */
  get final(): FinalState | null {
    return this.#final === null ? null : structuredClone(this.#final);
  }

  /** True while a wave of the qualifier is being played. */
  get qualifierPlaying(): boolean {
    return this.#qualifierRun !== null;
  }

  /** What the final's pages are shown now: what the big screen has shown, and nothing more. */
  finalView(entrantsNow: FinalEntrant[]): FinalView {
    return finalView(this.phase, entrantsNow, this.#final, Date.now());
  }

  /**
   * Starts the final with the clans given, as they are frozen: the qualifier's
   * waves are played one after another from here. There is no way back but
   * discarding the whole final. Answers why it cannot start, or null.
   */
  startFinal(entrants: FinalEntrant[]): string | null {
    if (this.phase !== "frozen") {
      return this.frozen
        ? "The final has started already."
        : "The final starts once the clans are frozen.";
    }
    if (entrants.length === 0) return "No clan is in the final: no team has an active clan.";
    // Each clan plays the whole final from the version it has now.
    const active = new Map(this.#options.store.snapshotActiveClans().map((s) => [s.clan.id, s]));
    const files: Record<string, string> = {};
    for (const entrant of entrants) {
      const clan = active.get(entrant.clan);
      if (!clan || clan.version !== entrant.version) {
        return `${entrant.name} changed as the final was started: try again.`;
      }
      files[entrant.clan] = clan.filePath;
    }
    const final: FinalState = {
      startedAt: new Date().toISOString(),
      waveMs: this.#options.waveMs ?? WAVE_MS,
      salt: crypto.getRandomValues(new Uint32Array(1))[0],
      entrants: structuredClone(entrants),
      files,
      waves: [],
      finalists: null,
      grand: [],
      resultsAt: null,
    };
    this.#final = final;
    this.#qualifierProblem = null;
    // The final is written down before the phase says there is one.
    this.#options.store.saveFinalState(final).catch((err) => this.#options.onError?.(err));
    this.#setEvent({ ...this.#event, phase: "final" });
    this.#playQualifier();
    return null;
  }

  /**
   * Changes the final: written down first, and only then seen by the pages, so
   * that nothing is shown that a restart would not have. False if the final
   * was discarded meanwhile. Throws if it cannot be written down.
   */
  async #changeFinal(final: FinalState, change: (final: FinalState) => void): Promise<boolean> {
    const next = structuredClone(final);
    change(next);
    await this.#options.store.saveFinalState(next);
    if (this.#final !== final) return false;
    change(final);
    return true;
  }

  /** The base seed of this final's maps and seatings: the server's, mixed with the final's own. */
  #finalSeed(final: FinalState): number {
    return (this.#options.seedBase ^ final.salt) >>> 0;
  }

  /** After a restart: plays on a qualifier that was cut short, and drops a final that never began. */
  #resumeFinal(): void {
    const phase = this.#event.phase;
    const inFinal = phase === "final" || phase === "results";
    const discard = () =>
      this.#options.store.discardFinal().catch((err) => this.#options.onError?.(err));
    if (this.#final !== null && !inFinal) {
      this.#final = null;
      discard();
    } else if (this.#final === null && inFinal) {
      // Whatever a discard that was cut short left in `final/` goes too.
      discard();
      this.#setEvent({ ...this.#event, phase: "frozen" });
    } else if (phase === "final" && this.#final?.resultsAt) {
      // Stopped between showing the results and writing the phase down.
      this.#setEvent({ ...this.#event, phase: "results" });
    } else if (phase === "final") {
      this.#playQualifier();
    }
  }

  #playQualifier(): void {
    if (this.#qualifierRun || this.#stopped) return;
    this.#qualifierProblem = null;
    const run: Promise<void> = this.#qualifierWaves()
      .catch((err) => {
        // The organizer is told, and can have the qualifier played on.
        this.#qualifierProblem = err instanceof Error ? err.message : String(err);
        this.#options.onError?.(err);
      })
      .finally(() => {
        if (this.#qualifierRun === run) this.#qualifierRun = null;
      });
    this.#qualifierRun = run;
  }

  async #qualifierWaves(): Promise<void> {
    // A round or a practice game still being played has the cores.
    if (this.#inFlight) await this.#inFlight.catch(() => {});
    await Promise.allSettled([...this.#practiceRunning]);
    while (true) {
      const final = this.#final;
      if (final === null || this.#stopped || final.waves.length >= QUALIFIER_WAVES) return;
      const wave = final.waves.length + 1;
      const games = await this.#playWave(final, wave);
      // Stopped or discarded while it was played: the wave is not kept.
      if (games === null) return;
      // A wave is shown when it has been played and the one before has had its time.
      const before = final.waves.at(-1);
      const showFrom = Math.max(
        Date.now(),
        before ? Date.parse(before.showFrom) + final.waveMs : 0,
      );
      const kept = await this.#changeFinal(final, (f) => {
        f.waves.push({ wave, showFrom: new Date(showFrom).toISOString(), games });
        if (f.waves.length === QUALIFIER_WAVES) f.finalists = finalists(f);
      });
      if (!kept) return;
    }
  }

  /** The final's clans as the matchmaking takes them, with the files they play from. */
  #finalEntrants(final: FinalState, clans: string[]): MatchEntrant[] {
    const entrants = new Map(final.entrants.map((e) => [e.clan, e]));
    return clans.map((id) => {
      const entrant = entrants.get(id);
      const file = final.files[id];
      if (!entrant || !file) throw new Error(`a clan of the final is gone: ${entrant?.name ?? id}`);
      return {
        name: entrant.clan,
        display: entrant.name,
        team: entrant.team,
        kit: entrant.kitIds ?? undefined,
        file,
        version: entrant.version,
        isReference: false,
      };
    });
  }

  #houseEntrants(): MatchEntrant[] {
    return this.#options.references.map((r) => ({
      name: r.name,
      display: r.name,
      team: "house",
      file: r.file,
      version: 0,
      isReference: true,
    }));
  }

  /** Plays one wave: every clan four games, once in each seat. Null if cut short. */
  async #playWave(final: FinalState, wave: number): Promise<StoredFinalGame[] | null> {
    const { store, config, parallel } = this.#options;
    const schedule = scheduleRound(
      this.#finalEntrants(final, final.entrants.map((e) => e.clan)),
      this.#houseEntrants(),
      FINAL_ROUND + wave,
      this.#finalSeed(final),
      config.clans,
    );
    const firstNumber = await store.reserveGameNumbers(schedule.length);
    const games: StoredFinalGame[] = new Array(schedule.length);
    const cutShort = () => this.#stopped || this.#final !== final;
    // A game that cannot be played stops the wave: the others finish the game
    // they are on and start no more, so nothing of the wave is still being
    // played when this answers.
    const failures: unknown[] = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < schedule.length && !cutShort() && failures.length === 0) {
        const index = cursor++;
        try {
          games[index] = await this.#playFinalGame(
            `final-w${wave}-g${index + 1}`,
            firstNumber + index,
            schedule[index],
          );
        } catch (error) {
          failures.push(error);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(parallel, schedule.length)) }, worker),
    );
    if (failures.length > 0) throw failures[0];
    return cutShort() ? null : games;
  }

  /** Plays one game of the final and keeps its replay, apart from the rounds' games. */
  async #playFinalGame(
    id: string,
    number: number,
    scheduled: ScheduledGame,
  ): Promise<StoredFinalGame> {
    const { config, store } = this.#options;
    const makeMap = this.#options.map ?? plainMap;
    const kits = seatKits(scheduled.entrants.map((e) => e.kit));
    const { replay, feedback } = await this.#play(
      scheduled.entrants.map((e) => e.file),
      {
        seed: laundrySeed(),
        map: makeMap(number, scheduled.seed, config),
        teams: scheduled.entrants.map((e) => e.team),
        clans: scheduled.entrants.map((e) => ({ id: e.name, name: e.display })),
        game: number,
      },
    );
    await store.saveFinalReplay(id, replay);
    return {
      id,
      game: number,
      seats: scheduled.entrants.map((e, seat) => ({
        clan: e.name,
        name: e.display,
        house: e.isReference,
        kit: kits[seat] ?? null,
        stash: feedback[seat].stash,
        points: feedback[seat].points,
      })),
    };
  }

  /** What the organizer can do next in the final, for the admin page to offer. */
  get finalStep():
    | "none"
    | "qualifier"
    | "qualifier-stopped"
    | "play-game"
    | "playing-game"
    | "show-result"
    | "show-results"
    | "over" {
    const final = this.#final;
    if (final === null) return "none";
    if (final.resultsAt !== null) return "over";
    const overAt = qualifierOverAt(final);
    // Waves still to play and nothing playing them: a game could not be played.
    if (overAt === null && this.#qualifierRun === null && !this.#stopped) {
      return "qualifier-stopped";
    }
    if (overAt === null || Date.now() < overAt) return "qualifier";
    if (this.#grandGameRun !== null) return "playing-game";
    const last = final.grand.at(-1);
    if (last && last.revealedAt === null) return "show-result";
    return final.grand.length >= GRAND_GAMES ? "show-results" : "play-game";
  }

  /** Why the qualifier stopped before its last wave, or null if it has not. */
  get qualifierProblem(): string | null {
    return this.finalStep === "qualifier-stopped"
      ? this.#qualifierProblem ?? "The server was stopped while it was played."
      : null;
  }

  /** Plays on a qualifier that stopped because a game could not be played. */
  resumeQualifier(): string | null {
    if (this.finalStep !== "qualifier-stopped") return "The qualifier has not stopped.";
    this.#playQualifier();
    return null;
  }

  /**
   * Plays the next game of the grand final, for the big screen to show from
   * start to end. Its result is held back until the organizer shows it.
   */
  playGrandGame(): Promise<string | null> {
    const final = this.#final;
    const step = this.finalStep;
    const no = (why: string) => Promise.resolve(why);
    if (final === null || this.phase !== "final") return no("The final is not being played.");
    if (this.#stopped) return no("The server is shutting down.");
    if (step === "qualifier") return no("The qualifier is still on the big screen.");
    if (step === "qualifier-stopped") return no("The qualifier has stopped: play it on first.");
    if (step === "playing-game") return no("A grand final game is being started already.");
    if (step === "show-result") return no(`Show the result of game ${final.grand.length} first.`);
    if (step !== "play-game") return no("All four games of the grand final have been played.");
    const run: Promise<string | null> = this.#playNextGrandGame(final).finally(() => {
      if (this.#grandGameRun === run) this.#grandGameRun = null;
    });
    this.#grandGameRun = run;
    return run;
  }

  async #playNextGrandGame(final: FinalState): Promise<string | null> {
    const { store, config } = this.#options;
    const n = final.grand.length + 1;
    const four = this.#finalEntrants(final, final.finalists ?? finalists(final));
    // With fewer than four clans, house clans fill the seats and take no place.
    const house = this.#houseEntrants();
    for (let i = 0; four.length < config.clans; i++) {
      if (house.length === 0) throw new Error("no house clan to fill the grand final's seats");
      const spare = house[i % house.length];
      const name = i < house.length
        ? spare.name
        : `${spare.name}-${Math.floor(i / house.length) + 1}`;
      four.push({ ...spare, name, display: name });
    }
    const number = await store.reserveGameNumbers(1);
    const game = await this.#playFinalGame(`final-g${n}`, number, {
      seed: gameSeed(this.#finalSeed(final), FINAL_ROUND + QUALIFIER_WAVES + 1, n),
      entrants: grandSeating(four, n),
    });
    const startedAt = new Date().toISOString();
    const kept = await this.#changeFinal(final, (f) => {
      f.grand.push({ ...game, n, startedAt, revealedAt: null });
    });
    return kept ? null : "The final was discarded while the game was played.";
  }

  /** Shows the result of the grand final game the big screen has been playing. */
  async revealGrandGame(): Promise<string | null> {
    const final = this.#final;
    if (!final || this.finalStep !== "show-result") {
      return "There is no grand final game whose result is waiting to be shown.";
    }
    const revealedAt = new Date().toISOString();
    await this.#changeFinal(final, (f) => {
      f.grand[f.grand.length - 1].revealedAt = revealedAt;
    });
    return null;
  }

  /** Shows the results: the final is over. */
  async showResults(): Promise<string | null> {
    const final = this.#final;
    if (!final || this.finalStep !== "show-results") {
      return "The results are shown when all four games of the grand final have been played and shown.";
    }
    const resultsAt = new Date().toISOString();
    const kept = await this.#changeFinal(final, (f) => {
      f.resultsAt = resultsAt;
    });
    if (!kept) return "The final was discarded.";
    this.#setEvent({ ...this.#event, phase: "results" });
    await this.#eventSaved;
    return null;
  }

  /**
   * Throws the final away, games and all, and goes back to the frozen clans:
   * for a dry run, or a final that went wrong. Nothing of it is kept.
   */
  async discardFinal(): Promise<string | null> {
    const phase = this.phase;
    if (this.#final === null || (phase !== "final" && phase !== "results")) {
      return "There is no final to discard.";
    }
    if (this.#grandGameRun !== null) {
      return "A grand final game is being started: try again in a moment.";
    }
    const run = this.#qualifierRun;
    this.#final = null;
    // The games being played finish first, so that nothing of them is left behind.
    if (run) await run;
    await this.#options.store.discardFinal();
    this.#setEvent({ ...this.#event, phase: "frozen" });
    await this.#eventSaved;
    return null;
  }

  /**
   * The colours a final game's seats wore, if the viewer may play the game: a
   * grand final game from when it is started, and a qualifier game once the
   * qualifier is over. Null otherwise.
   */
  finalGameKits(id: string): KitColours[] | null {
    const final = this.#final;
    if (final === null) return null;
    const kits = (game: StoredFinalGame) => game.seats.flatMap((s) => s.kit ? [s.kit] : []);
    const grand = final.grand.find((g) => g.id === id);
    if (grand) return kits(grand);
    const overAt = qualifierOverAt(final);
    if (overAt === null || Date.now() < overAt) return null;
    const game = final.waves.flatMap((w) => w.games).find((g) => g.id === id);
    return game ? kits(game) : null;
  }

  // -------------------------------------------------------------------------
  // Practice games
  // -------------------------------------------------------------------------

  /** True when this server plays practice games at all. */
  get practiceOffered(): boolean {
    return this.#options.practice !== undefined && this.#options.practice.parallel > 0;
  }

  /** The house clan that fills a practice game's spare seats. */
  get practiceRival(): { name: string; file: string } | null {
    return this.#options.practice?.rival ?? null;
  }

  /**
   * True if a practice game can be played on a finished game's map and laundry:
   * it was played by the rules and with the laundry this server has now. A
   * game from before a restart with other settings is not.
   */
  isPracticeGround(replay: Replay): boolean {
    const laundry = this.#options.laundry ?? PLAIN_LAUNDRY;
    return (replay.laundry ?? "plain") === laundry.kind &&
      JSON.stringify(replay.config) === JSON.stringify(this.#options.config);
  }

  #practiceMayStart(): boolean {
    const practice = this.#options.practice;
    if (!practice || this.#stopped || this.frozen) return false;
    if (this.#inFlight || this.#backlogPlaying) return false;
    if (this.#practiceSlots >= practice.parallel) return false;
    return this.#msUntilPracticeOpens() === 0;
  }

  /** How long the coming round keeps practice games from starting. 0 if it does not. */
  #msUntilPracticeOpens(): number {
    if (this.#nextRoundAt === null) return 0;
    // A short interval between rounds would otherwise leave no room at all.
    const lead = Math.min(PRACTICE_LEAD_MS, this.#options.intervalMs / 4);
    const left = this.#nextRoundAt - Date.now();
    return left < lead ? Math.max(1, left) : 0;
  }

  /** Lets waiting practice games start, in the order they asked, while there is room. */
  #startWaitingPractice(): void {
    while (this.#practiceWaiting.length > 0 && this.#practiceMayStart()) {
      // The slot is taken here, not when the game starts a moment later, so
      // that this loop cannot let in more games than there is room for.
      this.#practiceSlots++;
      this.#practiceWaiting.shift()!("go");
    }
    // A round that is due lets the rest in when it is over. Should it be called
    // off, nothing else would: look again when it was to have started.
    const wait = this.#msUntilPracticeOpens();
    if (this.#practiceWaiting.length > 0 && wait > 0 && this.#practiceTimer === null) {
      this.#practiceTimer = setTimeout(() => {
        this.#practiceTimer = null;
        this.#startWaitingPractice();
      }, wait + 50);
    }
  }

  #turnPracticeAway(why: "frozen" | "stopped"): void {
    for (const waiting of this.#practiceWaiting.splice(0)) waiting(why);
  }

  /**
   * Plays a practice game on a finished game's map, laundry and game number,
   * between other clans, and keeps nothing of it: no game number is used up,
   * and nothing reaches the archive, the rankings or the disk.
   *
   * That game's laundry is public already, in its archive file, and laundry
   * does not depend on what the gnomes do. So a practice game shows nothing of
   * the hidden pattern that the archive has not shown.
   *
   * Practice games wait their turn: a few run side by side, and none starts
   * during a round or just before one. Answers `frozen` or `stopped` instead
   * of playing once clans are frozen or the server is shutting down.
   */
  async playPractice(
    ground: Replay,
    entrants: PracticeEntrant[],
  ): Promise<PracticeGame | "frozen" | "stopped" | "off"> {
    if (!this.practiceOffered) return "off";
    if (this.frozen) return "frozen";
    if (this.#stopped) return "stopped";
    if (entrants.length !== this.#options.config.clans) {
      throw new Error(`a game needs ${this.#options.config.clans} clans`);
    }
    const asked = performance.now();
    if (this.#practiceWaiting.length === 0 && this.#practiceMayStart()) {
      this.#practiceSlots++;
    } else {
      const go = await new Promise<"go" | "frozen" | "stopped">((resolve) => {
        this.#practiceWaiting.push(resolve);
        this.#startWaitingPractice();
      });
      if (go !== "go") return go;
    }
    const started = performance.now();
    const game = this.#play(entrants.map((e) => e.file), {
      seed: ground.seed,
      map: ground.map,
      teams: entrants.map((e) => e.team),
      clans: entrants.map((e) => e.clan),
      game: ground.game ?? 0,
    });
    this.#practiceRunning.add(game);
    try {
      const played = await game;
      return {
        ...played,
        waitedMs: Math.round(started - asked),
        wallMs: Math.round(performance.now() - started),
      };
    } finally {
      this.#practiceRunning.delete(game);
      this.#practiceSlots--;
      this.#startWaitingPractice();
    }
  }
}
