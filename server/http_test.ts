import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertStringIncludes,
} from "@std/assert";
import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { generateMap } from "../engine/map.ts";
import type { Config, Replay } from "../engine/types.ts";
import { replayFrames } from "../play/replay.ts";
import { createServerHandler } from "./http.ts";
import { Players } from "./players.ts";
import { escapeHtml, greetingName } from "./welcome.ts";
import { RoundCoordinator } from "./rounds.ts";
import { ServerStore } from "./store.ts";
import type { GameSummary, Kit, TeamConfig } from "./types.ts";

const STARTER = new URL("../clans/starter.ts", import.meta.url).pathname;
const STARTER_SOURCE = await Deno.readTextFile(STARTER);
const IDLE = new URL("../clans/idle.ts", import.meta.url).pathname;
const FAST_CONFIG = { ...DEFAULT_CONFIG, turns: 12 };

const VALID_CLAN = `
import type { State, Orders } from "./does-not-exist-at-runtime.ts";

export default function (state: State): Orders {
  const actions: Record<number, "north" | "stay"> = {};
  for (const g of state.gnomes) actions[g.id] = "stay";
  return { actions, recruit: false };
}
`;

const THROWING_CLAN = `
export default function () {
  throw new Error("gnome tripped on turn 1");
}
`;

const BAD_EXPORT_CLAN = `
export function notDefault() { return {}; }
`;

const BAD_IMPORT_CLAN = `
import { something } from "./other-local-file.ts";
export default function () { return { actions: something }; }
`;

const DEFAULT_TEAMS: TeamConfig[] = [
  { name: "gnomads", token: "tok-gnomads" },
  { name: "bandits", token: "tok-bandits" },
  { name: "lords", token: "tok-lords" },
  { name: "goblins", token: "tok-goblins" },
];

/** The organizer's token, as the test server is started with it. */
const ADMIN = { authorization: "Bearer admin-secret" };

type TestHarness = {
  base: string;
  dataDir: string;
  store: ServerStore;
  coordinator: RoundCoordinator;
  close: () => Promise<void>;
};

type ServerOptions = {
  teams?: TeamConfig[];
  /** A data directory to reuse, kept after close. */
  dir?: string;
  config?: Config;
  selfRegistration?: boolean;
  behindProxy?: boolean;
  players?: Players;
  retainRounds?: number;
  backlogGames?: number;
  /** Whether each team given creates a clan named after it, with the starter clan. Yes by default. */
  clans?: boolean;
  /** Practice games side by side. 1 if left out, 0 for none. */
  practice?: number;
  /** Milliseconds between rounds, played by the clock. Rounds only when asked for if left out. */
  intervalMs?: number;
  /** The organizer's login emails, for the admin page behind the login proxy. */
  adminEmails?: string[];
  /** The admin token. "admin-secret" if left out, none if null. */
  adminToken?: string | null;
  /** How long a wave of the qualifier is shown. A fifth of a second if left out. */
  waveMs?: number;
};

async function startTestServer(options: ServerOptions = {}): Promise<TestHarness> {
  const teams = options.teams ?? DEFAULT_TEAMS;
  const config = options.config ?? FAST_CONFIG;
  const dataDir = options.dir ?? await Deno.makeTempDir({ prefix: "underpants-server-" });
  const store = await ServerStore.open(dataDir, teams, {
    retainRounds: options.retainRounds,
    players: options.players,
  });
  const coordinator = new RoundCoordinator({
    store,
    config,
    budget: DEFAULT_BUDGET,
    references: [{ name: "house-starter", file: STARTER }],
    parallel: 4,
    intervalMs: options.intervalMs ?? 0,
    seedBase: 101,
    backlog: {
      games: options.backlogGames ?? 0,
      clans: [{ name: "house-starter", file: STARTER }, { name: "house-idle", file: IDLE }],
    },
    practice: { parallel: options.practice ?? 1, rival: { name: "house-starter", file: STARTER } },
    waveMs: options.waveMs ?? 200,
  });
  await coordinator.ensureBacklog();
  const stop = new AbortController();
  const handler = createServerHandler({
    store,
    coordinator,
    config,
    budget: DEFAULT_BUDGET,
    windowRounds: 5,
    adminToken: options.adminToken === null ? undefined : options.adminToken ?? "admin-secret",
    adminEmails: options.adminEmails,
    intervalMs: options.intervalMs ?? 0,
    selfRegistration: options.selfRegistration ?? false,
    behindProxy: options.behindProxy ?? false,
    signal: stop.signal,
  });
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: stop.signal, onListen() {} },
    handler,
  );
  const base = `http://127.0.0.1:${server.addr.port}`;
  if (options.clans !== false) {
    await Promise.all(teams.map(async (team) => {
      const res = await createClan(base, team.token, team.name);
      // 409: it has its clan from an earlier start on the same data directory.
      assert(res.status === 201 || res.status === 409, `${team.name}: ${res.status}`);
      await res.body?.cancel();
    }));
  }
  // As serve.ts does: the clock if there is one, and whatever a restart has to pick up.
  coordinator.startScheduler();
  return {
    base,
    dataDir,
    store,
    coordinator,
    async close() {
      stop.abort();
      await coordinator.stop();
      await server.finished;
      if (!options.dir) {
        await Deno.remove(dataDir, { recursive: true }).catch(() => {});
      }
    },
  };
}

/** Creates a team's clan through the API, as its agent does. */
function createClan(
  base: string,
  token: string,
  name: unknown,
  source: unknown = STARTER_SOURCE,
  models?: unknown,
): Promise<Response> {
  return fetch(`${base}/api/clan`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name, source, ...(models === undefined ? {} : { models }) }),
  });
}

function upload(base: string, token: string, source: string, models?: string) {
  return fetch(`${base}/api/clan`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      ...(models === undefined ? {} : { "x-models": models }),
    },
    body: source,
  });
}

async function runRound(base: string) {
  const res = await fetch(`${base}/api/admin/round`, { method: "POST", headers: ADMIN });
  assertEquals(res.status, 200);
  return await res.json();
}

/** The ticket for the stream that a viewer page carries. */
function pageTicket(html: string): string {
  const match = /<meta name="viewer-ticket" content="([^"]+)">/.exec(html);
  assert(match, "the viewer page carries no ticket");
  return match[1];
}

async function getJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  return { status: res.status, body: await res.json() };
}

/** The team a token belongs to, as `GET /api/team` gives it. */
async function teamOf(base: string, token: string) {
  const res = await getJson(`${base}/api/team`, { headers: { authorization: `Bearer ${token}` } });
  assertEquals(res.status, 200);
  return res.body;
}

type RankingRow = { clan: string; name: string; slug: string; team: string };

async function rankingRow(base: string, name: string) {
  const rankings = (await getJson(`${base}/api/rankings`)).body;
  return rankings.standings.find((s: RankingRow) => s.name === name);
}

/** Every archive entry, read page by page from the start. */
async function readArchive(base: string, limit: number) {
  const games: { id: string; game: number; round: number; cursor: string }[] = [];
  let after: string | null = null;
  let pages = 0;
  while (true) {
    const query: string = after === null ? `limit=${limit}` : `after=${after}&limit=${limit}`;
    const { status, body } = await getJson(`${base}/api/archive?${query}`);
    assertEquals(status, 200);
    pages++;
    games.push(...body.games);
    assert(body.games.length <= limit);
    after = body.next;
    if (!body.more) break;
  }
  return { games, pages, next: after };
}

/** Sends a form on the Your Team page as a logged-in person. */
function teamForm(base: string, email: string | null, fields: Record<string, string>) {
  return fetch(`${base}/team`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(email === null ? {} : { "x-auth-request-email": email }),
    },
    body: new URLSearchParams(fields),
  });
}

async function teamPage(base: string, email: string | null): Promise<string> {
  const res = await fetch(`${base}/team`, {
    headers: email === null ? {} : { "x-auth-request-email": email },
  });
  assertEquals(res.status, 200);
  return await res.text();
}

/** The token the Your Team page shows a member, or null. */
async function shownToken(base: string, email: string): Promise<string | null> {
  return /class="token" data-copy-text>([0-9a-f]+)</.exec(await teamPage(base, email))?.[1] ?? null;
}

Deno.test("discovery, lobby HTML, playful headers, and public rules privacy", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    const htmlRes = await fetch(`${srv.base}/`);
    assertEquals(htmlRes.status, 200);
    assertEquals(htmlRes.headers.get("x-underpants-phase"), "2");
    assert(htmlRes.headers.get("x-gnome-wisdom"));
    assertStringIncludes(htmlRes.headers.get("content-type")!, "text/html");
    const html = await htmlRes.text();
    assertStringIncludes(html, "Underpants Game");

    const apiRes = await fetch(`${srv.base}/api`);
    assertEquals(apiRes.status, 200);
    const api = await apiRes.json();
    assertEquals(api.status.phase, "rounds");
    assertEquals(api.rules.size, FAST_CONFIG.size);
    // Internal laundry tuning stays a server detail, never leaked to contestants.
    assertEquals("laundry" in api.rules, false);
    for (
      const endpoint of [
        "myTeam",
        "members",
        "inviteMember",
        "removeMember",
        "createClan",
        "uploadClan",
        "renameClan",
        "retireClan",
        "clanProfile",
        "clanRoundFeedback",
        "yourTeamPage",
      ]
    ) {
      assert(api.endpoints[endpoint], endpoint);
    }
    assertStringIncludes(api.endpoints.createClan, "POST /api/clan");
    assertStringIncludes(api.endpoints.clanPage, "/clans/:clan");

    // Accept: application/json on / returns the API index directly.
    const jsonRoot = await fetch(`${srv.base}/`, { headers: { accept: "application/json" } });
    assertEquals(jsonRoot.status, 200);
    assertEquals((await jsonRoot.json()).status.phase, "rounds");

    const health = await fetch(`${srv.base}/api/health`);
    assertEquals((await health.json()).ok, true);
  } finally {
    await srv.close();
  }
});

Deno.test("upload preflight validates clans, rejects broken ones without clobbering, and keeps source private", async () => {
  const srv = await startTestServer();
  try {
    // Missing and invalid auth.
    const noAuth = await fetch(`${srv.base}/api/team`);
    assertEquals(noAuth.status, 401);
    await noAuth.body?.cancel();
    const badAuth = await fetch(`${srv.base}/api/team`, {
      headers: { authorization: "Bearer nope" },
    });
    assertEquals(badAuth.status, 401);
    await badAuth.body?.cancel();

    const auth = { authorization: "Bearer tok-gnomads" };

    // Dry-run check passes without changing the active version (still v1, the starter clan).
    const dryRes = await fetch(`${srv.base}/api/clan/check`, {
      method: "POST",
      headers: auth,
      body: VALID_CLAN,
    });
    assertEquals(dryRes.status, 200);
    const dryBody = await dryRes.json();
    assertEquals(dryBody.ok, true);
    assertEquals(dryBody.saved, false);

    const before = (await getJson(`${srv.base}/api/clan`, { headers: auth })).body;
    assertEquals(before.active.version, 1);
    assertEquals(before.clan.name, "gnomads");

    // Real upload passes preflight (including `import type` from nonexistent file) and activates v2.
    const upRes = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(upRes.status, 200);
    const upBody = await upRes.json();
    assertEquals(upBody.submission.version, 2);
    assertEquals(upBody.submission.preflight.ok, true);
    assertEquals(upBody.activeFromRound, 1);
    assertEquals(upBody.clan.slug, "gnomads");

    // Broken uploads are rejected with 422 and keep v2 active.
    for (const badCode of [THROWING_CLAN, BAD_EXPORT_CLAN, BAD_IMPORT_CLAN]) {
      const res = await upload(srv.base, "tok-gnomads", badCode);
      assertEquals(res.status, 422);
      const body = await res.json();
      assertEquals(body.keptVersion, 2);
      assert(typeof body.hint === "string" && body.hint.length > 0);
    }

    // Empty body -> 400; huge body -> 413.
    const emptyRes = await upload(srv.base, "tok-gnomads", "   ");
    assertEquals(emptyRes.status, 400);
    await emptyRes.body?.cancel();

    const hugeRes = await upload(srv.base, "tok-gnomads", "a".repeat(300 * 1024));
    assertEquals(hugeRes.status, 413);
    await hugeRes.body?.cancel();

    // Own source is readable by the owning team; another team only gets its own source.
    const ownSource = await (await fetch(`${srv.base}/api/clan?source=1`, { headers: auth }))
      .text();
    assertStringIncludes(ownSource, "does-not-exist-at-runtime.ts");
    const otherSource = await (await fetch(`${srv.base}/api/clan?source=1`, {
      headers: { authorization: "Bearer tok-bandits" },
    })).text();
    assert(!otherSource.includes("does-not-exist-at-runtime.ts"));

    // Freeze blocks uploads with 423 Locked.
    const freezeRes = await fetch(`${srv.base}/api/admin/freeze`, {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ frozen: true }),
    });
    assertEquals(freezeRes.status, 200);
    await freezeRes.body?.cancel();

    const lockedRes = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(lockedRes.status, 423);
    await lockedRes.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a team creates its clan once: names, conflicts and a failed preflight", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    // Names that cannot be a clan's: 400, and nothing is made.
    for (const name of ["", "   ", "!!!", "x".repeat(33), 7, null, "House Starter", "house"]) {
      const res = await createClan(srv.base, "tok-gnomads", name);
      assertEquals(res.status, 400, JSON.stringify(name));
      assert((await res.json()).hint);
    }
    // No source, bad models, not JSON.
    const noSource = await createClan(srv.base, "tok-gnomads", "Fine Name", 7);
    assertEquals(noSource.status, 400);
    await noSource.body?.cancel();
    const badModels = await createClan(srv.base, "tok-gnomads", "Fine Name", STARTER_SOURCE, [7]);
    assertEquals(badModels.status, 400);
    await badModels.body?.cancel();
    const notJson = await fetch(`${srv.base}/api/clan`, {
      method: "POST",
      headers: { authorization: "Bearer tok-gnomads" },
      body: "clan",
    });
    assertEquals(notJson.status, 400);
    await notJson.body?.cancel();

    // A source that fails preflight: 422, and the team still has no clan and the name is free.
    const broken = await createClan(srv.base, "tok-gnomads", "Laundry Lords!", THROWING_CLAN);
    assertEquals(broken.status, 422);
    assertEquals("keptVersion" in await broken.json(), false);
    assertEquals((await teamOf(srv.base, "tok-gnomads")).clan, null);
    assertEquals(srv.store.slugFree("laundry-lords"), true);

    // Without an active clan, nothing else on /api/clan finds anything.
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      const res = await fetch(`${srv.base}/api/clan`, {
        method,
        headers: { authorization: "Bearer tok-gnomads" },
        body: method === "PUT" ? VALID_CLAN : method === "PATCH" ? '{"name":"X"}' : undefined,
      });
      assertEquals(res.status, 404, method);
      assertStringIncludes((await res.json()).hint, "POST /api/clan");
    }

    // Created: 201, with the clan's names and its first version.
    const made = await createClan(srv.base, "tok-gnomads", "  Laundry   Lords! ", STARTER_SOURCE, [
      "model-a",
      "model-b",
    ]);
    assertEquals(made.status, 201);
    const body = await made.json();
    assertEquals(body.clan.name, "Laundry Lords!");
    assertEquals(body.clan.slug, "laundry-lords");
    assert(/^[0-9a-f-]{36}$/.test(body.clan.id));
    assertEquals(body.clanPage, "/clans/laundry-lords");
    assertEquals(body.submission.version, 1);
    assertEquals(body.submission.models, ["model-a", "model-b"]);
    assertEquals(body.activeFromRound, 1);

    // A team has one active clan.
    const second = await createClan(srv.base, "tok-gnomads", "Another One");
    assertEquals(second.status, 409);
    assertStringIncludes((await second.json()).error, "already has an active clan");
    // Another team cannot take the dashed name, however it is spelled.
    const taken = await createClan(srv.base, "tok-bandits", "LAUNDRY lords");
    assertEquals(taken.status, 409);
    assertStringIncludes((await taken.json()).error, "taken");
    // Accents and odd letters make plain dashed names.
    const accented = await createClan(srv.base, "tok-bandits", "Åsa's Gnömes");
    assertEquals(accented.status, 201);
    assertEquals((await accented.json()).clan.slug, "asas-gnomes");

    // GET /api/clan answers now.
    const meta = (await getJson(`${srv.base}/api/clan`, {
      headers: { authorization: "Bearer tok-gnomads" },
    })).body;
    assertEquals(meta.clan.slug, "laundry-lords");
    assertEquals(meta.history.length, 1);
  } finally {
    await srv.close();
  }
});

Deno.test("an upload names its models, kept per version and shown on the clan's profile", async () => {
  const srv = await startTestServer({ teams: [DEFAULT_TEAMS[0]] });
  try {
    const up = await upload(srv.base, "tok-gnomads", VALID_CLAN, " model-a ,model-b, model-a ");
    assertEquals(up.status, 200);
    assertEquals((await up.json()).submission.models, ["model-a", "model-b"]);
    const none = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals((await none.json()).submission.models, []);
    const bad = await upload(srv.base, "tok-gnomads", VALID_CLAN, "x".repeat(65));
    assertEquals(bad.status, 400);
    await bad.body?.cancel();

    const profile = (await getJson(`${srv.base}/api/clans/gnomads`)).body;
    assertEquals(
      profile.versions.map((v: { version: number; models: string[] }) => [v.version, v.models]),
      [[1, []], [2, ["model-a", "model-b"]], [3, []]],
    );
    assertEquals(profile.activeVersion, 3);
  } finally {
    await srv.close();
  }
});

