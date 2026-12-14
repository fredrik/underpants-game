// Filesystem-backed store for teams, versioned clan uploads, rounds, and games.
//
// Everything lives under `dataDir` as plain TypeScript and JSON files written
// atomically (temp file + rename), so a restart mid-event loses nothing and
// every replay works directly with `deno task view`.
//
// Teams come from two places. Those given at startup are registered again on
// every start, so the startup configuration stays the source of truth for
// them. Those added while the server runs, by the admin or by the team itself,
// are remembered in `registered-teams.json`, as a hash of the token and never
// the token itself.

import type { Replay } from "../engine/types.ts";
import type {
  ArchiveEntry,
  GameFeedbackDocument,
  GameSummary,
  PreflightResult,
  RoundSummary,
  StoredSubmission,
  TeamConfig,
  TeamLedger,
  TeamSubmissionMeta,
} from "./types.ts";

const TEAM_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const GAME_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** The teams added while the server runs, as kept in `registered-teams.json`. */
type RememberedTeams = {
  version: 1;
  teams: Record<string, { tokenHash: string }>;
};

/** Who is on which team, as kept in `members.json`: a person's login email to their team. */
type RememberedMembers = {
  version: 1;
  members: Record<string, string>;
};

/** A team is a handful of people. The cap keeps a stolen token from filling the disk. */
export const MAX_TEAM_MEMBERS = 12;

