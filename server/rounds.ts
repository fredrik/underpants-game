// Coordinates rounds: schedules games, runs them in parallel under real
// ClanRunner sandboxes, saves each game's replay, feedback and archive file,
// plays the backlog on first start, and manages the minute clock.

import { generateMap } from "../engine/map.ts";
import type { Config, Frame, GameMap, Replay, TimeBudget } from "../engine/types.ts";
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
import type { ClanRoundSummary, GameFeedbackDocument, GameSummary, RoundSummary } from "./types.ts";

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
  /** Optional hook called whenever a round finishes (for logging). */
  onRoundComplete?: (round: RoundSummary) => void;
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

export class RoundCoordinator {
  readonly #options: RoundCoordinatorOptions;
  #inFlight: Promise<RoundSummary | null> | null = null;
  #frozen = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #nextRoundAt: number | null = null;
  #stopped = false;
  #backlogRun: Promise<GameSummary[]> | null = null;

  constructor(options: RoundCoordinatorOptions) {
    this.#options = options;
  }

  get roundInProgress(): boolean {
    return this.#inFlight !== null;
  }

  get frozen(): boolean {
    return this.#frozen;
  }

  setFrozen(frozen: boolean): void {
    this.#frozen = frozen;
  }

  get nextRoundAt(): string | null {
    return this.#nextRoundAt === null ? null : new Date(this.#nextRoundAt).toISOString();
  }

  /** Starts the periodic round loop (if `intervalMs > 0`). */
  startScheduler(): void {
    if (this.#options.intervalMs <= 0 || this.#stopped) return;
    this.#scheduleNext(this.#options.intervalMs);
  }

  /** Stops future scheduled rounds and waits for any running round to finish. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#nextRoundAt = null;
    if (this.#inFlight) {
      await this.#inFlight.catch(() => {});
    }
  }

  #scheduleNext(delayMs: number): void {
    if (this.#stopped || this.#options.intervalMs <= 0) return;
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
    const task = this.#executeRound().finally(() => {
      this.#inFlight = null;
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
    const { store, backlog, config, parallel, seedBase } = this.#options;
    if (store.hasBacklog || !backlog || backlog.games <= 0 || backlog.clans.length === 0) {
      return store.backlogGames();
    }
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
    const { store, config, references, parallel, seedBase } = this.#options;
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
    const { config, budget, store } = this.#options;
    const laundry = this.#options.laundry ?? PLAIN_LAUNDRY;
    const makeMap = this.#options.map ?? plainMap;
    const started = performance.now();
    const map = makeMap(number, scheduled.seed, config);
    const clans = scheduled.entrants.map((e) => ({ id: e.name, name: e.display }));
    const teams = scheduled.entrants.map((e) => e.team);
    const versions = scheduled.entrants.map((e) => e.version);
    const referenceSeats = scheduled.entrants.map((e) => e.isReference);
    const kits = seatKits(scheduled.entrants.map((e) => e.kit));

    const runners = await Promise.all(
      // Clans get a random number generator of their own, not seeded from the game's seed,
      // so a clan cannot learn the seed from Math.random.
      scheduled.entrants.map((e) => ClanRunner.start(e.file, { seed: clanSeed(), budget })),
    );
    const turnErrors: TurnError[][] = runners.map(() => []);
    const players = runners.map((runner, seat) => recordingPlayer(runner, turnErrors[seat]));
    try {
      // The replay records the laundry's seed as its seed, and the map in full.
      const replay = await playGame(
        { seed: laundrySeed(), config, budget, map, teams, clans, game: number, laundry },
        players,
      );
      // Played back, as the viewer and anyone with the replay would see it.
      const frames = this.frames(replay);
      const clansFeedback = clanFeedback(replay, frames, turnErrors);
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
    } finally {
      await Promise.all(players.map((p) => p.close()));
    }
  }
}
