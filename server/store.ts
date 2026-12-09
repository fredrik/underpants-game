// Filesystem-backed store for teams, versioned clan uploads, rounds, and games.
//
// Everything lives under `dataDir` as plain TypeScript and JSON files written
// atomically (temp file + rename), so a restart mid-event loses nothing and
// every replay works directly with `deno task view`.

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
  #ledgers = new Map<string, TeamLedger>();
  #rounds: RoundSummary[] = [];
  #games = new Map<string, GameSummary>();

  private constructor(dataDir: string, starterSource: string, starterSha: string) {
    this.dataDir = dataDir;
    this.#starterSource = starterSource;
    this.#starterSha = starterSha;
  }

  /**
   * Opens `dataDir`, reloads any existing rounds and submissions, and ensures
   * every configured team has at least v0 (the starter clan) ready to play.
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
    for (const team of teams) {
      await store.registerTeam(team);
    }
    return store;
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

  /** Registers a team (or updates its token on restart) and seeds v0 if new. */
  async registerTeam(config: TeamConfig): Promise<void> {
    if (!isValidTeamName(config.name)) {
      throw new Error(
        `invalid team name "${config.name}": use 1-32 lowercase letters, digits, - or _`,
      );
    }
    if (!config.token || config.token.length < 4) {
      throw new Error(`team "${config.name}" needs a token of at least 4 characters`);
    }
    this.#tokenHashes.set(config.name, await sha256Hex(config.token));

    const metaPath = `${this.dataDir}/submissions/${config.name}/meta.json`;
    try {
      const existing = JSON.parse(await Deno.readTextFile(metaPath)) as TeamLedger;
      this.#ledgers.set(config.name, existing);
      return;
    } catch {
      // First time seeing this team: seed v0 with the starter clan.
    }

    const file = "v0.ts";
    const filePath = `${this.dataDir}/submissions/${config.name}/${file}`;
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
      team: config.name,
      activeVersion: 0,
      history: [v0],
    };
    await atomicWrite(metaPath, JSON.stringify(ledger, null, 2));
    this.#ledgers.set(config.name, ledger);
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
