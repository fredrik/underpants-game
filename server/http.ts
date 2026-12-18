// Contestant HTTP server: agent-first JSON API, sandboxed upload preflight,
// rolling rankings, embedded browser replay viewer, the big-screen lobby page,
// the Your Team page and a page for every clan.
//
// A team is the people; a clan is what plays. Teams are made on the Your Team
// page by a logged-in person, when the server runs behind the login proxy.
// Clans are made, uploaded to, renamed and retired only through the API, with
// the team's token. The web pages never change a clan.
//
// A team's agent sees how its own clan moved and nothing of how the others did:
// the event archive gives a team only its own clan's lines, and replays are
// for the organizer. People watch every game in the browser viewer, which on
// the public server is behind the login, outside /api. The viewer's stream
// answers only a ticket that the viewer page hands out (server/viewer_ticket.ts),
// so an agent that cannot open the page cannot download the stream either.

import type { Config, Replay, TimeBudget } from "../engine/types.ts";
import { GameFeed, serveViewerAsset, sseResponse, TICKETED_PAGES } from "../viewer/stream.ts";
import { archiveLines, clanArchiveLines } from "./archive.ts";
import { publicFeedback } from "./feedback.ts";
import { COLOURS, isKit, kitColours } from "../viewer/browser/kits.js";
import type { FinalEntrant } from "./final.ts";
import { kitPng } from "./kit_image.ts";
import { computeRankings } from "./rankings.ts";
import {
  DEFAULT_LAST_CALL_MINUTES,
  DEFAULT_LAST_ROUNDS,
  MAX_LAST_CALL_MINUTES,
  MAX_LAST_ROUNDS,
} from "./phase.ts";
import { runPreflight } from "./preflight.ts";
import type { PhaseAction, PracticeEntrant, RoundCoordinator } from "./rounds.ts";
import { ViewerTickets } from "./viewer_ticket.ts";
import { loggedInEmail, renderWelcome } from "./welcome.ts";
import { renderAbout } from "./about.ts";
import { type AdminAccess, renderAdmin } from "./admin.ts";
import { pageFooter, withFooter } from "./footer.ts";
import { withFinalLink } from "./menu.ts";
import { renderYourTeam, type YourTeamNote } from "./your_team.ts";
import { renderTeams } from "./teams.ts";
import {
  cleanName,
  dashedName,
  MAX_INVITATIONS,
  MAX_NAME_LENGTH,
  MAX_TEAM_MEMBERS,
  normalizeEmail,
  type ServerStore,
  sha256Hex,
  slugProblem,
} from "./store.ts";
import type { ClanProfile, ClanRoundDetail, GameSummary, RankingsSnapshot } from "./types.ts";

const ROOT_HTML = new URL("./web/root.html", import.meta.url);
const LOBBY_HTML = new URL("./web/index.html", import.meta.url);
const QUICKSTART_HTML = new URL("./web/quickstart.html", import.meta.url);
const CLAN_PAGE_HTML = new URL("./web/clan.html", import.meta.url);
const COPY_JS = new URL("./web/copy.js", import.meta.url);
const KIT_PICKER_JS = new URL("./web/kit-picker.js", import.meta.url);
const PHASE_JS = new URL("./web/phase.js", import.meta.url);
const ADMIN_JS = new URL("./web/admin.js", import.meta.url);
const FINAL_HTML = new URL("./web/final.html", import.meta.url);
/** The scripts of the final's page, by the path they are served at. */
const FINAL_SCRIPTS: Record<string, URL> = {
  "/final.js": new URL("./web/final.js", import.meta.url),
  "/final-rehearsal.js": new URL("./web/final-rehearsal.js", import.meta.url),
};

/** The cookie that holds the admin token on a server without the login. */
const ADMIN_COOKIE = "underpants_admin";
// The rounds a clan's profile lists. The day has about 60 rounds.
const PROFILE_ROUNDS = 60;
const DEFAULT_MAX_UPLOAD_BYTES = 256 * 1024;
const MAX_SMALL_BODY_BYTES = 4 * 1024;
const ARCHIVE_DEFAULT_LIMIT = 50;
const ARCHIVE_MAX_LIMIT = 200;
/** The header an upload names the models that built it in. */
export const MODELS_HEADER = "x-models";
const MAX_MODELS = 8;
const MAX_MODEL_LENGTH = 64;

const GNOME_WISDOM = [
  "Phase 1: Collect underpants. Phase 2: Your agent. Phase 3: Profit.",
  "Empty hands swing hardest; full hands run home.",
  "Four burrows, one grid, infinite ambition.",
  "Never leave underpants behind.",
  "A gnome knocked out today wakes wiser in 20 turns.",
  "Symmetry is a gift to gnomes who pay attention.",
  "Every recruit must earn back its three underpants.",
  "Two gnomes wanting the same tile go nowhere together.",
  "Carry more underpants if you dare, but drop them all if knocked out.",
];

