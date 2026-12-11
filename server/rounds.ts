// Coordinates rounds: schedules games, runs them in parallel under real
// ClanRunner sandboxes, computes per-round feedback, and manages the minute clock.

import { generateMap } from "../engine/map.ts";
import type { Config, Replay, TimeBudget } from "../engine/types.ts";
import { type ClanFeedback, feedback } from "../play/feedback.ts";
import { playGame } from "../play/play_game.ts";
import { replayFrames } from "../play/replay.ts";
import { ClanRunner } from "../runner/clan_runner.ts";
import { type MatchEntrant, type ScheduledGame, scheduleRound } from "./matchmaking.ts";
import type { ServerStore } from "./store.ts";
import type { GameFeedbackDocument, GameSummary, RoundSummary, TeamRoundSummary } from "./types.ts";

export type RoundCoordinatorOptions = {
  store: ServerStore;
  config: Config;
  budget: TimeBudget;
  /** Reference clan files used only when fewer than 4 real teams are registered. */
  references: { name: string; file: string }[];
  /** How many games run side by side inside a round. */
  parallel: number;
  /** Milliseconds between rounds. 0 disables automatic scheduling (manual trigger only). */
  intervalMs: number;
  /** Base seed for deterministic map/matchmaking generation across rounds. */
  seedBase: number;
  /** Optional hook called whenever a round finishes (for logging). */
  onRoundComplete?: (round: RoundSummary) => void;
  /** Optional hook called on unexpected scheduler error. */
  onError?: (error: unknown) => void;
};

type PlayedGame = {
  summary: GameSummary;
  replay: Replay;
  feedback: ClanFeedback[];
  turnTimesBySeat: number[][];
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function percentile(values: number[], share: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return round2(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]);
}

function pickFeaturedGame(played: PlayedGame[]): string | null {
  if (played.length === 0) return null;
  let bestId = played[0].summary.id;
  let bestScore = -Infinity;
  for (const game of played) {
    const knockouts = game.feedback.reduce((sum, c) => sum + c.fights.knockoutsTaken, 0);
    const delivered = game.feedback.reduce((sum, c) => sum + c.economy.delivered, 0);
    const sorted = [...game.summary.stashes].sort((a, b) => b - a);
    const gap = sorted.length >= 2 ? sorted[0] - sorted[1] : 0;
    const closeness = Math.max(0, 20 - gap);
    const realTeams = game.summary.referenceSeats.filter((r) => !r).length;
    const score = realTeams * 50 + knockouts * 3 + delivered + closeness;
    if (score > bestScore) {
      bestScore = score;
      bestId = game.summary.id;
    }
  }
  return bestId;
}

function aggregateTeams(played: PlayedGame[]): TeamRoundSummary[] {
  type Bucket = {
    team: string;
    version: number;
    isReference: boolean;
    entries: {
      game: GameSummary;
      seat: number;
      fb: ClanFeedback;
      times: number[];
    }[];
  };

  const buckets = new Map<string, Bucket>();
  for (const game of played) {
    game.summary.teams.forEach((team, seat) => {
      const existing = buckets.get(team) ?? {
        team,
        version: game.summary.versions[seat],
        isReference: game.summary.referenceSeats[seat],
        entries: [],
      };
      existing.entries.push({
        game: game.summary,
        seat,
        fb: game.feedback[seat],
        times: game.turnTimesBySeat[seat],
      });
      buckets.set(team, existing);
    });
  }

  const summaries: TeamRoundSummary[] = [];
  for (const bucket of buckets.values()) {
    const economy = { pickedUp: 0, delivered: 0, dropped: 0, droppedOnKnockout: 0, recruits: 0 };
    const failedMoves = { wall: 0, burrow: 0, own: 0, enemy: 0, helpers: 0 };
    const fights = { hitsGiven: 0, hitsTaken: 0, knockoutsGiven: 0, knockoutsTaken: 0 };
    const ignoredOrders = { unknownGnome: 0, invalidAction: 0 };
    const turns = { ok: 0, invalid: 0, timeout: 0, crash: 0, outOfTime: 0 };
    let gnomeTurns = 0;
    let idleGnomeTurns = 0;
    let points = 0;
    let stashSum = 0;
    const allTimes: number[] = [];

    const games = bucket.entries.map(({ game, seat, fb, times }) => {
      points += fb.points;
      stashSum += fb.stash;
      economy.pickedUp += fb.economy.pickedUp;
      economy.delivered += fb.economy.delivered;
      economy.dropped += fb.economy.dropped;
      economy.droppedOnKnockout += fb.economy.droppedOnKnockout;
      economy.recruits += fb.economy.recruits;
      gnomeTurns += fb.movement.gnomeTurns;
      idleGnomeTurns += fb.movement.idleGnomeTurns;
      failedMoves.wall += fb.movement.failedMoves.wall;
      failedMoves.burrow += fb.movement.failedMoves.burrow;
      failedMoves.own += fb.movement.failedMoves.own;
      failedMoves.enemy += fb.movement.failedMoves.enemy;
      // Missing in feedback from before giant underpants.
      failedMoves.helpers += fb.movement.failedMoves.helpers ?? 0;
      fights.hitsGiven += fb.fights.hitsGiven;
      fights.hitsTaken += fb.fights.hitsTaken;
      fights.knockoutsGiven += fb.fights.knockoutsGiven;
      fights.knockoutsTaken += fb.fights.knockoutsTaken;
      ignoredOrders.unknownGnome += fb.ignoredOrders.unknownGnome;
      ignoredOrders.invalidAction += fb.ignoredOrders.invalidAction;
      turns.ok += fb.turns.ok;
      turns.invalid += fb.turns.invalid;
      turns.timeout += fb.turns.timeout;
      turns.crash += fb.turns.crash;
      turns.outOfTime += fb.turns.outOfTime;
      for (const t of times) allTimes.push(t);

      return {
        gameId: game.id,
        seed: game.seed,
        seat,
        stash: fb.stash,
        points: fb.points,
        opponents: game.teams.filter((_, i) => i !== seat),
      };
    });

    const gamesPlayed = bucket.entries.length;
    summaries.push({
      team: bucket.team,
      version: bucket.version,
      isReference: bucket.isReference,
      gamesPlayed,
      points: round2(points),
      avgPoints: gamesPlayed > 0 ? round2(points / gamesPlayed) : 0,
      avgStash: gamesPlayed > 0 ? round2(stashSum / gamesPlayed) : 0,
      economy,
      movement: {
        gnomeTurns,
        idleGnomeTurns,
        idleRate: gnomeTurns > 0 ? round2(idleGnomeTurns / gnomeTurns) : 0,
        failedMoves,
      },
      fights,
      ignoredOrders,
      timing: {
        p50: percentile(allTimes, 0.5),
        p95: percentile(allTimes, 0.95),
        max: percentile(allTimes, 1),
      },
      turns,
      games,
    });
  }

  summaries.sort((a, b) =>
    Number(a.isReference) - Number(b.isReference) ||
    b.points - a.points ||
    b.avgStash - a.avgStash ||
    a.team.localeCompare(b.team)
  );
  return summaries;
}

