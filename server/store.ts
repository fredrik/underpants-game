// Filesystem-backed store for teams, clans, versioned clan uploads, rounds and games.
//
// Everything lives under `dataDir` as plain TypeScript and JSON files written
// atomically (temp file + rename), so a restart mid-event loses nothing and
// every replay works directly with `deno task view`.
//
// A team is the people; a clan is what plays. Teams, with their members and
// invitations, are kept in `teams.json`. Each clan has a directory of its own,
// `clans/<id>/`, with its uploads and a `meta.json` that holds its names,
// whether it still plays, and its versions. No clan is ever deleted.
//
// No token is stored. A team's token is an HMAC of its id and a generation
// number, keyed by a secret the server makes in the data directory on first
// start, so the server can show it to the team's members without keeping it.
// Replacing the token bumps the generation. Teams given at startup keep the
// token they are given, until it is replaced.

import type { ClanName, Replay } from "../engine/types.ts";
import type { FinalState } from "./final.ts";
import { firstEventState, parseEventState } from "./phase.ts";
import { memberNames, normalizeEmail, Players, teamNameFrom } from "./players.ts";
import type {
  AdminUpload,
  ArchiveEntry,
  ClanRef,
  ClanRoundSummary,
  EventState,
  GameFeedbackDocument,
  GameSummary,
  Kit,
  KitColours,
  PreflightResult,
  RoundSummary,
  StoredClan,
  StoredSubmission,
  StoredTeam,
  SubmissionMeta,
  TeamConfig,
} from "./types.ts";
import { freeKit, isKit, kitColours, sameKit } from "../viewer/browser/kits.js";

export { normalizeEmail };

const GAME_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A team is a handful of people. The cap keeps a stolen token from filling the disk. */
export const MAX_TEAM_MEMBERS = 12;
/** Open invitations a team can have at once, for the same reason. */
export const MAX_INVITATIONS = 20;
/** The longest display name a clan or a given team name can have, in characters. */
export const MAX_NAME_LENGTH = 32;

/** The house clans that fill empty seats go by names starting with this. */
export const HOUSE_PREFIX = "house";

export function isValidGameId(id: string): boolean {
  return GAME_ID_RE.test(id);
}

export function isUuid(text: string): boolean {
  return UUID_RE.test(text);
}

/**
 * A display name as it is kept: trimmed, with runs of spaces made one, 1 to 32
 * characters, with at least one letter or digit, since it goes on the big
 * screen. Null if it cannot be one.
 */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (name.length === 0 || [...name].length > MAX_NAME_LENGTH) return null;
  if (/[\p{C}]/u.test(name)) return null;
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  return name;
}

/**
 * The dashed name for URLs made from a display name: "Laundry Lords!" gives
 * `laundry-lords`, "Åsa's Gnomes" `asas-gnomes`. Empty if nothing is left.
 */
export function dashedName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[øØ]/g, "o")
    .replace(/[æÆ]/g, "ae")
    .replace(/ß/g, "ss")
    .replace(/[łŁ]/g, "l")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/** Why a dashed name cannot be used, or null if it can. */