Deno.test("running a round updates the rankings, serves feedback & replays, streams viewer SSE, and survives restart", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-persist-" });
  try {
    const srv = await startTestServer({ dir: dataDir });
    let gameId = "";
    try {
      const up = await upload(srv.base, "tok-gnomads", VALID_CLAN);
      assertEquals(up.status, 200);
      await up.body?.cancel();

      const round = await runRound(srv.base);
      assertEquals(round.round, 1);
      assertEquals(round.games.length, 4);
      assert(round.featuredGameId);
      gameId = round.featuredGameId;
      // Games carry clan ids and names, and team names, by seat.
      const game = round.games[0];
      assertEquals(game.clans.length, 4);
      assertEquals(game.teams.length, 4);
      for (const clan of game.clans) assert(/^[0-9a-f-]{36}$/.test(clan.id));

      const rankings = await (await fetch(`${srv.base}/api/rankings`)).json();
      assertEquals(rankings.currentRound, 1);
      // The old name answers the same.
      assertEquals(await (await fetch(`${srv.base}/api/ladder`)).json(), rankings);
      assertEquals(rankings.standings.length, 4);
      const gnomadsRow = rankings.standings.find((s: RankingRow) => s.name === "gnomads");
      assertEquals(gnomadsRow.activeVersion, 2);
      assertEquals(gnomadsRow.gamesPlayed, 4);
      assertEquals(gnomadsRow.team, "gnomads");
      assertEquals(gnomadsRow.slug, "gnomads");

      // Per-clan round feedback works with `latest`, by dashed name or id, and is thin.
      const detail = await (await fetch(`${srv.base}/api/rounds/latest/clans/gnomads`)).json();
      assertEquals(detail.round, 1);
      assertEquals(detail.games.length, 4);
      assertEquals(
        Object.keys(detail.games[0].feedback).sort(),
        ["clan", "ignoredOrders", "name", "points", "rank", "stash", "team", "turns"],
      );
      const byId = await getJson(`${srv.base}/api/rounds/1/clans/${gnomadsRow.clan}`);
      assertEquals(byId.body.summary.clan, gnomadsRow.clan);

      // The replay is the organizer's: no team, and no caller without a token, gets it.
      for (const headers of [{}, { authorization: "Bearer tok-gnomads" }] as HeadersInit[]) {
        const denied = await getJson(`${srv.base}/api/games/${gameId}/replay`, { headers });
        assertEquals(denied.status, 403);
        assertStringIncludes(denied.body.hint, "/api/archive/games/");
      }
      const replayRes = await fetch(`${srv.base}/api/games/${gameId}/replay`, { headers: ADMIN });
      assertEquals(replayRes.status, 200);
      assertStringIncludes(replayRes.headers.get("cache-control")!, "private");
      const replay = await replayRes.json();
      assertEquals(replay.version, 1);
      assertEquals(replay.turns.length, FAST_CONFIG.turns);
      assertEquals(replay.clans.length, 4);

      const fbRes = await fetch(`${srv.base}/api/games/${gameId}/feedback`);
      assertEquals(fbRes.status, 200);
      const fbDoc = await fbRes.json();
      assertEquals(fbDoc.feedback.length, 4);
      assertEquals(fbDoc.clans.length, 4);

      // Embedded browser viewer mounts cleanly at /games/:id/ and streams SSE at /games/:id/events.
      const redir = await fetch(`${srv.base}/games/${gameId}?turn=5`, { redirect: "manual" });
      assertEquals(redir.status, 302);
      assertEquals(redir.headers.get("location"), `/games/${gameId}/?turn=5`);
      await redir.body?.cancel();

      const viewerHtml = await fetch(`${srv.base}/games/${gameId}/`);
      assertEquals(viewerHtml.status, 200);
      const html = await viewerHtml.text();
      assertStringIncludes(html, 'src="viewer.js"');

      const sseRes = await fetch(`${srv.base}/games/${gameId}/events?ticket=${pageTicket(html)}`);
      assertEquals(sseRes.status, 200);
      assertEquals(sseRes.headers.get("content-type"), "text/event-stream");
      const sseText = await sseRes.text();
      assertStringIncludes(sseText, "event: start\n");
      assertStringIncludes(sseText, '"clans":[{"id":');
      // Every seat wears colours of its own, and a team's are the ones the rankings show.
      const start = JSON.parse(sseText.split("\n")[1].slice("data: ".length));
      assertEquals(start.kits.length, 4);
      assertEquals(new Set(start.kits.map((k: Kit) => `${k.hat}${k.tunic}`)).size, 4);
      for (const row of rankings.standings) {
        assertEquals(Object.keys(row.kit), ["hat", "tunic", "accent"]);
        const seat = start.clans.findIndex((c: { id: string }) => c.id === row.clan);
        if (seat >= 0) assertEquals(start.kits[seat], row.kit);
      }
      assertStringIncludes(sseText, "event: frame\n");
      assertStringIncludes(sseText, `event: end\ndata: {"frames":${FAST_CONFIG.turns + 1}}`);
    } finally {
      await srv.close();
    }

    // Restart on the same data directory: round 1, games, and the v2 upload survive intact.
    const restarted = await startTestServer({ dir: dataDir });
    try {
      const gnomadsRow = await rankingRow(restarted.base, "gnomads");
      assertEquals(gnomadsRow.activeVersion, 2);
      assertEquals((await getJson(`${restarted.base}/api/rankings`)).body.currentRound, 1);
      const replayRes = await fetch(`${restarted.base}/api/games/${gameId}/replay`, {
        headers: ADMIN,
      });
      assertEquals(replayRes.status, 200);
      await replayRes.body?.cancel();
    } finally {
      await restarted.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a clan has a page and a public profile of its rounds, and nothing else does", async () => {
  const srv = await startTestServer({ retainRounds: 1 });
  try {
    // The page is there for a clan, with or without a trailing slash, and the lobby links to it.
    for (const path of ["/clans/gnomads", "/clans/gnomads/"]) {
      const page = await fetch(`${srv.base}${path}`);
      assertEquals(page.status, 200);
      assertStringIncludes(page.headers.get("content-type")!, "text/html");
      const html = await page.text();
      assertStringIncludes(html, "Clan page");
      assertStringIncludes(html, 'href="/team"');
    }
    assertStringIncludes(await (await fetch(`${srv.base}/live`)).text(), 'href="/clans/${');

    // Before any round the profile is the clan on its first version, with no rounds.
    const fresh = (await getJson(`${srv.base}/api/clans/gnomads`)).body;
    assertEquals(fresh.name, "gnomads");
    assertEquals(fresh.slug, "gnomads");
    assertEquals(fresh.team, "gnomads");
    assertEquals(fresh.status, "active");
    assertEquals(fresh.activeVersion, 1);
    assertEquals(fresh.roundsPlayed, 0);
    assertEquals(fresh.rounds, []);
    assertEquals(fresh.ranking.name, "gnomads");
    assertEquals(fresh.clansRanked, 4);
    assertEquals(fresh.loginProxy, false);
    assertEquals(fresh.member, false);
    // The id finds it too.
    assertEquals((await getJson(`${srv.base}/api/clans/${fresh.id}`)).body.slug, "gnomads");

    await runRound(srv.base);
    const up = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(up.status, 200);
    await up.body?.cancel();
    const second = await runRound(srv.base);

    // Rounds come newest first, each with the version that played, and the scores of a
    // round stay when its game files are gone.
    const profile = (await getJson(`${srv.base}/api/clans/gnomads`)).body;
    assertEquals(profile.activeVersion, 2);
    assertEquals(profile.currentRound, 2);
    assertEquals(profile.roundsPlayed, 2);
    assertEquals(
      profile.rounds.map((r: { round: number; version: number; retained: boolean }) => [
        r.round,
        r.version,
        r.retained,
      ]),
      [[2, 2, true], [1, 1, false]],
    );
    assertEquals(profile.ranking.gamesPlayed, 8);

    // Each round lists the clan's four games, as the round itself has them.
    for (const round of profile.rounds) {
      assertEquals(round.games.length, 4);
      assertEquals(round.gamesPlayed, 4);
      let points = 0;
      for (const game of round.games) {
        assertEquals(game.clans[game.seat].id, profile.id);
        assertEquals(game.teams[game.seat], "gnomads");
        assertEquals(game.stashes.length, 4);
        points += game.points[game.seat];
      }
      assertEquals(points, round.points);
    }
    const latest = profile.rounds[0].games[0];
    const played = second.games.find((g: { id: string }) => g.id === latest.gameId);
    assertEquals(latest.game, played.game);
    assertEquals(latest.stashes, played.stashes);
    assertEquals(latest.versions[latest.seat], 2);

    // It says nothing the public API does not say elsewhere: no token, no source, no paths,
    // and none of the figures that are left for the teams to work out from the archive.
    const text = JSON.stringify(profile);
    assert(!text.includes("tok-gnomads"));
    assert(!text.includes(srv.dataDir));
    assert(!text.includes("does-not-exist-at-runtime"));
    for (const removed of ["stashOverTime", "economy", "movement", "fights", "timing", "errors"]) {
      assert(!text.includes(`"${removed}"`), removed);
    }

    // No page and no profile for a name that is not a clan, a house clan included,
    // and the old team pages are gone.
    for (
      const path of [
        "/clans/nobody",
        "/api/clans/nobody",
        "/api/clans/house-starter",
        "/teams/gnomads",
        "/api/teams/gnomads",
      ]
    ) {
      const res = await getJson(`${srv.base}${path}`);
      assertEquals(res.status, 404, path);
      assert(res.body.hint);
    }
    const post = await fetch(`${srv.base}/api/clans/gnomads`, { method: "POST" });
    assertEquals(post.status, 405);
    await post.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a renamed clan keeps its old dashed name, which leads to its page, and games keep the old name", async () => {
  const srv = await startTestServer();
  try {
    const before = await runRound(srv.base);
    const rename = (token: string, name: unknown) =>
      fetch(`${srv.base}/api/clan`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ name }),
      });

    // Names that cannot be, and names another clan has.
    const bad = await rename("tok-gnomads", "!!");
    assertEquals(bad.status, 400);
    await bad.body?.cancel();
    const clash = await rename("tok-gnomads", "Bandits");
    assertEquals(clash.status, 409);
    await clash.body?.cancel();

    const res = await rename("tok-gnomads", "Gnome Sweet Gnome");
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.clan.name, "Gnome Sweet Gnome");
    assertEquals(body.clan.slug, "gnome-sweet-gnome");
    assertEquals(body.oldSlugs, ["gnomads"]);

    // The old dashed name, and the id, send a browser on to the page under the new one.
    const old = await fetch(`${srv.base}/clans/gnomads?x=1`, { redirect: "manual" });
    assertEquals(old.status, 301);
    assertEquals(old.headers.get("location"), "/clans/gnome-sweet-gnome?x=1");
    await old.body?.cancel();
    const byId = await fetch(`${srv.base}/clans/${body.clan.id}`, { redirect: "manual" });
    assertEquals(byId.headers.get("location"), "/clans/gnome-sweet-gnome");
    await byId.body?.cancel();
    const page = await fetch(`${srv.base}/clans/gnome-sweet-gnome`);
    assertEquals(page.status, 200);
    await page.body?.cancel();
    // The API answers under the old name too.
    const profile = (await getJson(`${srv.base}/api/clans/gnomads`)).body;
    assertEquals(profile.slug, "gnome-sweet-gnome");
    assertEquals(profile.oldSlugs, ["gnomads"]);

    // The old name stays the clan's: nobody else can take it.
    const retired = await fetch(`${srv.base}/api/clan`, {
      method: "DELETE",
      headers: { authorization: "Bearer tok-bandits" },
    });
    assertEquals(retired.status, 200);
    await retired.body?.cancel();
    const grab = await createClan(srv.base, "tok-bandits", "Gnomads");
    assertEquals(grab.status, 409);
    await grab.body?.cancel();
    // But the clan itself can go back to it.
    const back = await rename("tok-gnomads", "GNOMADS");
    assertEquals((await back.json()).clan.slug, "gnomads");
    const forward = await rename("tok-gnomads", "Gnome Sweet Gnome");
    assertEquals((await forward.json()).oldSlugs, ["gnomads"]);

    // Games played before the rename keep the name they started with; later games have the new one.
    const round1 = (await getJson(`${srv.base}/api/rounds/1`)).body;
    const names = round1.games.flatMap((g: GameSummary) => g.clans.map((c) => c.name));
    assert(names.includes("gnomads"));
    assert(!names.includes("Gnome Sweet Gnome"));
    assertEquals(before.round, 1);
    const after = await runRound(srv.base);
    const later = after.games.flatMap((g: GameSummary) => g.clans.map((c) => c.name));
    assert(later.includes("Gnome Sweet Gnome"));
    const roster = (await getJson(`${srv.base}/api/archive/games/${round1.games[0].id}/roster`))
      .body;
    assert(!JSON.stringify(roster).includes("Gnome Sweet Gnome"));

    // The organizer renames a clan through the admin API.
    const denied = await fetch(`${srv.base}/api/admin/clans/lords`, {
      method: "PATCH",
      headers: { authorization: "Bearer tok-lords" },
      body: JSON.stringify({ name: "Lords of Laundry" }),
    });
    assertEquals(denied.status, 403);
    await denied.body?.cancel();
    const byAdmin = await fetch(`${srv.base}/api/admin/clans/lords`, {
      method: "PATCH",
      headers: ADMIN,
      body: JSON.stringify({ name: "Lords of Laundry" }),
    });
    assertEquals(byAdmin.status, 200);
    assertEquals((await byAdmin.json()).clan.slug, "lords-of-laundry");
    const missing = await fetch(`${srv.base}/api/admin/clans/nobody`, {
      method: "PATCH",
      headers: ADMIN,
      body: JSON.stringify({ name: "Whatever" }),
    });
    assertEquals(missing.status, 404);
    await missing.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a retired clan stops playing and leaves the rankings, keeps its page, and its team can make a new one", async () => {
  const srv = await startTestServer();
  try {
    await runRound(srv.base);
    const auth = { authorization: "Bearer tok-gnomads" };
    const res = await fetch(`${srv.base}/api/clan`, { method: "DELETE", headers: auth });
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.retired, true);
    assertEquals(body.clan.slug, "gnomads");
    assertStringIncludes(body.message, "round 2");

    // Out of the rankings at once, and not in the next round.
    assertEquals(await rankingRow(srv.base, "gnomads"), undefined);
    const next = await runRound(srv.base);
    const ids = next.games.flatMap((g: GameSummary) => g.clans.map((c) => c.id));
    assert(!ids.includes(body.clan.id));
    assertEquals(next.games.length, 4);

    // Its page and profile stay, with its games, and it says it was retired.
    const page = await fetch(`${srv.base}/clans/gnomads`);
    assertEquals(page.status, 200);
    await page.body?.cancel();
    const profile = (await getJson(`${srv.base}/api/clans/gnomads`)).body;
    assertEquals(profile.status, "retired");
    assert(profile.endedAt);
    assertEquals(profile.ranking, null);
    assertEquals(profile.roundsPlayed, 1);
    assertEquals((await getJson(`${srv.base}/api/rounds/1/clans/gnomads`)).status, 200);

    // The team has no active clan, and says so.
    const team = await teamOf(srv.base, "tok-gnomads");
    assertEquals(team.clan, null);
    assertEquals(team.clans.map((c: { status: string }) => c.status), ["retired"]);
    assertStringIncludes(team.hint, "POST /api/clan");
    const again = await fetch(`${srv.base}/api/clan`, { method: "DELETE", headers: auth });
    assertEquals(again.status, 404);
    await again.body?.cancel();

    // Its name stays taken; a new clan starts a history of its own.
    const sameName = await createClan(srv.base, "tok-gnomads", "Gnomads");
    assertEquals(sameName.status, 409);
    await sameName.body?.cancel();
    const fresh = await createClan(srv.base, "tok-gnomads", "Gnomads Reborn");
    assertEquals(fresh.status, 201);
    const made = await fresh.json();
    assertNotEquals(made.clan.id, body.clan.id);
    assertEquals(made.submission.version, 1);
    const reborn = (await getJson(`${srv.base}/api/clans/gnomads-reborn`)).body;
    assertEquals(reborn.roundsPlayed, 0);
    assertEquals((await teamOf(srv.base, "tok-gnomads")).clans.length, 2);
  } finally {
    await srv.close();
  }
});