// Longer than any real address (RFC 5321 caps a path at 256).
const MAX_EMAIL_LENGTH = 320;
const EMAIL_RE = /^[^\s@<>"'`]+@[^\s@<>"'`]+\.[^\s@<>"'`]+$/;

/**
 * An email address as the members list keeps it: trimmed and in lower case,
 * since a login may spell it either way. Null if it is not an address.
 */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_RE.test(email) ? email : null;
}

export function isValidTeamName(name: string): boolean {
  return TEAM_NAME_RE.test(name);
}

export function isValidGameId(id: string): boolean {
  return GAME_ID_RE.test(id);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time equality over two fixed-length hex digests. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function atomicWrite(path: string, content: string): Promise<void> {
  const slash = path.lastIndexOf("/");
  if (slash > 0) await Deno.mkdir(path.slice(0, slash), { recursive: true });
  const tmp = `${path}.tmp.${crypto.randomUUID()}`;
  await Deno.writeTextFile(tmp, content);
  await Deno.rename(tmp, path);
}

function publicMeta(sub: StoredSubmission): TeamSubmissionMeta {
  return {
    version: sub.version,
    sha256: sub.sha256,
    bytes: sub.bytes,
    uploadedAt: sub.uploadedAt,
    preflight: sub.preflight,
  };
}

/** Rounds of archive files, replays and per-game feedback kept by default. */
export const DEFAULT_RETAIN_ROUNDS = 10;

export type StoreOptions = {
  /**
   * How many of the latest rounds keep their archive files, replays and
   * per-game feedback. Older ones are deleted after each round. The backlog
   * (round 0) is always kept, and so are the round summaries the ladder needs.
   */
  retainRounds?: number;
};

type ArchiveIndex = {
  nextSeq: number;
  entries: ArchiveEntry[];
  /**
   * Cursors of games taken back because their round or backlog never finished.
   * They were not expired, so a reader who never saw them missed nothing.
   * Missing in indexes from before it.
   */
  withdrawn?: number[];
};

/** A game file's name: its round, then the rest of its id. */
const GAME_FILE_RE = /^r([0-9]+)-[a-zA-Z0-9_-]+\.(?:replay|feedback)\.json$/;

export type ActiveClanSnapshot = {
  team: string;
  version: number;
  filePath: string;
};

export class ServerStore {
  readonly dataDir: string;
  #starterSource: string;
  #starterSha: string;
  #tokenHashes = new Map<string, string>(); // team -> sha256(token)
  #remembered = new Map<string, string>(); // team added while running -> sha256(token)
  #rememberedWrite: Promise<void> = Promise.resolve();
  #claiming = new Set<string>(); // names being registered by claimTeam right now
  #members = new Map<string, string>(); // a person's email -> their team
  #membersWrite: Promise<void> = Promise.resolve();
  #ledgers = new Map<string, TeamLedger>();
  #rounds: RoundSummary[] = [];
  #games = new Map<string, GameSummary>();
  #backlog: GameSummary[] | null = null;
  #nextGame = 1;
  #nextRound = 1;
  #archive: ArchiveEntry[] = [];
  #nextSeq = 1;
  #withdrawn: number[] = [];
  /** Writes of the small shared index files, one after another so none is lost. */
  #writes: Promise<void> = Promise.resolve();
  readonly retainRounds: number;

  private constructor(
    dataDir: string,
    starterSource: string,
    starterSha: string,
    retainRounds: number,
  ) {
    this.dataDir = dataDir;
    this.#starterSource = starterSource;
    this.#starterSha = starterSha;
    this.retainRounds = retainRounds;
  }

  /**
   * Opens `dataDir`, reloads any existing rounds and submissions, brings back
   * the teams added while the server ran, and ensures every configured team
   * has at least v0 (the starter clan) ready to play.
   */
  static async open(
    dataDir: string,
    teams: TeamConfig[],
    starterPath: string,
    options: StoreOptions = {},
  ): Promise<ServerStore> {
    await Deno.mkdir(`${dataDir}/submissions`, { recursive: true });
    await Deno.mkdir(`${dataDir}/rounds`, { recursive: true });
    await Deno.mkdir(`${dataDir}/games`, { recursive: true });
    await Deno.mkdir(`${dataDir}/archive`, { recursive: true });

    const starterSource = await Deno.readTextFile(starterPath);
    const starterSha = await sha256Hex(starterSource);
    const retain = Math.max(1, Math.floor(options.retainRounds ?? DEFAULT_RETAIN_ROUNDS));
    const store = new ServerStore(dataDir, starterSource, starterSha, retain);

    await store.#loadRounds();
    await store.#loadRememberedTeams();
    await store.#loadMembers();
    // After the remembered teams, so a configured team's token wins.
    await store.#loadBacklog();
    await store.#loadCounters();
    await store.#loadArchive();
    await store.#discardUnfinishedRounds();
    await store.#prune(0);
    for (const team of teams) {
      await store.registerTeam(team);
    }
    return store;
  }

  get #rememberedPath(): string {
    return `${this.dataDir}/registered-teams.json`;
  }

  async #loadRememberedTeams(): Promise<void> {
    let text: string;
    try {
      text = await Deno.readTextFile(this.#rememberedPath);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return;
      throw e;
    }
    // A file that cannot be read as teams stops the server. Starting without
    // the teams would look like a server that works and has forgotten everyone.
    let raw: RememberedTeams;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`${this.#rememberedPath} is not valid JSON: ${e}`);
    }
    for (const [name, entry] of Object.entries(raw?.teams ?? {})) {
      if (!isValidTeamName(name) || !SHA256_HEX_RE.test(entry?.tokenHash ?? "")) {
        throw new Error(`${this.#rememberedPath} has an invalid entry for team "${name}"`);
      }
      this.#remembered.set(name, entry.tokenHash);
      this.#tokenHashes.set(name, entry.tokenHash);
      await this.#loadOrSeedLedger(name);
    }
  }

  /**
   * Writes the remembered teams as they stand when the write starts. Writes
   * queue up behind each other: two at once could finish in the wrong order
   * and leave the older list in the file, without the newest team.
   */
  #saveRememberedTeams(): Promise<void> {
    const write = this.#rememberedWrite.then(async () => {
      const doc: RememberedTeams = { version: 1, teams: {} };
      for (const name of [...this.#remembered.keys()].sort()) {
        doc.teams[name] = { tokenHash: this.#remembered.get(name)! };
      }
      await atomicWrite(this.#rememberedPath, JSON.stringify(doc, null, 2) + "\n");
    });
    this.#rememberedWrite = write.catch(() => {});
    return write;
  }

  get #membersPath(): string {
    return `${this.dataDir}/members.json`;
  }

  async #loadMembers(): Promise<void> {
    let text: string;
    try {
      text = await Deno.readTextFile(this.#membersPath);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return;
      throw e;
    }
    // As with the teams: a file that cannot be read stops the server, so that
    // it does not start as one that has forgotten who is on which team.
    let raw: RememberedMembers;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`${this.#membersPath} is not valid JSON: ${e}`);
    }
    for (const [email, team] of Object.entries(raw?.members ?? {})) {
      if (normalizeEmail(email) !== email || typeof team !== "string" || !isValidTeamName(team)) {
        throw new Error(`${this.#membersPath} has an invalid entry for "${email}"`);
      }
      this.#members.set(email, team);
    }
  }

  /** Writes the members as they stand when the write starts, one write after another. */
  #saveMembers(): Promise<void> {
    const write = this.#membersWrite.then(async () => {
      const doc: RememberedMembers = { version: 1, members: {} };
      for (const email of [...this.#members.keys()].sort()) {
        doc.members[email] = this.#members.get(email)!;
      }
      await atomicWrite(this.#membersPath, JSON.stringify(doc, null, 2) + "\n");
    });
    this.#membersWrite = write.catch(() => {});
    return write;
  }

  /** The team a person is on, by their normalized email, or null. */
  teamOfMember(email: string): string | null {
    const team = this.#members.get(email);
    return team !== undefined && this.hasTeam(team) ? team : null;
  }

  /** A team's members, by email, in alphabetical order. */
  membersOf(team: string): string[] {
    return [...this.#members].filter(([, t]) => t === team).map(([email]) => email).sort();
  }

  /**
   * Puts a person on a team. A person is on one team at a time. With `move`,
   * someone on another team leaves it, and `movedFrom` names that team;
   * without it the answer is `elsewhere` and nothing changes. Answers `full`
   * if the team already has `MAX_TEAM_MEMBERS` people.
   */
  async addMember(
    team: string,
    email: string,
    options: { move?: boolean } = {},
  ): Promise<{ added: boolean; movedFrom: string | null } | "full" | "elsewhere"> {
    const before = this.teamOfMember(email);
    if (before === team) return { added: false, movedFrom: null };
    if (before !== null && !options.move) return "elsewhere";
    if (this.membersOf(team).length >= MAX_TEAM_MEMBERS) return "full";
    this.#members.set(email, team);
    await this.#saveMembers();
    return { added: true, movedFrom: before };
  }

  /** Takes a person off a team. False if they were not on it. */
  async removeMember(team: string, email: string): Promise<boolean> {
    if (this.#members.get(email) !== team) return false;
    this.#members.delete(email);
    await this.#saveMembers();
    return true;
  }

  async #loadRounds(): Promise<void> {
    const roundsDir = `${this.dataDir}/rounds`;
    const found: RoundSummary[] = [];
    for await (const entry of Deno.readDir(roundsDir)) {
      if (!entry.isDirectory) continue;
      const num = Number(entry.name);
      if (!Number.isInteger(num) || num <= 0) continue;
      try {
        const text = await Deno.readTextFile(`${roundsDir}/${entry.name}/round.json`);
        const raw = JSON.parse(text) as RoundSummary;
        const carryCap = raw.carryCap ?? 1;
        const summary: RoundSummary = {
          ...raw,
          carryCap,
          games: raw.games.map((g) => ({ ...g, carryCap: g.carryCap ?? carryCap })),
          // Rounds from before the thinner feedback carry more per team; keep what the ladder needs.
          teams: raw.teams.map((t) => ({
            team: t.team,
            version: t.version,
            isReference: t.isReference,
            gamesPlayed: t.gamesPlayed,
            points: t.points,
            avgPoints: t.avgPoints,
            avgStash: t.avgStash,
          })),
        };
        found.push(summary);
      } catch {
        // Ignore an incomplete round directory left by an abrupt kill.
      }
    }
    found.sort((a, b) => a.round - b.round);
    this.#rounds = found;
    this.#games.clear();
    for (const round of found) {
      for (const game of round.games) {
        this.#games.set(game.id, game);
      }
    }
  }

  async #loadBacklog(): Promise<void> {
    try {
      const raw = JSON.parse(await Deno.readTextFile(`${this.dataDir}/backlog.json`)) as {
        games: GameSummary[];
      };
      this.#backlog = raw.games;
      for (const game of raw.games) this.#games.set(game.id, game);
    } catch {
      this.#backlog = null;
    }
  }

  async #loadCounters(): Promise<void> {
    let next = 1;
    let nextRound = 1;
    try {
      const raw = JSON.parse(await Deno.readTextFile(`${this.dataDir}/counters.json`));
      if (Number.isInteger(raw?.nextGame) && raw.nextGame > 0) next = raw.nextGame;
      if (Number.isInteger(raw?.nextRound) && raw.nextRound > 0) nextRound = raw.nextRound;
    } catch {
      // A fresh data directory: games and rounds count from 1.
    }
    // Never hand out a number a known game or round already has.
    for (const game of this.#games.values()) {
      if (game.game !== undefined && game.game >= next) next = game.game + 1;
    }
    this.#nextGame = next;
    this.#nextRound = Math.max(nextRound, this.currentRound + 1);
  }

  #saveCounters(): Promise<void> {
    const counters = { nextGame: this.#nextGame, nextRound: this.#nextRound };
    return this.#serialized(() =>
      atomicWrite(`${this.dataDir}/counters.json`, JSON.stringify(counters))
    );
  }

  async #loadArchive(): Promise<void> {
    try {
      const raw = JSON.parse(
        await Deno.readTextFile(`${this.dataDir}/archive/index.json`),
      ) as ArchiveIndex;
      this.#archive = raw.entries;
      this.#nextSeq = raw.nextSeq;
      this.#withdrawn = raw.withdrawn ?? [];
    } catch {
      this.#archive = [];
      this.#nextSeq = 1;
      this.#withdrawn = [];
    }
    for (const entry of this.#archive) {
      if (entry.seq >= this.#nextSeq) this.#nextSeq = entry.seq + 1;
      // A round with games in the archive was started, finished or not.
      if (entry.round >= this.#nextRound) this.#nextRound = entry.round + 1;
    }
  }

  /**
   * Takes back whatever a round that was cut short left behind: its games in
   * the archive and their replays and feedback. The round never finished, so it
   * has no summary and its games count for nothing. Its number is not used
   * again: a reader may already hold one of its games, served as immutable, and
   * the next round's games must not come under the same ids.
   */
  async #discardUnfinishedRounds(): Promise<void> {
    const current = this.currentRound;
    const ids = new Set<string>();
    for (const entry of this.#archive) {
      if (entry.round > current) ids.add(entry.id);
    }
    // A game killed between its replay and its archive entry left only files.
    for await (const file of Deno.readDir(`${this.dataDir}/games`)) {
      const match = GAME_FILE_RE.exec(file.name);
      if (!match) continue;
      const round = Number(match[1]);
      if (round > current) {
        ids.add(file.name.replace(/\.(?:replay|feedback)\.json$/, ""));
        if (round >= this.#nextRound) this.#nextRound = round + 1;
      }
    }
    if (ids.size === 0) return;
    await this.#deleteGames(ids, { withdraw: true });
    await this.#saveCounters();
  }

  /** Runs writes of shared files one after another, in the order they were asked for. */
  #serialized(write: () => Promise<void>): Promise<void> {
    const next = this.#writes.then(write, write);
    this.#writes = next.catch(() => {});
    return next;
  }

  #saveArchiveIndex(): Promise<void> {
    return this.#serialized(() =>
      atomicWrite(
        `${this.dataDir}/archive/index.json`,
        JSON.stringify(
          {
            nextSeq: this.#nextSeq,
            entries: this.#archive,
            withdrawn: this.#withdrawn,
          } satisfies ArchiveIndex,
        ),
      )
    );
  }

  /**
   * Reserves `count` consecutive game numbers and returns the first. Numbers
   * count up over the whole event and are never handed out twice.
   */
  async reserveGameNumbers(count: number): Promise<number> {
    const first = this.#nextGame;
    this.#nextGame += count;
    await this.#saveCounters();
    return first;
  }

  /** The number the next game will get. */
  get nextGameNumber(): number {
    return this.#nextGame;
  }

  /**
   * Reserves the number of the round about to be played. Numbers are never
   * handed out twice, so a round cut short by a restart leaves a gap.
   */
  async reserveRoundNumber(): Promise<number> {
    const round = this.#nextRound++;
    await this.#saveCounters();
    return round;
  }

  /** The number the next round to start will get. */
  get nextRoundNumber(): number {
    return this.#nextRound;
  }

  /**
   * Registers a team, or updates its token, and seeds v0 if it is new. With
   * `remember` the team is written to the data directory and comes back after
   * a restart; the admin API and `claimTeam` pass it. Teams given at startup
   * do not need it, since they are given again on the next start.
   */
  async registerTeam(config: TeamConfig, options: { remember?: boolean } = {}): Promise<void> {
    if (!isValidTeamName(config.name)) {
      throw new Error(
        `invalid team name "${config.name}": use 1-32 lowercase letters, digits, - or _`,
      );
    }
    if (!config.token || config.token.length < 4) {
      throw new Error(`team "${config.name}" needs a token of at least 4 characters`);
    }
    const tokenHash = await sha256Hex(config.token);
    await this.#loadOrSeedLedger(config.name);
    this.#tokenHashes.set(config.name, tokenHash);
    if (options.remember) {
      this.#remembered.set(config.name, tokenHash);
      await this.#saveRememberedTeams();
    }
  }

  /**
   * Registers and remembers a new team for a team that asks for a name itself.
   * The name is checked and claimed in one step, so of two requests for the
   * same name at the same moment only one gets it. Answers `taken` if the name
   * is in use and `full` if the server already has `maxTeams` teams.
   */
  async claimTeam(config: TeamConfig, maxTeams: number): Promise<"claimed" | "taken" | "full"> {
    const { name } = config;
    if (this.#ledgers.has(name) || this.#claiming.has(name)) return "taken";
    const teams = new Set([...this.#ledgers.keys(), ...this.#claiming]).size;
    if (teams >= maxTeams) return "full";
    this.#claiming.add(name);
    try {
      // Uploads left by a team that is no longer registered are still that
      // team's private source. A newcomer must not get them with the name.
      if (await this.#hasSubmissions(name)) return "taken";
      await this.registerTeam(config, { remember: true });
      return "claimed";
    } finally {
      this.#claiming.delete(name);
    }
  }

  async #hasSubmissions(name: string): Promise<boolean> {
    try {
      await Deno.stat(`${this.dataDir}/submissions/${name}`);
      return true;
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return false;
      throw e;
    }
  }

  /** Reads a team's uploads from the data directory, or seeds v0 if it has none. */
  async #loadOrSeedLedger(name: string): Promise<void> {
    const metaPath = `${this.dataDir}/submissions/${name}/meta.json`;
    try {
      const existing = JSON.parse(await Deno.readTextFile(metaPath)) as TeamLedger;
      this.#ledgers.set(name, existing);
      return;
    } catch {
      // First time seeing this team: seed v0 with the starter clan.
    }

    const file = "v0.ts";
    const filePath = `${this.dataDir}/submissions/${name}/${file}`;
    await atomicWrite(filePath, this.#starterSource);
    const v0: StoredSubmission = {
      version: 0,
      sha256: this.#starterSha,
      bytes: new TextEncoder().encode(this.#starterSource).byteLength,
      uploadedAt: new Date().toISOString(),
      file,
      preflight: { ok: true, status: "ok", ms: 0 },
    };
    const ledger: TeamLedger = {
      team: name,
      activeVersion: 0,
      history: [v0],
    };
    await atomicWrite(metaPath, JSON.stringify(ledger, null, 2));
    this.#ledgers.set(name, ledger);
  }

  /** Resolves a bearer token to a team name using constant-time digest comparison. */
  async authenticateTeam(token: string): Promise<string | null> {
    const hash = await sha256Hex(token);
    let matched: string | null = null;
    for (const [team, expected] of this.#tokenHashes) {
      if (constantTimeEqual(hash, expected)) matched = team;
    }
    return matched;
  }

  hasTeam(name: string): boolean {
    return this.#ledgers.has(name);
  }

  teamNames(): string[] {
    return [...this.#ledgers.keys()].sort();
  }

  /** Team summary needed by the ladder (never includes tokens or file paths). */
  ladderTeams(): { name: string; activeVersion: number; lastUploadAt: string }[] {
    return this.teamNames().map((name) => {
      const ledger = this.#ledgers.get(name)!;
      const active = ledger.history.find((s) => s.version === ledger.activeVersion) ??
        ledger.history[ledger.history.length - 1];
      return {
        name,
        activeVersion: ledger.activeVersion,
        lastUploadAt: active.uploadedAt,
      };
    });
  }

  /** Snapshots every team's currently active clan file path for a round. */
  snapshotActiveClans(): ActiveClanSnapshot[] {
    return this.teamNames().map((team) => {
      const ledger = this.#ledgers.get(team)!;
      const active = ledger.history.find((s) => s.version === ledger.activeVersion) ??
        ledger.history[ledger.history.length - 1];
      return {
        team,
        version: active.version,
        filePath: `${this.dataDir}/submissions/${team}/${active.file}`,
      };
    });
  }

  /** Saves a validated clan upload as the next version and activates it. */
  async saveSubmission(
    team: string,
    source: string,
    preflight: PreflightResult,
  ): Promise<TeamSubmissionMeta> {
    const ledger = this.#ledgers.get(team);
    if (!ledger) throw new Error(`unknown team ${team}`);

    const version = (ledger.history[ledger.history.length - 1]?.version ?? 0) + 1;
    const file = `v${version}.ts`;
    const dir = `${this.dataDir}/submissions/${team}`;
    await atomicWrite(`${dir}/${file}`, source);

    const record: StoredSubmission = {
      version,
      sha256: await sha256Hex(source),
      bytes: new TextEncoder().encode(source).byteLength,
      uploadedAt: new Date().toISOString(),
      file,
      preflight,
    };
    ledger.history.push(record);
    ledger.activeVersion = version;
    await atomicWrite(`${dir}/meta.json`, JSON.stringify(ledger, null, 2));
    return publicMeta(record);
  }

  /** Returns the authenticated team's active submission and version history (never file paths). */
  teamSubmissions(
    team: string,
  ): { active: TeamSubmissionMeta; history: TeamSubmissionMeta[] } | null {
    const ledger = this.#ledgers.get(team);
    if (!ledger) return null;
    const active = ledger.history.find((s) => s.version === ledger.activeVersion) ??
      ledger.history[ledger.history.length - 1];
    return {
      active: publicMeta(active),
      history: ledger.history.map(publicMeta),
    };
  }

  /** Reads the authenticated team's own active clan source code. */
  async readOwnClanSource(team: string): Promise<string | null> {
    const ledger = this.#ledgers.get(team);
    if (!ledger) return null;
    const active = ledger.history.find((s) => s.version === ledger.activeVersion) ??
      ledger.history[ledger.history.length - 1];
    return await Deno.readTextFile(`${this.dataDir}/submissions/${team}/${active.file}`);
  }

  /** Writes a temp file for sandboxed preflight outside the team's active submissions. */
  async withTempClanFile<T>(source: string, fn: (path: string) => Promise<T>): Promise<T> {
    const dir = `${this.dataDir}/preflight`;
    await Deno.mkdir(dir, { recursive: true });
    const path = `${dir}/${crypto.randomUUID()}.ts`;
    await Deno.writeTextFile(path, source);
    try {
      return await fn(path);
    } finally {
      await Deno.remove(path).catch(() => {});
    }
  }

  /** Persists a finished game's replay and precomputed feedback. */
  async saveGame(
    summary: GameSummary,
    replay: Replay,
    feedbackDoc: GameFeedbackDocument,
  ): Promise<void> {
    await atomicWrite(`${this.dataDir}/games/${summary.id}.replay.json`, JSON.stringify(replay));
    await atomicWrite(
      `${this.dataDir}/games/${summary.id}.feedback.json`,
      JSON.stringify(feedbackDoc),
    );
    this.#games.set(summary.id, summary);
  }

  /**
   * Publishes a finished game in the event archive: its NDJSON file, its
   * roster, and an entry at the end of the listing.
   */
  async saveArchive(
    summary: GameSummary,
    ndjson: string,
    roster: unknown,
  ): Promise<ArchiveEntry> {
    await atomicWrite(`${this.dataDir}/archive/${summary.id}.ndjson`, ndjson);
    await atomicWrite(`${this.dataDir}/archive/${summary.id}.roster.json`, JSON.stringify(roster));
    const entry: ArchiveEntry = {
      seq: this.#nextSeq++,
      id: summary.id,
      game: summary.game ?? 0,
      round: summary.round,
      finishedAt: new Date().toISOString(),
    };
    this.#archive.push(entry);
    this.#games.set(summary.id, summary);
    await this.#saveArchiveIndex();
    return entry;
  }

  /** Archive entries after the cursor `after` (a `seq`), at most `limit` of them, oldest first. */
  listArchive(
    after: number,
    limit: number,
  ): { entries: ArchiveEntry[]; more: boolean; missed: number } {
    const rest = this.#archive.filter((e) => e.seq > after);
    const entries = rest.slice(0, limit);
    // Cursors count up by one per game, so every cursor up to the last one
    // returned that is not in the index is a game that expired before it was
    // fetched, unless it was withdrawn: a backlog or round cut short by a
    // restart, which a reader has not missed.
    const end = entries.length > 0 ? entries[entries.length - 1].seq : this.#nextSeq - 1;
    const withdrawn = this.#withdrawn.filter((seq) => seq > after && seq <= end).length;
    const missed = Math.max(0, end - after - entries.length - withdrawn);
    return { entries, more: rest.length > limit, missed };
  }

  /** How many games the archive holds right now. */
  get archiveSize(): number {
    return this.#archive.length;
  }

  async readArchiveLines(gameId: string): Promise<string | null> {
    if (!this.#archive.some((e) => e.id === gameId)) return null;
    try {
      return await Deno.readTextFile(`${this.dataDir}/archive/${gameId}.ndjson`);
    } catch {
      return null;
    }
  }

  async readArchiveRoster(gameId: string): Promise<unknown | null> {
    if (!this.#archive.some((e) => e.id === gameId)) return null;
    try {
      return JSON.parse(await Deno.readTextFile(`${this.dataDir}/archive/${gameId}.roster.json`));
    } catch {
      return null;
    }
  }

  /** True once the backlog has been played in full. */
  get hasBacklog(): boolean {
    return this.#backlog !== null;
  }

  backlogGames(): GameSummary[] {
    return [...(this.#backlog ?? [])];
  }

  /** Records the backlog as played in full. Its games were saved one by one with `saveGame`. */
  async saveBacklog(games: GameSummary[]): Promise<void> {
    await atomicWrite(`${this.dataDir}/backlog.json`, JSON.stringify({ games }, null, 2));
    this.#backlog = games;
    for (const g of games) this.#games.set(g.id, g);
  }

  /** Deletes whatever a backlog that was cut short left behind, so it can be played again. */
  async discardUnfinishedBacklog(): Promise<void> {
    if (this.#backlog !== null) return;
    const ids = new Set(this.#archive.filter((e) => e.round === 0).map((e) => e.id));
    for (const [id, game] of this.#games) if (game.round === 0) ids.add(id);
    await this.#deleteGames(ids, { withdraw: true });
  }

  /** Persists a finished round summary, appends it to memory, and drops what has expired. */
  async saveRound(round: RoundSummary): Promise<void> {
    await atomicWrite(
      `${this.dataDir}/rounds/${round.round}/round.json`,
      JSON.stringify(round, null, 2),
    );
    this.#rounds.push(round);
    for (const g of round.games) this.#games.set(g.id, g);
    await this.#prune(round.round - this.retainRounds);
  }

  /** The oldest round whose games are still kept. The backlog is kept regardless. */
  get oldestRetainedRound(): number {
    return Math.max(1, this.currentRound - this.retainRounds + 1);
  }

  /** True for a game that was played but whose files have been deleted. */
  isExpired(gameId: string): boolean {
    const game = this.#games.get(gameId);
    return !!game && game.round > 0 && game.round < this.oldestRetainedRound;
  }

  /** True when round `round` was played but its games' files have been deleted. */
  isRoundExpired(round: number): boolean {
    return round > 0 && round < this.oldestRetainedRound && this.getRound(round) !== null;
  }

  /**
   * Deletes the files of every game in an expired round. With `from` > 0 only
   * rounds from `from` on are looked at, since older ones went earlier.
   */
  async #prune(from: number): Promise<void> {
    const oldest = this.oldestRetainedRound;
    const ids = new Set<string>();
    for (const round of this.#rounds) {
      if (round.round >= oldest || round.round < from) continue;
      for (const game of round.games) ids.add(game.id);
    }
    for (const entry of this.#archive) {
      if (entry.round > 0 && entry.round < oldest) ids.add(entry.id);
    }
    await this.#deleteGames(ids);
  }

  /**
   * Deletes games' files and takes them out of the archive. With `withdraw`
   * their cursors are noted as withdrawn, so the listing does not report them
   * as missed.
   */
  async #deleteGames(ids: Set<string>, options: { withdraw?: boolean } = {}): Promise<void> {
    if (ids.size === 0) return;
    for (const id of ids) {
      for (
        const file of [
          `games/${id}.replay.json`,
          `games/${id}.feedback.json`,
          `archive/${id}.ndjson`,
          `archive/${id}.roster.json`,
        ]
      ) {
        await Deno.remove(`${this.dataDir}/${file}`).catch(() => {});
      }
    }
    const removed = this.#archive.filter((e) => ids.has(e.id));
    if (removed.length === 0) return;
    this.#archive = this.#archive.filter((e) => !ids.has(e.id));
    if (options.withdraw) this.#withdrawn.push(...removed.map((e) => e.seq));
    await this.#saveArchiveIndex();
  }

  get currentRound(): number {
    return this.#rounds.length > 0 ? this.#rounds[this.#rounds.length - 1].round : 0;
  }

  allRounds(): RoundSummary[] {
    return [...this.#rounds];
  }

  getRound(roundNumber: number): RoundSummary | null {
    return this.#rounds.find((r) => r.round === roundNumber) ?? null;
  }

  latestRound(): RoundSummary | null {
    return this.#rounds.length > 0 ? this.#rounds[this.#rounds.length - 1] : null;
  }

  getGameSummary(gameId: string): GameSummary | null {
    if (!isValidGameId(gameId)) return null;
    return this.#games.get(gameId) ?? null;
  }

  async readReplay(gameId: string): Promise<Replay | null> {
    if (!isValidGameId(gameId) || !this.#games.has(gameId) || this.isExpired(gameId)) return null;
    try {
      return JSON.parse(
        await Deno.readTextFile(`${this.dataDir}/games/${gameId}.replay.json`),
      ) as Replay;
    } catch {
      return null;
    }
  }

  async readGameFeedback(gameId: string): Promise<GameFeedbackDocument | null> {
    if (!isValidGameId(gameId) || !this.#games.has(gameId) || this.isExpired(gameId)) return null;
    try {
      const raw = JSON.parse(
        await Deno.readTextFile(`${this.dataDir}/games/${gameId}.feedback.json`),
      ) as GameFeedbackDocument;
      return { ...raw, carryCap: raw.carryCap ?? this.#games.get(gameId)?.carryCap ?? 1 };
    } catch {
      return null;
    }
  }
}
