// Contestant HTTP server: agent-first JSON API, sandboxed upload preflight,
// rolling ladder, embedded browser replay viewer, the big-screen lobby page,
// and a clan page for every team.
//
// A team's agent sees how its own clan moved and nothing of how the others did:
// the event archive gives a team only its own clan's lines, and replays are
// for the organizer. People watch every game in the browser viewer, which on
// the public server is behind the login, outside /api. The viewer's stream
// answers only a ticket that the viewer page hands out (server/viewer_ticket.ts),
// so an agent that cannot open the page cannot download the stream either.

import type { Config, TimeBudget } from "../engine/types.ts";
import { GameFeed, serveViewerAsset, sseResponse } from "../viewer/stream.ts";
import { clanArchiveLines } from "./archive.ts";
import { publicFeedback } from "./feedback.ts";
import { computeLadder } from "./ladder.ts";
import { runPreflight } from "./preflight.ts";
import type { RoundCoordinator } from "./rounds.ts";
import { ViewerTickets } from "./viewer_ticket.ts";
import { loggedInEmail, renderWelcome } from "./welcome.ts";
import { renderAbout } from "./about.ts";
import { renderYourClan } from "./your_clan.ts";
import {
  isValidTeamName,
  MAX_TEAM_MEMBERS,
  normalizeEmail,
  type ServerStore,
  sha256Hex,
} from "./store.ts";
import type { LadderSnapshot, TeamProfile, TeamRoundDetail } from "./types.ts";

const ROOT_HTML = new URL("./web/root.html", import.meta.url);
const LOBBY_HTML = new URL("./web/index.html", import.meta.url);
const CLAN_PAGE_HTML = new URL("./web/clan.html", import.meta.url);
// The rounds a team's profile lists. The day has about 60 rounds.
const PROFILE_ROUNDS = 60;
const DEFAULT_MAX_UPLOAD_BYTES = 256 * 1024;
const MAX_REGISTRATION_BYTES = 4 * 1024;
// The house clans that fill empty seats are named house-*, and a round tells
// them from the teams by name.
const RESERVED_TEAM_PREFIX = "house-";
const ARCHIVE_DEFAULT_LIMIT = 50;
const ARCHIVE_MAX_LIMIT = 200;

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
   * Lets a team register itself through `POST /api/teams`, up to `maxTeams`
   * teams on the server. With a `joinCode`, the request has to carry it.
   * Left out, teams come from startup and the admin API only.
   */
  selfRegistration?: { maxTeams: number; joinCode?: string };
  maxUploadBytes?: number;
  signal?: AbortSignal;
  /**
   * Shows the join code on the welcome page to a request that carries a login
   * email (`X-Auth-Request-Email`). The server cannot tell that header from a
   * made-up one, so this is only safe behind a proxy that requires a login for
   * `/welcome`, sets the header itself and removes any value a client sent.
   */
  showJoinCode?: boolean;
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

/** A team token made by the server: 128 random bits as hex. */
function newTeamToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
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