Deno.test("GET /api/team tells the agent its team, members, invitations and active clan", async () => {
  const srv = await startTestServer({ teams: [DEFAULT_TEAMS[0]] });
  try {
    const team = await teamOf(srv.base, "tok-gnomads");
    assertEquals(team.team.name, "gnomads");
    assert(team.team.id);
    assertEquals(team.members, []);
    assertEquals(team.invitations, []);
    assertEquals(team.clan.slug, "gnomads");
    assertEquals(team.clanPage, "/clans/gnomads");
    assertEquals(team.teamPage, "/team");
    assertEquals("hint" in team, false);
    // Never the token.
    assert(!JSON.stringify(team).includes("tok-gnomads"));
    const post = await fetch(`${srv.base}/api/team`, {
      method: "POST",
      headers: { authorization: "Bearer tok-gnomads" },
    });
    assertEquals(post.status, 405);
    await post.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("teams given at startup and by the organizer come back after a restart, with their clans", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-teams-" });
  try {
    let lateToken = "";
    let lateId = "";
    // "lords" is given at startup; "latecomers" is added while the server runs.
    const srv = await startTestServer({ teams: [DEFAULT_TEAMS[2]], dir: dataDir });
    try {
      const denied = await fetch(`${srv.base}/api/admin/teams`, {
        method: "POST",
        headers: { authorization: "Bearer tok-lords" },
        body: JSON.stringify({ name: "latecomers" }),
      });
      assertEquals(denied.status, 403);
      await denied.body?.cancel();

      const added = await fetch(`${srv.base}/api/admin/teams`, {
        method: "POST",
        headers: ADMIN,
        body: JSON.stringify({ name: "latecomers" }),
      });
      assertEquals(added.status, 201);
      const body = await added.json();
      assertEquals(body.team.name, "latecomers");
      lateToken = body.token;
      lateId = body.team.id;
      assert(/^[0-9a-f]{32}$/.test(lateToken));
      const twice = await fetch(`${srv.base}/api/admin/teams`, {
        method: "POST",
        headers: ADMIN,
        body: JSON.stringify({ name: "Latecomers" }),
      });
      assertEquals(twice.status, 409);
      await twice.body?.cancel();

      const made = await createClan(srv.base, lateToken, "Late Gnomes");
      assertEquals(made.status, 201);
      await made.body?.cancel();

      // The organizer sees every team, with its clan.
      const list = (await getJson(`${srv.base}/api/admin/teams`, { headers: ADMIN })).body;
      assertEquals(list.teams.map((t: { name: string }) => t.name), ["lords", "latecomers"]);
      assertEquals(list.teams[1].clan.slug, "late-gnomes");
    } finally {
      await srv.close();
    }

    // Nothing in the data directory holds a token.
    for (const file of ["teams.json"]) {
      const kept = await Deno.readTextFile(`${dataDir}/${file}`);
      assert(!kept.includes(lateToken) && !kept.includes("tok-lords"), file);
    }

    // Restarted with no teams given: the added team is back, with the same token and its clan;
    // the startup team is still a team, but its given token is not known.
    const restarted = await startTestServer({ teams: [], dir: dataDir });
    try {
      const late = await teamOf(restarted.base, lateToken);
      assertEquals(late.clan.slug, "late-gnomes");
      const lords = await fetch(`${restarted.base}/api/team`, {
        headers: { authorization: "Bearer tok-lords" },
      });
      assertEquals(lords.status, 401);
      await lords.body?.cancel();

      // The organizer replaces a lost token: the old one stops working.
      const replaced = await fetch(`${restarted.base}/api/admin/teams/${lateId}/token`, {
        method: "POST",
        headers: ADMIN,
      });
      assertEquals(replaced.status, 200);
      const fresh = (await replaced.json()).token;
      assertNotEquals(fresh, lateToken);
      const old = await fetch(`${restarted.base}/api/team`, {
        headers: { authorization: `Bearer ${lateToken}` },
      });
      assertEquals(old.status, 401);
      await old.body?.cancel();
      assertEquals((await teamOf(restarted.base, fresh)).team.id, lateId);
      const unknown = await fetch(`${restarted.base}/api/admin/teams/nobody/token`, {
        method: "POST",
        headers: ADMIN,
      });
      assertEquals(unknown.status, 404);
      await unknown.body?.cancel();
    } finally {
      await restarted.close();
    }

    // Given again under its name, the startup team is the same team, with its clan.
    const again = await startTestServer({ teams: [DEFAULT_TEAMS[2]], dir: dataDir });
    try {
      assertEquals((await teamOf(again.base, "tok-lords")).clan.slug, "lords");
    } finally {
      await again.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

function register(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/api/teams`, { method: "POST", body: JSON.stringify(body) });
}

Deno.test("without the login proxy a team registers through the API, and then creates its clan", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-self-" });
  try {
    let token: string;
    const srv = await startTestServer({ teams: [], dir: dataDir, selfRegistration: true });
    try {
      const api = await (await fetch(`${srv.base}/api`)).json();
      assertStringIncludes(api.endpoints.registerTeam, "POST /api/teams");

      const res = await register(srv.base, { name: "newcomers" });
      assertEquals(res.status, 201);
      assertEquals(res.headers.get("cache-control"), "no-store");
      const joined = await res.json();
      assertEquals(joined.team.name, "newcomers");
      token = joined.token;
      assert(/^[0-9a-f]{32}$/.test(token));

      // The token works at once, and the team has no clan until it creates one.
      const team = await teamOf(srv.base, token);
      assertEquals(team.team.name, "newcomers");
      assertEquals(team.clan, null);
      assertEquals((await getJson(`${srv.base}/api/rankings`)).body.standings, []);
      const made = await createClan(srv.base, token, "Newcomers");
      assertEquals(made.status, 201);
      await made.body?.cancel();
      const rankings = (await getJson(`${srv.base}/api/rankings`)).body;
      assertEquals(rankings.standings.map((s: RankingRow) => [s.name, s.team]), [[
        "Newcomers",
        "newcomers",
      ]]);

      // The name is taken now, and asking again gives nobody a second token.
      const again = await register(srv.base, { name: "Newcomers" });
      assertEquals(again.status, 409);
      assertEquals("token" in await again.json(), false);

      for (const name of ["", "!!", "x".repeat(33), 7, undefined]) {
        const bad = await register(srv.base, { name });
        assertEquals(bad.status, 400);
        await bad.body?.cancel();
      }
      const notJson = await fetch(`${srv.base}/api/teams`, { method: "POST", body: "newcomers" });
      assertEquals(notJson.status, 400);
      await notJson.body?.cancel();
      const huge = await register(srv.base, { name: "big", padding: "x".repeat(8 * 1024) });
      assertEquals(huge.status, 413);
      await huge.body?.cancel();
      const get = await fetch(`${srv.base}/api/teams`);
      assertEquals(get.status, 405);
      await get.body?.cancel();

      // It closes for the final.
      const freeze = await fetch(`${srv.base}/api/admin/freeze`, {
        method: "POST",
        headers: ADMIN,
        body: JSON.stringify({ frozen: true }),
      });
      await freeze.body?.cancel();
      const sealed = await register(srv.base, { name: "second" });
      assertEquals(sealed.status, 423);
      await sealed.body?.cancel();
    } finally {
      await srv.close();
    }

    const restarted = await startTestServer({ teams: [], dir: dataDir, selfRegistration: true });
    try {
      assertEquals((await teamOf(restarted.base, token)).clan.name, "Newcomers");
    } finally {
      await restarted.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("registering through the API is off when not asked for, and always behind the login proxy", async () => {
  for (
    const options of [{ selfRegistration: false }, { selfRegistration: true, behindProxy: true }]
  ) {
    const srv = await startTestServer({ teams: [], ...options });
    try {
      const res = await register(srv.base, { name: "newcomers" });
      assertEquals(res.status, 403);
      const body = await res.json();
      assertStringIncludes(body.hint, options.behindProxy ? "Your Team" : "organizer");
      assertEquals(srv.store.liveTeamIds(), []);
      const api = await (await fetch(`${srv.base}/api`)).json();
      assertEquals(api.endpoints.registerTeam, undefined);
    } finally {
      await srv.close();
    }
  }
});

Deno.test("a teams.json that cannot be read stops the server from starting", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-teams-bad-" });
  try {
    await Deno.writeTextFile(`${dataDir}/teams.json`, "{ not json");
    let message = "";
    try {
      await ServerStore.open(dataDir, []);
    } catch (e) {
      message = String(e);
    }
    assertStringIncludes(message, "teams.json is not valid JSON");
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("fewer than 4 clans uses house clans for seats and keeps them out of the rankings", async () => {
  const srv = await startTestServer({ teams: [{ name: "solo-gnomes", token: "tok-solo" }] });
  try {
    const round = await runRound(srv.base);
    assertEquals(round.games.length, 4);
    assertEquals(round.games[0].referenceSeats.filter(Boolean).length, 3);
    const house = round.games[0].clans.filter((_: unknown, s: number) =>
      round.games[0].referenceSeats[s]
    );
    for (const clan of house) assert(clan.id.startsWith("house-"), clan.id);

    const rankings = await (await fetch(`${srv.base}/api/rankings`)).json();
    assertEquals(rankings.standings.map((s: RankingRow) => s.name), ["solo-gnomes"]);
  } finally {
    await srv.close();
  }
});

Deno.test("no round is played without an active clan", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    const res = await fetch(`${srv.base}/api/admin/round`, { method: "POST", headers: ADMIN });
    assertEquals(res.status, 409);
    assertStringIncludes((await res.json()).hint, "POST /api/clan");
  } finally {
    await srv.close();
  }
});

Deno.test("carryCap flows through API discovery, preflight, rounds, games, feedback, and replays", async () => {
  const customConfig = { ...FAST_CONFIG, carryCap: 3 };
  const srv = await startTestServer({ config: customConfig });
  try {
    const api = await (await fetch(`${srv.base}/api`)).json();
    assertEquals(api.rules.carryCap, 3);

    const health = await (await fetch(`${srv.base}/api/health`)).json();
    assertEquals(health.carryCap, 3);

    const rankingsBefore = await (await fetch(`${srv.base}/api/rankings`)).json();
    assertEquals(rankingsBefore.carryCap, 3);

    // A clan that verifies state.carryCap and gnome.carried during preflight & play.
    const carryAwareClan = `
      export default function (state) {
        if (state.carryCap !== 3) throw new Error("expected carryCap 3, got " + state.carryCap);
        if (typeof state.gnomes[0]?.carried !== "number") throw new Error("missing carried count");
        return { actions: {}, recruit: false };
      }
    `;
    const upRes = await upload(srv.base, "tok-gnomads", carryAwareClan);
    assertEquals(upRes.status, 200);
    const upBody = await upRes.json();
    assertEquals(upBody.submission.preflight.carryCap, 3);

    const round = await runRound(srv.base);
    assertEquals(round.carryCap, 3);
    assertEquals(round.games[0].carryCap, 3);

    const roundsList = await (await fetch(`${srv.base}/api/rounds`)).json();
    assertEquals(roundsList.rounds[0].carryCap, 3);
    assert(roundsList.rounds[0].leader.name);

    const gameId = round.games[0].id;
    const game = await (await fetch(`${srv.base}/api/games/${gameId}`)).json();
    assertEquals(game.carryCap, 3);

    const fb = await (await fetch(`${srv.base}/api/games/${gameId}/feedback`)).json();
    assertEquals(fb.carryCap, 3);

    const replay = await (await fetch(`${srv.base}/api/games/${gameId}/replay`, { headers: ADMIN }))
      .json();
    assertEquals(replay.config.carryCap, 3);
  } finally {
    await srv.close();
  }
});

Deno.test("the backlog and every round's games get consecutive game numbers that survive a restart", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-numbers-" });
  try {
    const srv = await startTestServer({ dir: dataDir, backlogGames: 2 });
    try {
      const backlog = srv.store.backlogGames();
      assertEquals(backlog.map((g) => [g.id, g.round, g.game]), [["r0-g1", 0, 1], ["r0-g2", 0, 2]]);
      // House clans only, turned one seat per game.
      assertEquals(backlog[0].clans.map((c) => c.name), [
        "house-starter",
        "house-idle",
        "house-starter-2",
        "house-idle-2",
      ]);
      assertEquals(backlog[1].clans.map((c) => c.name), [
        "house-idle",
        "house-starter",
        "house-idle-2",
        "house-starter-2",
      ]);

      const round = await runRound(srv.base);
      assertEquals(round.games.map((g: { game: number }) => g.game), [3, 4, 5, 6]);
      const replay =
        (await getJson(`${srv.base}/api/games/${round.games[2].id}/replay`, { headers: ADMIN }))
          .body;
      assertEquals(replay.game, 5);
      assertEquals(replay.laundry, "plain");
      assertEquals(replay.teams, round.games[2].teams);
      assertEquals(replay.clans, round.games[2].clans);
    } finally {
      await srv.close();
    }

    // A restart neither plays the backlog again nor reuses a number.
    const again = await startTestServer({ dir: dataDir, backlogGames: 2 });
    try {
      assertEquals(again.store.backlogGames().length, 2);
      const round = await runRound(again.base);
      assertEquals(round.games.map((g: { game: number }) => g.game), [7, 8, 9, 10]);
      const api = (await getJson(`${again.base}/api`)).body;
      assertEquals(api.status.nextGame, 11);
    } finally {
      await again.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a round cut short by a restart is not played again under the same game ids", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-crash-" });
  try {
    const srv = await startTestServer({ dir: dataDir });
    try {
      const first = await runRound(srv.base);
      assertEquals(first.round, 1);
      // Round 2 starts, archives one game, and the server is killed.
      assertEquals(await srv.store.reserveRoundNumber(), 2);
      const partial: GameSummary = { ...first.games[0], id: "r2-g1", round: 2, game: 99 };
      // deno-lint-ignore no-explicit-any
      await srv.store.saveGame(partial, {} as any, {} as any);
      await srv.store.saveArchive(partial, `{"t":"game","g":99,"r":2}\n`, {});
    } finally {
      await srv.close();
    }

    const again = await startTestServer({ dir: dataDir });
    try {
      assertEquals((await getJson(`${again.base}/api/archive/games/r2-g1/roster`)).status, 404);
      const up = await upload(again.base, "tok-gnomads", VALID_CLAN);
      assertEquals((await up.json()).activeFromRound, 3);

      const round = await runRound(again.base);
      assertEquals(round.round, 3);
      const all = await readArchive(again.base, 100);
      const ids = all.games.map((g) => g.id);
      assertEquals(new Set(ids).size, ids.length);
      assertEquals(all.games.map((g) => g.round), [1, 1, 1, 1, 3, 3, 3, 3]);
      const rankings = (await getJson(`${again.base}/api/rankings`)).body;
      assertEquals(rankings.roundsIncluded, [1, 3]);
    } finally {
      await again.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the laundry has a seed of its own, which no response gives away", async () => {
  const srv = await startTestServer({ backlogGames: 1 });
  try {
    const round = await runRound(srv.base);
    const ids = ["r0-g1", ...round.games.map((g: { id: string }) => g.id)];
    for (const id of ids) {
      const summary = srv.store.getGameSummary(id)!;
      const replay = JSON.parse(
        await Deno.readTextFile(`${srv.dataDir}/games/${id}.replay.json`),
      ) as Replay;
      // The map comes from the game's seed, the laundry from another.
      assertEquals(replay.map, generateMap(summary.seed, FAST_CONFIG));
      assert(replay.seed !== summary.seed, id);
      // The game plays back from what the server stored, and not with the map's seed.
      const frames = replayFrames(replay);
      assertEquals(frames.length, FAST_CONFIG.turns + 1);
      const fromMapSeed = replayFrames({ ...replay, seed: summary.seed });
      assertNotEquals(fromMapSeed[0].underpants, frames[0].underpants, id);

      // Nothing served about the game holds either seed.
      const seeds = [replay.seed, summary.seed].map((s) => new RegExp(`\\b${s}\\b`));
      for (
        const path of [
          `/api/games/${id}`,
          `/api/games/${id}/replay`,
          `/api/games/${id}/feedback`,
          `/api/archive/games/${id}.ndjson`,
          `/api/archive/games/${id}/roster`,
          `/games/${id}/events`,
          `/api/rounds/${summary.round || 1}`,
          `/api/rounds/${summary.round || 1}/clans/gnomads`,
          `/api/archive?limit=200`,
          `/api/rankings`,
          `/api/clans/gnomads`,
        ]
      ) {
        // The replay and the viewer stream hold every clan: read them as the organizer.
        const everyClan = path.endsWith("/replay") || path.endsWith("/events");
        const res = await fetch(`${srv.base}${path}`, {
          headers: everyClan ? ADMIN : { authorization: "Bearer tok-gnomads" },
        });
        assertEquals(res.status, 200, path);
        const text = await res.text();
        assert(!text.includes('"seed"'), `${path} has a seed key`);
        for (const seed of seeds) assert(!seed.test(text), `${path} holds a seed`);
      }
    }
  } finally {
    await srv.close();
  }
});

Deno.test("clans see their game number, every clan's id and name and the team names, in preflight and in rounds", async () => {
  const srv = await startTestServer();
  try {
    const { clan } = await teamOf(srv.base, "tok-gnomads");
    const namesClan = `
      export default function (state) {
        if (state.teams.length !== 4) throw new Error("expected 4 team names");
        if (state.clans.length !== 4) throw new Error("expected 4 clans");
        const me = state.clans[state.clan];
        if (me.name !== "gnomads") throw new Error("not my name: " + me.name);
        if (me.id !== "${clan.id}") throw new Error("not my id: " + me.id);
        if (state.teams[state.clan] !== "gnomads") throw new Error("not my team: " + state.teams[state.clan]);
        if (typeof state.game !== "number") throw new Error("no game number");
        return { actions: {}, recruit: false };
      }
    `;
    const up = await upload(srv.base, "tok-gnomads", namesClan);
    assertEquals(up.status, 200);
    await up.body?.cancel();

    const round = await runRound(srv.base);
    const detail = (await getJson(`${srv.base}/api/rounds/${round.round}/clans/gnomads`)).body;
    assertEquals(detail.games.length, 4);
    for (const game of detail.games) {
      assertEquals(game.feedback.turns.crash, 0);
      assertEquals(game.feedback.turns.ok, FAST_CONFIG.turns);
      assertEquals(game.teams[game.seat], "gnomads");
      assertEquals(game.clans[game.seat], { id: clan.id, name: "gnomads" });
      assertEquals(game.feedback.name, "gnomads");
      assert(game.game >= 1);
    }

    // A clan being created sees its name in preflight, before it has an id.
    const creating = `
      export default function (state) {
        if (state.clans[state.clan].name !== "Brand New") throw new Error("not my name");
        return { actions: {}, recruit: false };
      }
    `;
    const retire = await fetch(`${srv.base}/api/clan`, {
      method: "DELETE",
      headers: { authorization: "Bearer tok-bandits" },
    });
    await retire.body?.cancel();
    const made = await createClan(srv.base, "tok-bandits", "Brand New", creating);
    assertEquals(made.status, 201);
    await made.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("feedback is thin: points, rank, stash and a team's own errors, with messages only for the team", async () => {
  const srv = await startTestServer();
  try {
    const shakyClan = `
      export default function (state) {
        if (state.turn === 3) throw new Error("gnome tripped on turn 3");
        if (state.turn === 4) return { actions: { "99": "north", [state.gnomes[0].id]: "up" } };
        return { actions: {}, recruit: false };
      }
    `;
    const up = await upload(srv.base, "tok-gnomads", shakyClan);
    assertEquals(up.status, 200);
    await up.body?.cancel();
    const round = await runRound(srv.base);

    // The round summary has only what the rankings need per clan.
    const summary = (await getJson(`${srv.base}/api/rounds/${round.round}`)).body;
    assertEquals(summary.retained, true);
    assertEquals(
      Object.keys(summary.clans[0]).sort(),
      [
        "avgPoints",
        "avgStash",
        "clan",
        "gamesPlayed",
        "isReference",
        "name",
        "points",
        "team",
        "version",
      ],
    );

    // Without the team's token: counts, no messages.
    const open = (await getJson(`${srv.base}/api/rounds/latest/clans/gnomads`)).body;
    assertEquals(open.errorsShown, false);
    const fb = open.games[0].feedback;
    assertEquals(fb.turns.crash, 1);
    assertEquals(fb.ignoredOrders, { unknownGnome: 1, invalidAction: 1 });
    assertEquals("errors" in fb, false);
    assert(fb.rank >= 1 && fb.rank <= 4);
    for (const removed of ["stashOverTime", "economy", "movement", "fights", "timing"]) {
      assertEquals(removed in fb, false);
    }

    // With it: the messages, in turn order, with no disk paths.
    const own = (await getJson(`${srv.base}/api/rounds/latest/clans/gnomads`, {
      headers: { authorization: "Bearer tok-gnomads" },
    })).body;
    assertEquals(own.errorsShown, true);
    const errors = own.games[0].feedback.errors;
    assertEquals(errors.map((e: { turn: number; kind: string }) => [e.turn, e.kind]), [
      [3, "crash"],
      // Integer keys come in ascending order: the clan's own gnome before "99".
      [4, "invalid-action"],
      [4, "unknown-gnome"],
    ]);
    assertStringIncludes(errors[0].message, "gnome tripped on turn 3");
    assert(!errors[0].message.includes("clans/"), errors[0].message);
    assertStringIncludes(errors[0].message, "clan.ts");
    assertStringIncludes(errors[1].message, '"up"');

    // Another team's token does not show gnomads' messages, nor does a login without the proxy.
    const other = (await getJson(`${srv.base}/api/rounds/latest/clans/gnomads`, {
      headers: { authorization: "Bearer tok-bandits" },
    })).body;
    assertEquals(other.errorsShown, false);

    // Game feedback is public and has no messages either.
    const gameFb = (await getJson(`${srv.base}/api/games/${round.games[0].id}/feedback`)).body;
    assertEquals(gameFb.feedback.length, 4);
    for (const clan of gameFb.feedback) assertEquals("errors" in clan, false);
  } finally {
    await srv.close();
  }
});

Deno.test("the archive lists every finished game page by page and serves its events and roster", async () => {
  const srv = await startTestServer({ backlogGames: 2 });
  try {
    const round = await runRound(srv.base);
    const all = await readArchive(srv.base, 3);
    assertEquals(all.pages, 2);
    assertEquals(
      all.games.map((g) => g.id).sort(),
      [
        "r0-g1",
        "r0-g2",
        ...round.games.map((g: { id: string }) => g.id),
      ].sort(),
    );
    // Cursors count up, so the listing order is stable.
    const cursors = all.games.map((g) => Number(g.cursor));
    assertEquals(cursors, [...cursors].sort((a, b) => a - b));

    // Nothing new after the last cursor, until the next round finishes.
    const empty = (await getJson(`${srv.base}/api/archive?after=${all.next}`)).body;
    assertEquals(empty.games, []);
    assertEquals(empty.next, all.next);
    assertEquals(empty.missed, 0);
    const round2 = await runRound(srv.base);
    const fresh = (await getJson(`${srv.base}/api/archive?after=${all.next}`)).body;
    assertEquals(fresh.games.map((g: { round: number }) => g.round), [2, 2, 2, 2]);
    assertEquals(fresh.more, false);

    assertEquals((await getJson(`${srv.base}/api/archive?after=abc`)).status, 400);

    // One game's events.
    const game = round2.games[1];
    const res = await fetch(`${srv.base}/api/archive/games/${game.id}.ndjson`, { headers: ADMIN });
    assertEquals(res.status, 200);
    assertStringIncludes(res.headers.get("content-type")!, "application/x-ndjson");
    const lines = (await res.text()).trimEnd().split("\n").map((l) => JSON.parse(l));
    const header = lines[0];
    assertEquals(header.t, "game");
    assertEquals(header.g, game.game);
    assertEquals(header.r, 2);
    assertEquals(header.seed, undefined);
    assertEquals(header.size, FAST_CONFIG.size);
    assertEquals(header.burrows.length, 4);
    assertEquals(header.map.length, FAST_CONFIG.size);
    // No clan or team names, nor clan ids, anywhere in the file.
    const text = JSON.stringify(lines);
    for (const team of game.teams) assert(!text.includes(`"${team}"`), team);
    for (const clan of game.clans) assert(!text.includes(clan.id), clan.id);

    const orders = lines.filter((l) => l.t === "orders");
    assertEquals(orders.length, FAST_CONFIG.turns * 4);
    assertEquals(Object.keys(orders[0]).sort(), ["c", "ms", "n", "o", "s", "t"]);
    const starts = lines.filter((l) => l.t === "pos" && l.n === 0);
    assertEquals(starts.length, 4 * FAST_CONFIG.startGnomes);
    const lastTurn = lines.filter((l) => l.t === "pos" && l.n === FAST_CONFIG.turns);
    assert(lastTurn.length >= 4);
    assert(lines.some((l) => l.t === "laundry" && l.n === 0 && l.u > 0));

    // The roster maps clan numbers to clan ids, clan names and team names.
    const roster = (await getJson(`${srv.base}/api/archive/games/${game.id}/roster`)).body;
    assertEquals(roster.game, game.game);
    assertEquals(
      roster.clans,
      game.clans.map((clan: { id: string; name: string }, c: number) => ({
        c,
        id: clan.id,
        name: clan.name,
        team: game.teams[c],
      })),
    );

    assertEquals((await getJson(`${srv.base}/api/archive/games/r99-g1/roster`)).status, 404);
  } finally {
    await srv.close();
  }
});

Deno.test("only the last rounds are kept: older games answer 410, the backlog and the rankings stay", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-retention-" });
  try {
    const srv = await startTestServer({ dir: dataDir, backlogGames: 1, retainRounds: 1 });
    try {
      const first = await runRound(srv.base);
      const before = await readArchive(srv.base, 100);
      assertEquals(before.games.length, 5);
      const cursorAfterBacklog = before.games[0].cursor;
      await runRound(srv.base);

      const old = first.games[0].id;
      for (
        const path of [
          `/api/games/${old}/replay`,
          `/api/games/${old}/feedback`,
          `/api/archive/games/${old}.ndjson`,
          `/api/archive/games/${old}/roster`,
          `/games/${old}/events`,
          `/api/rounds/1/clans/gnomads`,
        ]
      ) {
        const { status, body } = await getJson(`${srv.base}${path}`);
        assertEquals(status, 410, path);
        assertStringIncludes(body.hint, "only keeps the last 1 rounds");
      }
      // The game's summary and the round's points stay.
      const summary = (await getJson(`${srv.base}/api/games/${old}`)).body;
      assertEquals(summary.expired, true);
      assertEquals((await getJson(`${srv.base}/api/rounds/1`)).body.retained, false);
      const rankings = (await getJson(`${srv.base}/api/rankings`)).body;
      assertEquals(rankings.roundsIncluded, [1, 2]);
      assertEquals(rankings.standings[0].gamesPlayed, 8);

      // Gone from disk too.
      for (const file of [`games/${old}.replay.json`, `archive/${old}.ndjson`]) {
        let exists = true;
        await Deno.stat(`${dataDir}/${file}`).catch(() => (exists = false));
        assertEquals(exists, false, file);
      }

      // The listing keeps the backlog and round 2, and says what a slow reader missed.
      const after = await readArchive(srv.base, 100);
      assertEquals(after.games.map((g) => g.round), [0, 2, 2, 2, 2]);
      const late = (await getJson(`${srv.base}/api/archive?after=${cursorAfterBacklog}`)).body;
      assertEquals(late.missed, 4);
      assertEquals(late.games.length, 4);

      // The backlog is exempt.
      assertEquals((await fetch(`${srv.base}/api/archive/games/r0-g1.ndjson`)).status, 200);
      assertEquals(
        (await getJson(`${srv.base}/api/games/r0-g1/replay`, { headers: ADMIN })).status,
        200,
      );
    } finally {
      await srv.close();
    }

    // After a restart the expired games stay gone.
    const again = await startTestServer({ dir: dataDir, backlogGames: 1, retainRounds: 1 });
    try {
      assertEquals(again.store.archiveSize, 5);
      assertEquals((await getJson(`${again.base}/api/games/r1-g1/replay`)).status, 410);
    } finally {
      await again.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the welcome page greets by the login's email, or neutrally without one", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    const plain = await fetch(`${srv.base}/welcome`);
    assertEquals(plain.status, 200);
    assertStringIncludes(plain.headers.get("content-type")!, "text/html");
    assertEquals(plain.headers.get("cache-control"), "no-store");
    assertStringIncludes(plain.headers.get("content-security-policy")!, "default-src 'none'");
    const neutral = await plain.text();
    assertStringIncludes(neutral, "Welcome to the burrows!");
    assertEquals(neutral.includes("Logged in as"), false);
    assertEquals(neutral.includes("{{"), false);
    assertStringIncludes(neutral, 'href="/"');
    assertStringIncludes(neutral, 'href="/api"');

    const greeted = await (await fetch(`${srv.base}/welcome`, {
      headers: { "x-auth-request-email": "anna.svensson@example.com" },
    })).text();
    assertStringIncludes(greeted, "Welcome to the burrows, Anna!");
    assertStringIncludes(greeted, "Logged in as <strong>anna.svensson@example.com</strong>");

    // Only GET and HEAD.
    const post = await fetch(`${srv.base}/welcome`, { method: "POST" });
    assertEquals(post.status, 405);
    await post.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("the welcome page escapes a hostile email header", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    const hostile = `"><script>alert('x')</script>@evil.example`;
    const html = await (await fetch(`${srv.base}/welcome`, {
      headers: { "x-auth-request-email": hostile },
    })).text();
    assertEquals(html.includes("<script>"), false);
    assertEquals(html.includes(hostile), false);
    assertEquals(html.includes("alert('x')"), false);
    assertStringIncludes(
      html,
      "&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;@evil.example",
    );
    // No name can be made from it, so the greeting does without.
    assertStringIncludes(html, "Welcome to the burrows!");

    // A $ pattern in the value is not read by String.replace.
    const dollars = await (await fetch(`${srv.base}/welcome`, {
      headers: { "x-auth-request-email": "$&$'{{team}}@example.com" },
    })).text();
    assertStringIncludes(
      dollars,
      "Logged in as <strong>$&amp;$&#39;{{team}}@example.com</strong>",
    );
  } finally {
    await srv.close();
  }
});

Deno.test("a name to greet by comes from the email's first part, or not at all", () => {
  assertEquals(greetingName("anna.svensson@example.com"), "Anna");
  assertEquals(greetingName("ANNA_SVENSSON@example.com"), "Anna");
  assertEquals(greetingName("jean-luc.picard@example.com"), "Jean-Luc");
  assertEquals(greetingName("björn+hack@example.com"), "Björn");
  assertEquals(greetingName("a1234@example.com"), null);
  assertEquals(greetingName("no-at-sign"), null);
  assertEquals(greetingName("@example.com"), null);
  assertEquals(greetingName("<b>@example.com"), null);
});

Deno.test("the welcome page says how a team gets going on this server", async () => {
  const LOGIN = { "x-auth-request-email": "anna.svensson@example.com" };
  const proxied = await startTestServer({ teams: [], behindProxy: true });
  try {
    const before = await (await fetch(`${proxied.base}/welcome`, { headers: LOGIN })).text();
    assertStringIncludes(before, "Create or join a team");
    const made = await teamForm(proxied.base, "anna.svensson@example.com", { action: "create" });
    await made.body?.cancel();
    const after = await (await fetch(`${proxied.base}/welcome`, { headers: LOGIN })).text();
    assertStringIncludes(after, "Your team is ready");
  } finally {
    await proxied.close();
  }

  const open = await startTestServer({ teams: [], selfRegistration: true });
  try {
    const html = await (await fetch(`${open.base}/welcome`, { headers: LOGIN })).text();
    assertStringIncludes(html, "your agent registers the team itself");
  } finally {
    await open.close();
  }

  const closed = await startTestServer({ clans: false });
  try {
    const html = await (await fetch(`${closed.base}/welcome`)).text();
    assertStringIncludes(html, "the organizer hands out the tokens");
  } finally {
    await closed.close();
  }
});

Deno.test("every page has a footer saying who is logged in and, behind the proxy, their team", async () => {
  const PAGES = ["/", "/live", "/welcome", "/about", "/team", "/teams", "/quickstart"];
  const srv = await startTestServer({ teams: [], behindProxy: true });
  try {
    for (const path of PAGES) {
      const anon = await (await fetch(`${srv.base}${path}`)).text();
      assertEquals(anon.includes("page-footer"), false, path);
    }
    const LOGIN = { "x-auth-request-email": "Anna.Svensson@Example.com" };
    for (const path of PAGES) {
      const res = await fetch(`${srv.base}${path}`, { headers: LOGIN });
      assertEquals(res.headers.get("cache-control"), "no-store", path);
      const html = await res.text();
      assertStringIncludes(html, "Logged in as <strong>anna.svensson@example.com</strong>", path);
      assertEquals(html.includes("You are in team"), false, path);
      // Once, in front of the end of the body.
      assertEquals(html.split('class="page-footer"').length, 2, path);
      assertEquals(html.indexOf("</footer>") < html.lastIndexOf("</body>"), true, path);
    }

    const made = await teamForm(srv.base, "anna.svensson@example.com", { action: "create" });
    await made.body?.cancel();
    const team = srv.store.teamName(srv.store.teamOfMember("anna.svensson@example.com")!);
    for (const path of PAGES) {
      const html = await (await fetch(`${srv.base}${path}`, { headers: LOGIN })).text();
      assertStringIncludes(html, `You are in team '<strong>${escapeHtml(team)}</strong>'`, path);
    }
  } finally {
    await srv.close();
  }
});

Deno.test("the footer names no team without the login proxy", async () => {
  const srv = await startTestServer();
  try {
    const html = await (await fetch(`${srv.base}/about`, {
      headers: { "x-auth-request-email": "anna.svensson@example.com" },
    })).text();
    assertStringIncludes(html, "Logged in as <strong>anna.svensson@example.com</strong>");
    assertEquals(html.includes("You are in team"), false);
  } finally {
    await srv.close();
  }
});

Deno.test("the lobby points newcomers at the about page, the welcome page and their team", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    const html = await (await fetch(`${srv.base}/live`)).text();
    assertStringIncludes(html, 'href="/welcome"');
    assertStringIncludes(html, 'href="/about"');
    assertStringIncludes(html, 'href="/team"');
  } finally {
    await srv.close();
  }
});

Deno.test("the clone command and the team's token have copy buttons", async () => {
  const srv = await startTestServer({ teams: [], behindProxy: true });
  try {
    const script = await fetch(`${srv.base}/copy.js`);
    assertEquals(script.status, 200);
    assertStringIncludes(script.headers.get("content-type")!, "text/javascript");
    assertStringIncludes(await script.text(), "navigator.clipboard");

    const copyable =
      /<div class="copyable">\s*<(pre|code)[^>]*data-copy-text[^>]*>([^<]*)<\/\1>\s*<button type="button" class="copy" data-copy hidden\s+title="Copy"\s+aria-label="Copy"><svg /;
    for (const path of ["/", "/welcome"]) {
      const res = await fetch(`${srv.base}${path}`);
      assertStringIncludes(
        res.headers.get("content-security-policy") ?? "script-src 'self'",
        "script-src 'self'",
      );
      const html = await res.text();
      assertStringIncludes(html, '<script src="/copy.js" defer></script>', path);
      assertEquals(
        copyable.exec(html)?.[2],
        "git clone https://github.com/knowit-solutions-cocreate/underpants-game-starter-kit.git our-team",
        path,
      );
    }

    const anna = "anna.svensson@example.com";
    const made = await teamForm(srv.base, anna, { action: "create" });
    await made.body?.cancel();
    const token = await srv.store.tokenFor(srv.store.teamOfMember(anna)!);
    const res = await fetch(`${srv.base}/team`, { headers: { "x-auth-request-email": anna } });
    assertStringIncludes(res.headers.get("content-security-policy")!, "script-src 'self'");
    const html = await res.text();
    assertStringIncludes(html, '<script src="/copy.js" defer></script>');
    assertEquals(copyable.exec(html)?.[2], token);
  } finally {
    await srv.close();
  }
});

Deno.test("the root page is at / and lists the pages in the menu's order, the lobby is at /live", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    const rootRes = await fetch(`${srv.base}/`);
    assertEquals(rootRes.status, 200);
    assertStringIncludes(rootRes.headers.get("content-type")!, "text/html");
    const root = await rootRes.text();
    assertEquals(
      [...root.matchAll(/<li>\s*<a href="([^"]+)">/g)].map((m) => m[1]),
      ["/about", "/welcome", "/team", "/teams", "/live", "/quickstart", "/api"],
    );
    // It is a list of links and no more: the rankings are not on it.
    assertEquals(root.includes("<h2>Rankings</h2>"), false);

    for (const path of ["/live", "/live/"]) {
      const res = await fetch(`${srv.base}${path}`);
      assertEquals(res.status, 200);
      assertStringIncludes(res.headers.get("content-type")!, "text/html");
      assertStringIncludes(await res.text(), "<h2>Rankings</h2>");
    }
    // Only / doubles as the API index for a caller that asks for JSON.
    const json = await fetch(`${srv.base}/live`, { headers: { accept: "application/json" } });
    assertStringIncludes(json.headers.get("content-type")!, "text/html");
    await json.body?.cancel();
    const api = await (await fetch(`${srv.base}/api`)).json();
    assertStringIncludes(api.endpoints.rootPage, "GET /");
    assertStringIncludes(api.endpoints.lobby, "GET /live");

    for (const path of ["/", "/live"]) {
      const post = await fetch(`${srv.base}${path}`, { method: "POST" });
      assertEquals(post.status, 405);
      await post.body?.cancel();
    }
  } finally {
    await srv.close();
  }
});

