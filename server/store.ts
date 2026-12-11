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
  #ledgers = new Map<string, TeamLedger>();
  #rounds: RoundSummary[] = [];
  #games = new Map<string, GameSummary>();

  private constructor(dataDir: string, starterSource: string, starterSha: string) {
    this.dataDir = dataDir;
    this.#starterSource = starterSource;
    this.#starterSha = starterSha;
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
  ): Promise<ServerStore> {
    await Deno.mkdir(`${dataDir}/submissions`, { recursive: true });
    await Deno.mkdir(`${dataDir}/rounds`, { recursive: true });
    await Deno.mkdir(`${dataDir}/games`, { recursive: true });

    const starterSource = await Deno.readTextFile(starterPath);
    const starterSha = await sha256Hex(starterSource);
    const store = new ServerStore(dataDir, starterSource, starterSha);

    await store.#loadRounds();
    await store.#loadRememberedTeams();
    // After the remembered teams, so a configured team's token wins.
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

  /** Persists a finished round summary and appends it to memory. */
  async saveRound(round: RoundSummary): Promise<void> {
    await atomicWrite(
      `${this.dataDir}/rounds/${round.round}/round.json`,
      JSON.stringify(round, null, 2),
    );
    this.#rounds.push(round);
    for (const g of round.games) this.#games.set(g.id, g);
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
    if (!isValidGameId(gameId) || !this.#games.has(gameId)) return null;
    try {
      return JSON.parse(
        await Deno.readTextFile(`${this.dataDir}/games/${gameId}.replay.json`),
      ) as Replay;
    } catch {
      return null;
    }
  }

  async readGameFeedback(gameId: string): Promise<GameFeedbackDocument | null> {
    if (!isValidGameId(gameId) || !this.#games.has(gameId)) return null;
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