export type HttpServerOptions = {
  store: ServerStore;
  coordinator: RoundCoordinator;
  config: Config;
  budget: TimeBudget;
  windowRounds: number;
  adminToken?: string;
  /**
   * The organizer's login email, or several: behind the login proxy, the admin
   * page answers to these logins and no other. Without the proxy they mean
   * nothing, since anyone could send the header.
   */
  adminEmails?: string[];
  /** Milliseconds between rounds, for the admin page to say. 0 if rounds are only asked for. */
  intervalMs?: number;
  /**
   * The server runs behind the login proxy, which requires a login, sets the
   * `X-Auth-Request-Email` header itself and removes any value a client sent.
   * Only then are teams made on the Your Team page, tokens shown to members,
   * and a member shown the team's error messages. The server cannot check the
   * header, so this is safe only if nothing reaches it around the proxy.
   */
  behindProxy?: boolean;
  /**
   * Without the login proxy: lets `POST /api/teams` register a team, as on a
   * development laptop. On by default; never on behind the proxy.
   */
  selfRegistration?: boolean;
  maxUploadBytes?: number;
  signal?: AbortSignal;
};

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function extractBearer(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

async function readBoundedText(
  req: Request,
  maxBytes: number,
  what = "clan file",
): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  const lengthHeader = req.headers.get("content-length");
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `${what} is too large (limit is ${maxBytes} bytes)`,
      };
    }
  }
  if (!req.body) return { ok: true, text: "" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return {
          ok: false,
          status: 413,
          error: `${what} is too large (limit is ${maxBytes} bytes)`,
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

/**
 * For the admin page: forms that post back to the page, and a script of the
 * server's own that fetches the page again to keep it current.
 */
const ADMIN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** For the Your Team page, whose forms post back to the page itself. */
const YOUR_TEAM_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/**
 * For the pages that load nothing but the gnome sprite and, for their copy
 * buttons, the server's own copy script.
 */
const STATIC_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Public game parameters safe to share with contestants (omits internal laundry weights). */
function publicRules(config: Config) {
  return {
    size: config.size,
    clans: config.clans,
    turns: config.turns,
    startGnomes: config.startGnomes,
    startStash: config.startStash,
    recruitCost: config.recruitCost,
    maxHp: config.maxHp,
    carryCap: config.carryCap,
    healing: config.healing,
    sleepTurns: config.sleepTurns,
    vision: config.vision,
  };
}

/**
 * The models an upload names, from a JSON value (an array of strings or one
 * string with commas) or a header. Null if they cannot be read.
 */
export function parseModels(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  const list = typeof raw === "string"
    ? raw.split(",")
    : Array.isArray(raw) && raw.every((m) => typeof m === "string")
    ? raw as string[]
    : null;
  if (list === null) return null;
  const models = [...new Set(list.map((m) => m.trim()).filter((m) => m !== ""))];
  if (models.length > MAX_MODELS) return null;
  if (models.some((m) => m.length > MAX_MODEL_LENGTH || /[\p{C}]/u.test(m))) return null;
  return models;
}

const MODELS_HINT =
  `Name the models that built the clan, at most ${MAX_MODELS} of up to ${MAX_MODEL_LENGTH} characters each: ` +
  `"models": ["model-a", "model-b"] when creating, or the header \`X-Models: model-a, model-b\` on an upload.`;

const PHASE_EXAMPLE = '{"do": "end-rounds", "rounds": 3, "lastCallMinutes": 2}';
const PHASE_HINT =
  `Send \`${PHASE_EXAMPLE}\`, or "do" as one of "add-round", "add-minute", "freeze", ` +
  `"reopen" (with "lastCallMinutes") or "back-to-rounds".`;

/**
 * What the organizer asks of the phase, from a JSON body or a form's fields:
 * numbers may come as text. A sentence instead if it cannot be read.
 */
export function phaseAction(body: Record<string, unknown>): PhaseAction | string {
  const number = (key: string, fallback: number, max: number): number | string => {
    const raw = body[key];
    if (raw === undefined || raw === null) return fallback;
    const text = typeof raw === "string" ? raw.trim().replace(",", ".") : null;
    if (text === "") return fallback;
    // Plain decimal figures only: "0x10" and "1e1" are slips, not numbers.
    const n = text === null ? raw : /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > max) {
      return `"${key}" is a number from 0 to ${max}`;
    }
    return n;
  };
  switch (body.do) {
    case "end-rounds": {
      const rounds = number("rounds", DEFAULT_LAST_ROUNDS, MAX_LAST_ROUNDS);
      if (typeof rounds === "string") return rounds;
      if (!Number.isInteger(rounds)) return `"rounds" is a whole number`;
      const minutes = number("lastCallMinutes", DEFAULT_LAST_CALL_MINUTES, MAX_LAST_CALL_MINUTES);
      if (typeof minutes === "string") return minutes;
      return { do: "end-rounds", rounds, lastCallMs: Math.round(minutes * 60_000) };
    }
    case "reopen": {
      const minutes = number("lastCallMinutes", 1, MAX_LAST_CALL_MINUTES);
      if (typeof minutes === "string") return minutes;
      if (minutes === 0) return `"lastCallMinutes" is more than 0`;
      return { do: "reopen", lastCallMs: Math.round(minutes * 60_000) };
    }
    case "add-round":
    case "add-minute":
    case "freeze":
    case "back-to-rounds":
      return { do: body.do };
    default:
      return `unknown "do": ${JSON.stringify(body.do)}`;
  }
}

const NAME_HINT =
  `A clan's name is 1 to ${MAX_NAME_LENGTH} characters with at least one letter or digit, such as "Laundry Lords!". ` +
  "Its dashed name for URLs is made from it (laundry-lords).";

/** Builds the Fetch handler for the contestant HTTP server. */
export function createServerHandler(
  options: HttpServerOptions,
): (req: Request) => Promise<Response> {
  const {
    store,
    coordinator,
    config,
    budget,
    windowRounds,
    adminToken,
    maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
    signal,
  } = options;
  const behindProxy = options.behindProxy === true;
  const selfRegistration = !behindProxy && options.selfRegistration !== false;

  const startedAt = Date.now();
  /** Teams with an upload or a check being preflighted right now. */
  const inFlightPreflight = new Set<string>();
  const inFlightPractice = new Set<string>();
  const adminHashPromise = adminToken ? sha256Hex(adminToken) : null;
  const adminEmails = new Set(
    (options.adminEmails ?? []).map((email) => normalizeEmail(email)).filter((email) =>
      email !== null
    ),
  );
  const viewerTickets = new ViewerTickets();
  let wisdomCounter = 0;

  function gnomeHeaders(extra: Record<string, string> = {}): Headers {
    const headers = new Headers(extra);
    headers.set("x-underpants-phase", "2");
    headers.set("x-gnome-wisdom", GNOME_WISDOM[wisdomCounter++ % GNOME_WISDOM.length]);
    return headers;
  }

  function json(
    body: unknown,
    status = 200,
    extra: Record<string, string> = {},
  ): Response {
    const headers = gnomeHeaders({
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extra,
    });
    // Seeds never leave the server. A replay's seed drives the laundry's noise, part of
    // the hidden pattern the teams are meant to work out from what they see.
    const text = JSON.stringify(body, (key, value) => (key === "seed" ? undefined : value), 2);
    return new Response(text + "\n", { status, headers });
  }

  function publicJson(
    body: unknown,
    status = 200,
    extra: Record<string, string> = {},
  ): Response {
    return json(body, status, { "access-control-allow-origin": "*", ...extra });
  }

  function apiError(status: number, error: string, hint?: string): Response {
    return publicJson(hint ? { error, hint } : { error }, status);
  }

  function html(
    body: string | Uint8Array<ArrayBuffer>,
    extra: Record<string, string> = {},
    status = 200,
  ) {
    return new Response(body, {
      status,
      headers: gnomeHeaders({
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        ...extra,
      }),
    });
  }

  /**
   * A web page for people, with the footer that says who is logged in and, behind
   * the login proxy, which team they are on. A page with a footer is one
   * person's, so no cache may keep it for another.
   */
  function page(
    req: Request,
    body: string | Uint8Array<ArrayBuffer>,
    extra: Record<string, string> = {},
    status = 200,
  ): Response {
    const email = trustedEmail(req);
    const team = email ? store.teamOfMember(email) : null;
    const footer = pageFooter({
      email: loggedInEmail(req),
      team: team ? store.teamName(team) : null,
      organizer: email !== null && adminEmails.has(email),
    });
    // Once uploads freeze for the final, the menu links to the final's page.
    if (footer === "" && !coordinator.frozen) return html(body, extra, status);
    let text = typeof body === "string" ? body : new TextDecoder().decode(body);
    if (coordinator.frozen) text = withFinalLink(text);
    if (footer === "") return html(text, extra, status);
    return html(withFooter(text, footer), { ...extra, "cache-control": "no-store" }, status);
  }

  /** 410 for a game whose files have been deleted under the retention rule. */
  function gone(gameId: string): Response {
    return apiError(
      410,
      `game "${gameId}" is gone`,
      `The archive only keeps the last ${store.retainRounds} rounds (round ${store.oldestRetainedRound} on, plus the backlog). ` +
        "Collect games as they finish: GET /api/archive?after=<cursor>.",
    );
  }

  /**
   * The person logged in, by normalized email: only behind the login proxy, and
   * only outside `/api`. The proxy requires a login for every page outside
   * `/api` and sets the header there itself; `/api` it lets through for the
   * agents, so a header there may be anyone's.
   */
  function trustedEmail(req: Request): string | null {
    if (!behindProxy || new URL(req.url).pathname.startsWith("/api")) return null;
    return normalizeEmail(loggedInEmail(req));
  }

  /** The team a request's bearer token belongs to, or null without a valid one. */
  async function optionalTeam(req: Request): Promise<string | null> {
    const token = extractBearer(req);
    return token ? await store.authenticateTeam(token) : null;
  }

  async function requireTeam(req: Request): Promise<string | Response> {
    const token = extractBearer(req);
    if (!token) {
      return apiError(
        401,
        "missing bearer token",
        "Pass `Authorization: Bearer <your-team-token>`. A member of the team finds the token on the Your Team page, /team.",
      );
    }
    const team = await store.authenticateTeam(token);
    if (!team) {
      return apiError(
        401,
        "unknown team token",
        "The token may have been replaced, or the team may have ended. A member of the team finds the current token on the Your Team page, /team.",
      );
    }
    return team;
  }

  /** True if the request carries the admin token. */
  async function isAdmin(req: Request): Promise<boolean> {
    const token = extractBearer(req);
    if (!adminHashPromise || !token) return false;
    return constantTimeEqual(await sha256Hex(token), await adminHashPromise);
  }

  async function requireAdmin(req: Request): Promise<Response | null> {
    if (!adminHashPromise) {
      return apiError(
        503,
        "admin endpoints are disabled",
        "Start the server with `--admin-token <token>` to enable admin routes.",
      );
    }
    const token = extractBearer(req);
    if (!token) return apiError(401, "missing admin bearer token");
    const expected = await adminHashPromise;
    const actual = await sha256Hex(token);
    if (!constantTimeEqual(actual, expected)) {
      return apiError(403, "invalid admin token");
    }
    return null;
  }

  /** Reads a small JSON body. A Response if it is too big or not JSON. */
  async function readJson(req: Request, example: string, max = MAX_SMALL_BODY_BYTES) {
    const read = await readBoundedText(req, max, "request body");
    if (!read.ok) return apiError(read.status, read.error, `Send \`${example}\`.`);
    try {
      const body = JSON.parse(read.text);
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Error();
      return body as Record<string, unknown>;
    } catch {
      return apiError(400, "invalid JSON body", `Send \`${example}\`.`);
    }
  }

  /** The seats a team's clans played in a game: one, or none if it did not play. */
  function teamSeats(summary: GameSummary, team: string): number[] {
    return summary.clans.flatMap((c, seat) =>
      !summary.referenceSeats[seat] && store.getClan(c.id)?.team === team ? [seat] : []
    );
  }

  /** The seat a team's clan played in an archived game, or null. */
  function seatOf(gameId: string, team: string): number | null {
    const summary = store.getGameSummary(gameId);
    return summary ? teamSeats(summary, team)[0] ?? null : null;
  }

  /** Whether the request may see a clan's own error messages: its team's token, or a member's login. */
  async function seesErrorsOf(req: Request, clanTeam: string): Promise<boolean> {
    if ((await optionalTeam(req)) === clanTeam) return true;
    const email = trustedEmail(req);
    return email !== null && store.teamOfMember(email) === clanTeam;
  }

  function buildRankings(): RankingsSnapshot {
    const rounds = store.allRounds();
    const { roundsIncluded, standings } = computeRankings(
      rounds,
      store.rankedClans(),
      windowRounds,
    );
    const latest = store.latestRound();
    return {
      currentRound: store.currentRound,
      windowRounds,
      roundsIncluded,
      carryCap: config.carryCap,
      roundInProgress: coordinator.roundInProgress,
      nextRoundAt: coordinator.nextRoundAt,
      ...coordinator.status,
      featuredGameId: latest?.featuredGameId ?? null,
      standings,
    };
  }

  /** A clan's place in the final, once the results have been shown. */
  function finalPlaceOf(clanId: string): ClanProfile["final"] {
    const results = coordinator.finalView([]).final?.results ?? null;
    const mine = results?.find((r) => r.clan === clanId);
    return mine ? { place: mine.place, of: results!.length, decidedIn: mine.from } : null;
  }

  /**
   * What the clan page shows about a clan: who it is, its row in the rankings and its
   * rounds, from the round summaries, which are kept all event. Nothing here
   * is private.
   */
  function buildClanProfile(id: string): ClanProfile {
    const clan = store.getClan(id)!;
    const rankings = buildRankings();
    const played: ClanProfile["rounds"] = [];
    for (const round of store.allRounds()) {
      const summary = round.clans.find((t) => !t.isReference && t.clan === id);
      if (!summary) continue;
      played.push({
        round: round.round,
        finishedAt: round.finishedAt,
        retained: !store.isRoundExpired(round.round),
        ...summary,
        games: round.games.filter((g) => g.clans.some((c) => c.id === id)).map((g) => ({
          gameId: g.id,
          game: g.game ?? null,
          seat: g.clans.findIndex((c) => c.id === id),
          clans: g.clans,
          teams: g.teams,
          ...(g.kits ? { kits: g.kits } : {}),
          versions: g.versions,
          stashes: g.stashes,
          points: g.points,
        })),
      });
    }
    const subs = store.clanSubmissions(id)!;
    return {
      id: clan.id,
      name: clan.name,
      slug: clan.slug,
      status: clan.status,
      createdAt: clan.createdAt,
      endedAt: clan.endedAt ?? null,
      final: finalPlaceOf(clan.id),
      oldSlugs: clan.oldSlugs,
      team: store.teamName(clan.team),
      ...(store.kitColoursOf(clan.team) ? { kit: store.kitColoursOf(clan.team) } : {}),
      activeVersion: subs.active.version,
      lastUploadAt: subs.active.uploadedAt,
      versions: subs.history.map((v) => ({
        version: v.version,
        uploadedAt: v.uploadedAt,
        models: v.models,
      })),
      ranking: rankings.standings.find((row) => row.clan === id) ?? null,
      clansRanked: rankings.standings.length,
      currentRound: store.currentRound,
      roundsPlayed: played.length,
      rounds: played.slice(-PROFILE_ROUNDS).reverse(),
    };
  }

  /** The team as `GET /api/team` gives it to the team's agent. */
  function teamDocument(team: string) {
    const view = store.teamView(team)!;
    const active = store.activeClanOf(team);
    return {
      team: { id: view.id, name: view.name },
      members: view.members.map((m) => ({ email: m.email, name: m.name, joinedAt: m.joinedAt })),
      invitations: view.invitations,
      clan: active,
      clans: store.clansOf(team),
      teamPage: "/team",
      clanPage: active ? `/clans/${active.slug}` : null,
      currentRound: store.currentRound,
      nextRoundAt: coordinator.nextRoundAt,
      ...coordinator.status,
      ...(active ? {} : {
        hint:
          'The team has no active clan. Create one: POST /api/clan with {"name": "...", "source": "<the TypeScript>", "models": [...]}.',
      }),
    };
  }

  function buildApiIndex() {
    return {
      name: "Underpants Game Server",
      tagline: "Phase 1: Collect underpants. Phase 2: Your agent. Phase 3: Profit.",
      status: {
        currentRound: store.currentRound,
        roundInProgress: coordinator.roundInProgress,
        nextRoundAt: coordinator.nextRoundAt,
        ...coordinator.status,
        clans: store.rankedClans().length,
        teams: behindProxy
          ? "made on the Your Team page (/team) by a logged-in person"
          : selfRegistration
          ? 'POST /api/teams with {"name": "..."} (this server has no login in front of it)'
          : "given by the organizer",
        // Not in the final: its games are played ahead of the big screen showing them.
        nextGame: coordinator.final === null ? store.nextGameNumber : null,
        archivedGames: store.archiveSize,
        retainRounds: store.retainRounds,
        oldestRetainedRound: store.oldestRetainedRound,
      },
      rules: publicRules(config),
      budget,
      endpoints: {
        rootPage:
          "GET /  (a list of the pages, for people; this index for a caller that asks for JSON)",
        lobby: "GET /live  (the rankings)",
        clanPage: "GET /clans/:clan  (a clan's page, by its dashed name or id)",
        yourTeamPage:
          "GET /team  (for a logged-in person: their team, its members, its token and its clans; or the forms to create or join one)",
        teamsPage:
          "GET /teams  (every team on the server, oldest first: its colours, its members, its clan and its place in the rankings)",
        aboutPage: "GET /about  (the game and its rules in short, for people)",
        quickstartPage: "GET /quickstart  (the API calls a team's agent makes, in order, as curl)",
        finalRanking:
          "GET /api/final  (the final ranking, once the final has been played and its results shown; the final's games are in no API)",
        health:
          "GET /api/health  (the phase of the event: rounds, last-rounds, last-call, frozen, final or results; how many rounds are left, and when uploads close)",
        rankings: "GET /api/rankings  (the active clans, ranked by points per game)",
        rounds: "GET /api/rounds",
        latestRound: "GET /api/rounds/latest",
        roundDetail: "GET /api/rounds/:round",
        clanRoundFeedback:
          "GET /api/rounds/:round/clans/:clan  (points, rank, stash per game; error messages only with the clan's team's Bearer token)",
        clanProfile:
          "GET /api/clans/:clan  (by dashed name or id: who it is, its versions, its row in the rankings and every round's points, stash and games)",
        gameSummary: "GET /api/games/:id",
        gameReplay: "GET /api/games/:id/replay  (the organizer's admin token only)",
        gameFeedback: "GET /api/games/:id/feedback",
        gameViewer: "GET /games/:id/",
        ...(selfRegistration
          ? {
            registerTeam:
              'POST /api/teams  (JSON body {"name": "your-team"}, answers with your token; only on a server without the login)',
          }
          : {}),
        archive:
          "GET /api/archive?after=<cursor>&limit=<n>  (finished games, oldest first, page by page; with your Bearer token, each game says which clan number your team played, or null)",
        archiveGame:
          "GET /api/archive/games/:id.ndjson  (Authorization: Bearer <token>; one line of JSON per raw fact of a game your team played, with only your own clan's orders, positions and events; the backlog, round 0, is open to all in full)",
        archiveRoster:
          "GET /api/archive/games/:id/roster  (which clan, by id and name, and which team played which clan number)",
        myTeam:
          "GET /api/team  (Authorization: Bearer <token>; your team, its members and invitations, and its active clan or none)",
        members:
          "GET /api/team/members  (Authorization: Bearer <token>; the people on your team and the people invited, by login email)",
        inviteMember:
          'POST /api/team/members  (Authorization: Bearer <token>, JSON body {"email": "anna@example.com"}; an invitation, which the person accepts on their Your Team page)',
        removeMember:
          'DELETE /api/team/members  (Authorization: Bearer <token>, JSON body {"email": "anna@example.com"}; withdraws an invitation or takes a member off, but never the last one)',
        myClanMeta:
          "GET /api/clan  (Authorization: Bearer <token>; your active clan and its versions)",
        myClanSource: "GET /api/clan?source=1  (Authorization: Bearer <token>)",
        createClan:
          'POST /api/clan  (Authorization: Bearer <token>, JSON body {"name": "Laundry Lords", "source": "<TypeScript>", "models": ["model-a"]}; creates your team\'s clan with its first version)',
        uploadClan:
          "PUT /api/clan  (Authorization: Bearer <token>, raw TypeScript body, header X-Models: model-a, model-b; a new version of your active clan)",
        renameClan:
          'PATCH /api/clan  (Authorization: Bearer <token>, JSON body {"name": "New Name"}; old dashed names stay yours and lead to the clan\'s page)',
        retireClan:
          "DELETE /api/clan  (Authorization: Bearer <token>; your clan stops playing from the next round, keeps its games and page, and your team can create a new one)",
        dryRunCheck: "POST /api/clan/check  (Authorization: Bearer <token>, raw TypeScript body)",
        practice:
          "POST /api/practice?game=<n>&seat=<c>  (Authorization: Bearer <token>, raw TypeScript body; plays one game now on a finished game's map and laundry, against your active clan and two starter clans, and saves nothing)",
      },
      archive: {
        retention:
          `Games are kept for the last ${store.retainRounds} rounds, then answer 410 Gone. The backlog (round 0) stays all event.`,
        access:
          "A game of a round holds the map, the laundry, the giant underpants and your own clan's lines: other clans' orders, positions and events are not in it. The backlog, played by house clans before round 1, is in full.",
        lines: {
          game:
            "header: g (game number), r (round), size, turns, clans, burrows, map (rows, # is a wall)",
          orders:
            "n (turn), c (clan), s (turn status), ms, o (the orders as given, null unless s is ok)",
          pos: "n, c, id, x, y: every gnome on the map after turn n (n 0 is the start)",
          events:
            "every engine event with t = its type, n = turn, c = clan, and short keys: dmg, k (count), u (underpants), w (wakes), why, gi (giant underpants id)",
        },
      },
    };
  }

  /** `POST /api/teams` on a server without the login: a team with a name and no members. */
  async function handleSelfRegistration(req: Request): Promise<Response> {
    if (!selfRegistration) {
      return apiError(
        403,
        "teams are not registered through the API on this server",
        behindProxy
          ? "A person creates the team on the Your Team page, /team, and finds its token there."
          : "Ask the organizer for a token.",
      );
    }
    if (coordinator.frozen) {
      return apiError(
        423,
        "registration is closed for the final",
        "The burrows are sealed! The clans are frozen, and no new teams are made.",
      );
    }
    const example = '{"name": "your-team"}';
    const body = await readJson(req, example);
    if (body instanceof Response) return body;
    const name = cleanName(body.name);
    if (name === null) {
      return apiError(
        400,
        "invalid team name",
        `Send \`${example}\`. A name is 1 to ${MAX_NAME_LENGTH} characters with at least one letter or digit.`,
      );
    }
    const made = await store.createTeam({ givenName: name });
    if (made === "taken") {
      return apiError(409, `a team called "${name}" exists`, "Pick another name.");
    }
    if (made === "on-a-team") throw new Error("unreachable");
    return json(
      {
        team: { id: made.id, name },
        token: await store.tokenFor(made.id),
        message: `Welcome, ${name}! Keep the token: it is the key to your team. ` +
          'Now create your clan: POST /api/clan with {"name": "...", "source": "<TypeScript>"}.',
      },
      201,
    );
  }

  /**
   * Runs the sandboxed turn-1 preflight on a source, one at a time per team.
   * Answers the preflight, or a Response if the source is not even worth trying.
   */
  async function preflightSource(
    team: string,
    source: string,
    clan: { id: string; name: string } | undefined,
    run: (preflight: Awaited<ReturnType<typeof runPreflight>>) => Promise<Response>,
  ): Promise<Response> {
    if (inFlightPreflight.has(team)) {
      return apiError(
        429,
        "a preflight check is already running for your team",
        "Hold your gnomes! Wait for your previous upload or check request to finish.",
      );
    }
    if (new TextEncoder().encode(source).byteLength > maxUploadBytes) {
      return apiError(
        413,
        `clan file is too large (limit is ${maxUploadBytes} bytes)`,
        "Keep your single-file clan under 256 KB.",
      );
    }
    if (source.trim().length === 0) {
      return apiError(
        400,
        "empty clan source",
        "Send the TypeScript source of your clan (e.g. `curl --data-binary @clan.ts`).",
      );
    }
    inFlightPreflight.add(team);
    try {
      const preflight = await store.withTempClanFile(
        source,
        (path) => runPreflight(path, config, budget, { team: store.teamName(team), clan }),
      );
      return await run(preflight);
    } finally {
      inFlightPreflight.delete(team);
    }
  }

  function preflightFailed(preflight: Awaited<ReturnType<typeof runPreflight>>, kept: unknown) {
    return json(
      {
        error: preflight.error ?? "clan failed preflight",
        hint: preflight.hint,
        preflight,
        ...(kept === undefined ? {} : { keptVersion: kept }),
      },
      422,
    );
  }

  /**
   * Where a version saved now plays first: the next round, or the final if no
   * more rounds are played. An upload let in before the clans were frozen is
   * saved even if its check finished after, so it can land here frozen.
   */
  function playsFrom(): { round: number | null; created: string; uploaded: string } {
    // The round being played has its clans already, so another must start.
    if (coordinator.anotherRoundStarts) {
      const round = store.nextRoundNumber;
      return {
        round,
        created: `it plays from round ${round}!`,
        uploaded: `is queued for round ${round}!`,
      };
    }
    const text =
      "No more rounds are played, so this version plays the final unless the team uploads again before uploads close.";
    return { round: null, created: `it is in. ${text}`, uploaded: `is in. ${text}` };
  }

  function frozenUploads(): Response {
    return apiError(
      423,
      "clans are frozen for the final",
      "The burrows are sealed! Uploads are closed, and the version each clan has now plays the final.",
    );
  }

  function noClan(team: string): Response {
    const retired = store.clansOf(team).length > 0;
    return apiError(
      404,
      "your team has no active clan",
      retired
        ? 'Its clans are retired or abandoned. Create a new one: POST /api/clan with {"name": "...", "source": "<TypeScript>"}.'
        : 'Create one first: POST /api/clan with {"name": "...", "source": "<TypeScript>", "models": [...]}.',
    );
  }

  /** Why a display name cannot be a clan's, as a 400, or null if it can. */
  function badName(name: string | null): Response | null {
    if (name === null) return apiError(400, "invalid clan name", NAME_HINT);
    const problem = slugProblem(dashedName(name));
    return problem
      ? apiError(400, `the name "${name}" cannot be used: ${problem}`, NAME_HINT)
      : null;
  }

  function nameTaken(name: string): Response {
    return apiError(
      409,
      `the name "${name}" is taken`,
      `Another clan has or had the dashed name ${
        dashedName(name)
      }, and names are never handed on. Pick another name.`,
    );
  }

  async function handleCreateClan(req: Request, team: string): Promise<Response> {
    if (coordinator.frozen) return frozenUploads();
    const example = '{"name": "Laundry Lords", "source": "<TypeScript>", "models": ["model-a"]}';
    const body = await readJson(req, example, maxUploadBytes * 2 + MAX_SMALL_BODY_BYTES);
    if (body instanceof Response) return body;
    // A clan is in time if all of it has arrived, not if its first bytes have.
    if (coordinator.frozen) return frozenUploads();
    const name = cleanName(body.name);
    const bad = badName(name);
    if (bad) return bad;
    if (typeof body.source !== "string") {
      return apiError(400, "the body needs the clan's source", `Send \`${example}\`.`);
    }
    const models = parseModels(body.models);
    if (models === null) return apiError(400, "invalid models", MODELS_HINT);
    const active = store.activeClanOf(team);
    if (active) {
      return apiError(
        409,
        `your team already has an active clan, "${active.name}"`,
        "Upload a new version with PUT /api/clan. A team has one active clan; it retires it with DELETE /api/clan, and only when the team asks for that.",
      );
    }
    if (!store.slugFree(dashedName(name!))) return nameTaken(name!);

    return await preflightSource(team, body.source, { id: "", name: name! }, async (preflight) => {
      if (!preflight.ok) return preflightFailed(preflight, undefined);
      const made = await store.createClan(
        team,
        name!,
        body.source as string,
        preflight,
        models,
        req.headers.get("user-agent"),
      );
      if (made === "active") {
        return apiError(409, "your team already has an active clan", "Upload with PUT /api/clan.");
      }
      if (made === "taken") return nameTaken(name!);
      if (made === "no-team") return apiError(401, "unknown team token");
      const plays = playsFrom();
      return json(
        {
          clan: made.clan,
          clanPage: `/clans/${made.clan.slug}`,
          activeFromRound: plays.round,
          submission: made.submission,
          message:
            `${made.clan.name} is created, v${made.submission.version} passed preflight in ${preflight.ms} ms, and ${plays.created}`,
        },
        201,
      );
    });
  }

  async function handleUpload(req: Request, team: string, save: boolean): Promise<Response> {
    const active = store.activeClanOf(team);
    if (save) {
      if (coordinator.frozen) return frozenUploads();
      if (!active) return noClan(team);
    }
    const models = parseModels(req.headers.get(MODELS_HEADER));
    if (save && models === null) return apiError(400, "invalid X-Models header", MODELS_HINT);
    const read = await readBoundedText(req, maxUploadBytes);
    if (!read.ok) {
      return apiError(read.status, read.error, "Keep your single-file clan under 256 KB.");
    }
    // An upload is in time if all of it has arrived, not if its first bytes
    // have. Once it is in, its check may finish after the freeze.
    if (save && coordinator.frozen) return frozenUploads();
    const clan = active ? { id: active.id, name: active.name } : undefined;
    return await preflightSource(team, read.text, clan, async (preflight) => {
      if (!preflight.ok) {
        return preflightFailed(
          preflight,
          active ? store.clanSubmissions(active.id)?.active.version ?? null : undefined,
        );
      }
      if (!save) {
        return json({
          ok: true,
          saved: false,
          bytes: new TextEncoder().encode(read.text).byteLength,
          preflight,
          message: active
            ? "Preflight passed! Your gnomes are ready to march when you PUT /api/clan."
            : "Preflight passed! Create your clan with it: POST /api/clan.",
        });
      }
      // The clan may have been retired while the preflight ran.
      const still = store.activeClanOf(team);
      if (!still || still.id !== active!.id) return noClan(team);
      const submission = await store.saveSubmission(
        active!.id,
        read.text,
        preflight,
        models!,
        req.headers.get("user-agent"),
      );
      const plays = playsFrom();
      return json({
        clan: still,
        activeFromRound: plays.round,
        submission,
        message:
          `${still.name} v${submission.version} passed preflight in ${preflight.ms} ms and ${plays.uploaded}`,
      });
    });
  }

  async function handleRename(req: Request, clanId: string): Promise<Response> {
    const body = await readJson(req, '{"name": "New Name"}');
    if (body instanceof Response) return body;
    const name = cleanName(body.name);
    const bad = badName(name);
    if (bad) return bad;
    const renamed = await store.renameClan(clanId, name!);
    if (renamed === "taken") return nameTaken(name!);
    if (renamed === "no-clan") return apiError(404, "no such clan");
    return json({
      clan: renamed,
      clanPage: `/clans/${renamed.slug}`,
      oldSlugs: store.getClan(clanId)!.oldSlugs,
      message:
        `The clan is renamed "${renamed.name}". Games already played keep the name they started with.`,
    });
  }

  // ---------------------------------------------------------------------------
  // The final
  // ---------------------------------------------------------------------------

  /**
   * The clans as they would enter the final now: every active clan at its
   * latest version, seeded by its place in the rankings, best first.
   */
  function finalEntrants(): FinalEntrant[] {
    const place = new Map(buildRankings().standings.map((s, i) => [s.clan, i]));
    return store.snapshotActiveClans()
      .map((s) => ({
        clan: s.clan.id,
        name: s.clan.name,
        slug: s.clan.slug,
        team: s.team,
        kit: s.kit ? kitColours(s.kit) : null,
        kitIds: s.kit ?? null,
        version: s.version,
        place: place.get(s.clan.id) ?? Infinity,
      }))
      .sort((a, b) => a.place - b.place || a.name.localeCompare(b.name))
      .map(({ place: _place, ...entrant }, i) => ({ ...entrant, seed: i + 1 }));
  }

  /** What the organizer asks of the final. Each answers why it cannot be done, or null. */
  const FINAL_STEPS: Record<string, () => Promise<string | null>> = {
    "start": () =>
      Promise.resolve(
        // An upload that arrived before the freeze counts: wait for its check.
        inFlightPreflight.size > 0
          ? "An upload is still being checked: try again in a moment."
          : coordinator.startFinal(finalEntrants()),
      ),
    "play-on": () => Promise.resolve(coordinator.resumeQualifier()),
    "play-game": () => coordinator.playGrandGame(),
    "show-result": () => coordinator.revealGrandGame(),
    "show-results": () => coordinator.showResults(),
    "discard": () => coordinator.discardFinal(),
  };

  /**
   * The final ranking for a team's agent, once the results have been shown.
   * The final's games are in no API: this is all there is.
   */
  function finalForAgents() {
    const view = coordinator.finalView([]);
    const entrants = new Map(view.entrants.map((e) => [e.clan, e]));
    const results = view.final?.results ?? null;
    return {
      phase: view.phase,
      results: results === null ? null : results.map((r) => {
        const entrant = entrants.get(r.clan);
        return {
          place: r.place,
          clan: r.clan,
          name: entrant?.name ?? r.clan,
          slug: entrant?.slug ?? null,
          team: entrant?.team ?? null,
          decidedIn: r.from,
          points: r.points,
          stash: r.stash,
        };
      }),
      note: results !== null
        ? "The final ranking. The first four places were decided in the grand final, the others in the qualifier."
        : "The final ranking comes here once the final has been played and the results have been shown on the big screen. The final's games are not in the API.",
    };
  }

  // ---------------------------------------------------------------------------
  // The admin page
  // ---------------------------------------------------------------------------

  function cookie(req: Request, name: string): string | null {
    for (const part of (req.headers.get("cookie") ?? "").split(";")) {
      const at = part.indexOf("=");
      if (at > 0 && part.slice(0, at).trim() === name) {
        try {
          return decodeURIComponent(part.slice(at + 1).trim());
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  async function isAdminToken(token: string | null): Promise<boolean> {
    if (!adminHashPromise || !token) return false;
    return constantTimeEqual(await sha256Hex(token), await adminHashPromise);
  }

  /**
   * Who is asking for the admin page. Behind the login proxy, the organizer's
   * login and nothing else: a token there would be a second way in. Without the
   * proxy nobody is logged in, so the page takes the admin token, kept in a
   * cookie for the session once it has been typed in.
   */
  async function adminAccess(req: Request): Promise<AdminAccess> {
    if (behindProxy) {
      if (adminEmails.size === 0) return "off";
      const email = trustedEmail(req);
      return email !== null && adminEmails.has(email) ? "organizer" : "not-organizer";
    }
    if (!adminHashPromise) return "off";
    return (await isAdminToken(cookie(req, ADMIN_COOKIE))) ? "organizer" : "ask-token";
  }

  async function adminPage(
    req: Request,
    access: AdminAccess,
    extra: { problem?: string | null; status?: number; view?: "day" | "uploads" } = {},
  ): Promise<Response> {
    const body = await renderAdmin({
      access,
      store,
      coordinator,
      intervalMs: options.intervalMs ?? 0,
      problem: extra.problem ?? null,
    }, extra.view);
    const status = extra.status ??
      (access === "organizer" ? 200 : access === "ask-token" ? 401 : 403);
    return page(req, body, {
      // The page is the organizer's, so no cache may keep it for another.
      "cache-control": "no-store",
      "content-security-policy": ADMIN_CSP,
    }, status);
  }

  function seeAdminPage(extra: Record<string, string> = {}): Response {
    return new Response(null, {
      status: 303,
      headers: gnomeHeaders({ location: "/admin", "cache-control": "no-store", ...extra }),
    });
  }

  async function handleAdminPost(req: Request): Promise<Response> {
    // A form on another site cannot send these for the organizer.
    const site = req.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none") {
      return apiError(403, "this form can only be sent from the admin page");
    }
    const access = await adminAccess(req);
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return await adminPage(req, access, { problem: "That was not a form.", status: 400 });
    }
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const action = field("action");

    if (action === "login" && access === "ask-token") {
      const token = field("token");
      if (!(await isAdminToken(token))) {
        return await adminPage(req, access, {
          problem: "That is not the admin token this server was started with.",
          status: 403,
        });
      }
      // For this browser session and this page only, and never sent from another site.
      return seeAdminPage({
        "set-cookie": `${ADMIN_COOKIE}=${
          encodeURIComponent(token)
        }; Path=/admin; HttpOnly; SameSite=Strict`,
      });
    }
    if (access !== "organizer") return await adminPage(req, access);

    if (action.startsWith("final-")) {
      const name = action.slice("final-".length);
      const step = Object.hasOwn(FINAL_STEPS, name) ? FINAL_STEPS[name] : null;
      if (!step) {
        return await adminPage(req, access, {
          problem: "The server does not know that form.",
          status: 400,
        });
      }
      // The two steps that cannot be taken back ask for a tick first.
      if ((action === "final-start" || action === "final-discard") && field("confirm") !== "yes") {
        return await adminPage(req, access, {
          problem: "Tick the box to confirm it first.",
          status: 400,
        });
      }
      const problem = await step();
      if (problem) return await adminPage(req, access, { problem, status: 409 });
      await coordinator.eventSaved;
      return seeAdminPage();
    }

    const asked = phaseAction({
      do: action,
      rounds: field("rounds"),
      lastCallMinutes: field("lastCallMinutes"),
    });
    if (typeof asked === "string") {
      return await adminPage(req, access, {
        problem: `That could not be read: ${asked}.`,
        status: 400,
      });
    }
    const problem = coordinator.organize(asked);
    if (problem) return await adminPage(req, access, { problem, status: 409 });
    await coordinator.eventSaved;
    return seeAdminPage();
  }

  // ---------------------------------------------------------------------------
  // The Your Team page
  // ---------------------------------------------------------------------------

  async function yourTeamPage(
    req: Request,
    email: string | null,
    extra: {
      note?: YourTeamNote | null;
      problem?: string | null;
      status?: number;
      trying?: { hat: string; tunic: string } | null;
    } = {},
  ): Promise<Response> {
    const team = email ? store.teamOfMember(email) : null;
    const body = await renderYourTeam({
      behindProxy,
      email,
      store,
      team,
      token: team ? await store.tokenFor(team) : null,
      note: extra.note ?? null,
      problem: extra.problem ?? null,
      trying: extra.trying ?? null,
    });
    return page(req, body, {
      // The page is one person's, so no cache may keep it for another.
      "cache-control": "no-store",
      "content-security-policy": YOUR_TEAM_CSP,
    }, extra.status ?? 200);
  }

  /** After a form that changed something: back to the page, with a note of what happened. */
  function seeTeamPage(note: YourTeamNote): Response {
    return new Response(null, {
      status: 303,
      headers: gnomeHeaders({ location: `/team?done=${note}`, "cache-control": "no-store" }),
    });
  }

  /** Who a person meant by what they typed: an email address, or one person on the list. */
  function resolvePerson(typed: string): { email: string } | { problem: string } {
    const email = normalizeEmail(typed);
    if (email !== null) return { email };
    // "Name <email>" as a datalist may fill it in.
    const inBrackets = /<([^<>]+)>\s*$/.exec(typed);
    if (inBrackets) {
      const inner = normalizeEmail(inBrackets[1]);
      if (inner !== null) return { email: inner };
    }
    const found = store.players.search(typed);
    if (found.length === 1) return { email: found[0].email };
    if (found.length > 1) {
      return {
        problem: `"${typed}" matches ${found.length} people: ${
          found.slice(0, 5).map((p) => p.name).join(", ")
        }${found.length > 5 ? " and more" : ""}. Type more of the name, or the email address.`,
      };
    }
    return { problem: `Nobody on the list matches "${typed}". Type their email address instead.` };
  }

  async function handleYourTeamPost(req: Request): Promise<Response> {
    // A form on another site cannot send these for the person.
    const site = req.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none") {
      return apiError(403, "this form can only be sent from the Your Team page");
    }
    const email = trustedEmail(req);
    if (email === null) return await yourTeamPage(req, null, { status: 403 });
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return await yourTeamPage(req, email, { problem: "That was not a form.", status: 400 });
    }
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const action = field("action");
    const team = store.teamOfMember(email);
    const problem = (text: string, status = 400) =>
      yourTeamPage(req, email, { problem: text, status });

    if (action === "create") {
      if (coordinator.frozen) return await problem("Creating teams is closed for the final.", 423);
      const made = await store.createTeam({ createdBy: email });
      if (made === "on-a-team") {
        return await problem("You are on a team already. Leave it first.", 409);
      }
      if (made === "taken") throw new Error("unreachable");
      return seeTeamPage("created");
    }
    if (action === "accept" || action === "join-token") {
      let target: string | null;
      if (action === "accept") {
        target = field("team");
      } else {
        const token = field("token");
        target = token ? await store.authenticateTeam(token) : null;
        if (target === null) {
          return await problem(
            "The server does not know that token. A member of the team finds it on their Your Team page.",
            403,
          );
        }
      }
      const joined = await store.join(target, email, { byToken: action === "join-token" });
      if (joined === "on-a-team") {
        return await problem("You are on a team already. Leave it before you join another.", 409);
      }
      if (joined === "no-invitation" || joined === "no-team") {
        return await problem("That invitation is no longer open.", 404);
      }
      if (joined === "full") {
        return await problem(
          `That team has ${MAX_TEAM_MEMBERS} people already, which is as many as a team holds.`,
          403,
        );
      }
      return seeTeamPage("joined");
    }

    // Everything else is for a member of a team.
    if (team === null) return await problem("You are not on a team.", 409);
    if (action === "invite") {
      const typed = field("who");
      if (!typed) return await problem("Type a name or an email address to invite.");
      const who = resolvePerson(typed);
      if ("problem" in who) return await problem(who.problem);
      const outcome = await store.invite(team, who.email, email);
      if (outcome === "member") return await problem(`${who.email} is on the team already.`, 409);
      if (outcome === "full") {
        return await problem(
          `The team has ${MAX_INVITATIONS} open invitations. Withdraw one first.`,
          403,
        );
      }
      return seeTeamPage("invited");
    }
    if (action === "withdraw") {
      const who = normalizeEmail(field("email"));
      if (who === null || !(await store.withdrawInvitation(team, who))) {
        return await problem("There is no such invitation.", 404);
      }
      return seeTeamPage("withdrawn");
    }
    if (action === "leave") {
      const last = store.teamView(team)!.members.length === 1;
      if (last && coordinator.frozen) {
        return await problem(
          "The clans are frozen for the final, and you are the last member: the team stays until the final is over.",
          423,
        );
      }
      if (last && field("confirm") !== "end") {
        return await problem(
          "You are the last member. Tick the box to confirm that the team ends when you leave.",
        );
      }
      if (!last && field("confirm") !== "leave") {
        return await problem("Tick the box to confirm that you are leaving the team.");
      }
      const outcome = await store.removeMember(team, email, { allowLast: true });
      return seeTeamPage(outcome === "ended" ? "ended" : "left");
    }
    if (action === "kit") {
      const kit = { hat: field("hat"), tunic: field("tunic") };
      const picked = (problemText: string, status: number) =>
        yourTeamPage(req, email, { problem: problemText, status, trying: kit });
      const outcome = await store.setKit(team, kit);
      if (outcome === "invalid") return await problem("Pick a hat colour and a tunic colour.");
      if (outcome === "taken") {
        return await picked("Another team wears those colours. Pick another hat or tunic.", 409);
      }
      if (outcome === "no-team") return await problem("You are not on a team.", 409);
      return seeTeamPage("kit");
    }
    return await problem("The server does not know that form.");
  }

  /**
   * A practice game: the clan in the body plays one game right now, against
   * the team's active clan and house clans, on the map and laundry of a game
   * that is in the archive. The answer carries all there is to know about it,
   * and nothing is saved.
   */
  async function handlePractice(req: Request, team: string, url: URL): Promise<Response> {
    const rival = coordinator.practiceRival;
    if (!coordinator.practiceOffered || rival === null) {
      return apiError(503, "practice games are off on this server");
    }
    if (coordinator.frozen) {
      return apiError(
        423,
        "practice is closed for the final",
        "The burrows are sealed! Clans are frozen, so there is nothing left to try out.",
      );
    }
    if (inFlightPractice.has(team)) {
      return apiError(
        429,
        "a practice game is already being played for your team",
        "One at a time! Wait for the answer to your previous practice game.",
      );
    }
    const active = store.activeClanOf(team);
    if (!active) return noClan(team);
    // Taken before the first wait, so that two requests sent at once cannot both pass.
    inFlightPractice.add(team);
    try {
      return await playPracticeGame(req, team, active, url, rival);
    } finally {
      inFlightPractice.delete(team);
    }
  }

  async function playPracticeGame(
    req: Request,
    team: string,
    active: { id: string; name: string },
    url: URL,
    rival: { name: string; file: string },
  ): Promise<Response> {
    const gameArg = url.searchParams.get("game");
    if (gameArg !== null && !/^[1-9][0-9]{0,8}$/.test(gameArg)) {
      return apiError(
        400,
        "invalid game",
        "Pass `game` as the number of a game in the archive, or leave it out for a random one.",
      );
    }
    const seatArg = url.searchParams.get("seat");
    if (seatArg !== null && !(/^[0-9]$/.test(seatArg) && Number(seatArg) < config.clans)) {
      return apiError(
        400,
        "invalid seat",
        `Pass \`seat\` as the clan number to play as, 0 to ${
          config.clans - 1
        }, or leave it out for a random one.`,
      );
    }

    const read = await readBoundedText(req, maxUploadBytes);
    if (!read.ok) {
      return apiError(read.status, read.error, "Keep your single-file clan under 256 KB.");
    }
    const source = read.text;
    if (source.trim().length === 0) {
      return apiError(
        400,
        "empty clan",
        "Send the raw TypeScript source of your clan in the request body (e.g. `curl --data-binary @clan.ts`).",
      );
    }

    // The game to play on: one whose map and laundry the archive has shown already.
    const archived = store.listArchive(0, Number.MAX_SAFE_INTEGER).entries;
    let ground: { entry: (typeof archived)[number]; replay: Replay } | null = null;
    if (gameArg !== null) {
      const number = Number(gameArg);
      const entry = archived.find((e) => e.game === number);
      if (!entry) {
        return number < store.nextGameNumber
          ? apiError(
            410,
            `game ${number} is not in the archive any more`,
            `Practice games are played on games the archive still holds: the last ${store.retainRounds} rounds and the backlog. See GET /api/archive.`,
          )
          : apiError(
            404,
            `game ${number} has not been played`,
            "Pass the number of a finished game, or leave `game` out for a random one. See GET /api/archive.",
          );
      }
      const replay = await store.readReplay(entry.id);
      if (replay && coordinator.isPracticeGround(replay)) ground = { entry, replay };
    } else {
      const order = archived.map((entry) => ({ entry, at: Math.random() }))
        .sort((a, b) => a.at - b.at);
      for (const { entry } of order) {
        const replay = await store.readReplay(entry.id);
        if (replay && coordinator.isPracticeGround(replay)) {
          ground = { entry, replay };
          break;
        }
      }
    }
    if (ground === null) {
      return apiError(
        409,
        gameArg !== null
          ? `game ${gameArg} was played with other settings than the server has now`
          : "no finished game to play a practice game on yet",
        gameArg !== null
          ? "Leave `game` out for a random one, or pick a later game."
          : "Wait for the first round to finish, then try again.",
      );
    }
    const { entry, replay } = ground;

    return await store.withTempClanFile(source, async (path) => {
      const teamName = store.teamName(team);
      const clan = { id: active.id, name: active.name };
      const preflight = await runPreflight(path, config, budget, { team: teamName, clan });
      if (!preflight.ok) {
        return json(
          {
            error: preflight.error ?? "clan failed preflight",
            hint: preflight.hint,
            preflight,
            saved: false,
          },
          422,
        );
      }

      const live = store.snapshotActiveClans().find((s) => s.clan.id === active.id);
      if (!live) return noClan(team);
      const seat = seatArg !== null ? Number(seatArg) : Math.floor(Math.random() * config.clans);
      // The live clan sits across the map, and house clans take the rest. The
      // clan in the body plays as the team's clan; its live version goes by
      // the version, so that no two clans in the game share an id.
      const liveSeat = (seat + Math.floor(config.clans / 2)) % config.clans;
      const clans: (PracticeEntrant & { is: string; version?: number })[] = [];
      for (let c = 0; c < config.clans; c++) {
        if (c === seat) {
          clans.push({ clan, team: teamName, file: path, is: "practice" });
        } else if (c === liveSeat) {
          clans.push({
            clan: { id: `${clan.id}-v${live.version}`, name: `${clan.name} v${live.version}` },
            team: teamName,
            file: live.filePath,
            is: "live",
            version: live.version,
          });
        } else {
          const nth = clans.filter((e) => e.is === "house").length + 1;
          const name = nth === 1 ? rival.name : `${rival.name}-${nth}`;
          clans.push({ clan: { id: name, name }, team: "house", file: rival.file, is: "house" });
        }
      }

      const played = await coordinator.playPractice(replay, clans);
      if (played === "frozen") {
        return apiError(423, "practice is closed for the final");
      }
      if (played === "stopped" || played === "off") {
        return apiError(503, "the server is not playing practice games right now");
      }

      const mine = played.feedback[seat];
      const other = played.feedback[liveSeat];
      return json({
        team: teamName,
        practice: true,
        saved: false,
        basedOn: { gameId: entry.id, game: entry.game, round: entry.round },
        seat,
        clans: clans.map(({ clan, team, is, version }, c) => ({ c, clan, team, is, version })),
        // Both of the team's clans come with their error messages.
        feedback: played.feedback.map((fb, c) =>
          c === seat || c === liveSeat ? fb : publicFeedback(fb)
        ),
        waitedMs: played.waitedMs,
        wallMs: played.wallMs,
        events: archiveLines(played.replay, played.frames, {
          game: entry.game,
          round: entry.round,
          practice: true,
        }),
        message:
          `Practice game on the map and laundry of game ${entry.game}: your clan hauled home ${mine.stash} underpants (rank ${mine.rank}), ` +
          `your active ${clan.name} v${live.version} ${other.stash} (rank ${other.rank}). Nothing was saved: PUT /api/clan to play it in the rounds.`,
      });
    });
  }

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const { pathname } = url;
    const method = req.method;

    // CORS preflight for agent/browser tools.
    if (method === "OPTIONS" && pathname.startsWith("/api")) {
      return new Response(null, {
        status: 204,
        headers: gnomeHeaders({
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, HEAD, PUT, POST, PATCH, DELETE, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type, X-Models",
        }),
      });
    }

    // The root page, a list of what is on the site, and at `/live` the lobby:
    // the rankings on the big screen. `/` gives the API index instead to a
    // caller that explicitly asks for JSON.
    const isRoot = pathname === "/";
    if (isRoot || pathname === "/live" || pathname === "/live/") {
      if (method !== "GET" && method !== "HEAD") {
        return apiError(405, "method not allowed");
      }
      const accept = req.headers.get("accept") ?? "";
      if (isRoot && accept.includes("application/json") && !accept.includes("text/html")) {
        return publicJson(buildApiIndex());
      }
      return page(req, await Deno.readFile(isRoot ? ROOT_HTML : LOBBY_HTML));
    }

    // A clan's page: its standing and round feedback, for its people. An old
    // dashed name, or the clan's id, sends the browser on to the current one.
    const clanPageMatch = /^\/clans\/([^/]+)\/?$/.exec(pathname);
    if (clanPageMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const key = decodeURIComponent(clanPageMatch[1]);
      const found = store.findClan(key);
      if (!found) {
        return apiError(404, `clan "${key}" not found`, "`GET /api/rankings` lists the clans.");
      }
      if (found.clan.slug !== key) {
        return new Response(null, {
          status: 301,
          headers: gnomeHeaders({ location: `/clans/${found.clan.slug}${url.search}` }),
        });
      }
      return page(req, await Deno.readFile(CLAN_PAGE_HTML));
    }

    // The Your Team page. See server/your_team.ts for what the login email is
    // trusted with. `/clan`, its old address, sends the browser on.
    if (pathname === "/clan" || pathname === "/clan/") {
      return new Response(null, {
        status: 301,
        headers: gnomeHeaders({ location: "/team" }),
      });
    }
    if (pathname === "/team" || pathname === "/team/") {
      if (method === "GET" || method === "HEAD") {
        const done = url.searchParams.get("done") as YourTeamNote | null;
        // `?hat=…&tunic=…` shows colours picked but not yet worn.
        const hat = url.searchParams.get("hat");
        const tunic = url.searchParams.get("tunic");
        const trying = hat && tunic ? { hat, tunic } : null;
        return await yourTeamPage(req, trustedEmail(req), { note: done, trying });
      }
      if (method !== "POST") return apiError(405, "method not allowed");
      if (!behindProxy) return await yourTeamPage(req, null, { status: 403 });
      return await handleYourTeamPost(req);
    }

    // The Teams page: every live team, its members and its clans. It shows
    // nothing private, so it trusts the login only to mark the person's own team.
    if (pathname === "/teams" || pathname === "/teams/") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const email = trustedEmail(req);
      const { standings } = buildRankings();
      const body = await renderTeams({
        store,
        yourTeam: email ? store.teamOfMember(email) : null,
        ranks: new Map(standings.map((row) => [row.clan, row.rank])),
        ranked: standings.length,
      });
      return page(req, body, { "content-security-policy": STATIC_PAGE_CSP });
    }

    // The final's page, for the big screen, with its scripts, and what it is
    // shown of the final: only what the big screen has shown so far.
    if (pathname === "/final" || pathname === "/final/") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return page(req, await Deno.readFile(FINAL_HTML));
    }
    if (pathname in FINAL_SCRIPTS && (method === "GET" || method === "HEAD")) {
      return new Response(await Deno.readFile(FINAL_SCRIPTS[pathname]), {
        headers: gnomeHeaders({
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-cache",
        }),
      });
    }
    if (pathname === "/final/state") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      // Written out here, not by `json`, which drops every key called "seed":
      // a clan's seed in the final is its place in the rankings, not a game's seed.
      const view = coordinator.finalView(finalEntrants());
      return new Response(JSON.stringify(view) + "\n", {
        headers: gnomeHeaders({
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        }),
      });
    }

    // The admin page, where the organizer runs the day. See server/admin.ts.
    if (pathname === "/admin" || pathname === "/admin/") {
      if (method === "GET" || method === "HEAD") {
        return await adminPage(req, await adminAccess(req));
      }
      if (method !== "POST") return apiError(405, "method not allowed");
      return await handleAdminPost(req);
    }
    // Every upload, for the organizer. The token's cookie is sent here too (Path=/admin).
    if (pathname === "/admin/uploads") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return await adminPage(req, await adminAccess(req), { view: "uploads" });
    }
    if (pathname === "/admin.js" && (method === "GET" || method === "HEAD")) {
      return new Response(await Deno.readFile(ADMIN_JS), {
        headers: gnomeHeaders({
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-cache",
        }),
      });
    }

    // The script behind the copy buttons on the root, welcome and Your Team pages.
    if (pathname === "/copy.js" && (method === "GET" || method === "HEAD")) {
      return new Response(await Deno.readFile(COPY_JS), {
        headers: gnomeHeaders({
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-cache",
        }),
      });
    }

    // The script behind the colour picker on the Your Team page.
    if (pathname === "/kit-picker.js" && (method === "GET" || method === "HEAD")) {
      return new Response(await Deno.readFile(KIT_PICKER_JS), {
        headers: gnomeHeaders({
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-cache",
        }),
      });
    }

    // What the rankings page and the clan pages show of the event's phase.
    if (pathname === "/phase.js" && (method === "GET" || method === "HEAD")) {
      return new Response(await Deno.readFile(PHASE_JS), {
        headers: gnomeHeaders({
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-cache",
        }),
      });
    }

    // A kit as a picture, for the Your Team page: `/kit.png?hat=red&tunic=navy`.
    if (pathname === "/kit.png") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const kit = { hat: url.searchParams.get("hat"), tunic: url.searchParams.get("tunic") };
      if (!isKit(kit)) {
        return apiError(
          400,
          "not a kit",
          `hat and tunic are each one of: ${COLOURS.map((c) => c.id).join(", ")}`,
        );
      }
      return new Response(await kitPng(kit), {
        headers: gnomeHeaders({
          "content-type": "image/png",
          "cache-control": "public, max-age=3600",
        }),
      });
    }

    // Reused sprites for the lobby and clan pages.
    if (pathname.startsWith("/sprites/") && (method === "GET" || method === "HEAD")) {
      const asset = await serveViewerAsset(pathname);
      if (asset) return asset;
    }

    // The welcome page, for people who have just logged in. The email header
    // is for the greeting only: see server/welcome.ts.
    if (pathname === "/welcome") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const email = loggedInEmail(req);
      const body = await renderWelcome({
        email,
        behindProxy,
        selfRegistration,
        team: behindProxy && normalizeEmail(email) !== null
          ? store.teamOfMember(normalizeEmail(email)!)
          : null,
      });
      return page(req, body, {
        // The page greets one person, so no cache may keep it for another.
        "cache-control": "no-store",
        // Nothing on it runs a script or loads anything but the gnome sprite.
        "content-security-policy": STATIC_PAGE_CSP,
      });
    }

    // The API quickstart: the calls a team's agent makes, in order, as curl.
    if (pathname === "/quickstart" || pathname === "/quickstart/") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return page(req, await Deno.readFile(QUICKSTART_HTML));
    }

    // The about page: the game and its rules in short, for people.
    // Its numbers are the public rules, the ones `GET /api` gives out.
    if (pathname === "/about") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const body = await renderAbout({ rules: publicRules(config), windowRounds });
      return page(req, body, {
        // Nothing on it runs a script or loads anything but the gnome sprite.
        "content-security-policy": STATIC_PAGE_CSP,
      });
    }

    // Self-documenting API index.
    if (pathname === "/api" || pathname === "/api/") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return publicJson(buildApiIndex());
    }

    if (pathname === "/api/health") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return publicJson({
        ok: true,
        round: store.currentRound,
        carryCap: config.carryCap,
        roundInProgress: coordinator.roundInProgress,
        nextRoundAt: coordinator.nextRoundAt,
        ...coordinator.status,
        uptimeMs: Date.now() - startedAt,
      });
    }

    // `/api/ladder` is the old name, kept so an agent that learnt it still gets an answer.
    if (pathname === "/api/rankings" || pathname === "/api/ladder") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return publicJson(buildRankings());
    }

    if (pathname === "/api/rounds") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const rounds = store.allRounds().reverse().map((r) => {
        const leader = r.clans.find((t) => !t.isReference) ?? r.clans[0] ?? null;
        return {
          round: r.round,
          carryCap: r.carryCap,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          durationMs: r.durationMs,
          featuredGameId: r.featuredGameId,
          gameCount: r.games.length,
          leader: leader
            ? { clan: leader.clan, name: leader.name, team: leader.team, points: leader.points }
            : null,
        };
      });
      return publicJson({
        currentRound: store.currentRound,
        roundInProgress: coordinator.roundInProgress,
        nextRoundAt: coordinator.nextRoundAt,
        rounds,
      });
    }

    // GET /api/rounds/:round/clans/:clan, and the same for the clan's page at
    // /clans/:clan/rounds/:round, behind the login, where a member's login shows
    // the clan's error messages.
    const roundClanMatch =
      /^(?:\/api\/rounds\/(latest|[0-9]+)\/clans\/([^/]+)|\/clans\/([^/]+)\/rounds\/(latest|[0-9]+))$/
        .exec(pathname);
    if (roundClanMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const roundArg = roundClanMatch[1] ?? roundClanMatch[4];
      const rawClan = roundClanMatch[2] ?? roundClanMatch[3];
      const key = decodeURIComponent(rawClan);
      const round = roundArg === "latest" ? store.latestRound() : store.getRound(Number(roundArg));
      if (!round) {
        return apiError(
          404,
          roundArg === "latest" ? "no rounds have finished yet" : `round ${roundArg} not found`,
          "Check `GET /api/rounds` to see completed rounds.",
        );
      }
      const clan = store.findClan(key)?.clan ?? null;
      const clanSummary = clan ? round.clans.find((t) => t.clan === clan.id) : undefined;
      if (!clan || !clanSummary) {
        return apiError(
          404,
          `clan "${key}" did not play in round ${round.round}`,
          `Clans in round ${round.round}: ${
            round.clans.filter((t) => !t.isReference).map((t) => t.name).join(", ") || "none"
          }.`,
        );
      }
      if (store.isRoundExpired(round.round)) {
        return apiError(
          410,
          `the feedback for round ${round.round} is gone`,
          `The server only keeps the last ${store.retainRounds} rounds of per-game feedback (round ${store.oldestRetainedRound} on). ` +
            "Points stay in the rankings and in GET /api/rounds/:round.",
        );
      }
      const own = await seesErrorsOf(req, clan.team);
      const games: ClanRoundDetail["games"] = [];
      for (const game of round.games) {
        const seat = game.clans.findIndex((c) => c.id === clan.id);
        if (seat < 0) continue;
        const doc = await store.readGameFeedback(game.id);
        if (!doc) continue;
        const fb = doc.feedback[seat];
        games.push({
          gameId: game.id,
          game: game.game ?? null,
          seat,
          clans: doc.clans,
          teams: doc.teams,
          versions: doc.versions,
          feedback: own ? fb : publicFeedback(fb),
          archiveUrl: `/api/archive/games/${game.id}.ndjson`,
          viewerUrl: `/games/${game.id}/?view=${seat + 1}`,
        });
      }
      const detail: ClanRoundDetail & { errorsShown: boolean; hint?: string } = {
        round: round.round,
        summary: clanSummary,
        games,
        errorsShown: own,
        ...(own ? {} : {
          hint: "Send your team's `Authorization: Bearer <token>` to see your own error messages.",
        }),
      };
      return json(detail, 200, { "access-control-allow-origin": "*", vary: "authorization" });
    }

    const roundMatch = /^\/api\/rounds\/(latest|[0-9]+)$/.exec(pathname);
    if (roundMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const roundArg = roundMatch[1];
      const round = roundArg === "latest" ? store.latestRound() : store.getRound(Number(roundArg));
      if (!round) {
        return apiError(
          404,
          roundArg === "latest" ? "no rounds have finished yet" : `round ${roundArg} not found`,
          "Wait for the first round to finish, then try again.",
        );
      }
      return publicJson({ ...round, retained: !store.isRoundExpired(round.round) });
    }

    // GET /api/games/:id, /replay, /feedback
    const gameMatch = /^\/api\/games\/([a-zA-Z0-9_-]+)(?:\/(replay|feedback))?$/.exec(pathname);
    if (gameMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const [, gameId, sub] = gameMatch;
      const summary = store.getGameSummary(gameId);
      if (!summary) {
        return apiError(404, `game "${gameId}" not found`);
      }
      const immutable = { "cache-control": "public, max-age=31536000, immutable" };
      const expired = store.isExpired(gameId);
      if (!sub) {
        return publicJson(
          expired ? { ...summary, expired: true } : {
            ...summary,
            expired: false,
            feedbackUrl: `/api/games/${gameId}/feedback`,
            archiveUrl: `/api/archive/games/${gameId}.ndjson`,
            rosterUrl: `/api/archive/games/${gameId}/roster`,
            viewerUrl: `/games/${gameId}/`,
          },
        );
      }
      if (expired) return gone(gameId);
      if (sub === "replay") {
        if (!(await isAdmin(req))) {
          return apiError(
            403,
            "replays are for the organizer",
            "Your own clan's orders, positions and events are in GET /api/archive/games/:id.ndjson, with your team's Bearer token. People can watch every game at /games/:id/.",
          );
        }
        const replay = await store.readReplay(gameId);
        if (!replay) return apiError(404, `replay for "${gameId}" not found`);
        return publicJson(replay, 200, {
          "cache-control": "private, max-age=31536000, immutable",
          vary: "authorization",
        });
      }
      if (sub === "feedback") {
        const doc = await store.readGameFeedback(gameId);
        if (!doc) return apiError(404, `feedback for "${gameId}" not found`);
        return publicJson({ ...doc, feedback: doc.feedback.map(publicFeedback) }, 200, immutable);
      }
    }

    // The event archive: a listing read page by page, one NDJSON file and one roster per game.
    if (pathname === "/api/archive" || pathname === "/api/archive/") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const afterArg = url.searchParams.get("after");
      const limitArg = url.searchParams.get("limit");
      if (afterArg !== null && !/^[0-9]{1,15}$/.test(afterArg)) {
        return apiError(
          400,
          "invalid cursor",
          "Pass `after` exactly as a previous page's `next` gave it, or leave it out to start from the oldest game.",
        );
      }
      if (limitArg !== null && !/^[0-9]{1,4}$/.test(limitArg)) {
        return apiError(400, "invalid limit", `Use a whole number from 1 to ${ARCHIVE_MAX_LIMIT}.`);
      }
      const after = afterArg === null ? 0 : Number(afterArg);
      const limit = Math.max(
        1,
        Math.min(ARCHIVE_MAX_LIMIT, limitArg === null ? ARCHIVE_DEFAULT_LIMIT : Number(limitArg)),
      );
      const page = store.listArchive(after, limit);
      const last = page.entries[page.entries.length - 1];
      const team = await optionalTeam(req);
      return publicJson({
        games: page.entries.map((e) => ({
          cursor: String(e.seq),
          id: e.id,
          game: e.game,
          round: e.round,
          finishedAt: e.finishedAt,
          ...(team === null ? {} : { clan: seatOf(e.id, team) }),
          events: `/api/archive/games/${e.id}.ndjson`,
          roster: `/api/archive/games/${e.id}/roster`,
        })),
        next: String(last ? last.seq : after),
        more: page.more,
        missed: page.missed,
        retainRounds: store.retainRounds,
        oldestRetainedRound: store.oldestRetainedRound,
        hint: page.more
          ? "More games are waiting: ask again with after=<next>."
          : "That is everything so far. New games appear as they finish: ask again later with after=<next>.",
      });
    }

    const archiveMatch = /^\/api\/archive\/games\/([a-zA-Z0-9_-]+)(\.ndjson|\/roster)$/.exec(
      pathname,
    );
    if (archiveMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const [, gameId, kind] = archiveMatch;
      if (store.isExpired(gameId)) return gone(gameId);
      const immutable = { "cache-control": "public, max-age=31536000, immutable" };
      const privateImmutable = {
        "cache-control": "private, max-age=31536000, immutable",
        vary: "authorization",
      };
      if (kind === ".ndjson") {
        const summary = store.getGameSummary(gameId);
        let clans: number[] | null = null;
        // The backlog is house clans only, so it is open in full. Fails closed
        // if the summary is missing.
        if (summary?.round !== 0 && !(await isAdmin(req))) {
          const team = await requireTeam(req);
          if (team instanceof Response) return team;
          clans = summary ? teamSeats(summary, team) : [];
          if (clans.length === 0) {
            return apiError(
              403,
              `your team did not play game "${gameId}"`,
              "You get the events of your own games, and of the backlog (round 0). With your token, GET /api/archive says which clan you played in each game.",
            );
          }
        }
        const all = await store.readArchiveLines(gameId);
        if (all === null) {
          return apiError(404, `game "${gameId}" is not in the archive`, "See GET /api/archive.");
        }
        const lines = clans === null ? all : clanArchiveLines(all, clans);
        return new Response(lines, {
          headers: gnomeHeaders({
            "content-type": "application/x-ndjson; charset=utf-8",
            "access-control-allow-origin": "*",
            // What a request gets depends on its token, so no shared cache may keep it.
            ...(clans === null && summary?.round === 0 ? immutable : privateImmutable),
          }),
        });
      }
      const roster = await store.readArchiveRoster(gameId);
      if (roster === null) {
        return apiError(404, `game "${gameId}" is not in the archive`, "See GET /api/archive.");
      }
      return publicJson(roster, 200, immutable);
    }

    // Embedded browser replay viewer at /games/:id/
    const viewerRedirect = /^\/games\/([a-zA-Z0-9_-]+)$/.exec(pathname);
    if (viewerRedirect) {
      const gameId = viewerRedirect[1];
      const ofFinal = coordinator.finalGameKits(gameId) !== null;
      if (!ofFinal && !store.getGameSummary(gameId)) {
        return apiError(404, `game "${gameId}" not found`);
      }
      if (!ofFinal && store.isExpired(gameId)) return gone(gameId);
      return new Response(null, {
        status: 302,
        headers: gnomeHeaders({ location: `/games/${gameId}/${url.search}` }),
      });
    }

    const viewerMatch = /^\/games\/([a-zA-Z0-9_-]+)(\/.*)$/.exec(pathname);
    if (viewerMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const [, gameId, subpath] = viewerMatch;
      // A game of the final is no round's game: the viewer plays it once the
      // big screen does, and nothing else knows of it.
      const finalKits = coordinator.finalGameKits(gameId);
      const summary = finalKits ? { kits: finalKits } : store.getGameSummary(gameId);
      if (!summary) return apiError(404, `game "${gameId}" not found`);
      if (!finalKits && store.isExpired(gameId)) return gone(gameId);
      if (subpath === "/events") {
        // Only the viewer page's ticket, or the organizer, gets every clan's moves.
        const ticket = url.searchParams.get("ticket");
        if (!(await viewerTickets.check(gameId, ticket)) && !(await isAdmin(req))) {
          return apiError(
            401,
            "the viewer stream is for the viewer page",
            "People watch at /games/:id/ in a browser. Your own clan's orders, positions and events are in GET /api/archive/games/:id.ndjson, with your team's Bearer token.",
          );
        }
        const replay = finalKits
          ? await store.readFinalReplay(gameId)
          : await store.readReplay(gameId);
        if (!replay) return apiError(404, `replay for "${gameId}" not found`);
        let frames;
        try {
          frames = coordinator.frames(replay);
        } catch (err) {
          return apiError(500, `cannot play "${gameId}" back: ${(err as Error).message}`);
        }
        const feed = new GameFeed({
          map: replay.map,
          teams: replay.teams,
          clans: replay.clans,
          config: replay.config,
          ...(summary.kits ? { kits: summary.kits } : {}),
        });
        for (const frame of frames) feed.push(frame);
        feed.end();
        return sseResponse(feed, signal);
      }
      const ticket = TICKETED_PAGES.has(subpath) ? await viewerTickets.issue(gameId) : undefined;
      const asset = await serveViewerAsset(subpath, ticket);
      if (asset) return asset;
      return apiError(404, "viewer asset not found");
    }

    // GET /api/clans/:clan, by dashed name (current or old) or id, and the same
    // for the clan's page at /clans/:clan/profile, behind the login, where it
    // also says whether the person asking is on the clan's team.
    const clanMatch = /^(?:\/api\/clans\/([^/]+)|\/clans\/([^/]+)\/profile)$/.exec(pathname);
    if (clanMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const key = decodeURIComponent(clanMatch[1] ?? clanMatch[2]);
      const found = store.findClan(key);
      if (!found) {
        return apiError(404, `clan "${key}" not found`, "`GET /api/rankings` lists the clans.");
      }
      const email = trustedEmail(req);
      return json(
        {
          ...buildClanProfile(found.clan.id),
          // Who is asking, for the page: whether it shows the team's error messages to members,
          // or asks for the token instead.
          loginProxy: behindProxy,
          member: email !== null && store.teamOfMember(email) === found.clan.team,
        },
        200,
        { "access-control-allow-origin": "*" },
      );
    }

    // Registering a team through the API: only on a server without the login.
    if (pathname === "/api/teams") {
      if (method !== "POST") {
        return apiError(
          405,
          "method not allowed",
          "Use `POST /api/teams` to register a team. `GET /api/rankings` lists the clans.",
        );
      }
      return await handleSelfRegistration(req);
    }

    // Authenticated team endpoints
    if (pathname === "/api/team") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      return json(teamDocument(team));
    }

    // The people on a team, by login email, and the people invited. The agent
    // invites; the person joins on their own Your Team page.
    if (pathname === "/api/team/members") {
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      const listing = () => {
        const view = store.teamView(team)!;
        return {
          team: { id: view.id, name: view.name },
          members: view.members.map((m) => ({ email: m.email, name: m.name })),
          invitations: view.invitations,
          maxMembers: MAX_TEAM_MEMBERS,
        };
      };
      if (method === "GET" || method === "HEAD") return json(listing());
      if (method !== "POST" && method !== "DELETE") return apiError(405, "method not allowed");
      const body = await readJson(req, '{"email": "anna@example.com"}');
      if (body instanceof Response) return body;
      const email = normalizeEmail(body.email);
      if (email === null) {
        return apiError(
          400,
          "the body needs an email address",
          'Send JSON like {"email": "anna@example.com"}: the address the person logs in to the site with.',
        );
      }
      if (method === "DELETE") {
        if (await store.withdrawInvitation(team, email)) {
          return json({ email, withdrawn: true, ...listing() });
        }
        const removed = await store.removeMember(team, email, { allowLast: false });
        if (removed === "last") {
          return apiError(
            409,
            `${email} is the team's last member`,
            "The last member stays: only they can leave, on their Your Team page, and that ends the team.",
          );
        }
        if (removed === "not-a-member") {
          return apiError(404, `${email} is neither on the team nor invited`);
        }
        return json({ email, removed: true, ...listing() });
      }
      const outcome = await store.invite(team, email, null);
      if (outcome === "full") {
        return apiError(
          403,
          `the team has ${MAX_INVITATIONS} open invitations, which is the most`,
          "Withdraw one with DELETE /api/team/members first.",
        );
      }
      if (outcome === "member") return json({ email, member: true, ...listing() });
      return json({
        email,
        invited: true,
        ...listing(),
        message:
          `${email} is invited. They join by pressing Join on their own Your Team page, /team, after they log in. ` +
          "Someone on another team leaves it first.",
      });
    }

    if (pathname === "/api/clan") {
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      if (method === "POST") return await handleCreateClan(req, team);
      if (method === "PUT") return await handleUpload(req, team, true);
      const active = store.activeClanOf(team);
      if (method === "GET" || method === "HEAD") {
        if (!active) return noClan(team);
        const wantSource = url.searchParams.get("source");
        if (wantSource === "1" || wantSource === "true") {
          const source = await store.readClanSource(active.id);
          if (source === null) return apiError(404, "clan source not found");
          return new Response(source, {
            headers: gnomeHeaders({
              "content-type": "text/typescript; charset=utf-8",
              "cache-control": "no-store",
            }),
          });
        }
        const subs = store.clanSubmissions(active.id)!;
        return json({
          clan: active,
          clanPage: `/clans/${active.slug}`,
          active: subs.active,
          history: subs.history,
        });
      }
      if (method === "PATCH") {
        if (!active) return noClan(team);
        return await handleRename(req, active.id);
      }
      if (method === "DELETE") {
        if (!active) return noClan(team);
        if (coordinator.frozen) {
          return apiError(
            423,
            "clans are frozen for the final",
            "The burrows are sealed! No clan is retired now: the one the team has plays the final.",
          );
        }
        await store.retireClan(active.id);
        return json({
          clan: active,
          retired: true,
          message: `${active.name} is retired: ` + (coordinator.anotherRoundStarts
            ? `it stops playing from round ${store.nextRoundNumber}. `
            : "it plays no more, and no more rounds are played. A team without an active clan is not in the final: create a new one before uploads close. ") +
            "Its games, archive and page stay, and its name stays taken. Your team can create a new clan with POST /api/clan.",
        });
      }
      return apiError(
        405,
        "method not allowed",
        "Use POST /api/clan to create, PUT to upload, PATCH to rename, DELETE to retire, GET to inspect.",
      );
    }

    if (pathname === "/api/clan/check") {
      if (method !== "POST") {
        return apiError(
          405,
          "method not allowed",
          "Use `POST /api/clan/check` with raw TypeScript source.",
        );
      }
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      return await handleUpload(req, team, false);
    }

    if (pathname === "/api/practice") {
      if (method !== "POST") {
        return apiError(
          405,
          "method not allowed",
          "Use `POST /api/practice` with raw TypeScript source.",
        );
      }
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      return await handlePractice(req, team, url);
    }

    // The final ranking, once the results have been shown. Nothing else of the final is in the API.
    if (pathname === "/api/final") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return publicJson(finalForAgents());
    }

    // The organizer running the final: starting it, each grand final game and its result, the results.
    if (pathname === "/api/admin/final") {
      if (method !== "POST") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      const example = '{"do": "start"}';
      const body = await readJson(req, example);
      if (body instanceof Response) return body;
      const step = typeof body.do === "string" && Object.hasOwn(FINAL_STEPS, body.do)
        ? FINAL_STEPS[body.do]
        : null;
      if (!step) {
        return apiError(
          400,
          `unknown "do": ${JSON.stringify(body.do)}`,
          `Send \`${example}\`, or "do" as one of "play-game", "show-result", "show-results", "play-on" (a qualifier that stopped) or "discard".`,
        );
      }
      const problem = await step();
      if (problem) return apiError(409, problem);
      await coordinator.eventSaved;
      return json({ ...coordinator.status, step: coordinator.finalStep });
    }

    // Admin endpoints (enabled only when `--admin-token` is set)
    if (pathname === "/api/admin/round") {
      if (method !== "POST") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      if (!coordinator.roundsArePlayed) {
        return apiError(
          409,
          "no rounds are played now",
          `The event is in the phase "${coordinator.phase}". POST /api/admin/phase with {"do": "back-to-rounds"} plays rounds again.`,
        );
      }
      const summary = await coordinator.runRoundNow();
      if (!summary) {
        return apiError(
          409,
          "no active clans",
          "A team creates its clan with POST /api/clan before a round can be played.",
        );
      }
      return json(summary);
    }

    if (pathname === "/api/admin/freeze") {
      if (method !== "POST") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      const body = await readJson(req, '{"frozen": true}');
      if (body instanceof Response) return body;
      if (typeof body.frozen !== "boolean") {
        return apiError(400, "expected boolean `frozen` field");
      }
      // As it always did: frozen at once, or rounds and uploads as on any other minute.
      const wanted = body.frozen ? coordinator.frozen : coordinator.phase === "rounds";
      const problem = wanted
        ? null
        : coordinator.organize({ do: body.frozen ? "freeze" : "back-to-rounds" });
      if (problem) return apiError(409, problem);
      await coordinator.eventSaved;
      return json({
        ...coordinator.status,
        message: body.frozen
          ? "Burrows sealed! Clan uploads are frozen for the final."
          : "Burrows reopened! Rounds are played and teams may upload again.",
      });
    }

    // The phase of the event, and the organizer moving it on or back.
    if (pathname === "/api/admin/phase") {
      const denied = await requireAdmin(req);
      if (denied) return denied;
      if (method === "GET" || method === "HEAD") return json(coordinator.status);
      if (method !== "POST") return apiError(405, "method not allowed");
      const body = await readJson(req, PHASE_EXAMPLE);
      if (body instanceof Response) return body;
      const action = phaseAction(body);
      if (typeof action === "string") return apiError(400, action, PHASE_HINT);
      const problem = coordinator.organize(action);
      if (problem) return apiError(409, problem);
      await coordinator.eventSaved;
      return json(coordinator.status);
    }

    // The organizer's view of the teams, adding one, and replacing a lost token.
    if (pathname === "/api/admin/teams") {
      const denied = await requireAdmin(req);
      if (denied) return denied;
      if (method === "GET" || method === "HEAD") {
        return json({
          teams: store.liveTeamIds().map((id) => {
            const view = store.teamView(id)!;
            return {
              id,
              name: view.name,
              members: view.members.map((m) => m.email),
              invitations: view.invitations.map((i) => i.email),
              clan: store.activeClanOf(id),
              clans: store.clansOf(id),
            };
          }),
        });
      }
      if (method !== "POST") return apiError(405, "method not allowed");
      const body = await readJson(req, '{"name": "gnomads"}');
      if (body instanceof Response) return body;
      const name = cleanName(body.name);
      if (name === null) {
        return apiError(
          400,
          "invalid team name",
          `1 to ${MAX_NAME_LENGTH} characters with a letter or digit.`,
        );
      }
      const made = await store.createTeam({ givenName: name });
      if (made === "taken") return apiError(409, `a team called "${name}" exists`);
      if (made === "on-a-team") throw new Error("unreachable");
      return json({ team: { id: made.id, name }, token: await store.tokenFor(made.id) }, 201);
    }

    const adminTokenMatch = /^\/api\/admin\/teams\/([^/]+)\/token$/.exec(pathname);
    if (adminTokenMatch) {
      if (method !== "POST") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      const id = decodeURIComponent(adminTokenMatch[1]);
      const token = await store.replaceToken(id);
      if (token === null) {
        return apiError(404, `no live team "${id}"`, "GET /api/admin/teams lists them.");
      }
      return json({ team: { id, name: store.teamName(id) }, token });
    }

    const adminClanMatch = /^\/api\/admin\/clans\/([^/]+)$/.exec(pathname);
    if (adminClanMatch) {
      if (method !== "PATCH") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      const found = store.findClan(decodeURIComponent(adminClanMatch[1]));
      if (!found) return apiError(404, "no such clan");
      return await handleRename(req, found.clan.id);
    }

    return apiError(
      404,
      `not found: ${pathname}`,
      "Try `GET /api` for the full list of endpoints.",
    );
  };
}