export class RoundCoordinator {
  readonly #options: RoundCoordinatorOptions;
  #inFlight: Promise<RoundSummary | null> | null = null;
  #frozen = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #nextRoundAt: number | null = null;
  #stopped = false;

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

  async #executeRound(): Promise<RoundSummary | null> {
    const { store, config, budget, references, parallel, seedBase } = this.#options;
    const snapshots = store.snapshotActiveClans();
    if (snapshots.length === 0) return null;

    const roundNumber = store.currentRound + 1;
    const startedAt = new Date().toISOString();
    const roundStartMs = performance.now();

    const realEntrants: MatchEntrant[] = snapshots.map((s) => ({
      name: s.team,
      file: s.filePath,
      version: s.version,
      isReference: false,
    }));
    const refEntrants: MatchEntrant[] = references.map((r) => ({
      name: r.name,
      file: r.file,
      version: 0,
      isReference: true,
    }));

    const schedule = scheduleRound(realEntrants, refEntrants, roundNumber, seedBase, config.clans);
    const played: PlayedGame[] = new Array(schedule.length);

    let cursor = 0;
    const worker = async () => {
      while (cursor < schedule.length) {
        const index = cursor++;
        const game = schedule[index];
        const gameId = `r${roundNumber}-g${index + 1}`;
        played[index] = await this.#playScheduledGame(gameId, roundNumber, game, config, budget);
      }
    };
    const workerCount = Math.max(1, Math.min(parallel, schedule.length));
    await Promise.all(Array.from({ length: workerCount }, worker));

    const summary: RoundSummary = {
      round: roundNumber,
      carryCap: config.carryCap,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - roundStartMs),
      featuredGameId: pickFeaturedGame(played),
      games: played.map((p) => p.summary),
      teams: aggregateTeams(played),
    };

    await store.saveRound(summary);
    this.#options.onRoundComplete?.(summary);
    return summary;
  }

  async #playScheduledGame(
    gameId: string,
    round: number,
    scheduled: ScheduledGame,
    config: Config,
    budget: TimeBudget,
  ): Promise<PlayedGame> {
    const started = performance.now();
    const map = generateMap(scheduled.seed, config);
    const teams = scheduled.entrants.map((e) => e.name);
    const versions = scheduled.entrants.map((e) => e.version);
    const referenceSeats = scheduled.entrants.map((e) => e.isReference);

    const players = await Promise.all(
      scheduled.entrants.map((e) => ClanRunner.start(e.file, { seed: scheduled.seed, budget })),
    );
    try {
      const replay = await playGame(
        { seed: scheduled.seed, config, budget, map, teams },
        players,
      );
      const frames = replayFrames(replay);
      const clansFeedback = feedback(replay, frames);
      const wallMs = Math.round(performance.now() - started);

      const summary: GameSummary = {
        id: gameId,
        round,
        seed: scheduled.seed,
        carryCap: config.carryCap,
        teams,
        referenceSeats,
        versions,
        stashes: clansFeedback.map((c) => c.stash),
        points: clansFeedback.map((c) => c.points),
        wallMs,
      };
      const feedbackDoc: GameFeedbackDocument = {
        gameId,
        round,
        seed: scheduled.seed,
        carryCap: config.carryCap,
        teams,
        versions,
        clans: clansFeedback,
      };
      await this.#options.store.saveGame(summary, replay, feedbackDoc);

      const turnTimesBySeat = teams.map((_, seat) =>
        replay.turns
          .filter((turn) => turn[seat].status !== "out-of-time")
          .map((turn) => turn[seat].ms)
      );

      return { summary, replay, feedback: clansFeedback, turnTimesBySeat };
    } finally {
      await Promise.all(players.map((p) => p.close()));
    }
  }
}