export function slugProblem(slug: string): string | null {
  if (!SLUG_RE.test(slug)) return "it needs at least one letter (a to z) or digit";
  if (slug === HOUSE_PREFIX || slug.startsWith(`${HOUSE_PREFIX}-`)) {
    return `names starting with "${HOUSE_PREFIX}" are for the house clans`;
  }
  if (UUID_RE.test(slug)) return "it looks like a clan id";
  return null;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return hex(new Uint8Array(digest));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function atomicWrite(path: string, content: string, mode?: number): Promise<void> {
  const slash = path.lastIndexOf("/");
  if (slash > 0) await Deno.mkdir(path.slice(0, slash), { recursive: true });
  const tmp = `${path}.tmp.${crypto.randomUUID()}`;
  await Deno.writeTextFile(tmp, content, mode === undefined ? undefined : { mode });
  await Deno.rename(tmp, path);
}

function publicMeta(sub: StoredSubmission): SubmissionMeta {
  return {
    version: sub.version,
    sha256: sub.sha256,
    bytes: sub.bytes,
    uploadedAt: sub.uploadedAt,
    models: sub.models ?? [],
    preflight: sub.preflight,
  };
}

function activeSubmission(clan: StoredClan): StoredSubmission {
  return clan.history.find((s) => s.version === clan.activeVersion) ??
    clan.history[clan.history.length - 1];
}

function clanRef(clan: StoredClan): ClanRef {
  return { id: clan.id, name: clan.name, slug: clan.slug };
}

/** Rounds of archive files, replays and per-game feedback kept by default. */
export const DEFAULT_RETAIN_ROUNDS = 10;

export type StoreOptions = {
  /**
   * How many of the latest rounds keep their archive files, replays and
   * per-game feedback. Older ones are deleted after each round. The backlog
   * (round 0) is always kept, and so are the round summaries the rankings need.
   */
  retainRounds?: number;
  /** The company's list of people, for team names. Empty if left out. */
  players?: Players;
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

/** An active clan as a round plays it: what it is called and which file is its latest upload. */
export type ActiveClanSnapshot = {
  clan: ClanRef;
  /** The name of its team when the round starts. */
  team: string;
  /** Its team's colours when the round starts. */
  kit?: Kit;
  version: number;
  filePath: string;
};

/** A team as the API and the pages show it, never with its token. */
export type TeamView = {
  id: string;
  name: string;
  /** Members by email, in the order they joined, with what the team's name calls them. */
  members: { email: string; name: string; joinedAt: string }[];
  invitations: { email: string; invitedAt: string }[];
  /** When the current token was made. */
  tokenSince: string;
  ended: boolean;
};

export type InviteOutcome = "invited" | "member" | "already-invited" | "full";
export type JoinOutcome = "joined" | "on-a-team" | "no-invitation" | "full" | "no-team";

export class ServerStore {
  readonly dataDir: string;
  readonly players: Players;
  #secretKey: CryptoKey | null = null;
  #teams = new Map<string, StoredTeam>();
  /** Startup tokens of the teams given at startup, by team id. Never written down. */
  #configuredTokens = new Map<string, string>();
  /** sha256 of every live team's current token, to its id. */
  #tokenIndex = new Map<string, string>();
  #teamsWrite: Promise<void> = Promise.resolve();
  #clans = new Map<string, StoredClan>();
  /** Every dashed name in use or reserved, current and old, to its clan's id. */
  #slugs = new Map<string, string>();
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
  /** The phase of the event and what goes with it. */
  #event: EventState = firstEventState();
  /** The final, once it has started. */
  #final: FinalState | null = null;
  readonly retainRounds: number;

  private constructor(dataDir: string, retainRounds: number, players: Players) {
    this.dataDir = dataDir;
    this.retainRounds = retainRounds;
    this.players = players;
  }

  /**
   * Opens `dataDir`: reloads the teams, clans, rounds and archive, makes the
   * token secret on first start, and registers the teams given at startup.
   */
  static async open(
    dataDir: string,
    teams: TeamConfig[],
    options: StoreOptions = {},
  ): Promise<ServerStore> {
    await Deno.mkdir(`${dataDir}/clans`, { recursive: true });
    await Deno.mkdir(`${dataDir}/rounds`, { recursive: true });
    await Deno.mkdir(`${dataDir}/games`, { recursive: true });
    await Deno.mkdir(`${dataDir}/archive`, { recursive: true });

    const retain = Math.max(1, Math.floor(options.retainRounds ?? DEFAULT_RETAIN_ROUNDS));
    const store = new ServerStore(dataDir, retain, options.players ?? new Players());

    await store.#loadSecret();
    await store.#loadRounds();
    await store.#loadTeams();
    await store.#loadClans();
    await store.#loadBacklog();
    await store.#loadCounters();
    await store.#loadArchive();
    await store.#loadEvent();
    await store.#loadFinal();
    await store.#discardUnfinishedRounds();
    await store.#prune(0);
    for (const team of teams) {
      await store.registerConfiguredTeam(team);
    }
    return store;
  }

  // ---------------------------------------------------------------------------
  // The token secret
  // ---------------------------------------------------------------------------

  async #loadSecret(): Promise<void> {
    const path = `${this.dataDir}/token-secret`;
    let secret: string;
    try {
      secret = (await Deno.readTextFile(path)).trim();
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
      secret = hex(crypto.getRandomValues(new Uint8Array(32)));
      await atomicWrite(path, secret + "\n", 0o600);
    }
    if (!/^[0-9a-f]{64}$/.test(secret)) {
      throw new Error(`${path} is not a token secret (64 hex digits)`);
    }
    this.#secretKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
  }

  /** The token a team has now: given at startup, or worked out from the secret. */
  async tokenFor(teamId: string): Promise<string | null> {
    const team = this.#teams.get(teamId);
    if (!team || team.endedAt) return null;
    const given = this.#configuredTokens.get(teamId);
    if (given !== undefined && team.generation === 0) return given;
    const mac = await crypto.subtle.sign(
      "HMAC",
      this.#secretKey!,
      new TextEncoder().encode(`team:${team.id}:${team.generation}`),
    );
    return hex(new Uint8Array(mac).slice(0, 16));
  }

  async #indexToken(teamId: string): Promise<void> {
    for (const [hash, id] of this.#tokenIndex) if (id === teamId) this.#tokenIndex.delete(hash);
    const token = await this.tokenFor(teamId);
    if (token !== null) this.#tokenIndex.set(await sha256Hex(token), teamId);
  }

  /**
   * The live team a bearer token belongs to, or null. The token is hashed
   * before it is looked up, so how long the lookup takes says nothing about it.
   */
  async authenticateTeam(token: string): Promise<string | null> {
    const id = this.#tokenIndex.get(await sha256Hex(token));
    return id !== undefined && this.isLiveTeam(id) ? id : null;
  }

  /** Replaces a team's token. The old one stops working at once. Returns the new one. */
  async replaceToken(teamId: string): Promise<string | null> {
    const team = this.#teams.get(teamId);
    if (!team || team.endedAt) return null;
    team.generation++;
    team.tokenSince = new Date().toISOString();
    await this.#indexToken(teamId);
    await this.#saveTeams();
    return await this.tokenFor(teamId);
  }

  // ---------------------------------------------------------------------------
  // Teams
  // ---------------------------------------------------------------------------

  get #teamsPath(): string {
    return `${this.dataDir}/teams.json`;
  }

  async #loadTeams(): Promise<void> {
    let text: string;
    try {
      text = await Deno.readTextFile(this.#teamsPath);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return;
      throw e;
    }
    // A file that cannot be read as teams stops the server. Starting without
    // them would look like a server that works and has forgotten everyone.
    let raw: { teams?: StoredTeam[] };
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error(`${this.#teamsPath} is not valid JSON: ${e}`);
    }
    for (const team of raw?.teams ?? []) {
      if (
        typeof team?.id !== "string" || !Number.isInteger(team.generation) ||
        !Array.isArray(team.members) || !Array.isArray(team.invitations)
      ) {
        throw new Error(`${this.#teamsPath} has an invalid team entry`);
      }
      this.#teams.set(team.id, team);
    }
    for (const id of this.#teams.keys()) await this.#indexToken(id);
    // Teams from before kits, or with colours that are no longer offered,
    // get a kit each, oldest first.
    const bare = this.liveTeamIds().map((id) => this.#teams.get(id)!).filter((t) => !isKit(t.kit));
    for (const team of bare) {
      delete team.kit;
      team.kit = this.#freeKit();
    }
    if (bare.length) await this.#saveTeams();
  }

  /** The kits live teams wear, but for `except`'s. */
  #wornKits(except?: string): Kit[] {
    return [...this.#teams.values()]
      .filter((t) => !t.endedAt && t.kit && t.id !== except)
      .map((t) => t.kit!);
  }

  /**
   * The kit for a new team: the first ready-made one that no live team wears,
   * or any other no live team wears. With all 256 worn, sky blue.
   */
  #freeKit(): Kit {
    return freeKit(this.#wornKits()) ?? { hat: "sky", tunic: "sky" };
  }

  /** The kit a team keeps, or undefined if there is no such team. */
  kitOf(teamId: string): Kit | undefined {
    return this.#teams.get(teamId)?.kit;
  }

  /** The colours a team's gnomes are drawn in, or undefined if there is no such team. */
  kitColoursOf(teamId: string): KitColours | undefined {
    const kit = this.kitOf(teamId);
    return kit ? kitColours(kit) : undefined;
  }

  /** The kits live teams other than `by` wear. */
  takenKits(by?: string): Kit[] {
    return this.#wornKits(by).map((k) => ({ ...k }));
  }

  /** Whether a live team other than `by` wears `kit`. */
  kitTaken(kit: Kit, by?: string): boolean {
    return this.#wornKits(by).some((k) => sameKit(k, kit));
  }

  /**
   * Gives a live team the colours its members picked. Answers `taken` if
   * another live team wears them: no two live teams wear the same kit.
   */
  async setKit(teamId: string, kit: Kit): Promise<"set" | "taken" | "no-team" | "invalid"> {
    const team = this.#teams.get(teamId);
    if (!team || team.endedAt) return "no-team";
    if (!isKit(kit)) return "invalid";
    if (this.kitTaken(kit, teamId)) return "taken";
    team.kit = { hat: kit.hat, tunic: kit.tunic };
    await this.#saveTeams();
    return "set";
  }

  /** Writes the teams as they stand when the write starts, one write after another. */
  #saveTeams(): Promise<void> {
    const write = this.#teamsWrite.then(async () => {
      const teams = [...this.#teams.values()].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
      );
      await atomicWrite(this.#teamsPath, JSON.stringify({ version: 1, teams }, null, 2) + "\n");
    });
    this.#teamsWrite = write.catch(() => {});
    return write;
  }

  #newTeam(fields: Partial<StoredTeam>): StoredTeam {
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      generation: 0,
      tokenSince: now,
      createdAt: now,
      members: [],
      invitations: [],
      kit: this.#freeKit(),
      ...fields,
    };
  }

  /**
   * Registers a team given at startup, or finds it again by its name, and
   * gives it the token from the configuration. It keeps that token until it is
   * replaced.
   */
  async registerConfiguredTeam(config: TeamConfig): Promise<string> {
    const name = cleanName(config.name);
    if (name === null) {
      throw new Error(`invalid team name "${config.name}": 1-32 characters with a letter or digit`);
    }
    if (!config.token || config.token.length < 4) {
      throw new Error(`team "${config.name}" needs a token of at least 4 characters`);
    }
    let team = [...this.#teams.values()].find((t) =>
      t.configured && !t.endedAt && t.givenName === name
    );
    if (!team) {
      team = this.#newTeam({ givenName: name, configured: true });
      this.#teams.set(team.id, team);
      await this.#saveTeams();
    }
    this.#configuredTokens.set(team.id, config.token);
    await this.#indexToken(team.id);
    return team.id;
  }

  /**
   * Creates a team. From the Your Team page `createdBy` is the person, who
   * becomes its first member. From the admin API or a development server's
   * `POST /api/teams` it has a `givenName` instead and no members. Answers
   * `on-a-team` if the person is on a team already and `taken` if a live team
   * goes by the given name.
   */
  async createTeam(
    from: { createdBy: string } | { givenName: string },
  ): Promise<{ id: string } | "on-a-team" | "taken"> {
    let team: StoredTeam;
    if ("createdBy" in from) {
      if (this.teamOfMember(from.createdBy) !== null) return "on-a-team";
      team = this.#newTeam({ createdBy: from.createdBy });
      team.members.push({ email: from.createdBy, joinedAt: team.createdAt });
      // Accepting a team of one's own answers the invitations one had.
      this.#dropInvitationsOf(from.createdBy);
    } else {
      const taken = [...this.#teams.values()].some((t) =>
        !t.endedAt && this.teamName(t.id).toLowerCase() === from.givenName.toLowerCase()
      );
      if (taken) return "taken";
      team = this.#newTeam({ givenName: from.givenName });
    }
    this.#teams.set(team.id, team);
    await this.#indexToken(team.id);
    await this.#saveTeams();
    return { id: team.id };
  }

  /** True for a team that exists and has not ended. */
  isLiveTeam(id: string): boolean {
    const team = this.#teams.get(id);
    return team !== undefined && !team.endedAt;
  }

  /** Every live team's id, oldest first. */
  liveTeamIds(): string[] {
    return [...this.#teams.values()]
      .filter((t) => !t.endedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((t) => t.id);
  }

  /**
   * A team's name: after its members, in the order they joined ("Anna &
   * Fredrik's team"), or the name it was given while it has none. A team that
   * has ended keeps the name it had then.
   */
  teamName(id: string): string {
    const team = this.#teams.get(id);
    if (!team) return "an unknown team";
    if (team.endedAt) return team.endedName ?? team.givenName ?? "a team that has ended";
    if (team.members.length > 0) {
      return teamNameFrom(memberNames(team.members.map((m) => m.email), this.players));
    }
    return team.givenName ?? "a team with no members";
  }

  /** A team as the API and the pages show it. Null if there is no such team. */
  teamView(id: string): TeamView | null {
    const team = this.#teams.get(id);
    if (!team) return null;
    const names = memberNames(team.members.map((m) => m.email), this.players);
    return {
      id: team.id,
      name: this.teamName(id),
      members: team.members.map((m, i) => ({
        email: m.email,
        name: names[i],
        joinedAt: m.joinedAt,
      })),
      invitations: team.invitations.map((i) => ({ email: i.email, invitedAt: i.invitedAt })),
      tokenSince: team.tokenSince,
      ended: team.endedAt !== undefined,
    };
  }

  /** The live team a person is on, by their normalized email, or null. */
  teamOfMember(email: string): string | null {
    for (const team of this.#teams.values()) {
      if (!team.endedAt && team.members.some((m) => m.email === email)) return team.id;
    }
    return null;
  }

  /** The live teams that have invited a person, oldest invitation first. */
  invitationsFor(email: string): { team: string; invitedAt: string }[] {
    const found: { team: string; invitedAt: string }[] = [];
    for (const team of this.#teams.values()) {
      if (team.endedAt) continue;
      const inv = team.invitations.find((i) => i.email === email);
      if (inv) found.push({ team: team.id, invitedAt: inv.invitedAt });
    }
    return found.sort((a, b) => a.invitedAt.localeCompare(b.invitedAt));
  }

  #dropInvitationsOf(email: string): void {
    for (const team of this.#teams.values()) {
      team.invitations = team.invitations.filter((i) => i.email !== email);
    }
  }

  /**
   * Invites a person to a team. Anyone can be invited, on a team elsewhere or
   * not, but they join only by accepting.
   */
  async invite(teamId: string, email: string, by: string | null): Promise<InviteOutcome> {
    const team = this.#teams.get(teamId);
    if (!team || team.endedAt) throw new Error(`no live team ${teamId}`);
    if (team.members.some((m) => m.email === email)) return "member";
    if (team.invitations.some((i) => i.email === email)) return "already-invited";
    if (team.invitations.length >= MAX_INVITATIONS) return "full";
    team.invitations.push({ email, invitedAt: new Date().toISOString(), invitedBy: by });
    await this.#saveTeams();
    return "invited";
  }

  /** Withdraws an invitation. False if there was none. */
  async withdrawInvitation(teamId: string, email: string): Promise<boolean> {
    const team = this.#teams.get(teamId);
    if (!team || team.endedAt) return false;
    const before = team.invitations.length;
    team.invitations = team.invitations.filter((i) => i.email !== email);
    if (team.invitations.length === before) return false;
    await this.#saveTeams();
    return true;
  }

  /**
   * Puts a person on a team, by an invitation they accept or by the team's
   * token (`byToken`). A person on a team leaves it first. Their other
   * invitations stay, for after they leave.
   */
  async join(
    teamId: string,
    email: string,
    options: { byToken?: boolean } = {},
  ): Promise<JoinOutcome> {
    const team = this.#teams.get(teamId);
    if (!team || team.endedAt) return "no-team";
    if (team.members.some((m) => m.email === email)) return "joined";
    if (this.teamOfMember(email) !== null) return "on-a-team";
    if (!options.byToken && !team.invitations.some((i) => i.email === email)) {
      return "no-invitation";
    }
    if (team.members.length >= MAX_TEAM_MEMBERS) return "full";
    team.invitations = team.invitations.filter((i) => i.email !== email);
    team.members.push({ email, joinedAt: new Date().toISOString() });
    await this.#saveTeams();
    return "joined";
  }

  /**
   * Takes a member off their team. With `allowLast` false, the last member
   * stays (`last`). When the last member leaves, the team ends: its token stops
   * working and its active clan is abandoned.
   */
  async removeMember(
    teamId: string,
    email: string,
    options: { allowLast: boolean },
  ): Promise<"removed" | "ended" | "not-a-member" | "last"> {
    const team = this.#teams.get(teamId);
    if (!team || team.endedAt || !team.members.some((m) => m.email === email)) {
      return "not-a-member";
    }
    const last = team.members.length === 1;
    if (last && !options.allowLast) return "last";
    const now = new Date().toISOString();
    if (last) team.endedName = this.teamName(teamId);
    team.members = team.members.filter((m) => m.email !== email);
    if (!last) {
      await this.#saveTeams();
      return "removed";
    }
    team.endedAt = now;
    team.invitations = [];
    await this.#indexToken(teamId);
    for (const clan of this.#clans.values()) {
      if (clan.team === teamId && clan.status === "active") {
        clan.status = "abandoned";
        clan.endedAt = now;
        await this.#saveClan(clan);
      }
    }
    await this.#saveTeams();
    return "ended";
  }

  // ---------------------------------------------------------------------------
  // Clans
  // ---------------------------------------------------------------------------

  async #loadClans(): Promise<void> {
    const dir = `${this.dataDir}/clans`;
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isDirectory || !UUID_RE.test(entry.name)) continue;
      let clan: StoredClan;
      try {
        clan = JSON.parse(await Deno.readTextFile(`${dir}/${entry.name}/meta.json`));
      } catch (e) {
        if (e instanceof Deno.errors.NotFound) continue; // created and killed before its first write
        throw new Error(`${dir}/${entry.name}/meta.json cannot be read: ${e}`);
      }
      if (clan.id !== entry.name || typeof clan.slug !== "string" || !Array.isArray(clan.history)) {
        throw new Error(`${dir}/${entry.name}/meta.json is not a clan`);
      }
      this.#clans.set(clan.id, clan);
      for (const slug of [clan.slug, ...clan.oldSlugs]) this.#slugs.set(slug, clan.id);
    }
  }

  #saveClan(clan: StoredClan): Promise<void> {
    return atomicWrite(
      `${this.dataDir}/clans/${clan.id}/meta.json`,
      JSON.stringify(clan, null, 2) + "\n",
    );
  }

  /** Whether a dashed name is free for a clan: not in use or reserved by any other clan. */
  slugFree(slug: string, forClan?: string): boolean {
    const owner = this.#slugs.get(slug);
    return owner === undefined || owner === forClan;
  }

  /** A team's active clan, or null. */
  activeClanOf(teamId: string): ClanRef | null {
    for (const clan of this.#clans.values()) {
      if (clan.team === teamId && clan.status === "active") return clanRef(clan);
    }
    return null;
  }

  /** Every clan a team has had, newest first. */
  clansOf(teamId: string): (ClanRef & { status: StoredClan["status"]; createdAt: string })[] {
    return [...this.#clans.values()]
      .filter((c) => c.team === teamId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((c) => ({ ...clanRef(c), status: c.status, createdAt: c.createdAt }));
  }

  /** A clan by its id. */
  getClan(id: string): Readonly<StoredClan> | null {
    return this.#clans.get(id) ?? null;
  }

  /**
   * A clan by its id or by a dashed name it has or had. `current` is false
   * when the name is an old one, so a page can send the browser on.
   */
  findClan(key: string): { clan: Readonly<StoredClan>; current: boolean } | null {
    const byId = this.#clans.get(key);
    if (byId) return { clan: byId, current: true };
    const id = this.#slugs.get(key.toLowerCase());
    const clan = id === undefined ? undefined : this.#clans.get(id);
    return clan ? { clan, current: clan.slug === key } : null;
  }

  /**
   * Creates a team's clan with its first version. Answers `active` if the team
   * has an active clan already and `taken` if the dashed name is in use or
   * reserved. Checked and claimed in one step, so of two requests at once only
   * one gets the name.
   */
  async createClan(
    teamId: string,
    name: string,
    source: string,
    preflight: PreflightResult,
    models: string[],
    userAgent?: string | null,
  ): Promise<{ clan: ClanRef; submission: SubmissionMeta } | "active" | "taken" | "no-team"> {
    if (!this.isLiveTeam(teamId)) return "no-team";
    if (this.activeClanOf(teamId) !== null) return "active";
    const slug = dashedName(name);
    if (!this.slugFree(slug)) return "taken";
    const now = new Date().toISOString();
    const clan: StoredClan = {
      id: crypto.randomUUID(),
      name,
      slug,
      oldSlugs: [],
      team: teamId,
      status: "active",
      createdAt: now,
      activeVersion: 1,
      history: [],
    };
    this.#clans.set(clan.id, clan);
    this.#slugs.set(slug, clan.id);
    const submission = await this.#addVersion(clan, source, preflight, models, userAgent);
    return { clan: clanRef(clan), submission };
  }

  /**
   * Renames a clan. The old dashed name stays reserved for it. Answers `taken`
   * if the new dashed name belongs to another clan.
   */
  async renameClan(id: string, name: string): Promise<ClanRef | "taken" | "no-clan"> {
    const clan = this.#clans.get(id);
    if (!clan) return "no-clan";
    const slug = dashedName(name);
    if (!this.slugFree(slug, id)) return "taken";
    if (slug !== clan.slug) {
      if (!clan.oldSlugs.includes(clan.slug)) clan.oldSlugs.push(clan.slug);
      clan.oldSlugs = clan.oldSlugs.filter((s) => s !== slug);
      clan.slug = slug;
      this.#slugs.set(slug, id);
    }
    clan.name = name;
    await this.#saveClan(clan);
    return clanRef(clan);
  }

  /** Retires a team's active clan: it stops playing from the next round. */
  async retireClan(id: string): Promise<boolean> {
    const clan = this.#clans.get(id);
    if (!clan || clan.status !== "active") return false;
    clan.status = "retired";
    clan.endedAt = new Date().toISOString();
    await this.#saveClan(clan);
    return true;
  }

  async #addVersion(
    clan: StoredClan,
    source: string,
    preflight: PreflightResult,
    models: string[],
    userAgent?: string | null,
  ): Promise<SubmissionMeta> {
    const version = (clan.history[clan.history.length - 1]?.version ?? 0) + 1;
    const file = `v${version}.ts`;
    await atomicWrite(`${this.dataDir}/clans/${clan.id}/${file}`, source);
    const record: StoredSubmission = {
      version,
      sha256: await sha256Hex(source),
      bytes: new TextEncoder().encode(source).byteLength,
      uploadedAt: new Date().toISOString(),
      models,
      file,
      preflight,
      ...(userAgent ? { userAgent: userAgent.slice(0, 512) } : {}),
    };
    clan.history.push(record);
    clan.activeVersion = version;
    await this.#saveClan(clan);
    return publicMeta(record);
  }

  /** Saves a validated upload as the clan's next version and activates it. */
  async saveSubmission(
    clanId: string,
    source: string,
    preflight: PreflightResult,
    models: string[],
    userAgent?: string | null,
  ): Promise<SubmissionMeta> {
    const clan = this.#clans.get(clanId);
    if (!clan) throw new Error(`unknown clan ${clanId}`);
    return await this.#addVersion(clan, source, preflight, models, userAgent);
  }

  /**
   * Every upload every clan has had, retired and abandoned clans included,
   * newest first: for the organizer's list of uploads.
   */
  allUploads(): AdminUpload[] {
    const uploads: AdminUpload[] = [];
    for (const clan of this.#clans.values()) {
      const team = this.teamView(clan.team);
      for (const sub of clan.history) {
        uploads.push({
          ...publicMeta(sub),
          clan: { ...clanRef(clan), status: clan.status, activeVersion: clan.activeVersion },
          team: {
            id: clan.team,
            name: this.teamName(clan.team),
            members: (team?.members ?? []).map((m) => ({ email: m.email, name: m.name })),
          },
          userAgent: sub.userAgent ?? null,
        });
      }
    }
    return uploads.sort((a, b) =>
      b.uploadedAt.localeCompare(a.uploadedAt) || a.clan.id.localeCompare(b.clan.id) ||
      b.version - a.version
    );
  }

  /** A clan's active version and every version it has had (never file paths). */
  clanSubmissions(clanId: string): { active: SubmissionMeta; history: SubmissionMeta[] } | null {
    const clan = this.#clans.get(clanId);
    if (!clan) return null;
    return { active: publicMeta(activeSubmission(clan)), history: clan.history.map(publicMeta) };
  }

  /** The source of a clan's active version. */
  async readClanSource(clanId: string): Promise<string | null> {
    const clan = this.#clans.get(clanId);
    if (!clan) return null;
    return await Deno.readTextFile(
      `${this.dataDir}/clans/${clan.id}/${activeSubmission(clan).file}`,
    );
  }

  /** The active clans, by name, with what the rankings need. */
  rankedClans(): (ClanRef & {
    team: string;
    activeVersion: number;
    lastUploadAt: string;
    kit?: KitColours;
  })[] {
    return [...this.#clans.values()]
      .filter((c) => c.status === "active")
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((c) => ({
        ...clanRef(c),
        team: this.teamName(c.team),
        activeVersion: c.activeVersion,
        lastUploadAt: activeSubmission(c).uploadedAt,
        kit: this.kitColoursOf(c.team),
      }));
  }

  /** Every active clan's latest upload, for a round. */
  snapshotActiveClans(): ActiveClanSnapshot[] {
    return [...this.#clans.values()]
      .filter((c) => c.status === "active")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((c) => {
        const active = activeSubmission(c);
        return {
          clan: clanRef(c),
          team: this.teamName(c.team),
          kit: this.kitOf(c.team),
          version: active.version,
          filePath: `${this.dataDir}/clans/${c.id}/${active.file}`,
        };
      });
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
        const raw = JSON.parse(text) as RoundSummary & { teams?: OldRoundTeam[] };
        const carryCap = raw.carryCap ?? 1;
        const summary: RoundSummary = {
          round: raw.round,
          carryCap,
          startedAt: raw.startedAt,
          finishedAt: raw.finishedAt,
          durationMs: raw.durationMs,
          featuredGameId: raw.featuredGameId,
          games: raw.games.map((g) => upgradeGame(g, carryCap)),
          // Rounds from before clans were apart from teams name a team where a clan is now.
          clans: (raw.clans ?? raw.teams?.map(upgradeRoundTeam) ?? []).map((t) => ({
            clan: t.clan,
            name: t.name,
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
      this.#backlog = raw.games.map((g) => upgradeGame(g, g.carryCap ?? 1));
      for (const game of this.#backlog) this.#games.set(game.id, game);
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

  /**
   * The phase the event was in when the server last wrote it down. A data
   * directory without the file is a new event, which plays rounds. A file that
   * cannot be read stops the server: guessing could unfreeze the clans.
   */
  async #loadEvent(): Promise<void> {
    const path = `${this.dataDir}/event.json`;
    let text: string;
    try {
      text = await Deno.readTextFile(path);
    } catch (err) {
      if (err instanceof Deno.errors.NotFound) return;
      throw err;
    }
    try {
      this.#event = parseEventState(JSON.parse(text));
    } catch (err) {
      throw new Error(`${path} cannot be read: ${(err as Error).message}`);
    }
  }

  /** The phase of the event and what goes with it. */
  get eventState(): EventState {
    return { ...this.#event };
  }

  /** Keeps the phase, so that a restart picks the event up where it was. */
  saveEventState(state: EventState): Promise<void> {
    this.#event = { ...state };
    const text = JSON.stringify({ version: 1, ...state }, null, 2) + "\n";
    return this.#serialized(() => atomicWrite(`${this.dataDir}/event.json`, text));
  }

  // ---------------------------------------------------------------------------
  // The final. Its games are kept apart from the rounds' games, in `final/`,
  // so that nothing that lists or serves a round's games comes across them.
  // ---------------------------------------------------------------------------

  async #loadFinal(): Promise<void> {
    const path = `${this.dataDir}/final.json`;
    let text: string;
    try {
      text = await Deno.readTextFile(path);
    } catch (err) {
      if (err instanceof Deno.errors.NotFound) return;
      throw err;
    }
    try {
      const raw = JSON.parse(text);
      if (
        !Array.isArray(raw?.entrants) || !Array.isArray(raw?.waves) || !Array.isArray(raw?.grand)
      ) {
        throw new Error("not a final");
      }
      const { version: _version, ...state } = raw;
      if (!(state.waveMs > 0) || typeof state.files !== "object" || state.files === null) {
        throw new Error("not a final");
      }
      this.#final = state as FinalState;
    } catch (err) {
      throw new Error(`${path} cannot be read: ${(err as Error).message}`);
    }
  }

  /** The final as it stands, or null if none has started. */
  get finalState(): FinalState | null {
    return this.#final === null ? null : structuredClone(this.#final);
  }

  /** Keeps the final, so that a restart picks it up where it was. */
  saveFinalState(state: FinalState): Promise<void> {
    this.#final = structuredClone(state);
    const text = JSON.stringify({ version: 1, ...state }, null, 2) + "\n";
    return this.#serialized(() => atomicWrite(`${this.dataDir}/final.json`, text));
  }

  /** Keeps a final game's replay, for the big screen and the organizer. */
  async saveFinalReplay(gameId: string, replay: Replay): Promise<void> {
    await Deno.mkdir(`${this.dataDir}/final`, { recursive: true });
    await atomicWrite(`${this.dataDir}/final/${gameId}.replay.json`, JSON.stringify(replay));
  }

  async readFinalReplay(gameId: string): Promise<Replay | null> {
    if (!isValidGameId(gameId)) return null;
    try {
      return JSON.parse(
        await Deno.readTextFile(`${this.dataDir}/final/${gameId}.replay.json`),
      ) as Replay;
    } catch {
      return null;
    }
  }

  /** Throws the final away, games and all, as if it had never started. */
  discardFinal(): Promise<void> {
    this.#final = null;
    return this.#serialized(async () => {
      for (const path of [`${this.dataDir}/final.json`, `${this.dataDir}/final`]) {
        await Deno.remove(path, { recursive: true }).catch((err) => {
          if (!(err instanceof Deno.errors.NotFound)) throw err;
        });
      }
    });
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
      // Feedback from before clans were apart from teams kept it under `clans`.
      const old = raw.feedback === undefined;
      const feedback = old
        ? (raw.clans as unknown as GameFeedbackDocument["feedback"])
        : raw.feedback;
      return {
        ...raw,
        carryCap: raw.carryCap ?? this.#games.get(gameId)?.carryCap ?? 1,
        clans: old ? raw.teams.map((team) => ({ id: team, name: team })) : raw.clans,
        feedback: feedback.map((f) => ({ ...f, name: f.name ?? f.team })),
      };
    } catch {
      return null;
    }
  }
}

/** A team's results in a round from before clans were apart from teams. */
type OldRoundTeam = Omit<ClanRoundSummary, "clan" | "name"> & { team: string };

function upgradeRoundTeam(t: OldRoundTeam): ClanRoundSummary {
  return { ...t, clan: t.team, name: t.team };
}

/** A game summary as this server writes it, from one that may be older. */
function upgradeGame(g: GameSummary, carryCap: number): GameSummary {
  const clans: ClanName[] = g.clans ?? g.teams.map((team) => ({ id: team, name: team }));
  return { ...g, carryCap: g.carryCap ?? carryCap, clans };
}