/** As above, for the Your Clan page, whose form posts back to the page itself. */
const YOUR_CLAN_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** For the pages that run no script and load nothing but the gnome sprite. */
const STATIC_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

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
    selfRegistration,
    maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
    signal,
  } = options;
  // The plain join code is kept only for the welcome page, and only when it is
  // to be shown there. Registration checks it by its hash, joinCodeHashPromise.
  const welcomeJoinCode = options.showJoinCode ? selfRegistration?.joinCode ?? null : null;

  const startedAt = Date.now();
  const inFlightPreflight = new Set<string>();
  const adminHashPromise = adminToken ? sha256Hex(adminToken) : null;
  const viewerTickets = new ViewerTickets();
  const joinCodeHashPromise = selfRegistration?.joinCode
    ? sha256Hex(selfRegistration.joinCode)
    : null;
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

  /** 410 for a game whose files have been deleted under the retention rule. */
  function gone(gameId: string): Response {
    return apiError(
      410,
      `game "${gameId}" is gone`,
      `The archive only keeps the last ${store.retainRounds} rounds (round ${store.oldestRetainedRound} on, plus the backlog). ` +
        "Collect games as they finish: GET /api/archive?after=<cursor>.",
    );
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
        "Pass `Authorization: Bearer <your-team-token>`.",
      );
    }
    const team = await store.authenticateTeam(token);
    if (!team) {
      return apiError(
        401,
        "unknown team token",
        "Check that your Authorization Bearer token matches the one given to your team.",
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

  /** The clans a team played in a game: one, or none if it did not play. */
  function seatsOf(teams: readonly string[], team: string): number[] {
    return teams.flatMap((t, c) => (t === team ? [c] : []));
  }

  /** The clan a team played in an archived game, or null. */
  function clanOf(gameId: string, team: string): number | null {
    const summary = store.getGameSummary(gameId);
    return summary ? seatsOf(summary.teams, team)[0] ?? null : null;
  }

  /** What a team needs to know before it tries to register itself. */
  function registrationStatus() {
    return {
      open: selfRegistration !== undefined && !coordinator.frozen &&
        store.teamNames().length < selfRegistration.maxTeams,
      joinCodeRequired: joinCodeHashPromise !== null,
      maxTeams: selfRegistration?.maxTeams ?? null,
    };
  }

  function buildLadder(): LadderSnapshot {
    const rounds = store.allRounds();
    const { roundsIncluded, standings } = computeLadder(rounds, store.ladderTeams(), windowRounds);
    const latest = store.latestRound();
    return {
      currentRound: store.currentRound,
      windowRounds,
      roundsIncluded,
      carryCap: config.carryCap,
      roundInProgress: coordinator.roundInProgress,
      nextRoundAt: coordinator.nextRoundAt,
      frozen: coordinator.frozen,
      featuredGameId: latest?.featuredGameId ?? null,
      standings,
    };
  }

  /**
   * What the clan page shows about a team: its ladder row and its rounds, from
   * the round summaries, which are kept all event. Nothing here is private.
   */
  function buildTeamProfile(team: string): TeamProfile {
    const info = store.ladderTeams().find((t) => t.name === team)!;
    const ladder = buildLadder();
    const played: TeamProfile["rounds"] = [];
    for (const round of store.allRounds()) {
      const summary = round.teams.find((t) => !t.isReference && t.team === team);
      if (!summary) continue;
      played.push({
        round: round.round,
        finishedAt: round.finishedAt,
        retained: !store.isRoundExpired(round.round),
        ...summary,
        games: round.games.filter((g) => g.teams.includes(team)).map((g) => ({
          gameId: g.id,
          game: g.game ?? null,
          seat: g.teams.indexOf(team),
          teams: g.teams,
          versions: g.versions,
          stashes: g.stashes,
          points: g.points,
        })),
      });
    }
    return {
      team,
      activeVersion: info.activeVersion,
      lastUploadAt: info.lastUploadAt,
      ladder: ladder.standings.find((row) => row.team === team) ?? null,
      teamsOnLadder: ladder.standings.length,
      currentRound: store.currentRound,
      roundsPlayed: played.length,
      rounds: played.slice(-PROFILE_ROUNDS).reverse(),
    };
  }

  function buildApiIndex() {
    return {
      name: "Underpants Game Server",
      tagline: "Phase 1: Collect underpants. Phase 2: Your agent. Phase 3: Profit.",
      phase: 2,
      status: {
        currentRound: store.currentRound,
        roundInProgress: coordinator.roundInProgress,
        nextRoundAt: coordinator.nextRoundAt,
        frozen: coordinator.frozen,
        teams: store.teamNames().length,
        registration: registrationStatus(),
        nextGame: store.nextGameNumber,
        archivedGames: store.archiveSize,
        retainRounds: store.retainRounds,
        oldestRetainedRound: store.oldestRetainedRound,
      },
      rules: publicRules(config),
      budget,
      endpoints: {
        rootPage:
          "GET /  (a list of the pages, for people; this index for a caller that asks for JSON)",
        lobby: "GET /live  (the ladder)",
        clanPage: "GET /teams/:team",
        yourClanPage:
          "GET /clan  (sends a logged-in person on to their team's clan page, or lets them join their team with its token)",
        aboutPage: "GET /about  (the game, the setup and the rules in short, for people)",
        health: "GET /api/health",
        ladder: "GET /api/ladder",
        rounds: "GET /api/rounds",
        latestRound: "GET /api/rounds/latest",
        roundDetail: "GET /api/rounds/:round",
        teamRoundFeedback:
          "GET /api/rounds/:round/teams/:team  (points, rank, stash per game; error messages only with that team's Bearer token)",
        teamProfile: "GET /api/teams/:team  (ladder row and every round's points, stash and games)",
        gameSummary: "GET /api/games/:id",
        gameReplay: "GET /api/games/:id/replay  (the organizer's admin token only)",
        gameFeedback: "GET /api/games/:id/feedback",
        gameViewer: "GET /games/:id/",
        registerTeam: joinCodeHashPromise
          ? 'POST /api/teams  (JSON body {"name": "your-team", "code": "<join code>"}, answers with your token)'
          : 'POST /api/teams  (JSON body {"name": "your-team"}, answers with your token)',
        archive:
          "GET /api/archive?after=<cursor>&limit=<n>  (finished games, oldest first, page by page; with your Bearer token, each game says which clan you played, or null)",
        archiveGame:
          "GET /api/archive/games/:id.ndjson  (Authorization: Bearer <token>; one line of JSON per raw fact of a game your team played, with only your own clan's orders, positions and events; the backlog, round 0, is open to all in full)",
        archiveRoster: "GET /api/archive/games/:id/roster  (which team played which clan number)",
        myProfile: "GET /api/me  (Authorization: Bearer <token>)",
        myClanMeta: "GET /api/clan  (Authorization: Bearer <token>)",
        myClanSource: "GET /api/clan?source=1  (Authorization: Bearer <token>)",
        uploadClan: "PUT /api/clan  (Authorization: Bearer <token>, raw TypeScript body)",
        dryRunCheck: "POST /api/clan/check  (Authorization: Bearer <token>, raw TypeScript body)",
        members:
          "GET /api/clan/members  (Authorization: Bearer <token>; the people on your team, by login email)",
        addMember:
          'POST /api/clan/members  (Authorization: Bearer <token>, JSON body {"email": "anna@example.com"})',
        removeMember:
          'DELETE /api/clan/members  (Authorization: Bearer <token>, JSON body {"email": "anna@example.com"})',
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

  async function handleSelfRegistration(req: Request): Promise<Response> {
    if (!selfRegistration) {
      return apiError(
        403,
        "teams cannot register themselves on this server",
        "Ask the organizer for a team name and token.",
      );
    }
    if (coordinator.frozen) {
      return apiError(
        423,
        "registration is closed for the final",
        "The burrows are sealed! No new teams until the organizer unfreezes submissions.",
      );
    }

    const example = joinCodeHashPromise
      ? '{"name": "your-team", "code": "<join code>"}'
      : '{"name": "your-team"}';
    const read = await readBoundedText(req, MAX_REGISTRATION_BYTES, "registration");
    if (!read.ok) return apiError(read.status, read.error, `Send \`${example}\`.`);
    let body: unknown;
    try {
      body = JSON.parse(read.text);
    } catch {
      return apiError(400, "invalid JSON body", `Send \`${example}\`.`);
    }
    const { name, code } = (body ?? {}) as { name?: unknown; code?: unknown };

    if (joinCodeHashPromise) {
      const given = await sha256Hex(typeof code === "string" ? code : "");
      if (!constantTimeEqual(given, await joinCodeHashPromise)) {
        return apiError(
          403,
          "wrong or missing join code",
          `Send \`${example}\`. The organizer has the join code.`,
        );
      }
    }
    if (typeof name !== "string" || !isValidTeamName(name)) {
      return apiError(
        400,
        "invalid team name",
        `Send \`${example}\`. A name is 1-32 lowercase letters, digits, - or _, and starts with a letter or digit.`,
      );
    }
    if (name.startsWith(RESERVED_TEAM_PREFIX)) {
      return apiError(
        400,
        `team names starting with "${RESERVED_TEAM_PREFIX}" are reserved`,
        "Pick another name.",
      );
    }

    const token = newTeamToken();
    const outcome = await store.claimTeam({ name, token }, selfRegistration.maxTeams);
    if (outcome === "taken") {
      return apiError(
        409,
        `team name "${name}" is taken`,
        "Pick another name. If it is your team and the token is lost, ask the organizer for a new one.",
      );
    }
    if (outcome === "full") {
      return apiError(
        403,
        `the server is full: all ${selfRegistration.maxTeams} team places are taken`,
        "Ask the organizer to make room.",
      );
    }

    const activeFromRound = store.nextRoundNumber;
    return json(
      {
        team: name,
        token,
        activeVersion: store.teamSubmissions(name)!.active.version,
        activeFromRound,
        message:
          `Welcome, ${name}! Keep the token safe: it is shown this once and cannot be read back. ` +
          `Your clan starts as the starter clan and plays from round ${activeFromRound}. ` +
          "Send the token as `Authorization: Bearer <token>` to upload your own.",
      },
      201,
    );
  }

  async function handlePreflightAndUpload(
    req: Request,
    team: string,
    save: boolean,
  ): Promise<Response> {
    if (save && coordinator.frozen) {
      return apiError(
        423,
        "clans are frozen for the final",
        "The burrows are sealed! No more uploads until the organizer unfreezes submissions.",
      );
    }
    if (inFlightPreflight.has(team)) {
      return apiError(
        429,
        "a preflight check is already running for your team",
        "Hold your gnomes! Wait for your previous upload or check request to finish.",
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
        "empty clan upload",
        "Send the raw TypeScript source of your clan in the request body (e.g. `curl --data-binary @clan.ts`).",
      );
    }

    inFlightPreflight.add(team);
    try {
      const preflight = await store.withTempClanFile(
        source,
        (path) => runPreflight(path, config, budget, { team }),
      );

      if (!preflight.ok) {
        const current = store.teamSubmissions(team);
        return json(
          {
            error: preflight.error ?? "clan failed preflight",
            hint: preflight.hint,
            preflight,
            keptVersion: current?.active.version ?? 0,
          },
          422,
        );
      }

      if (!save) {
        return json({
          team,
          ok: true,
          saved: false,
          bytes: new TextEncoder().encode(source).byteLength,
          preflight,
          message: "Preflight passed! Your gnomes are ready to march when you PUT /api/clan.",
        });
      }

      const submission = await store.saveSubmission(team, source, preflight);
      const activeFromRound = store.nextRoundNumber;
      return json({
        team,
        activeFromRound,
        submission,
        message:
          `Clan v${submission.version} passed preflight in ${preflight.ms} ms and is queued for round ${activeFromRound}!`,
      });
    } finally {
      inFlightPreflight.delete(team);
    }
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
          "access-control-allow-methods": "GET, HEAD, PUT, POST, DELETE, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type",
        }),
      });
    }

    // The root page, a list of what is on the site, and at `/live` the lobby:
    // the ladder on the big screen. `/` gives the API index instead to a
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
      const html = await Deno.readFile(isRoot ? ROOT_HTML : LOBBY_HTML);
      return new Response(html, {
        headers: gnomeHeaders({
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        }),
      });
    }

    // The clan page: one team's standing and round feedback, for its people.
    const clanPageMatch = /^\/teams\/([^/]+)\/?$/.exec(pathname);
    if (clanPageMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const team = clanPageMatch[1];
      if (!store.hasTeam(team)) {
        return apiError(404, `team "${team}" not found`, "`GET /api/ladder` lists the teams.");
      }
      const html = await Deno.readFile(CLAN_PAGE_HTML);
      return new Response(html, {
        headers: gnomeHeaders({
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        }),
      });
    }

    // The "Your Clan" page: sends a person on to their own team's clan page,
    // or lets them join their team with its token. See server/your_clan.ts for
    // what the login email is trusted with.
    if (pathname === "/clan" || pathname === "/clan/") {
      const email = normalizeEmail(loggedInEmail(req));
      const page = async (problem: string | null, status = 200) =>
        new Response(
          await renderYourClan({
            email,
            team: email ? store.teamOfMember(email) : null,
            problem,
          }),
          {
            status,
            headers: gnomeHeaders({
              "content-type": "text/html; charset=utf-8",
              // The page is one person's, so no cache may keep it for another.
              "cache-control": "no-store",
              "content-security-policy": YOUR_CLAN_CSP,
            }),
          },
        );
      const goTo = (team: string, status: number) =>
        new Response(null, {
          status,
          headers: gnomeHeaders({
            location: `/teams/${encodeURIComponent(team)}`,
            "cache-control": "no-store",
          }),
        });

      if (method === "GET" || method === "HEAD") {
        const team = email ? store.teamOfMember(email) : null;
        // `?join` shows the form to someone who is on a team already.
        return team !== null && !url.searchParams.has("join") ? goTo(team, 302) : await page(null);
      }
      if (method !== "POST") return apiError(405, "method not allowed");

      // Joining: the token is the proof, and the login email is the name the
      // person goes under. A form on another site cannot send it for them.
      const site = req.headers.get("sec-fetch-site");
      if (site !== null && site !== "same-origin" && site !== "none") {
        return apiError(403, "this form can only be sent from the Your Clan page");
      }
      if (email === null) return await page(null, 403);
      let token = "";
      try {
        token = String((await req.formData()).get("token") ?? "").trim();
      } catch {
        // Not a form: the token stays empty.
      }
      const team = token ? await store.authenticateTeam(token) : null;
      if (team === null) {
        return await page(
          "The server does not know that token. It is TOKEN in the team's team.env file.",
          403,
        );
      }
      const joined = await store.addMember(team, email, { move: true });
      if (joined === "full") {
        return await page(
          `${team} has ${MAX_TEAM_MEMBERS} people already, which is as many as a team holds.`,
          403,
        );
      }
      return goTo(team, 303);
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
      const html = await renderWelcome({
        email,
        selfRegistration: selfRegistration !== undefined,
        joinCodeRequired: joinCodeHashPromise !== null,
        joinCode: email !== null ? welcomeJoinCode : null,
      });
      return new Response(html, {
        headers: gnomeHeaders({
          "content-type": "text/html; charset=utf-8",
          // The page greets one person, so no cache may keep it for another.
          "cache-control": "no-store",
          // Nothing on it runs a script or loads anything but the gnome sprite.
          "content-security-policy": STATIC_PAGE_CSP,
        }),
      });
    }

    // The about page: the game, the setup and the rules in short, for people.
    // Its numbers are the public rules, the ones `GET /api` gives out.
    if (pathname === "/about") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const html = await renderAbout({ rules: publicRules(config), budget, windowRounds });
      return new Response(html, {
        headers: gnomeHeaders({
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
          // Nothing on it runs a script or loads anything but the gnome sprite.
          "content-security-policy": STATIC_PAGE_CSP,
        }),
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
        phase: 2,
        round: store.currentRound,
        carryCap: config.carryCap,
        roundInProgress: coordinator.roundInProgress,
        frozen: coordinator.frozen,
        uptimeMs: Date.now() - startedAt,
      });
    }

    if (pathname === "/api/ladder") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      return publicJson(buildLadder());
    }

    if (pathname === "/api/rounds") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const rounds = store.allRounds().reverse().map((r) => {
        const leader = r.teams.find((t) => !t.isReference) ?? r.teams[0] ?? null;
        return {
          round: r.round,
          carryCap: r.carryCap,
          startedAt: r.startedAt,
          finishedAt: r.finishedAt,
          durationMs: r.durationMs,
          featuredGameId: r.featuredGameId,
          gameCount: r.games.length,
          leader: leader ? { team: leader.team, points: leader.points } : null,
        };
      });
      return publicJson({
        currentRound: store.currentRound,
        roundInProgress: coordinator.roundInProgress,
        nextRoundAt: coordinator.nextRoundAt,
        rounds,
      });
    }

    // GET /api/rounds/:round and GET /api/rounds/:round/teams/:team
    const roundTeamMatch = /^\/api\/rounds\/(latest|[0-9]+)\/teams\/([^/]+)$/.exec(pathname);
    if (roundTeamMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const [, roundArg, rawTeam] = roundTeamMatch;
      const team = decodeURIComponent(rawTeam);
      const round = roundArg === "latest" ? store.latestRound() : store.getRound(Number(roundArg));
      if (!round) {
        return apiError(
          404,
          roundArg === "latest" ? "no rounds have finished yet" : `round ${roundArg} not found`,
          "Check `GET /api/rounds` to see completed rounds.",
        );
      }
      const teamSummary = round.teams.find((t) => t.team === team);
      if (!teamSummary) {
        return apiError(
          404,
          `team "${team}" did not play in round ${round.round}`,
          `Teams in round ${round.round}: ${round.teams.map((t) => t.team).join(", ")}.`,
        );
      }
      if (store.isRoundExpired(round.round)) {
        return apiError(
          410,
          `the feedback for round ${round.round} is gone`,
          `The server only keeps the last ${store.retainRounds} rounds of per-game feedback (round ${store.oldestRetainedRound} on). ` +
            "Points stay on the ladder and in GET /api/rounds/:round.",
        );
      }
      const own = (await optionalTeam(req)) === team;
      const games: TeamRoundDetail["games"] = [];
      for (const game of round.games) {
        const seat = game.teams.indexOf(team);
        if (seat < 0) continue;
        const doc = await store.readGameFeedback(game.id);
        if (!doc) continue;
        const fb = doc.clans[seat];
        games.push({
          gameId: game.id,
          game: game.game ?? null,
          seat,
          teams: doc.teams,
          versions: doc.versions,
          feedback: own ? fb : publicFeedback(fb),
          archiveUrl: `/api/archive/games/${game.id}.ndjson`,
          viewerUrl: `/games/${game.id}/?view=${seat + 1}`,
        });
      }
      const detail: TeamRoundDetail & { errorsShown: boolean; hint?: string } = {
        round: round.round,
        summary: teamSummary,
        games,
        errorsShown: own,
        ...(own ? {} : {
          hint: "Send your team's `Authorization: Bearer <token>` to see your own error messages.",
        }),
      };
      return publicJson(detail);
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
        return publicJson({ ...doc, clans: doc.clans.map(publicFeedback) }, 200, immutable);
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
          ...(team === null ? {} : { clan: clanOf(e.id, team) }),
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
          clans = summary ? seatsOf(summary.teams, team) : [];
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
      if (!store.getGameSummary(gameId)) return apiError(404, `game "${gameId}" not found`);
      if (store.isExpired(gameId)) return gone(gameId);
      return new Response(null, {
        status: 302,
        headers: gnomeHeaders({ location: `/games/${gameId}/${url.search}` }),
      });
    }

    const viewerMatch = /^\/games\/([a-zA-Z0-9_-]+)(\/.*)$/.exec(pathname);
    if (viewerMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const [, gameId, subpath] = viewerMatch;
      if (!store.getGameSummary(gameId)) return apiError(404, `game "${gameId}" not found`);
      if (store.isExpired(gameId)) return gone(gameId);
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
        const replay = await store.readReplay(gameId);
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
          config: replay.config,
        });
        for (const frame of frames) feed.push(frame);
        feed.end();
        return sseResponse(feed, signal);
      }
      const ticket = subpath === "/" ? await viewerTickets.issue(gameId) : undefined;
      const asset = await serveViewerAsset(subpath, ticket);
      if (asset) return asset;
      return apiError(404, "viewer asset not found");
    }

    // GET /api/teams/:team
    const teamMatch = /^\/api\/teams\/([^/]+)$/.exec(pathname);
    if (teamMatch) {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const team = teamMatch[1];
      if (!store.hasTeam(team)) {
        return apiError(404, `team "${team}" not found`, "`GET /api/ladder` lists the teams.");
      }
      return publicJson(buildTeamProfile(team));
    }

    // Self-registration: the one write that needs no token.
    if (pathname === "/api/teams") {
      if (method !== "POST") {
        return apiError(
          405,
          "method not allowed",
          "Use `POST /api/teams` to register a team. `GET /api/ladder` lists the teams.",
        );
      }
      return await handleSelfRegistration(req);
    }

    // Authenticated team endpoints
    if (pathname === "/api/me") {
      if (method !== "GET" && method !== "HEAD") return apiError(405, "method not allowed");
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      const subs = store.teamSubmissions(team)!;
      const latest = store.latestRound();
      const latestTeam = latest?.teams.find((t) => t.team === team) ?? null;
      return json({
        team,
        currentRound: store.currentRound,
        carryCap: config.carryCap,
        roundInProgress: coordinator.roundInProgress,
        nextRoundAt: coordinator.nextRoundAt,
        frozen: coordinator.frozen,
        submission: subs.active,
        history: subs.history,
        latestRound: latest && latestTeam ? { round: latest.round, ...latestTeam } : null,
      });
    }

    // The people on a team, by login email, for the team's agent to list, add
    // to and take from. "Your Clan" on the site leads a member to the clan page.
    if (pathname === "/api/clan/members") {
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      if (method === "GET" || method === "HEAD") {
        return json({ team, members: store.membersOf(team), maxMembers: MAX_TEAM_MEMBERS });
      }
      if (method !== "POST" && method !== "DELETE") return apiError(405, "method not allowed");
      let body: { email?: unknown } | null = null;
      try {
        body = await req.json();
      } catch {
        // Not JSON: there is no email in it.
      }
      const email = normalizeEmail(body?.email);
      if (email === null) {
        return apiError(
          400,
          "the body needs an email address",
          'Send JSON like {"email": "anna@example.com"}: the address the person logs in to the site with.',
        );
      }
      if (method === "DELETE") {
        if (!await store.removeMember(team, email)) {
          return apiError(404, `${email} is not on team "${team}"`);
        }
        return json({ team, email, removed: true, members: store.membersOf(team) });
      }
      const added = await store.addMember(team, email);
      if (added === "elsewhere") {
        return apiError(
          409,
          `${email} is on another team`,
          "Only the person can change team: they open Your Clan on the site and enter this team's token.",
        );
      }
      if (added === "full") {
        return apiError(403, `team "${team}" has ${MAX_TEAM_MEMBERS} people, which is the most`);
      }
      return json({ team, email, added: added.added, members: store.membersOf(team) });
    }

    if (pathname === "/api/clan") {
      const team = await requireTeam(req);
      if (team instanceof Response) return team;
      if (method === "GET" || method === "HEAD") {
        const wantSource = url.searchParams.get("source");
        if (wantSource === "1" || wantSource === "true") {
          const source = await store.readOwnClanSource(team);
          if (source === null) return apiError(404, "clan source not found");
          return new Response(source, {
            headers: gnomeHeaders({
              "content-type": "text/typescript; charset=utf-8",
              "cache-control": "no-store",
            }),
          });
        }
        const subs = store.teamSubmissions(team)!;
        return json({ team, active: subs.active, history: subs.history });
      }
      if (method === "PUT") {
        return await handlePreflightAndUpload(req, team, true);
      }
      return apiError(
        405,
        "method not allowed",
        "Use `PUT /api/clan` to upload or `GET /api/clan` to inspect.",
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
      return await handlePreflightAndUpload(req, team, false);
    }

    // Admin endpoints (enabled only when `--admin-token` is set)
    if (pathname === "/api/admin/round") {
      if (method !== "POST") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      const summary = await coordinator.runRoundNow();
      if (!summary) {
        return apiError(
          409,
          "no teams registered",
          "Register at least one team before running a round.",
        );
      }
      return json(summary);
    }

    if (pathname === "/api/admin/freeze") {
      if (method !== "POST") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return apiError(
          400,
          "invalid JSON body",
          'Send `{"frozen": true}` or `{"frozen": false}`.',
        );
      }
      if (typeof (body as { frozen?: unknown })?.frozen !== "boolean") {
        return apiError(400, "expected boolean `frozen` field");
      }
      const frozen = (body as { frozen: boolean }).frozen;
      coordinator.setFrozen(frozen);
      return json({
        frozen,
        message: frozen
          ? "Burrows sealed! Clan uploads are frozen for the final."
          : "Burrows reopened! Teams may upload clans again.",
      });
    }

    if (pathname === "/api/admin/teams") {
      if (method !== "POST") return apiError(405, "method not allowed");
      const denied = await requireAdmin(req);
      if (denied) return denied;
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return apiError(400, "invalid JSON body", 'Send `{"name": "gnomads", "token": "secret"}`.');
      }
      const { name, token } = (body ?? {}) as { name?: unknown; token?: unknown };
      if (typeof name !== "string" || !isValidTeamName(name)) {
        return apiError(400, "invalid team name", "Use 1-32 lowercase letters, digits, - or _.");
      }
      if (typeof token !== "string" || token.length < 4) {
        return apiError(400, "token must be at least 4 characters");
      }
      const existed = store.hasTeam(name);
      await store.registerTeam({ name, token }, { remember: true });
      return json(
        {
          team: name,
          created: !existed,
          activeVersion: store.teamSubmissions(name)!.active.version,
        },
        existed ? 200 : 201,
      );
    }

    return apiError(
      404,
      `not found: ${pathname}`,
      "Try `GET /api` for the full list of endpoints.",
    );
  };
}