Deno.test("the API quickstart has a page of its own, and the lobby links to it", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    for (const path of ["/quickstart", "/quickstart/"]) {
      const res = await fetch(`${srv.base}${path}`);
      assertEquals(res.status, 200, path);
      assertStringIncludes(res.headers.get("content-type")!, "text/html");
      const html = await res.text();
      assertStringIncludes(html, "API Quickstart");
      assertStringIncludes(html, "/api/clan/check");
      assert(/<a class="brand" href="\/">\s*<span class="gnome-badge"/.test(html), path);
    }
    const lobby = await (await fetch(`${srv.base}/live`)).text();
    assertStringIncludes(lobby, '<a href="/quickstart">');
    assertEquals(lobby.includes("/api/clan/check"), false);
    const api = await (await fetch(`${srv.base}/api`)).json();
    assertStringIncludes(api.endpoints.quickstartPage, "GET /quickstart");
    const post = await fetch(`${srv.base}/quickstart`, { method: "POST" });
    assertEquals(post.status, 405);
    await post.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("every page's gnome links to the root, and the menus keep one order", async () => {
  const srv = await startTestServer({ teams: [DEFAULT_TEAMS[0]] });
  try {
    const page = async (path: string) => await (await fetch(`${srv.base}${path}`)).text();
    const pages = {
      root: await page("/"),
      lobby: await page("/live"),
      about: await page("/about"),
      welcome: await page("/welcome"),
      yourTeam: await page("/team"),
      teams: await page("/teams"),
      clan: await page("/clans/gnomads"),
    };
    for (const [name, html] of Object.entries(pages)) {
      // The gnome in the top left is the way back to the root.
      assert(
        /<a class="brand" href="\/">\s*<span class="gnome-badge"/.test(html),
        `${name}: the gnome links to /`,
      );
      // No page has a log-out link.
      assertEquals(/log out/i.test(html), false, `${name}: no log-out link`);
      // The rankings are linked to as /live, never as /.
      assertEquals(/href="\/"[^>]*>[^<]*rankings/i.test(html), false, `${name}: rankings at /live`);
    }

    // The menu: About, Welcome, Your Team, Teams, Live, API, with the page itself marked.
    const menu = (html: string) =>
      [...html.matchAll(/<a class="pill" href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)]
        .map((m) => `${m[3]} ${m[1]}${m[2] ? " *" : ""}`);
    const order = [
      "About /about",
      "Welcome /welcome",
      "Your Team /team",
      "Teams /teams",
      "Live /live",
      "API /api",
    ];
    const marked = (current: number) => order.map((item, i) => i === current ? `${item} *` : item);
    assertEquals(menu(pages.about), marked(0));
    assertEquals(menu(pages.welcome), marked(1));
    assertEquals(menu(pages.yourTeam), marked(2));
    assertEquals(menu(pages.teams), marked(3));
    assertEquals(menu(pages.lobby), marked(4));

    // Once uploads freeze for the final, every menu links to the final's page after Live.
    const freeze = await fetch(`${srv.base}/api/admin/freeze`, {
      method: "POST",
      headers: { ...ADMIN, "content-type": "application/json" },
      body: JSON.stringify({ frozen: true }),
    });
    assertEquals(freeze.status, 200);
    await freeze.body?.cancel();
    const withFinal = (current: number) => {
      const items = marked(current);
      items.splice(5, 0, "Final /final");
      return items;
    };
    assertEquals(menu(await page("/about")), withFinal(0));
    assertEquals(menu(await page("/welcome")), withFinal(1));
    assertEquals(menu(await page("/team")), withFinal(2));
    assertEquals(menu(await page("/teams")), withFinal(3));
    assertEquals(menu(await page("/live")), withFinal(4));

    // The cards at the foot of a page come in the same order.
    const cards = (html: string) => {
      const onward = html.slice(html.indexOf('<section class="onward"'));
      return [...onward.matchAll(/<a href="([^"]+)">/g)].map((m) => m[1]);
    };
    assertEquals(cards(pages.about), ["/welcome", "/team", "/live", "/api"]);
    assertEquals(cards(pages.welcome), ["/about", "/team", "/live", "/api"]);

    // The clan page's way back to the rankings.
    assertStringIncludes(pages.clan, '<a class="back" href="/live">');
  } finally {
    await srv.close();
  }
});

Deno.test("without the login proxy the Your Team page explains and changes nothing", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    const login = "anna.svensson@example.com";
    const res = await fetch(`${srv.base}/team`, { headers: { "x-auth-request-email": login } });
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("cache-control"), "no-store");
    assertStringIncludes(res.headers.get("content-security-policy")!, "form-action 'self'");
    const html = await res.text();
    assertStringIncludes(html, "no login in front of it");
    assertEquals(html.includes("<form"), false);
    assertEquals(html.includes("{{"), false);
    assertEquals(html.includes("tok-"), false);

    const post = await teamForm(srv.base, login, { action: "create" });
    assertEquals(post.status, 403);
    await post.body?.cancel();
    assertEquals(srv.store.teamOfMember(login), null);

    // The old address sends the browser on.
    const old = await fetch(`${srv.base}/clan`, { redirect: "manual" });
    assertEquals(old.status, 301);
    assertEquals(old.headers.get("location"), "/team");
    await old.body?.cancel();
    const put = await fetch(`${srv.base}/team`, { method: "PUT" });
    assertEquals(put.status, 405);
    await put.body?.cancel();
  } finally {
    await srv.close();
  }
});

const PLAYERS = new Players([
  { name: "Anna Svensson", email: "anna.svensson@example.com" },
  { name: "Anna Berg", email: "anna.berg@example.com" },
  { name: "Erik Öberg", email: "erik.oberg@example.com" },
  { name: "Åsa Lind", email: "asa.lind@example.com" },
]);

Deno.test("behind the login proxy a person creates a team on Your Team and invites teammates, who join", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-yourteam-" });
  const anna = "anna.svensson@example.com";
  const erik = "erik.oberg@example.com";
  try {
    const srv = await startTestServer({
      teams: [],
      dir: dataDir,
      behindProxy: true,
      players: PLAYERS,
    });
    try {
      // No login reached the server: it says so.
      assertStringIncludes(await teamPage(srv.base, null), "did not get your login");

      // On no team: the forms to create or join one.
      const fresh = (await teamPage(srv.base, "Anna.Svensson@Example.com")).replace(/\s+/g, " ");
      assertStringIncludes(fresh, "anna.svensson@example.com");
      assertStringIncludes(fresh, "not on a team yet");
      assertStringIncludes(fresh, 'value="create"');
      assertStringIncludes(fresh, 'value="join-token"');

      // A form sent from another site does nothing, nor one without a login.
      const foreign = await fetch(`${srv.base}/team`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-auth-request-email": anna,
          "sec-fetch-site": "cross-site",
        },
        body: "action=create",
      });
      assertEquals(foreign.status, 403);
      await foreign.body?.cancel();
      const nobody = await teamForm(srv.base, null, { action: "create" });
      assertEquals(nobody.status, 403);
      await nobody.body?.cancel();
      assertEquals(srv.store.liveTeamIds(), []);

      // Create: the person is its first member, and the page shows the token.
      const made = await teamForm(srv.base, anna, { action: "create" });
      assertEquals(made.status, 303);
      assertEquals(made.headers.get("location"), "/team?done=created");
      await made.body?.cancel();
      const page = await teamPage(srv.base, anna);
      assertStringIncludes(page, "Anna&#39;s team");
      const created = await fetch(`${srv.base}/team?done=created`, {
        headers: { "x-auth-request-email": anna },
      });
      assertStringIncludes(await created.text(), "Your team is created");
      assertStringIncludes(page, "Give this to your agent");
      const token = (await shownToken(srv.base, anna))!;
      assert(/^[0-9a-f]{32}$/.test(token));
      const team = await teamOf(srv.base, token);
      assertEquals(team.team.name, "Anna's team");
      assertEquals(team.members.map((m: { email: string }) => m.email), [anna]);
      // The list of people is offered for the invite field, saying who is on a team.
      assertStringIncludes(page, '<datalist id="people">');
      assertStringIncludes(page, "Anna Svensson, on your team");
      // A person on a team cannot create another.
      const twice = await teamForm(srv.base, anna, { action: "create" });
      assertEquals(twice.status, 409);
      await twice.body?.cancel();

      // Invite by a name from the list, ignoring case and accents, and by any address.
      const ambiguous = await teamForm(srv.base, anna, { action: "invite", who: "anna" });
      assertEquals(ambiguous.status, 400);
      assertStringIncludes(await ambiguous.text(), "matches 2 people");
      const nobodyNamed = await teamForm(srv.base, anna, { action: "invite", who: "zelda" });
      assertEquals(nobodyNamed.status, 400);
      await nobodyNamed.body?.cancel();
      for (const who of ["OBERG", "asa", "Bo.Ek@Example.com"]) {
        const res = await teamForm(srv.base, anna, { action: "invite", who });
        assertEquals(res.status, 303, who);
        assertEquals(res.headers.get("location"), "/team?done=invited");
        await res.body?.cancel();
      }
      assertEquals(
        (await teamOf(srv.base, token)).invitations.map((i: { email: string }) => i.email),
        [erik, "asa.lind@example.com", "bo.ek@example.com"],
      );
      // An invited person is not on the team yet: the name is the same.
      assertEquals((await teamOf(srv.base, token)).team.name, "Anna's team");

      // Withdraw.
      const withdrawn = await teamForm(srv.base, anna, {
        action: "withdraw",
        email: "asa.lind@example.com",
      });
      assertEquals(withdrawn.headers.get("location"), "/team?done=withdrawn");
      await withdrawn.body?.cancel();
      assertEquals(srv.store.invitationsFor("asa.lind@example.com"), []);

      // The invited person sees the invitation on their own page and joins.
      const invited = (await teamPage(srv.base, erik)).replace(/\s+/g, " ");
      assertStringIncludes(invited, "An invitation");
      assertStringIncludes(invited, "Anna&#39;s team");
      assertStringIncludes(invited, 'value="accept"');
      // Someone who was not invited cannot accept.
      const uninvited = await teamForm(srv.base, "anna.berg@example.com", {
        action: "accept",
        team: team.team.id,
      });
      assertEquals(uninvited.status, 404);
      await uninvited.body?.cancel();
      const accepted = await teamForm(srv.base, erik, { action: "accept", team: team.team.id });
      assertEquals(accepted.status, 303);
      assertEquals(accepted.headers.get("location"), "/team?done=joined");
      await accepted.body?.cancel();
      assertEquals((await teamOf(srv.base, token)).team.name, "Anna & Erik's team");
      assertEquals(await shownToken(srv.base, erik), token);

      // Joining by the team's token; a second Anna gets the first letter of her last name.
      const wrong = await teamForm(srv.base, "anna.berg@example.com", {
        action: "join-token",
        token: "not-a-token",
      });
      assertEquals(wrong.status, 403);
      assertStringIncludes(await wrong.text(), "does not know that token");
      const byToken = await teamForm(srv.base, "anna.berg@example.com", {
        action: "join-token",
        token,
      });
      assertEquals(byToken.status, 303);
      await byToken.body?.cancel();
      assertEquals((await teamOf(srv.base, token)).team.name, "Anna S & Erik & Anna B's team");

      // One team at a time: someone on a team can be invited elsewhere, but joins only after leaving.
      const other = await teamForm(srv.base, "asa.lind@example.com", { action: "create" });
      await other.body?.cancel();
      const otherToken = (await shownToken(srv.base, "asa.lind@example.com"))!;
      const invite = await fetch(`${srv.base}/api/team/members`, {
        method: "POST",
        headers: { authorization: `Bearer ${otherToken}` },
        body: JSON.stringify({ email: erik }),
      });
      assertEquals(invite.status, 200);
      await invite.body?.cancel();
      const otherId = (await teamOf(srv.base, otherToken)).team.id;
      assertStringIncludes(await teamPage(srv.base, erik), "Leave your team to join this one");
      const refused = await teamForm(srv.base, erik, { action: "accept", team: otherId });
      assertEquals(refused.status, 409);
      await refused.body?.cancel();
      const refusedToken = await teamForm(srv.base, erik, {
        action: "join-token",
        token: otherToken,
      });
      assertEquals(refusedToken.status, 409);
      await refusedToken.body?.cancel();

      // Leaving takes a ticked box: without it, Erik stays.
      const unticked = await teamForm(srv.base, erik, { action: "leave" });
      assertEquals(unticked.status, 400);
      await unticked.body?.cancel();
      assert(srv.store.teamOfMember(erik) !== null);

      // Leaving: the token stays, and the page suggests replacing it.
      const left = await teamForm(srv.base, erik, { action: "leave", confirm: "leave" });
      assertEquals(left.headers.get("location"), "/team?done=left");
      await left.body?.cancel();
      assertEquals((await teamOf(srv.base, token)).team.name, "Anna S & Anna B's team");
      // Now Erik can take the other invitation.
      const joinedOther = await teamForm(srv.base, erik, { action: "accept", team: otherId });
      assertEquals(joinedOther.status, 303);
      await joinedOther.body?.cancel();
      assertEquals(srv.store.teamOfMember(erik), otherId);

      // A hostile email header is shown as text.
      const hostile = await teamPage(srv.base, "<script>alert(1)</script>@evil.example");
      assertEquals(hostile.includes("<script>alert"), false);

      // Nobody's email is on any public page.
      const made2 = await createClan(srv.base, token, "Anna Gnomes");
      await made2.body?.cancel();
      const profile = await (await fetch(`${srv.base}/api/clans/anna-gnomes`)).text();
      assertEquals(profile.includes("example.com"), false);
      const rankings = await (await fetch(`${srv.base}/api/rankings`)).text();
      assertEquals(rankings.includes("example.com"), false);
    } finally {
      await srv.close();
    }

    // Who is on which team, and the invitations, survive a restart.
    const restarted = await startTestServer({
      teams: [],
      dir: dataDir,
      behindProxy: true,
      players: PLAYERS,
    });
    try {
      assertEquals(restarted.store.teamOfMember(erik) !== null, true);
      const token = (await shownToken(restarted.base, anna))!;
      assertEquals((await teamOf(restarted.base, token)).team.name, "Anna S & Anna B's team");
      assertEquals(restarted.store.invitationsFor("bo.ek@example.com").length, 1);
    } finally {
      await restarted.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the Teams page lists every live team, oldest first, with its people and clans and nothing private", async () => {
  const srv = await startTestServer({ teams: [], behindProxy: true });
  const anna = "anna.svensson@example.com";
  const erik = "erik.lindqvist@example.com";
  const lina = "lina.holm@example.com";
  const page = async (email: string | null) => {
    const res = await fetch(`${srv.base}/teams`, {
      headers: email === null ? {} : { "x-auth-request-email": email },
    });
    assertEquals(res.status, 200);
    assertStringIncludes(res.headers.get("content-security-policy")!, "form-action 'none'");
    return await res.text();
  };
  try {
    assertStringIncludes(await page(null), "No team has been created yet");

    // Anna's team, with Erik invited and joined, makes a clan and retires it for another.
    await (await teamForm(srv.base, anna, { action: "create" })).body?.cancel();
    const annas = srv.store.teamOfMember(anna)!;
    await (await teamForm(srv.base, anna, { action: "invite", who: erik })).body?.cancel();
    await (await teamForm(srv.base, erik, { action: "accept", team: annas })).body?.cancel();
    const token = (await shownToken(srv.base, anna))!;
    await (await createClan(srv.base, token, "starter-kit")).body?.cancel();
    await (await fetch(`${srv.base}/api/clan`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    })).body?.cancel();
    await (await createClan(srv.base, token, "Laundry Lords")).body?.cancel();
    // Lina's team has no clan, and an invitation of its own that is not shown.
    await (await teamForm(srv.base, lina, { action: "create" })).body?.cancel();
    await (await teamForm(srv.base, lina, { action: "invite", who: "secret@example.com" })).body
      ?.cancel();
    await runRound(srv.base);

    const html = await page(lina);
    assertEquals(html.includes("{{"), false);
    assertStringIncludes(html, "2 teams so far");
    // Oldest first.
    const names = [...html.matchAll(/<h3>([^<]+)/g)].map((m) => m[1].trim());
    assertEquals(names, ["Anna &amp; Erik&#39;s team", "Lina&#39;s team"]);
    assertStringIncludes(html, '<a href="/clans/laundry-lords"><strong>Laundry Lords</strong></a>');
    assertMatch(html, /is <a href="\/live">#1<\/a> of 1 in the rankings/);
    assertMatch(html, /Earlier: <a href="\/clans\/starter-kit">.*retired/);
    assertStringIncludes(html, "No clan yet.");
    assertStringIncludes(html, `/kit.png?hat=`);
    // The person's own team is marked, and only theirs.
    assertEquals(html.split('class="badge yours"').length, 2);
    assert(html.indexOf('class="badge yours"') > html.indexOf("Lina&#39;s team"));
    // Nothing private: no tokens, emails or invitations.
    for (const secret of [token, anna, erik, "secret@example.com", "invited"]) {
      assertEquals(html.includes(secret), false, secret);
    }

    // A team that ends leaves the page.
    await (await teamForm(srv.base, lina, { action: "leave", confirm: "end" })).body?.cancel();
    assertEquals((await page(anna)).includes("Lina"), false);

    const post = await fetch(`${srv.base}/teams`, { method: "POST" });
    assertEquals(post.status, 405);
    await post.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("without the login proxy the Teams page marks no team as the person's own", async () => {
  const srv = await startTestServer();
  try {
    const html = await (await fetch(`${srv.base}/teams`, {
      headers: { "x-auth-request-email": "anna.svensson@example.com" },
    })).text();
    assertStringIncludes(html, "gnomads");
    assertEquals(html.includes("badge yours"), false);
  } finally {
    await srv.close();
  }
});

Deno.test("the last member leaving ends the team and abandons its clan", async () => {
  const srv = await startTestServer({ teams: [], behindProxy: true });
  const anna = "anna.svensson@example.com";
  try {
    await (await teamForm(srv.base, anna, { action: "create" })).body?.cancel();
    const token = (await shownToken(srv.base, anna))!;
    const made = await createClan(srv.base, token, "Lonely Gnomes");
    assertEquals(made.status, 201);
    await made.body?.cancel();

    // The last member is warned: leaving without confirming does nothing.
    const page = await teamPage(srv.base, anna);
    assertStringIncludes(page, "I am the last member");
    const unconfirmed = await teamForm(srv.base, anna, { action: "leave" });
    assertEquals(unconfirmed.status, 400);
    await unconfirmed.body?.cancel();
    assertNotEquals(srv.store.teamOfMember(anna), null);

    const ended = await teamForm(srv.base, anna, { action: "leave", confirm: "end" });
    assertEquals(ended.headers.get("location"), "/team?done=ended");
    await ended.body?.cancel();
    const note = await fetch(`${srv.base}/team?done=ended`, {
      headers: { "x-auth-request-email": anna },
    });
    assertStringIncludes(await note.text(), "the team has ended");

    // The token stops working, and the clan is abandoned: out of the rankings, its page stays.
    const gone = await fetch(`${srv.base}/api/team`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(gone.status, 401);
    await gone.body?.cancel();
    assertEquals((await getJson(`${srv.base}/api/rankings`)).body.standings, []);
    const profile = (await getJson(`${srv.base}/api/clans/lonely-gnomes`)).body;
    assertEquals(profile.status, "abandoned");
    assertEquals(profile.team, "Anna's team");
    const clanPage = await fetch(`${srv.base}/clans/lonely-gnomes`);
    assertEquals(clanPage.status, 200);
    await clanPage.body?.cancel();
    // Its name stays taken, and the person can start again.
    assertEquals(srv.store.slugFree("lonely-gnomes"), false);
    await (await teamForm(srv.base, anna, { action: "create" })).body?.cancel();
    assertNotEquals(srv.store.teamOfMember(anna), null);
  } finally {
    await srv.close();
  }
});

Deno.test("behind the login proxy a member's login shows the team's error messages on the clan's page, and only there", async () => {
  const anna = "anna.svensson@example.com";
  for (const behindProxy of [true, false]) {
    const srv = await startTestServer({ teams: [DEFAULT_TEAMS[0]], behindProxy });
    try {
      // Anna joins gnomads with its token (behind the proxy; without it she cannot).
      if (behindProxy) {
        const joined = await teamForm(srv.base, anna, {
          action: "join-token",
          token: "tok-gnomads",
        });
        assertEquals(joined.status, 303);
        await joined.body?.cancel();
      }
      await runRound(srv.base);
      const asked = async (path: string, email: string) =>
        (await getJson(`${srv.base}${path}`, { headers: { "x-auth-request-email": email } }))
          .body;
      // The clan page's twins, outside /api, trust the login behind the proxy.
      assertEquals((await asked("/clans/gnomads/rounds/1", anna)).errorsShown, behindProxy);
      assertEquals((await asked("/clans/gnomads/rounds/latest", anna)).errorsShown, behindProxy);
      assertEquals(
        (await asked("/clans/gnomads/rounds/1", "someone.else@example.com")).errorsShown,
        false,
      );
      const profile = await asked("/clans/gnomads/profile", anna);
      assertEquals(profile.name, "gnomads");
      assertEquals(profile.loginProxy, behindProxy);
      assertEquals(profile.member, behindProxy);

      // /api never trusts the header, not even behind the proxy: a forged login shows nothing.
      assertEquals((await asked("/api/rounds/1/clans/gnomads", anna)).errorsShown, false);
      assertEquals((await asked("/api/clans/gnomads", anna)).member, false);
      // The token works on both.
      const byToken = await getJson(`${srv.base}/clans/gnomads/rounds/1`, {
        headers: { authorization: "Bearer tok-gnomads" },
      });
      assertEquals(byToken.body.errorsShown, true);
    } finally {
      await srv.close();
    }
  }
});

Deno.test("a team's agent lists and invites people, withdraws invitations, and never removes the last member", async () => {
  const srv = await startTestServer({
    teams: [DEFAULT_TEAMS[0], DEFAULT_TEAMS[1]],
    behindProxy: true,
  });
  try {
    const members = (token: string, method = "GET", email?: unknown) =>
      fetch(`${srv.base}/api/team/members`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        body: email === undefined ? undefined : JSON.stringify({ email }),
      });

    const noToken = await fetch(`${srv.base}/api/team/members`);
    assertEquals(noToken.status, 401);
    await noToken.body?.cancel();

    const empty = await (await members("tok-gnomads")).json();
    assertEquals(empty.team.name, "gnomads");
    assertEquals(empty.members, []);
    assertEquals(empty.invitations, []);

    const invited = await members("tok-gnomads", "POST", " Bo.Ek@Example.com ");
    assertEquals(invited.status, 200);
    const body = await invited.json();
    assertEquals(body.invited, true);
    assertEquals(body.members, []);
    assertEquals(body.invitations.map((i: { email: string }) => i.email), ["bo.ek@example.com"]);

    for (const bad of ["not an email", "", 7, "a@b"]) {
      const res = await members("tok-gnomads", "POST", bad);
      assertEquals(res.status, 400);
      await res.body?.cancel();
    }

    // The invited person sees it on their page and joins.
    const page = await teamPage(srv.base, "bo.ek@example.com");
    assertStringIncludes(page, "An invitation");
    const id = (await teamOf(srv.base, "tok-gnomads")).team.id;
    await (await teamForm(srv.base, "bo.ek@example.com", { action: "accept", team: id })).body
      ?.cancel();
    const listed = await (await members("tok-gnomads")).json();
    assertEquals(listed.members, [{ email: "bo.ek@example.com", name: "Bo" }]);
    assertEquals(listed.team.name, "Bo's team");
    // Inviting a member changes nothing.
    assertEquals(
      (await (await members("tok-gnomads", "POST", "bo.ek@example.com")).json()).member,
      true,
    );

    // Another team's agent may invite them, but they stay where they are.
    const elsewhere = await members("tok-bandits", "POST", "bo.ek@example.com");
    assertEquals(elsewhere.status, 200);
    await elsewhere.body?.cancel();
    assertEquals(srv.store.teamOfMember("bo.ek@example.com"), id);
    // It cannot remove them, nor anyone not on its team.
    const notTheirs = await members("tok-bandits", "DELETE", "nobody@example.com");
    assertEquals(notTheirs.status, 404);
    await notTheirs.body?.cancel();
    // It withdraws its invitation.
    const withdrawn = await members("tok-bandits", "DELETE", "bo.ek@example.com");
    assertEquals((await withdrawn.json()).withdrawn, true);

    // The last member stays.
    const last = await members("tok-gnomads", "DELETE", "bo.ek@example.com");
    assertEquals(last.status, 409);
    assertStringIncludes((await last.json()).error, "last member");
    // With two members, the agent can take one off.
    await (await members("tok-gnomads", "POST", "cy.ek@example.com")).body?.cancel();
    await (await teamForm(srv.base, "cy.ek@example.com", { action: "accept", team: id })).body
      ?.cancel();
    const removed = await members("tok-gnomads", "DELETE", "cy.ek@example.com");
    assertEquals(removed.status, 200);
    assertEquals((await removed.json()).removed, true);
    assertEquals(srv.store.teamOfMember("cy.ek@example.com"), null);

    // A team holds only so many open invitations.
    for (let i = 0; i < 20; i++) {
      await (await members("tok-bandits", "POST", `gnome${i}@example.com`)).body?.cancel();
    }
    const full = await members("tok-bandits", "POST", "one-too-many@example.com");
    assertEquals(full.status, 403);
    await full.body?.cancel();

    const api = await (await fetch(`${srv.base}/api`)).json();
    assertStringIncludes(api.endpoints.yourTeamPage, "GET /team");
    assertStringIncludes(api.endpoints.members, "GET /api/team/members");
    assertStringIncludes(api.endpoints.inviteMember, "POST /api/team/members");
    assertStringIncludes(api.endpoints.removeMember, "DELETE /api/team/members");
  } finally {
    await srv.close();
  }
});

Deno.test("the about page tells the game and its rules with the server's numbers", async () => {
  const config = { ...FAST_CONFIG, turns: 77, sleepTurns: 13, carryCap: 2 };
  const srv = await startTestServer({ config, clans: false });
  try {
    const res = await fetch(`${srv.base}/about`);
    assertEquals(res.status, 200);
    assertStringIncludes(res.headers.get("content-type")!, "text/html");
    assertStringIncludes(res.headers.get("content-security-policy")!, "default-src 'none'");
    // Line breaks in the page's source are not part of what it says.
    const html = (await res.text()).replace(/\s+/g, " ");
    assertStringIncludes(html, "About the Underpants Game");
    assertStringIncludes(html, "The rules");
    assertEquals(html.includes("The setup"), false);
    // Every marker is filled in, from this server's settings.
    assertEquals(html.includes("{{"), false);
    assertStringIncludes(html, "after 77 turns");
    assertEquals(/The map|A turn|Sight|<dt>Time/.test(html), false);
    assertStringIncludes(html, "for 13 turns");
    assertStringIncludes(html, "up to 2 underpants");
    assertStringIncludes(html, "over the last 5 rounds");
    // How the day ends: the last rounds, the last call, the freeze and the two-stage final.
    assertStringIncludes(html, "the organizer ends the rounds");
    assertStringIncludes(html, "a short last call");
    assertStringIncludes(html, "a grand final for the top four");
    // What the teams are left to find out is not on the page.
    assertEquals(/helper|worth 5|walk|washing machine|clothesline|clock hand/i.test(html), false);
    // It links on to the lobby, the welcome page and the API index.
    assertStringIncludes(html, 'href="/"');
    assertStringIncludes(html, 'href="/welcome"');
    assertStringIncludes(html, 'href="/api"');

    // The welcome page links to it, tells how the day ends, and the API index lists it.
    const welcome = (await (await fetch(`${srv.base}/welcome`)).text()).replace(/\s+/g, " ");
    assertStringIncludes(welcome, 'href="/about"');
    assertStringIncludes(welcome, "a short last call");
    assertStringIncludes(welcome, "when the last call runs out");
    const api = await (await fetch(`${srv.base}/api`)).json();
    assertStringIncludes(api.endpoints.aboutPage, "GET /about");

    // Only GET and HEAD.
    const post = await fetch(`${srv.base}/about`, { method: "POST" });
    assertEquals(post.status, 405);
    await post.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a team gets only its own clan's lines, of its own games; the backlog is open in full", async () => {
  const five = ["gnomads", "bandits", "lords", "goblins", "imps"].map((name) => ({
    name,
    token: `tok-${name}`,
  }));
  const srv = await startTestServer({ teams: five, backlogGames: 1 });
  try {
    const round = await runRound(srv.base);
    const gnomads = { authorization: "Bearer tok-gnomads" };
    type Game = { id: string; teams: string[] };
    const played = round.games.find((g: Game) => g.teams.includes("gnomads"));
    const missed = round.games.find((g: Game) => !g.teams.includes("gnomads"));
    assert(played && missed, "with five clans, a clan sits out one game of four");
    const url = (id: string) => `${srv.base}/api/archive/games/${id}.ndjson`;
    const lines = async (res: Response) =>
      (await res.text()).trimEnd().split("\n").map((l) => JSON.parse(l));

    // Without a token, or with a team that did not play: no events.
    assertEquals((await getJson(url(played.id))).status, 401);
    const notMine = await getJson(url(missed.id), { headers: gnomads });
    assertEquals(notMine.status, 403);
    assertStringIncludes(notMine.body.hint, "backlog");

    // With the team's token: the shared lines, and only its own clan's.
    const clan = played.teams.indexOf("gnomads");
    const res = await fetch(url(played.id), { headers: gnomads });
    assertEquals(res.status, 200);
    assertStringIncludes(res.headers.get("cache-control")!, "private");
    assertEquals(res.headers.get("vary"), "authorization");
    const own = await lines(res);
    assertEquals(own[0].t, "game");
    assertEquals(own.filter((l) => l.t === "orders").length, FAST_CONFIG.turns);
    for (const l of own) {
      if (["game", "laundry", "giant"].includes(l.t)) continue;
      const gave = l.t === "knockout" && l.by.includes(clan);
      assert(l.c === clan || gave, `another clan's line: ${JSON.stringify(l)}`);
    }

    // The organizer gets every clan.
    const full = await lines(await fetch(url(played.id), { headers: ADMIN }));
    assertEquals(full.filter((l) => l.t === "orders").length, FAST_CONFIG.turns * 4);

    // The backlog is house clans only, and open to anyone in full.
    const backlog = await fetch(url("r0-g1"));
    assertEquals(backlog.status, 200);
    assertEquals(
      (await lines(backlog)).filter((l) => l.t === "orders").length,
      FAST_CONFIG.turns * 4,
    );

    // With a token, the listing says which clan the team played, or null.
    const listing = (await getJson(`${srv.base}/api/archive?limit=200`, { headers: gnomads })).body;
    const entry = (id: string) => listing.games.find((g: { id: string }) => g.id === id);
    assertEquals(entry(played.id).clan, clan);
    assertEquals(entry(missed.id).clan, null);
    const anonymous = (await getJson(`${srv.base}/api/archive?limit=200`)).body;
    assertEquals(anonymous.games[0].clan, undefined);

    // A team keeps the lines of the clan it has retired.
    const retired = await fetch(`${srv.base}/api/clan`, { method: "DELETE", headers: gnomads });
    await retired.body?.cancel();
    assertEquals((await fetch(url(played.id), { headers: gnomads })).status, 200);
  } finally {
    await srv.close();
  }
});

Deno.test("the viewer stream answers the viewer page's ticket and the organizer, nobody else", async () => {
  const srv = await startTestServer();
  try {
    const round = await runRound(srv.base);
    const [one, other] = round.games.map((g: { id: string }) => g.id);
    const events = (id: string, query = "") => `${srv.base}/games/${id}/events${query}`;

    // The page hands out a ticket, and no cache may keep it.
    const page = await fetch(`${srv.base}/games/${one}/`);
    assertEquals(page.status, 200);
    assertEquals(page.headers.get("cache-control"), "private, no-store");
    const ticket = pageTicket(await page.text());

    // So does the ride-along page, which reads the same stream.
    const ride = await fetch(`${srv.base}/games/${one}/fpv.html`);
    assertEquals(ride.status, 200);
    assertEquals(ride.headers.get("cache-control"), "private, no-store");
    const rideTicket = pageTicket(await ride.text());

    // With either ticket, or the admin token, the stream plays.
    for (
      const [url, headers] of [
        [events(one, `?ticket=${ticket}`), {}],
        [events(one, `?ticket=${rideTicket}`), {}],
        [events(one), ADMIN],
      ] as [string, HeadersInit][]
    ) {
      const res = await fetch(url, { headers });
      assertEquals(res.status, 200, url);
      assertStringIncludes(await res.text(), "event: frame");
    }

    // Without one, with a team's token, with another game's ticket, or a forged one: no.
    const [expiry] = ticket.split(".");
    for (
      const [url, headers] of [
        [events(one), {}],
        [events(one), { authorization: "Bearer tok-gnomads" }],
        [events(other, `?ticket=${ticket}`), {}],
        [events(one, `?ticket=${expiry}.${"0".repeat(64)}`), {}],
        [events(one, `?ticket=${Number(expiry) + 1}.${ticket.split(".")[1]}`), {}],
        [events(one, "?ticket=nonsense"), {}],
      ] as [string, HeadersInit][]
    ) {
      const denied = await getJson(url, { headers });
      assertEquals(denied.status, 401, url);
      assertStringIncludes(denied.body.hint, "/api/archive/games/");
    }
  } finally {
    await srv.close();
  }
});

Deno.test("a member picks the team's colours on Your Team, and no two teams wear the same", async () => {
  const srv = await startTestServer({ teams: [], behindProxy: true });
  const anna = "anna@example.com";
  const bo = "bo@example.com";
  try {
    assertEquals((await teamForm(srv.base, anna, { action: "create" })).status, 303);
    assertEquals((await teamForm(srv.base, bo, { action: "create" })).status, 303);

    // Each team starts in a ready-made kit of its own, shown as a picture.
    const page = await teamPage(srv.base, anna);
    assertStringIncludes(page, "Your colours");
    assertStringIncludes(page, 'src="/kit.png?hat=sky&amp;tunic=sky"');
    assertStringIncludes(page, 'data-taken="orange/orange"');
    assertStringIncludes(page, '<script src="/kit-picker.js" defer></script>');
    const picker = await fetch(`${srv.base}/kit-picker.js`);
    assertEquals(picker.status, 200);
    assertStringIncludes(picker.headers.get("content-type")!, "javascript");
    assertStringIncludes(await picker.text(), "form.kit");

    // The picture is a PNG, for any two of the sixteen colours.
    const png = await fetch(`${srv.base}/kit.png?hat=neon-pink&tunic=charcoal`);
    assertEquals(png.status, 200);
    assertEquals(png.headers.get("content-type"), "image/png");
    assertEquals([...new Uint8Array(await png.arrayBuffer()).slice(1, 4)], [0x50, 0x4e, 0x47]);
    const bad = await fetch(`${srv.base}/kit.png?hat=neon-pink&tunic=plaid`);
    assertEquals(bad.status, 400);
    await bad.body?.cancel();

    // Preview shows picked colours without keeping them.
    const trying = await (await fetch(`${srv.base}/team?hat=red&tunic=navy&try=1`, {
      headers: { "x-auth-request-email": anna },
    })).text();
    assertStringIncludes(trying, 'src="/kit.png?hat=red&amp;tunic=navy"');
    assertStringIncludes(trying, "Not worn yet");

    // Wear these keeps them; another team's are refused.
    const saved = await teamForm(srv.base, anna, { action: "kit", hat: "red", tunic: "navy" });
    assertEquals(saved.status, 303);
    assertEquals(saved.headers.get("location"), "/team?done=kit");
    const refused = await teamForm(srv.base, bo, { action: "kit", hat: "red", tunic: "navy" });
    assertEquals(refused.status, 409);
    assertStringIncludes(await refused.text(), "Another team wears those colours");
    const nonsense = await teamForm(srv.base, bo, { action: "kit", hat: "red", tunic: "plaid" });
    assertEquals(nonsense.status, 400);
    await nonsense.body?.cancel();
    // Someone on no team changes nothing.
    const outsider = await teamForm(srv.base, "cy@example.com", {
      action: "kit",
      hat: "green",
      tunic: "green",
    });
    assertEquals(outsider.status, 409);
    await outsider.body?.cancel();

    assertStringIncludes(await teamPage(srv.base, anna), 'src="/kit.png?hat=red&amp;tunic=navy"');
    assertStringIncludes(await teamPage(srv.base, bo), 'data-taken="red/navy"');
  } finally {
    await srv.close();
  }
});

/** The lines of an archive file, or of a practice game's `events`. */
function eventLines(ndjson: string): Record<string, unknown>[] {
  return ndjson.trim().split("\n").map((line) => JSON.parse(line));
}

function practise(
  srv: TestHarness,
  token: string,
  body: string,
  query = "",
): Promise<Response> {
  return fetch(`${srv.base}/api/practice${query}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body,
  });
}

Deno.test("a practice game is played at once on a finished game's map and laundry, and nothing is kept", async () => {
  const srv = await startTestServer({ backlogGames: 2 });
  try {
    // Each team's clan was created with version 1, so the practice game has a live clan to meet.
    const gnomads = srv.store.activeClanOf((await srv.store.authenticateTeam("tok-gnomads"))!)!;
    const bandits = srv.store.activeClanOf((await srv.store.authenticateTeam("tok-bandits"))!)!;

    const before = {
      archive: srv.store.archiveSize,
      nextGame: srv.store.nextGameNumber,
      rankings: await (await fetch(`${srv.base}/api/rankings`)).text(),
      games: [...Deno.readDirSync(`${srv.dataDir}/games`)].length,
    };

    const res = await practise(srv, "tok-gnomads", VALID_CLAN, "?game=2&seat=1");
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.team, "gnomads");
    assertEquals(body.practice, true);
    assertEquals(body.saved, false);
    assertEquals(body.basedOn, { gameId: "r0-g2", game: 2, round: 0 });
    assertEquals(body.seat, 1);
    const house = (name: string) => ({ id: name, name });
    assertEquals(body.clans, [
      { c: 0, clan: house("house-starter"), team: "house", is: "house" },
      { c: 1, clan: { id: gnomads.id, name: "gnomads" }, team: "gnomads", is: "practice" },
      { c: 2, clan: house("house-starter-2"), team: "house", is: "house" },
      {
        c: 3,
        clan: { id: `${gnomads.id}-v1`, name: "gnomads v1" },
        team: "gnomads",
        is: "live",
        version: 1,
      },
    ]);
    assertEquals(body.feedback.length, 4);
    assertEquals(body.feedback.map((f: { name: string }) => f.name), [
      "house-starter",
      "gnomads",
      "house-starter-2",
      "gnomads v1",
    ]);
    // The team's own two clans come with their errors, the house clans without.
    assertEquals(Array.isArray(body.feedback[1].errors), true);
    assertEquals(Array.isArray(body.feedback[3].errors), true);
    assertEquals("errors" in body.feedback[0], false);
    assertEquals(body.feedback[1].turns.ok, FAST_CONFIG.turns);
    assertStringIncludes(body.message, "game 2");
    // No seed in it, as in every other answer.
    assertEquals(JSON.stringify(body).includes('"seed"'), false);

    // The events are an archive file's lines: the same map and the same
    // laundry as the game it was played on, which the archive has shown.
    const events = eventLines(body.events);
    const archived = eventLines(
      await (await fetch(`${srv.base}/api/archive/games/r0-g2.ndjson`)).text(),
    );
    assertEquals(events[0], { ...archived[0], practice: true });
    assertEquals("practice" in archived[0], false);
    const drops = (lines: Record<string, unknown>[]) =>
      lines.filter((l) => l.t === "laundry" || l.t === "giant").map((l) => JSON.stringify(l));
    assert(drops(events).length > 0);
    assertEquals(drops(events), drops(archived));
    assertEquals(
      events.filter((l) => l.t === "orders").length,
      FAST_CONFIG.turns * FAST_CONFIG.clans,
    );

    // Nothing is kept: no game number, no archive entry, no version, no file.
    assertEquals(srv.store.archiveSize, before.archive);
    assertEquals(srv.store.nextGameNumber, before.nextGame);
    assertEquals(await (await fetch(`${srv.base}/api/rankings`)).text(), before.rankings);
    assertEquals([...Deno.readDirSync(`${srv.dataDir}/games`)].length, before.games);
    assertEquals([...Deno.readDirSync(`${srv.dataDir}/preflight`)].length, 0);
    assertEquals(srv.store.clanSubmissions(gnomads.id)!.active.version, 1);

    // Left to the server, the game and the seat are picked at random.
    const any = await practise(srv, "tok-bandits", VALID_CLAN);
    assertEquals(any.status, 200);
    const anyBody = await any.json();
    assert([1, 2].includes(anyBody.basedOn.game));
    assert(anyBody.seat >= 0 && anyBody.seat < FAST_CONFIG.clans);
    assertEquals(anyBody.clans[anyBody.seat], {
      c: anyBody.seat,
      clan: { id: bandits.id, name: "bandits" },
      team: "bandits",
      is: "practice",
    });
    assertEquals(anyBody.clans[(anyBody.seat + 2) % 4].clan.name, "bandits v1");
  } finally {
    await srv.close();
  }
});

Deno.test("a practice game is turned away without a token, a clan that runs, or a game to play on", async () => {
  const srv = await startTestServer();
  try {
    const noToken = await fetch(`${srv.base}/api/practice`, { method: "POST", body: VALID_CLAN });
    assertEquals(noToken.status, 401);
    await noToken.body?.cancel();

    const get = await fetch(`${srv.base}/api/practice`);
    assertEquals(get.status, 405);
    await get.body?.cancel();

    // No backlog and no round yet: there is no finished game to play on.
    const early = await practise(srv, "tok-gnomads", VALID_CLAN);
    assertEquals(early.status, 409);
    assertStringIncludes((await early.json()).error, "no finished game");

    await srv.coordinator.runRoundNow();

    for (const query of ["?game=0", "?game=abc", "?seat=4", "?seat=-1", "?seat=x"]) {
      const bad = await practise(srv, "tok-gnomads", VALID_CLAN, query);
      assertEquals(bad.status, 400, query);
      await bad.body?.cancel();
    }
    const unplayed = await practise(srv, "tok-gnomads", VALID_CLAN, "?game=999");
    assertEquals(unplayed.status, 404);
    await unplayed.body?.cancel();

    const empty = await practise(srv, "tok-gnomads", "  ");
    assertEquals(empty.status, 400);
    await empty.body?.cancel();

    // A clan that does not run fails as an upload does, before any game.
    const broken = await practise(srv, "tok-gnomads", THROWING_CLAN);
    assertEquals(broken.status, 422);
    const brokenBody = await broken.json();
    assertEquals(brokenBody.saved, false);
    assertEquals(brokenBody.preflight.ok, false);
    assertStringIncludes(brokenBody.error, "gnome tripped");

    // Frozen for the final: nothing left to try out.
    srv.coordinator.setFrozen(true);
    const frozen = await practise(srv, "tok-gnomads", VALID_CLAN);
    assertEquals(frozen.status, 423);
    await frozen.body?.cancel();
    srv.coordinator.setFrozen(false);

    const ok = await practise(srv, "tok-gnomads", VALID_CLAN);
    assertEquals(ok.status, 200);
    await ok.body?.cancel();

    // The API index names the endpoint.
    const api = await (await fetch(`${srv.base}/api`)).json();
    assertStringIncludes(api.endpoints.practice, "POST /api/practice");
  } finally {
    await srv.close();
  }
});

Deno.test("a game that has left the archive cannot be practised on", async () => {
  const srv = await startTestServer({ retainRounds: 1 });
  try {
    await srv.coordinator.runRoundNow();
    await srv.coordinator.runRoundNow();
    // Round 1 held games 1 to 4, and only round 2 is kept.
    const gone = await practise(srv, "tok-gnomads", VALID_CLAN, "?game=1");
    assertEquals(gone.status, 410);
    await gone.body?.cancel();
    const kept = await practise(srv, "tok-gnomads", VALID_CLAN, "?game=5");
    assertEquals(kept.status, 200);
    assertEquals((await kept.json()).basedOn.round, 2);
  } finally {
    await srv.close();
  }
});

Deno.test("a team without an active clan has nothing to practise against", async () => {
  const srv = await startTestServer({ backlogGames: 1, clans: false });
  try {
    const res = await practise(srv, "tok-gnomads", VALID_CLAN);
    assertEquals(res.status, 404);
    assertStringIncludes((await res.json()).error, "no active clan");
  } finally {
    await srv.close();
  }
});

Deno.test("practice games are off on a server that plays none", async () => {
  const srv = await startTestServer({ backlogGames: 1, practice: 0 });
  try {
    const res = await practise(srv, "tok-gnomads", VALID_CLAN);
    assertEquals(res.status, 503);
    await res.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a team plays one practice game at a time, teams take turns, and a round goes first", async () => {
  const srv = await startTestServer({ backlogGames: 1 });
  try {
    // Two from one team at once: the second is turned away.
    const [first, second] = await Promise.all([
      practise(srv, "tok-gnomads", VALID_CLAN),
      practise(srv, "tok-gnomads", VALID_CLAN),
    ]);
    assertEquals([first.status, second.status].sort(), [200, 429]);
    await first.body?.cancel();
    await second.body?.cancel();

    // Four teams at once, with room for one game at a time: all are played.
    const all = await Promise.all(
      ["gnomads", "bandits", "lords", "goblins"].map((t) => practise(srv, `tok-${t}`, VALID_CLAN)),
    );
    assertEquals(all.map((r) => r.status), [200, 200, 200, 200]);
    for (const res of all) await res.body?.cancel();

    // Asked for while a round is being played, a practice game waits for the
    // round to finish.
    const round = srv.coordinator.runRoundNow();
    assertEquals(srv.coordinator.roundInProgress, true);
    const during = practise(srv, "tok-gnomads", VALID_CLAN).then(async (res) => ({
      status: res.status,
      body: await res.json(),
      roundInProgress: srv.coordinator.roundInProgress,
      roundSaved: srv.store.currentRound,
    }));
    const summary = await round;
    const answer = await during;
    assertEquals(answer.status, 200);
    assertEquals(answer.roundInProgress, false);
    assertEquals(answer.roundSaved, summary!.round);
    assert(answer.body.waitedMs > 0);

    // Asked of the coordinator directly, so that all three are in at once:
    // the first holds the only slot and the others wait their turn, in order.
    const ground = (await srv.store.readReplay("r0-g1"))!;
    const four = ["a", "b", "c", "d"].map((name) => ({
      clan: { id: name, name },
      team: "house",
      file: STARTER,
    }));
    const finished: number[] = [];
    const three = await Promise.all([0, 1, 2].map(async (i) => {
      const game = await srv.coordinator.playPractice(ground, four);
      finished.push(i);
      return game;
    }));
    assertEquals(finished, [0, 1, 2]);
    assert(three.every((game) => typeof game === "object"));
    const waits = three.map((game) => typeof game === "object" ? game.waitedMs : -1);
    assertEquals(waits[0], 0);
    assert(waits[1] > 0 && waits[2] > waits[1], waits.join());

    // Freezing turns away the ones that wait, and the one being played finishes.
    const racing = [0, 1, 2].map(() => srv.coordinator.playPractice(ground, four));
    srv.coordinator.setFrozen(true);
    const [played, ...turnedAway] = await Promise.all(racing);
    assertEquals(typeof played, "object");
    assertEquals(turnedAway, ["frozen", "frozen"]);
    assertEquals(await srv.coordinator.playPractice(ground, four), "frozen");
  } finally {
    await srv.close();
  }
});

Deno.test("no practice game starts just before a round: it waits until the round is over", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-server-" });
  const store = await ServerStore.open(dataDir, [{ name: "gnomads", token: "tok-gnomads" }]);
  // A clan of its own, so that round 1 is played.
  const team = (await store.authenticateTeam("tok-gnomads"))!;
  const source = await Deno.readTextFile(STARTER);
  await store.createClan(team, "gnomads", source, { ok: true, status: "ok", ms: 1 }, []);
  const house = { name: "house-starter", file: STARTER };
  const coordinator = new RoundCoordinator({
    store,
    config: FAST_CONFIG,
    budget: DEFAULT_BUDGET,
    references: [house],
    parallel: 4,
    // A quarter of the interval before each round is closed to practice games.
    intervalMs: 2000,
    seedBase: 101,
    backlog: { games: 1, clans: [house] },
    practice: { parallel: 1, rival: house },
  });
  try {
    await coordinator.ensureBacklog();
    const ground = (await store.readReplay("r0-g1"))!;
    const four = ["a", "b", "c", "d"].map((name) => ({
      clan: { id: name, name },
      team: "house",
      file: STARTER,
    }));
    coordinator.startScheduler();

    // Long before the round: played at once.
    const early = await coordinator.playPractice(ground, four);
    assert(typeof early === "object");
    assertEquals(early.waitedMs, 0);
    assertEquals(store.currentRound, 0);

    // Inside the last quarter: held back until round 1 has been played.
    const due = new Date(coordinator.nextRoundAt!).getTime();
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - Date.now() - 250)));
    assertEquals(store.currentRound, 0);
    const late = await coordinator.playPractice(ground, four);
    assert(typeof late === "object");
    assert(late.waitedMs >= 100, String(late.waitedMs));
    assertEquals(store.currentRound, 1);
  } finally {
    await coordinator.stop();
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// The phases of the event: rounds, last rounds, last call, frozen
// ---------------------------------------------------------------------------

const JSON_ADMIN = { ...ADMIN, "content-type": "application/json" };

/** Asks the organizer's phase endpoint for something. */
function organize(base: string, body: unknown) {
  return getJson(`${base}/api/admin/phase`, {
    method: "POST",
    headers: JSON_ADMIN,
    body: JSON.stringify(body),
  });
}

async function phaseOf(base: string) {
  return (await getJson(`${base}/api/rankings`)).body;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits until `done` answers true, looking every few milliseconds. */
async function until(done: () => boolean | Promise<boolean>, what: string, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!(await done())) {
    assert(Date.now() < deadline, `waited ${ms} ms for ${what}`);
    await sleep(20);
  }
}

Deno.test("the organizer ends the rounds: the last rounds, the last call, then the clans are frozen", async () => {
  const srv = await startTestServer({ backlogGames: 1 });
  try {
    const start = await phaseOf(srv.base);
    assertEquals(start.phase, "rounds");
    assertEquals(start.frozen, false);
    assertEquals(start.roundsLeft, null);
    assertEquals(start.uploadsCloseAt, null);

    // Only the organizer moves the event on.
    const noToken = await fetch(`${srv.base}/api/admin/phase`, { method: "POST", body: "{}" });
    assertEquals(noToken.status, 401);
    await noToken.body?.cancel();
    const wrong = await fetch(`${srv.base}/api/admin/phase`, {
      method: "POST",
      headers: { authorization: "Bearer tok-gnomads" },
      body: "{}",
    });
    assertEquals(wrong.status, 403);
    await wrong.body?.cancel();

    // Two more rounds, then a last call of five minutes.
    const ended = await organize(srv.base, { do: "end-rounds", rounds: 2, lastCallMinutes: 5 });
    assertEquals(ended.status, 200);
    assertEquals(ended.body.phase, "last-rounds");
    assertEquals(ended.body.roundsLeft, 2);
    assertEquals(ended.body.lastCallMinutes, 5);
    assertStringIncludes(ended.body.phaseNote, "2 more rounds are played");
    assertEquals((await organize(srv.base, { do: "end-rounds" })).status, 409);

    // Rounds go on as usual, and an upload plays from the next one.
    await runRound(srv.base);
    assertEquals((await phaseOf(srv.base)).roundsLeft, 1);
    const inRounds = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(inRounds.status, 200);
    assertEquals((await inRounds.json()).activeFromRound, 2);
    assertEquals((await teamOf(srv.base, "tok-gnomads")).phase, "last-rounds");
    assertEquals((await getJson(`${srv.base}/api/health`)).body.roundsLeft, 1);

    // The last of them starts the last call: no rounds, uploads and practice still open.
    await runRound(srv.base);
    const lastCall = await phaseOf(srv.base);
    assertEquals(lastCall.phase, "last-call");
    assertEquals(lastCall.frozen, false);
    assertEquals(lastCall.roundsLeft, null);
    assertEquals(lastCall.nextRoundAt, null);
    const closes = Date.parse(lastCall.uploadsCloseAt);
    assert(closes > Date.now() && closes <= Date.now() + 5 * 60_000, lastCall.uploadsCloseAt);
    assertStringIncludes(lastCall.phaseNote, lastCall.uploadsCloseAt);

    const noRound = await fetch(`${srv.base}/api/admin/round`, { method: "POST", headers: ADMIN });
    assertEquals(noRound.status, 409);
    assertStringIncludes((await noRound.json()).error, "no rounds are played");
    assertEquals(await srv.coordinator.runRoundNow(), null);
    assertEquals(srv.store.currentRound, 2);

    const inLastCall = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(inLastCall.status, 200);
    const saved = await inLastCall.json();
    assertEquals(saved.activeFromRound, null);
    assertStringIncludes(saved.message, "plays the final");
    const practice = await practise(srv, "tok-gnomads", VALID_CLAN);
    assertEquals(practice.status, 200);
    await practice.body?.cancel();

    // When its time is up the clans are frozen, with nobody having to say so.
    assertEquals((await organize(srv.base, { do: "freeze" })).status, 200);
    assertEquals((await organize(srv.base, { do: "reopen", lastCallMinutes: 0.002 })).status, 200);
    assertEquals((await phaseOf(srv.base)).phase, "last-call");
    await sleep(150);
    const frozen = await phaseOf(srv.base);
    assertEquals(frozen.phase, "frozen");
    assertEquals(frozen.frozen, true);
    assertEquals(frozen.uploadsCloseAt, null);
    assertEquals(JSON.parse(await Deno.readTextFile(`${srv.dataDir}/event.json`)).phase, "frozen");

    for (
      const res of [
        await upload(srv.base, "tok-gnomads", VALID_CLAN),
        await practise(srv, "tok-gnomads", VALID_CLAN),
        await fetch(`${srv.base}/api/clan`, {
          method: "DELETE",
          headers: { authorization: "Bearer tok-gnomads" },
        }),
        await createClan(srv.base, "tok-gnomads", "Too Late"),
      ]
    ) {
      assertEquals(res.status, 423);
      await res.body?.cancel();
    }
    // The clan that was not retired is the one that plays the final.
    assertEquals((await teamOf(srv.base, "tok-gnomads")).clan.name, "gnomads");
    assertEquals((await getJson(`${srv.base}/api/health`)).body.phase, "frozen");
    assertEquals((await getJson(`${srv.base}/api`)).body.status.phase, "frozen");
  } finally {
    await srv.close();
  }
});

Deno.test("a round already being played when the rounds are ended is not one of the last rounds", async () => {
  const srv = await startTestServer();
  try {
    const { coordinator } = srv;
    const running = coordinator.runRoundNow();
    assertEquals(coordinator.organize({ do: "end-rounds", rounds: 1, lastCallMs: 60_000 }), null);
    await running;
    assertEquals(coordinator.event.phase, "last-rounds");
    assertEquals(coordinator.event.roundsLeft, 1);
    assertEquals(coordinator.status.roundsLeft, 1);
    // While the last of them is being played, none is left to start.
    const last = coordinator.runRoundNow();
    assertEquals(coordinator.status.roundsLeft, 0);
    assertStringIncludes(coordinator.status.phaseNote, "the round being played now is the last");
    assertEquals((await phaseOf(srv.base)).roundsLeft, 0);
    await last;
    assertEquals(coordinator.phase, "last-call");

    // With no more rounds asked for, the last call waits for the round in play.
    assertEquals(coordinator.organize({ do: "back-to-rounds" }), null);
    const second = coordinator.runRoundNow();
    assertEquals(coordinator.organize({ do: "end-rounds", rounds: 0, lastCallMs: 60_000 }), null);
    assertEquals(coordinator.event.phase, "last-rounds");
    assertEquals(coordinator.event.roundsLeft, 0);
    const beforeResults = Date.now();
    await second;
    assertEquals(coordinator.phase, "last-call");
    // The last call is counted from when the round's results were out.
    assert(Date.parse(coordinator.event.uploadsCloseAt!) >= beforeResults + 60_000);

    // And with no round in play it starts at once; a last call of no length freezes.
    assertEquals(coordinator.organize({ do: "back-to-rounds" }), null);
    assertEquals(coordinator.organize({ do: "end-rounds", rounds: 0, lastCallMs: 0 }), null);
    assertEquals(coordinator.phase, "frozen");
    assert(coordinator.event.frozenAt !== null);
  } finally {
    await srv.close();
  }
});

Deno.test("until the final starts the organizer can add a round or a minute, freeze, reopen and go back", async () => {
  const srv = await startTestServer();
  try {
    // Nothing to add to while rounds are simply being played.
    for (const action of ["add-round", "add-minute", "reopen", "back-to-rounds"]) {
      assertEquals((await organize(srv.base, { do: action })).status, 409, action);
    }
    // What cannot be read is a 400, with a hint.
    for (
      const body of [
        {},
        { do: "start-the-final" },
        { do: "end-rounds", rounds: -1 },
        { do: "end-rounds", rounds: 1.5 },
        { do: "end-rounds", rounds: 1, lastCallMinutes: 999 },
        { do: "end-rounds", rounds: "0x10" },
        { do: "end-rounds", rounds: 1, lastCallMinutes: "1e1" },
        { do: "reopen", lastCallMinutes: 0 },
      ]
    ) {
      const res = await organize(srv.base, body);
      assertEquals(res.status, 400, JSON.stringify(body));
      assert(res.body.hint);
    }
    assertEquals((await phaseOf(srv.base)).phase, "rounds");

    // Three rounds and two minutes unless said otherwise, and a field left blank says nothing.
    const ended = await organize(srv.base, { do: "end-rounds", rounds: " ", lastCallMinutes: "" });
    assertEquals([ended.body.roundsLeft, ended.body.lastCallMinutes], [3, 2]);
    const more = await organize(srv.base, { do: "add-round" });
    assertEquals(more.body.roundsLeft, 4);
    const longer = await organize(srv.base, { do: "add-minute" });
    assertEquals(longer.body.lastCallMinutes, 3);

    // Back to rounds, as if they had never been ended.
    const back = await organize(srv.base, { do: "back-to-rounds" });
    assertEquals([back.body.phase, back.body.roundsLeft, back.body.lastCallMinutes], [
      "rounds",
      null,
      null,
    ]);

    // In the last call a minute more moves the deadline, and a round more goes back for one.
    await organize(srv.base, { do: "end-rounds", rounds: 0, lastCallMinutes: 5 });
    const first = await phaseOf(srv.base);
    assertEquals(first.phase, "last-call");
    const moved = await organize(srv.base, { do: "add-minute" });
    assertEquals(Date.parse(moved.body.uploadsCloseAt) - Date.parse(first.uploadsCloseAt), 60_000);
    const oneMore = await organize(srv.base, { do: "add-round" });
    assertEquals([oneMore.body.phase, oneMore.body.roundsLeft, oneMore.body.uploadsCloseAt], [
      "last-rounds",
      1,
      null,
    ]);
    await runRound(srv.base);
    const again = await phaseOf(srv.base);
    assertEquals(again.phase, "last-call");
    // The last call starts over in full: the five minutes it was set to.
    const left = Date.parse(again.uploadsCloseAt) - Date.now();
    assert(left > 4.9 * 60_000 && left <= 5 * 60_000, String(left));

    // Frozen now, then uploads open again for a while, then frozen by the old endpoint.
    const frozen = await organize(srv.base, { do: "freeze" });
    assertEquals(frozen.body.phase, "frozen");
    assertEquals((await organize(srv.base, { do: "freeze" })).status, 409);
    assertEquals((await organize(srv.base, { do: "add-minute" })).status, 409);
    const reopened = await organize(srv.base, { do: "reopen", lastCallMinutes: 1 });
    assertEquals(reopened.body.phase, "last-call");
    const open = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(open.status, 200);
    await open.body?.cancel();

    // The old endpoint's "not frozen" means rounds, from the last call too.
    const fromLastCall = await getJson(`${srv.base}/api/admin/freeze`, {
      method: "POST",
      headers: JSON_ADMIN,
      body: JSON.stringify({ frozen: false }),
    });
    assertEquals([fromLastCall.status, fromLastCall.body.phase], [200, "rounds"]);

    const old = await getJson(`${srv.base}/api/admin/freeze`, {
      method: "POST",
      headers: JSON_ADMIN,
      body: JSON.stringify({ frozen: true }),
    });
    assertEquals([old.status, old.body.phase, old.body.frozen], [200, "frozen", true]);
    const thawed = await getJson(`${srv.base}/api/admin/freeze`, {
      method: "POST",
      headers: JSON_ADMIN,
      body: JSON.stringify({ frozen: false }),
    });
    assertEquals([thawed.status, thawed.body.phase, thawed.body.frozen], [200, "rounds", false]);
    await runRound(srv.base);
  } finally {
    await srv.close();
  }
});

Deno.test("an upload that reached the server before the freeze is saved, though its check finishes after", async () => {
  const srv = await startTestServer();
  try {
    await organize(srv.base, { do: "end-rounds", rounds: 0, lastCallMinutes: 5 });
    const before = (await teamOf(srv.base, "tok-gnomads")).phase;
    assertEquals(before, "last-call");
    const uploading = upload(srv.base, "tok-gnomads", VALID_CLAN);
    // A second check is turned away while the first is running: the upload is in.
    await until(async () => {
      const probe = await fetch(`${srv.base}/api/clan/check`, {
        method: "POST",
        headers: { authorization: "Bearer tok-gnomads" },
        body: VALID_CLAN,
      });
      await probe.body?.cancel();
      return probe.status === 429;
    }, "the upload's check to start");
    assertEquals(srv.coordinator.organize({ do: "freeze" }), null);
    const res = await uploading;
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.submission.version, 2);
    assertEquals(body.activeFromRound, null);
    const late = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(late.status, 423);
    await late.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a restart picks the event up in the phase it was in", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-phase-" });
  try {
    let srv = await startTestServer({ dir: dataDir });
    await organize(srv.base, { do: "end-rounds", rounds: 2, lastCallMinutes: 5 });
    await runRound(srv.base);
    await srv.close();

    // In the last rounds: the same number are still to be played.
    srv = await startTestServer({ dir: dataDir, clans: false });
    let now = await phaseOf(srv.base);
    assertEquals([now.phase, now.roundsLeft, now.lastCallMinutes], ["last-rounds", 1, 5]);
    await runRound(srv.base);
    const closes = (await phaseOf(srv.base)).uploadsCloseAt;
    await srv.close();

    // In the last call: it counts down to the same deadline.
    srv = await startTestServer({ dir: dataDir, clans: false });
    now = await phaseOf(srv.base);
    assertEquals([now.phase, now.uploadsCloseAt], ["last-call", closes]);
    assertEquals((await organize(srv.base, { do: "freeze" })).status, 200);
    assertEquals((await organize(srv.base, { do: "reopen", lastCallMinutes: 0.002 })).status, 200);
    await srv.close();
    await sleep(150);

    // Stopped through the end of the last call: the clans are frozen, as of when it ended.
    srv = await startTestServer({ dir: dataDir, clans: false });
    now = await phaseOf(srv.base);
    assertEquals(now.phase, "frozen");
    const res = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(res.status, 423);
    await res.body?.cancel();
    await srv.close();

    // A file that cannot be read stops the server, since guessing could unfreeze the clans.
    await Deno.writeTextFile(`${dataDir}/event.json`, '{"phase": "afterparty"}');
    let error: unknown = null;
    try {
      await ServerStore.open(dataDir, []);
    } catch (err) {
      error = err;
    }
    assert(error instanceof Error && error.message.includes("event.json"), String(error));
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the clock plays the last rounds and then stops, and starts again when the organizer goes back", async () => {
  const srv = await startTestServer({ intervalMs: 150, practice: 0 });
  try {
    const { coordinator, store } = srv;
    assert(coordinator.nextRoundAt !== null);
    await until(() => store.currentRound >= 1, "the first round");
    assertEquals(coordinator.organize({ do: "end-rounds", rounds: 1, lastCallMs: 2000 }), null);
    await until(() => coordinator.phase !== "last-rounds", "the last round");
    // A round in play when the rounds were ended is not counted, so one or two more were played.
    const played = store.currentRound;
    assertEquals(coordinator.phase, "last-call");
    assertEquals(coordinator.nextRoundAt, null);
    assertEquals(coordinator.roundInProgress, false);

    // The last call runs out on its own, and no round is played in it or after it.
    await until(() => coordinator.event.phase === "frozen", "the freeze", 6000);
    await sleep(400);
    assertEquals(store.currentRound, played);
    assertEquals(coordinator.nextRoundAt, null);

    assertEquals(coordinator.organize({ do: "back-to-rounds" }), null);
    assert(coordinator.nextRoundAt !== null);
    await until(() => store.currentRound > played, "a round after going back");
  } finally {
    await srv.close();
  }
});

Deno.test("after the freeze the last member cannot leave, so the final keeps its teams", async () => {
  const srv = await startTestServer({ teams: [], behindProxy: true });
  try {
    const created = await teamForm(srv.base, "anna@example.com", { action: "create" });
    assertEquals(created.status, 303);
    await created.body?.cancel();
    srv.coordinator.setFrozen(true);
    const leave = await teamForm(srv.base, "anna@example.com", { action: "leave", confirm: "end" });
    assertEquals(leave.status, 423);
    assertStringIncludes(await leave.text(), "frozen for the final");
    assert(srv.store.teamOfMember("anna@example.com") !== null);

    srv.coordinator.setFrozen(false);
    const left = await teamForm(srv.base, "anna@example.com", { action: "leave", confirm: "end" });
    assertEquals(left.status, 303);
    await left.body?.cancel();
    assertEquals(srv.store.teamOfMember("anna@example.com"), null);
  } finally {
    await srv.close();
  }
});

Deno.test("the rankings page and the clan pages show the phase with one script", async () => {
  const srv = await startTestServer();
  try {
    for (const path of ["/live", "/clans/gnomads"]) {
      const html = await (await fetch(`${srv.base}${path}`)).text();
      assertStringIncludes(html, '<script src="/phase.js"></script>', path);
      assertStringIncludes(html, 'id="phase-banner"', path);
      assertStringIncludes(html, "phaseView(", path);
    }
    // The game on the rankings page is a replay, and says so. Once the last round is over
    // the page shows no replay at all.
    const live = await (await fetch(`${srv.base}/live`)).text();
    assertStringIncludes(live, "Replay: a game from round");
    assertStringIncludes(live, "The rounds are over");
    const script = await fetch(`${srv.base}/phase.js`);
    assertEquals(script.status, 200);
    assertStringIncludes(script.headers.get("content-type")!, "text/javascript");
    const js = await script.text();
    for (const phase of ["last-rounds", "last-call", "frozen", "final", "results"]) {
      assertStringIncludes(js, `case "${phase}"`);
    }
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// The admin page
// ---------------------------------------------------------------------------

/** Sends a form on the admin page, with the headers given: a cookie, or a login's email. */
function adminForm(base: string, fields: Record<string, string>, headers: HeadersInit = {}) {
  return fetch(`${base}/admin`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields),
  });
}

async function adminPage(base: string, headers: HeadersInit = {}) {
  const res = await fetch(`${base}/admin`, { headers });
  return { status: res.status, html: await res.text(), headers: res.headers };
}

Deno.test("without the login the admin page takes the admin token, and then runs the day", async () => {
  const teams = [...DEFAULT_TEAMS, { name: "latecomers", token: "tok-late" }];
  const srv = await startTestServer({ teams: [], clans: false });
  try {
    for (const team of teams) await srv.store.registerConfiguredTeam(team);
    for (const team of DEFAULT_TEAMS) {
      await (await createClan(srv.base, team.token, team.name)).body?.cancel();
    }

    // Nobody is let in without the token: the page asks for it and shows nothing.
    const closed = await adminPage(srv.base);
    assertEquals(closed.status, 401);
    assertStringIncludes(closed.html, 'name="token"');
    assertEquals(closed.html.includes("gnomads"), false);
    assertEquals(closed.html.includes('id="status"'), false);
    assertStringIncludes(closed.headers.get("content-security-policy")!, "connect-src 'self'");
    assertEquals(closed.headers.get("cache-control"), "no-store");

    const notLetIn = await adminForm(srv.base, { action: "end-rounds", rounds: "1" });
    assertEquals(notLetIn.status, 401);
    await notLetIn.body?.cancel();
    assertEquals(srv.coordinator.phase, "rounds");

    const wrong = await adminForm(srv.base, { action: "login", token: "tok-gnomads" });
    assertEquals(wrong.status, 403);
    assertEquals(wrong.headers.get("set-cookie"), null);
    assertStringIncludes(await wrong.text(), "not the admin token");

    const login = await adminForm(srv.base, { action: "login", token: "admin-secret" });
    assertEquals(login.status, 303);
    assertEquals(login.headers.get("location"), "/admin");
    const setCookie = login.headers.get("set-cookie")!;
    assertStringIncludes(setCookie, "HttpOnly");
    assertStringIncludes(setCookie, "SameSite=Strict");
    assertStringIncludes(setCookie, "Path=/admin");
    await login.body?.cancel();
    const cookie = { cookie: setCookie.split(";")[0] };
    const forged = await adminPage(srv.base, { cookie: "underpants_admin=guess" });
    assertEquals(forged.status, 401);

    // The page: the phase, the next step, and every team, the one without a clan first.
    const open = await adminPage(srv.base, cookie);
    assertEquals(open.status, 200);
    assertStringIncludes(open.html, "Run the day");
    assertStringIncludes(open.html, '<li class="now" aria-current="step">Rounds</li>');
    assertStringIncludes(open.html, 'name="action" value="end-rounds"');
    assertStringIncludes(open.html, 'name="rounds" value="3"');
    assertStringIncludes(open.html, 'name="lastCallMinutes" value="2"');
    assertStringIncludes(open.html, "5 teams, 1 without a clan");
    assert(
      open.html.indexOf("latecomers") < open.html.indexOf("gnomads"),
      "the team without a clan comes first",
    );
    assertStringIncludes(open.html, '<span class="flag">No clan</span>');
    assertStringIncludes(open.html, '<a href="/clans/gnomads">gnomads</a>');
    assertStringIncludes(open.html, '<script src="/admin.js" defer></script>');
    assertEquals(/tok-|admin-secret/.test(open.html), false, "no token on the page");

    // A form from another site is refused, whatever cookie comes with it.
    const crossSite = await adminForm(srv.base, { action: "freeze" }, {
      ...cookie,
      "sec-fetch-site": "cross-site",
    });
    assertEquals(crossSite.status, 403);
    await crossSite.body?.cancel();
    assertEquals(srv.coordinator.phase, "rounds");

    // What cannot be read or done is said on the page, and changes nothing.
    const unreadable = await adminForm(srv.base, { action: "end-rounds", rounds: "many" }, cookie);
    assertEquals(unreadable.status, 400);
    assertStringIncludes(await unreadable.text(), "could not be read");
    const tooEarly = await adminForm(srv.base, { action: "add-minute" }, cookie);
    assertEquals(tooEarly.status, 409);
    assertStringIncludes(await tooEarly.text(), "only in the last rounds and the last call");
    assertEquals(srv.coordinator.phase, "rounds");

    // End the rounds: one more, then a last call of half a minute.
    const ended = await adminForm(srv.base, {
      action: "end-rounds",
      rounds: "1",
      lastCallMinutes: "0,5",
    }, cookie);
    assertEquals(ended.status, 303);
    await ended.body?.cancel();
    assertEquals(srv.coordinator.event.roundsLeft, 1);
    assertEquals(srv.coordinator.event.lastCallMs, 30_000);
    const lastRounds = await adminPage(srv.base, cookie);
    assertStringIncludes(lastRounds.html, 'aria-current="step">Last rounds</li>');
    assertStringIncludes(lastRounds.html, "1 more round");
    assertStringIncludes(lastRounds.html, "30 seconds");
    assertStringIncludes(lastRounds.html, 'value="add-round"');

    await runRound(srv.base);
    const lastCall = await adminPage(srv.base, cookie);
    assertStringIncludes(lastCall.html, 'aria-current="step">Last call</li>');
    assertStringIncludes(lastCall.html, "Uploads close in <span data-until=");
    assertStringIncludes(lastCall.html, 'value="freeze"');

    const frozen = await adminForm(srv.base, { action: "freeze" }, cookie);
    assertEquals(frozen.status, 303);
    await frozen.body?.cancel();
    const sealed = await adminPage(srv.base, cookie);
    assertStringIncludes(sealed.html, '<li class="now frozen" aria-current="step">Frozen</li>');
    assertStringIncludes(sealed.html, "The clans are frozen");
    assertStringIncludes(sealed.html, 'value="reopen"');

    const back = await adminForm(srv.base, { action: "back-to-rounds" }, cookie);
    assertEquals(back.status, 303);
    await back.body?.cancel();
    assertEquals(srv.coordinator.phase, "rounds");

    const script = await fetch(`${srv.base}/admin.js`);
    assertEquals(script.status, 200);
    assertStringIncludes(await script.text(), 'fetch("/admin"');
  } finally {
    await srv.close();
  }
});

Deno.test("behind the login proxy the admin page answers to the organizer's login and no other", async () => {
  const srv = await startTestServer({
    teams: [],
    behindProxy: true,
    adminEmails: ["Organizer@Example.com"],
  });
  try {
    const organizer = { "x-auth-request-email": "organizer@example.com" };
    const anna = { "x-auth-request-email": "anna@example.com" };

    const mine = await adminPage(srv.base, organizer);
    assertEquals(mine.status, 200);
    assertStringIncludes(mine.html, "Run the day");
    assertStringIncludes(mine.html, "No teams yet.");

    // Anyone else, logged in or not, is told whose page it is and shown nothing.
    for (const headers of [anna, {}]) {
      const res = await adminPage(srv.base, headers);
      assertEquals(res.status, 403);
      assertStringIncludes(res.html, "answers to the organizer's login alone");
      assertEquals(res.html.includes('id="status"'), false);
      assertEquals(res.html.includes('name="token"'), false);
      const post = await adminForm(srv.base, { action: "freeze" }, headers);
      assertEquals(post.status, 403);
      await post.body?.cancel();
    }
    // The admin token is no second way in behind the proxy.
    const withToken = await adminForm(srv.base, { action: "login", token: "admin-secret" }, anna);
    assertEquals(withToken.status, 403);
    assertEquals(withToken.headers.get("set-cookie"), null);
    await withToken.body?.cancel();
    const withCookie = await adminPage(srv.base, { cookie: "underpants_admin=admin-secret" });
    assertEquals(withCookie.status, 403);
    assertEquals(srv.coordinator.phase, "rounds");

    const freeze = await adminForm(srv.base, { action: "freeze" }, organizer);
    assertEquals(freeze.status, 303);
    await freeze.body?.cancel();
    assertEquals(srv.coordinator.phase, "frozen");

    // The organizer's footer links to the page; nobody else's does.
    const footer = async (headers: HeadersInit) =>
      (await (await fetch(`${srv.base}/about`, { headers })).text()).includes('href="/admin"');
    assertEquals(await footer(organizer), true);
    assertEquals(await footer(anna), false);
    assertEquals(await footer({}), false);
  } finally {
    await srv.close();
  }
});

Deno.test("the admin page is off on a server started with nobody to answer to", async () => {
  for (
    const options of [
      { behindProxy: true },
      { behindProxy: false, adminToken: null },
      // Without the proxy the email header is anyone's to send, so it lets nobody in.
      { behindProxy: false, adminToken: null, adminEmails: ["organizer@example.com"] },
    ]
  ) {
    const srv = await startTestServer({ teams: [], ...options });
    try {
      const headers = { "x-auth-request-email": "organizer@example.com" };
      const res = await adminPage(srv.base, headers);
      assertEquals(res.status, 403, JSON.stringify(options));
      assertStringIncludes(res.html, "nobody to answer to");
      const post = await adminForm(srv.base, { action: "freeze" }, headers);
      assertEquals(post.status, 403);
      await post.body?.cancel();
      assertEquals(srv.coordinator.phase, "rounds");
    } finally {
      await srv.close();
    }
  }
});

Deno.test("an upload whose source arrives after the freeze is refused, though it was opened before", async () => {
  const srv = await startTestServer();
  try {
    await organize(srv.base, { do: "end-rounds", rounds: 0, lastCallMinutes: 5 });
    let sendTheRest!: () => void;
    const held = new Promise<void>((resolve) => sendTheRest = resolve);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode("// the first bytes, in good time\n"));
        await held;
        controller.enqueue(encoder.encode(VALID_CLAN));
        controller.close();
      },
    });
    const uploading = fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: { authorization: "Bearer tok-gnomads" },
      body,
    });
    // The server has the request and waits for the rest of it.
    await sleep(200);
    assertEquals(srv.coordinator.organize({ do: "freeze" }), null);
    sendTheRest();
    const res = await uploading;
    assertEquals(res.status, 423);
    await res.body?.cancel();
    const clan = await getJson(`${srv.base}/api/clan`, {
      headers: { authorization: "Bearer tok-gnomads" },
    });
    assertEquals(clan.body.active.version, 1);
  } finally {
    await srv.close();
  }
});

Deno.test("once the last round has begun, an upload is told it plays the final, not a round that never comes", async () => {
  const srv = await startTestServer();
  try {
    const { coordinator } = srv;
    assertEquals(coordinator.organize({ do: "end-rounds", rounds: 1, lastCallMs: 60_000 }), null);
    assertEquals(coordinator.anotherRoundStarts, true);
    const last = coordinator.runRoundNow();
    assertEquals(coordinator.anotherRoundStarts, false);
    const res = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.activeFromRound, null);
    assertStringIncludes(body.message, "plays the final");
    await last;
    assertEquals(coordinator.phase, "last-call");

    // Retiring now leaves the team out of the final, and the answer says so.
    const retired = await getJson(`${srv.base}/api/clan`, {
      method: "DELETE",
      headers: { authorization: "Bearer tok-bandits" },
    });
    assertEquals(retired.status, 200);
    assertStringIncludes(retired.body.message, "not in the final");
    assertEquals(retired.body.message.includes("from round"), false);
  } finally {
    await srv.close();
  }
});

Deno.test("a round belongs to the last rounds it started in, and none starts once the clans are frozen", async () => {
  const srv = await startTestServer();
  try {
    const { coordinator, store } = srv;
    // Started in last rounds that were then called off: it is not one of the new ones.
    assertEquals(coordinator.organize({ do: "end-rounds", rounds: 2, lastCallMs: 60_000 }), null);
    const round = coordinator.runRoundNow();
    assertEquals(coordinator.status.roundsLeft, 1);
    assertEquals(coordinator.organize({ do: "back-to-rounds" }), null);
    assertEquals(coordinator.organize({ do: "end-rounds", rounds: 1, lastCallMs: 60_000 }), null);
    assertEquals(coordinator.status.roundsLeft, 1);
    await round;
    assertEquals(coordinator.event.roundsLeft, 1);
    assertEquals(coordinator.phase, "last-rounds");

    // Frozen before a round has taken its clans: the round is not played.
    const played = store.currentRound;
    const dropped = coordinator.runRoundNow();
    assertEquals(coordinator.organize({ do: "freeze" }), null);
    assertEquals(await dropped, null);
    assertEquals(store.currentRound, played);
    assertEquals(coordinator.phase, "frozen");
  } finally {
    await srv.close();
  }
});

Deno.test("a server stopped after the last round and before the last call starts the last call", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-phase-" });
  try {
    await Deno.writeTextFile(
      `${dataDir}/event.json`,
      JSON.stringify({ version: 1, phase: "last-rounds", roundsLeft: 0, lastCallMs: 60_000 }),
    );
    const srv = await startTestServer({ dir: dataDir, intervalMs: 60_000 });
    try {
      const now = await phaseOf(srv.base);
      assertEquals(now.phase, "last-call");
      assertEquals(now.nextRoundAt, null);
      assertEquals(srv.store.currentRound, 0);
    } finally {
      await srv.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// The final
// ---------------------------------------------------------------------------

/** Asks the organizer's endpoint for a step of the final. */
function finalStep(base: string, step: string) {
  return getJson(`${base}/api/admin/final`, {
    method: "POST",
    headers: JSON_ADMIN,
    body: JSON.stringify({ do: step }),
  });
}

/** What the final's page is shown right now. */
async function finalState(base: string) {
  const res = await getJson(`${base}/final/state`);
  assertEquals(res.status, 200);
  return res.body;
}

/** Starts the final from frozen clans and waits until the qualifier has been shown to its end. */
async function qualify(srv: TestHarness) {
  srv.coordinator.setFrozen(true);
  const started = await finalStep(srv.base, "start");
  assertEquals(started.status, 200, JSON.stringify(started.body));
  await until(
    async () => (await finalState(srv.base)).final.qualifier.through !== null,
    "the qualifier to be over",
    60_000,
  );
}

Deno.test("the final: a qualifier shown wave by wave, a grand final game by game, then the results", async () => {
  const srv = await startTestServer({ backlogGames: 1 });
  try {
    await runRound(srv.base);
    const before = {
      rankings: (await getJson(`${srv.base}/api/rankings`)).body.standings,
      rounds: (await getJson(`${srv.base}/api/rounds`)).body.rounds.length,
      archive: srv.store.archiveSize,
    };

    // Before it starts the page has the line-up, in the rankings' order, and no final.
    const lineUp = await finalState(srv.base);
    assertEquals(lineUp.final, null);
    assertEquals(lineUp.phase, "rounds");
    assertEquals(
      lineUp.entrants.map((x: { clan: string }) => x.clan),
      before.rankings.map((s: { clan: string }) => s.clan),
    );
    assertEquals(lineUp.entrants.map((x: { seed: number }) => x.seed), [1, 2, 3, 4]);
    assert(lineUp.entrants[0].kit.hat && lineUp.entrants[0].kitIds.hat);

    // Only the organizer starts it, and only from frozen clans.
    const noToken = await fetch(`${srv.base}/api/admin/final`, { method: "POST", body: "{}" });
    assertEquals(noToken.status, 401);
    await noToken.body?.cancel();
    assertEquals((await finalStep(srv.base, "start")).status, 409);
    assertEquals((await finalStep(srv.base, "win")).status, 400);
    assertEquals((await finalStep(srv.base, "play-game")).status, 409);
    assertEquals((await finalStep(srv.base, "discard")).status, 409);

    srv.coordinator.setFrozen(true);
    const started = await finalStep(srv.base, "start");
    assertEquals([started.status, started.body.phase, started.body.step], [
      200,
      "final",
      "qualifier",
    ]);
    assertEquals((await finalStep(srv.base, "start")).status, 409);
    // No way back to the rounds from here.
    assertEquals((await organize(srv.base, { do: "back-to-rounds" })).status, 409);
    assertEquals((await finalStep(srv.base, "play-game")).status, 409);

    // While the qualifier is played the viewer has none of its games, and the API does not
    // say how many games have been played ahead of the big screen.
    for (const path of ["/games/final-w1-g1/", "/games/final-w1-g1/events", "/games/final-g1/"]) {
      const res = await fetch(`${srv.base}${path}`);
      assertEquals(res.status, 404, path);
      await res.body?.cancel();
    }
    assertEquals((await getJson(`${srv.base}/api`)).body.status.nextGame, null);

    // The waves come one at a time, and while they do nobody is through.
    let seen = 0;
    await until(
      async () => {
        const { final } = await finalState(srv.base);
        const shown = final.qualifier.shown.length;
        assert(shown >= seen && shown <= 5);
        if (shown < 5) assertEquals([final.qualifier.through, final.grand], [null, null]);
        seen = shown;
        return final.qualifier.through !== null;
      },
      "the qualifier to be over",
      60_000,
    );

    const qualified = (await finalState(srv.base)).final;
    assertEquals(qualified.qualifier.waves, 5);
    assertEquals(qualified.qualifier.shown.map((w: { wave: number }) => w.wave), [1, 2, 3, 4, 5]);
    for (const wave of qualified.qualifier.shown) {
      // Four clans: four games a wave, each clan in every one.
      assertEquals(wave.games.length, 4);
      for (const game of wave.games) {
        assertEquals(
          game.seats.reduce((sum: number, s: { points: number }) => sum + s.points, 0),
          6,
        );
      }
    }
    const table = qualified.qualifier.shown[4].standings;
    assertEquals(table.map((s: { games: number }) => s.games), [20, 20, 20, 20]);
    assertEquals(table.reduce((sum: number, s: { points: number }) => sum + s.points, 0), 120);
    assertEquals(qualified.qualifier.through, table.map((s: { clan: string }) => s.clan));
    assertEquals(qualified.results, null);

    // Nothing of it is in the API: no game, no round, no archive entry, the rankings as they were.
    const firstGame = qualified.qualifier.shown[0].games[0];
    assert(firstGame.game > 0);
    for (
      const path of [
        `/api/games/${firstGame.id}`,
        `/api/games/${firstGame.id}/feedback`,
        `/api/games/${firstGame.id}/replay`,
        `/api/archive/games/${firstGame.id}.ndjson`,
        `/api/archive/games/${firstGame.id}/roster`,
      ]
    ) {
      const res = await fetch(`${srv.base}${path}`, { headers: ADMIN });
      assertEquals(res.status, 404, path);
      await res.body?.cancel();
    }
    assertEquals((await getJson(`${srv.base}/api/rankings`)).body.standings, before.rankings);
    assertEquals((await getJson(`${srv.base}/api/rounds`)).body.rounds.length, before.rounds);
    assertEquals(srv.store.archiveSize, before.archive);
    const forAgents = await getJson(`${srv.base}/api/final`);
    assertEquals([forAgents.status, forAgents.body.phase, forAgents.body.results], [
      200,
      "final",
      null,
    ]);

    // The grand final: a game is played, the big screen shows it, and its figures wait.
    assertEquals((await finalStep(srv.base, "show-result")).status, 409);
    assertEquals((await finalStep(srv.base, "show-results")).status, 409);
    const seats: string[][] = [];
    for (let n = 1; n <= 4; n++) {
      const played = await finalStep(srv.base, "play-game");
      assertEquals([played.status, played.body.step], [200, "show-result"], `game ${n}`);
      assertEquals((await finalStep(srv.base, "play-game")).status, 409);
      let grand = (await finalState(srv.base)).final.grand;
      const game = grand.games[n - 1];
      assertEquals([game.n, game.id, game.viewer, game.revealedAt], [
        n,
        `final-g${n}`,
        `/games/final-g${n}/`,
        null,
      ]);
      assertEquals(game.seats.map((s: { stash: unknown }) => s.stash), [null, null, null, null]);
      assertEquals(game.seats.map((s: { points: unknown }) => s.points), [null, null, null, null]);
      seats.push(game.seats.map((s: { clan: string }) => s.clan));
      if (n === 1) {
        // The viewer plays it, with the ticket its page carries.
        const page = await fetch(`${srv.base}${game.viewer}`);
        assertEquals(page.status, 200);
        const ticket = pageTicket(await page.text());
        const stream = await fetch(`${srv.base}/games/${game.id}/events?ticket=${ticket}`);
        assertEquals(stream.status, 200);
        await stream.body?.cancel();
        const noTicket = await fetch(`${srv.base}/games/${game.id}/events`);
        assertEquals(noTicket.status, 401);
        await noTicket.body?.cancel();
      }
      const shown = await finalStep(srv.base, "show-result");
      assertEquals(shown.status, 200);
      grand = (await finalState(srv.base)).final.grand;
      assertEquals(
        grand.games[n - 1].seats.reduce((sum: number, s: { points: number }) => sum + s.points, 0),
        6,
      );
      assertEquals(
        grand.standings.reduce((sum: number, s: { points: number }) => sum + s.points, 0),
        6 * n,
      );
      if (n < 4) assertEquals((await finalStep(srv.base, "show-results")).status, 409);
    }
    // Each finalist sat in each seat once.
    for (const clan of qualified.qualifier.through) {
      assertEquals(seats.map((game) => game.indexOf(clan)).sort(), [0, 1, 2, 3]);
    }
    assertEquals((await finalStep(srv.base, "play-game")).status, 409);

    // The results end it, and only then does the API have the ranking and a clan's page its place.
    assertEquals((await getJson(`${srv.base}/api/final`)).body.results, null);
    assertEquals((await getJson(`${srv.base}/api/clans/gnomads`)).body.final, null);
    const results = await finalStep(srv.base, "show-results");
    assertEquals([results.status, results.body.phase, results.body.step], [200, "results", "over"]);
    const over = await finalState(srv.base);
    assertEquals(over.phase, "results");
    // Its games can still be watched: the results screen links to them.
    assertEquals(over.final.grand.games.map((g: { viewer: string }) => g.viewer), [
      "/games/final-g1/",
      "/games/final-g2/",
      "/games/final-g3/",
      "/games/final-g4/",
    ]);
    const again = await fetch(`${srv.base}/games/final-g4/`);
    assertEquals(again.status, 200);
    await again.body?.cancel();
    assert(Date.parse(over.final.resultsAt) <= Date.now());
    assertEquals(over.final.results.map((r: { place: number }) => r.place), [1, 2, 3, 4]);
    assertEquals(
      over.final.results.map((r: { clan: string }) => r.clan),
      over.final.grand.standings.map((s: { clan: string }) => s.clan),
    );
    const ranking = (await getJson(`${srv.base}/api/final`)).body;
    assertEquals(ranking.results.map((r: { place: number }) => r.place), [1, 2, 3, 4]);
    assertEquals(
      ranking.results.map((r: { name: string }) => r.name).sort(),
      ["bandits", "gnomads", "goblins", "lords"],
    );
    assertEquals(ranking.results[0].decidedIn, "grand-final");
    const winner = (await getJson(`${srv.base}/api/clans/${ranking.results[0].slug}`)).body;
    assertEquals(winner.final, { place: 1, of: 4, decidedIn: "grand-final" });
    assertStringIncludes(
      (await getJson(`${srv.base}/api`)).body.endpoints.finalRanking,
      "/api/final",
    );
    assertEquals((await getJson(`${srv.base}/api/health`)).body.phase, "results");
    const upload423 = await upload(srv.base, "tok-gnomads", VALID_CLAN);
    assertEquals(upload423.status, 423);
    await upload423.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("with fewer than four clans house clans fill the final's seats and take no place", async () => {
  const srv = await startTestServer({ teams: DEFAULT_TEAMS.slice(0, 2) });
  try {
    await qualify(srv);
    const { final } = await finalState(srv.base);
    assertEquals(final.qualifier.through.length, 2);
    const wave = final.qualifier.shown[0];
    assertEquals(wave.standings.length, 2);
    assertEquals(wave.games[0].seats.filter((s: { house: boolean }) => s.house).length, 2);

    for (let n = 1; n <= 4; n++) {
      assertEquals((await finalStep(srv.base, "play-game")).status, 200);
      assertEquals((await finalStep(srv.base, "show-result")).status, 200);
    }
    const grand = (await finalState(srv.base)).final.grand;
    assertEquals(grand.games[0].seats.filter((s: { house: boolean }) => s.house).length, 2);
    assertEquals(grand.standings.length, 2);
    assertEquals((await finalStep(srv.base, "show-results")).status, 200);
    const results = (await getJson(`${srv.base}/api/final`)).body.results;
    assertEquals(results.map((r: { place: number }) => r.place), [1, 2]);
  } finally {
    await srv.close();
  }
});

Deno.test("a final with no clan in it does not start", async () => {
  const srv = await startTestServer({ clans: false });
  try {
    srv.coordinator.setFrozen(true);
    const res = await finalStep(srv.base, "start");
    assertEquals(res.status, 409);
    assertStringIncludes(res.body.error, "No clan is in the final");
    assertEquals(srv.coordinator.phase, "frozen");
  } finally {
    await srv.close();
  }
});

Deno.test("a restart picks the final up, plays on a qualifier that was cut short, and a discarded final is gone", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-final-" });
  try {
    let srv = await startTestServer({ dir: dataDir });
    await qualify(srv);
    assertEquals((await finalStep(srv.base, "play-game")).status, 200);
    const first = (await finalState(srv.base)).final;
    await srv.close();

    // Cut the qualifier short on disk, as a server stopped after its second wave would have left it.
    const path = `${dataDir}/final.json`;
    const saved = JSON.parse(await Deno.readTextFile(path));
    assertEquals(saved.waves.length, 5);
    saved.waves.length = 2;
    saved.finalists = null;
    saved.grand = [];
    await Deno.writeTextFile(path, JSON.stringify(saved));

    srv = await startTestServer({ dir: dataDir, clans: false });
    assertEquals(srv.coordinator.phase, "final");
    await until(
      async () => (await finalState(srv.base)).final.qualifier.through !== null,
      "the rest of the qualifier",
      60_000,
    );
    const resumed = (await finalState(srv.base)).final;
    // The waves that were played stand as they were; the rest were played anew.
    assertEquals(resumed.qualifier.shown.slice(0, 2), first.qualifier.shown.slice(0, 2));
    assertEquals(resumed.qualifier.shown.length, 5);
    assertEquals(resumed.startedAt, first.startedAt);
    assertEquals((await finalStep(srv.base, "play-game")).status, 200);
    await srv.close();

    // Stopped with a grand final game on the big screen: it is still there, waiting to be shown.
    srv = await startTestServer({ dir: dataDir, clans: false });
    assertEquals(srv.coordinator.finalStep, "show-result");
    assertEquals((await finalState(srv.base)).final.grand.games.length, 1);

    // Discarded: back to the frozen clans, with nothing of the final left, and it can start anew.
    const discarded = await finalStep(srv.base, "discard");
    assertEquals([discarded.status, discarded.body.phase, discarded.body.step], [
      200,
      "frozen",
      "none",
    ]);
    assertEquals((await finalState(srv.base)).final, null);
    for (const gone of ["final.json", "final"]) {
      let there = true;
      await Deno.stat(`${dataDir}/${gone}`).catch(() => there = false);
      assertEquals(there, false, gone);
    }
    const viewer = await fetch(`${srv.base}/games/final-g1/`);
    assertEquals(viewer.status, 404);
    await viewer.body?.cancel();
    assertEquals((await finalStep(srv.base, "start")).status, 200);
    await srv.close();
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the organizer runs the final from the admin page, ticking a box before what cannot be taken back", async () => {
  const srv = await startTestServer();
  try {
    const login = await adminForm(srv.base, { action: "login", token: "admin-secret" });
    const cookie = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
    await login.body?.cancel();
    srv.coordinator.setFrozen(true);

    const frozen = await adminPage(srv.base, cookie);
    assertStringIncludes(frozen.html, 'name="action" value="final-start"');
    assertStringIncludes(frozen.html, "The final starts with 4 clans.");
    assertEquals(frozen.html.includes("not built yet"), false);

    const unticked = await adminForm(srv.base, { action: "final-start" }, cookie);
    assertEquals(unticked.status, 400);
    assertStringIncludes(await unticked.text(), "Tick the box");
    assertEquals(srv.coordinator.phase, "frozen");
    const tooEarly = await adminForm(srv.base, { action: "final-play-game" }, cookie);
    assertEquals(tooEarly.status, 409);
    await tooEarly.body?.cancel();
    for (const action of ["final-constructor", "final-hasOwnProperty", "final-win"]) {
      const unknown = await adminForm(srv.base, { action }, cookie);
      assertEquals(unknown.status, 400, action);
      await unknown.body?.cancel();
    }

    const started = await adminForm(srv.base, { action: "final-start", confirm: "yes" }, cookie);
    assertEquals(started.status, 303);
    await started.body?.cancel();
    const qualifier = await adminPage(srv.base, cookie);
    assertStringIncludes(qualifier.html, 'aria-current="step">The final</li>');
    assertStringIncludes(qualifier.html, "The qualifier");
    assertStringIncludes(qualifier.html, 'value="final-discard"');
    assertEquals(qualifier.html.includes('value="final-play-game"'), false);

    await until(
      () => srv.coordinator.finalStep === "play-game",
      "the qualifier to be over",
      60_000,
    );
    assertStringIncludes((await adminPage(srv.base, cookie)).html, "Play grand final game 1");
    for (let n = 1; n <= 4; n++) {
      const played = await adminForm(srv.base, { action: "final-play-game" }, cookie);
      assertEquals(played.status, 303, `game ${n}`);
      await played.body?.cancel();
      assertStringIncludes(
        (await adminPage(srv.base, cookie)).html,
        `Show the result of game ${n}`,
      );
      const shown = await adminForm(srv.base, { action: "final-show-result" }, cookie);
      assertEquals(shown.status, 303);
      await shown.body?.cancel();
    }
    assertStringIncludes((await adminPage(srv.base, cookie)).html, 'value="final-show-results"');
    const results = await adminForm(srv.base, { action: "final-show-results" }, cookie);
    assertEquals(results.status, 303);
    await results.body?.cancel();
    const over = await adminPage(srv.base, cookie);
    assertStringIncludes(over.html, 'aria-current="step">Results</li>');
    assertStringIncludes(over.html, "The final is over");
    // The grand final's games can be watched again from here.
    for (let n = 1; n <= 4; n++) assertStringIncludes(over.html, `href="/games/final-g${n}/"`);

    const kept = await adminForm(srv.base, { action: "final-discard" }, cookie);
    assertEquals(kept.status, 400);
    await kept.body?.cancel();
    assertEquals(srv.coordinator.phase, "results");
    const discarded = await adminForm(
      srv.base,
      { action: "final-discard", confirm: "yes" },
      cookie,
    );
    assertEquals(discarded.status, 303);
    await discarded.body?.cancel();
    assertEquals(srv.coordinator.phase, "frozen");
  } finally {
    await srv.close();
  }
});

Deno.test("a qualifier game that cannot be played stops the qualifier, and the organizer plays it on or discards", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-final-" });
  try {
    let srv = await startTestServer({ dir: dataDir });
    await qualify(srv);
    const firstSalt = srv.coordinator.final!.salt;
    assertEquals(Object.keys(srv.coordinator.final!.files).length, 4);
    await srv.close();

    // Two waves played, and nowhere to keep a replay: the third wave's games cannot be played.
    const path = `${dataDir}/final.json`;
    const saved = JSON.parse(await Deno.readTextFile(path));
    saved.waves.length = 2;
    saved.finalists = null;
    await Deno.writeTextFile(path, JSON.stringify(saved));
    await Deno.remove(`${dataDir}/final`, { recursive: true });
    await Deno.writeTextFile(`${dataDir}/final`, "a file where the replays' directory goes");

    srv = await startTestServer({ dir: dataDir, clans: false });
    await until(() => srv.coordinator.finalStep === "qualifier-stopped", "the qualifier to stop");
    assert(srv.coordinator.qualifierProblem);
    assertEquals(srv.coordinator.final!.waves.length, 2);
    assertEquals((await finalStep(srv.base, "play-game")).status, 409);
    // Played on with nothing put right, it stops again.
    assertEquals((await finalStep(srv.base, "play-on")).status, 200);
    await until(
      () => srv.coordinator.finalStep === "qualifier-stopped",
      "the qualifier to stop again",
    );
    await srv.close();

    // Put right, the qualifier is played on from the third wave to its end.
    await Deno.remove(`${dataDir}/final`);
    srv = await startTestServer({ dir: dataDir, clans: false });
    await until(
      () => srv.coordinator.finalStep === "play-game",
      "the qualifier to be over",
      60_000,
    );
    assertEquals(srv.coordinator.final!.waves.length, 5);
    assertEquals((await finalStep(srv.base, "play-on")).status, 409);

    // Discarded while nothing is being played, nothing is left; a new final has maps of its own.
    assertEquals((await finalStep(srv.base, "discard")).status, 200);
    let there = true;
    await Deno.stat(`${dataDir}/final`).catch(() => there = false);
    assertEquals(there, false);
    assertEquals((await finalStep(srv.base, "start")).status, 200);
    assertNotEquals(srv.coordinator.final!.salt, firstSalt);
    // Discarded in the middle of a wave: the games being played finish first, and leave nothing.
    assertEquals((await finalStep(srv.base, "discard")).status, 200);
    there = true;
    await Deno.stat(`${dataDir}/final`).catch(() => there = false);
    assertEquals(there, false);
    assertEquals(srv.coordinator.qualifierPlaying, false);
    await srv.close();

    // Stopped between showing the results and writing the phase down: the phase follows.
    await Deno.writeTextFile(
      path,
      JSON.stringify({ ...saved, resultsAt: new Date().toISOString() }),
    );
    await Deno.writeTextFile(
      `${dataDir}/event.json`,
      JSON.stringify({ version: 1, phase: "final", frozenAt: new Date().toISOString() }),
    );
    srv = await startTestServer({ dir: dataDir, clans: false });
    assertEquals(srv.coordinator.phase, "results");
    await srv.close();
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the final's page and its scripts are served, with a rehearsal that needs no final", async () => {
  const srv = await startTestServer({ teams: [DEFAULT_TEAMS[0]] });
  try {
    const page = await fetch(`${srv.base}/final`);
    assertEquals(page.status, 200);
    assertStringIncludes(page.headers.get("content-type")!, "text/html");
    const html = await page.text();
    assertStringIncludes(html, 'src="/final.js"');
    assert(
      /<a class="brand" href="\/"[^>]*>\s*<span class="gnome-badge"/.test(html),
      "the gnome links to /",
    );
    // Nothing on it comes from anywhere but this server: there may be no internet in the room.
    assertEquals(/(?:src|href)="https?:/.test(html), false);
    for (const path of ["/final.js", "/final-rehearsal.js"]) {
      const script = await fetch(`${srv.base}${path}`);
      assertEquals(script.status, 200, path);
      assertStringIncludes(script.headers.get("content-type")!, "text/javascript");
      await script.body?.cancel();
    }
    const js = await (await fetch(`${srv.base}/final.js`)).text();
    assertStringIncludes(js, "/final/state");
    assertStringIncludes(js, "final-rehearsal.js");

    // What the page is fed carries the server's clock and, for a clan, its seed.
    const state = await finalState(srv.base);
    assert(Math.abs(Date.parse(state.now) - Date.now()) < 5000);
    assertEquals(state.entrants.map((e: { name: string; seed: number }) => [e.name, e.seed]), [
      ["gnomads", 1],
    ]);

    // The rankings page and the clan pages link to it in the final.
    assertStringIncludes(await (await fetch(`${srv.base}/phase.js`)).text(), 'href: "/final"');
  } finally {
    await srv.close();
  }
});

Deno.test("the organizer sees every upload, with all that is known about it", async () => {
  const srv = await startTestServer({ teams: [], clans: false });
  try {
    await srv.store.registerConfiguredTeam({ name: "gnomads", token: "tok-gnomads" });
    await (await createClan(srv.base, "tok-gnomads", "Laundry Lords", STARTER_SOURCE, [
      "model-a",
    ])).body?.cancel();
    const second = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: {
        authorization: "Bearer tok-gnomads",
        "x-models": "model-b, model-c",
        "user-agent": "gnome-agent/1.0",
      },
      body: STARTER_SOURCE + "\n// v2\n",
    });
    assertEquals(second.status, 200);
    await second.body?.cancel();

    // Not without the token.
    const closed = await fetch(`${srv.base}/admin/uploads`);
    assertEquals(closed.status, 401);
    assertEquals((await closed.text()).includes("Laundry Lords"), false);

    const login = await adminForm(srv.base, { action: "login", token: "admin-secret" });
    const cookie = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
    await login.body?.cancel();

    const day = await adminPage(srv.base, cookie);
    assertStringIncludes(day.html, '<a href="/admin/uploads">Every upload</a>');

    const res = await fetch(`${srv.base}/admin/uploads`, { headers: cookie });
    assertEquals(res.status, 200);
    const html = await res.text();
    assertStringIncludes(html, "2 uploads of 1 clan by 1 team");
    assert(
      html.indexOf("Laundry Lords</a> v2") < html.indexOf("Laundry Lords</a> v1"),
      "newest first",
    );
    assertStringIncludes(html, '<span class="tag live">active</span>');
    assertStringIncludes(html, "<code>model-b</code> <code>model-c</code>");
    assertStringIncludes(html, "<code>gnome-agent/1.0</code>");
    assertStringIncludes(html, "(created the clan)");
    assertStringIncludes(html, "SHA-256");
    assertStringIncludes(html, "Orders on turn 1 of the preflight");
    assertEquals(/tok-|admin-secret/.test(html), false, "no token on the page");

    const posted = await fetch(`${srv.base}/admin/uploads`, { method: "POST", headers: cookie });
    assertEquals(posted.status, 405);
    await posted.body?.cancel();
  } finally {
    await srv.close();
  }
});
