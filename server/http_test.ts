import { assert, assertEquals, assertNotEquals, assertStringIncludes } from "@std/assert";
import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { generateMap } from "../engine/map.ts";
import type { Replay } from "../engine/types.ts";
import { replayFrames } from "../play/replay.ts";
import { createServerHandler } from "./http.ts";
import { greetingName } from "./welcome.ts";
import { RoundCoordinator } from "./rounds.ts";
import { ServerStore } from "./store.ts";
import type { GameSummary } from "./types.ts";

const STARTER = new URL("../clans/starter.ts", import.meta.url).pathname;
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

type TestHarness = {
  base: string;
  dataDir: string;
  store: ServerStore;
  coordinator: RoundCoordinator;
  close: () => Promise<void>;
};

async function startTestServer(
  teams = [
    { name: "gnomads", token: "tok-gnomads" },
    { name: "bandits", token: "tok-bandits" },
    { name: "lords", token: "tok-lords" },
    { name: "goblins", token: "tok-goblins" },
  ],
  existingDir?: string,
  config = FAST_CONFIG,
  selfRegistration?: { maxTeams: number; joinCode?: string },
  extra: {
    retainRounds?: number;
    backlogGames?: number;
    showJoinCode?: boolean;
  } = {},
): Promise<TestHarness> {
  const dataDir = existingDir ?? await Deno.makeTempDir({ prefix: "underpants-server-" });
  const store = await ServerStore.open(dataDir, teams, STARTER, {
    retainRounds: extra.retainRounds,
  });
  const coordinator = new RoundCoordinator({
    store,
    config,
    budget: DEFAULT_BUDGET,
    references: [{ name: "house-starter", file: STARTER }],
    parallel: 4,
    intervalMs: 0,
    seedBase: 101,
    backlog: {
      games: extra.backlogGames ?? 0,
      clans: [{ name: "house-starter", file: STARTER }, { name: "house-idle", file: IDLE }],
    },
  });
  await coordinator.ensureBacklog();
  const stop = new AbortController();
  const handler = createServerHandler({
    store,
    coordinator,
    config,
    budget: DEFAULT_BUDGET,
    windowRounds: 5,
    adminToken: "admin-secret",
    selfRegistration,
    signal: stop.signal,
    showJoinCode: extra.showJoinCode,
  });
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", signal: stop.signal, onListen() {} },
    handler,
  );
  return {
    base: `http://127.0.0.1:${server.addr.port}`,
    dataDir,
    store,
    coordinator,
    async close() {
      stop.abort();
      await coordinator.stop();
      await server.finished;
      if (!existingDir) {
        await Deno.remove(dataDir, { recursive: true }).catch(() => {});
      }
    },
  };
}

Deno.test("discovery, lobby HTML, playful headers, and public rules privacy", async () => {
  const srv = await startTestServer();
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
    assertEquals(api.phase, 2);
    assertEquals(api.rules.size, FAST_CONFIG.size);
    // Internal laundry tuning stays a server detail, never leaked to contestants.
    assertEquals("laundry" in api.rules, false);

    // Accept: application/json on / returns the API index directly.
    const jsonRoot = await fetch(`${srv.base}/`, { headers: { accept: "application/json" } });
    assertEquals(jsonRoot.status, 200);
    assertEquals((await jsonRoot.json()).phase, 2);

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
    assertEquals((await fetch(`${srv.base}/api/me`)).status, 401);
    const badAuth = await fetch(`${srv.base}/api/me`, {
      headers: { authorization: "Bearer nope" },
    });
    assertEquals(badAuth.status, 401);
    await badAuth.body?.cancel();

    const auth = { authorization: "Bearer tok-gnomads" };

    // Dry-run check passes without changing active version (still v0).
    const dryRes = await fetch(`${srv.base}/api/clan/check`, {
      method: "POST",
      headers: auth,
      body: VALID_CLAN,
    });
    assertEquals(dryRes.status, 200);
    const dryBody = await dryRes.json();
    assertEquals(dryBody.ok, true);
    assertEquals(dryBody.saved, false);

    const meBefore = await (await fetch(`${srv.base}/api/me`, { headers: auth })).json();
    assertEquals(meBefore.submission.version, 0);

    // Real upload passes preflight (including `import type` from nonexistent file) and activates v1.
    const upRes = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: auth,
      body: VALID_CLAN,
    });
    assertEquals(upRes.status, 200);
    const upBody = await upRes.json();
    assertEquals(upBody.submission.version, 1);
    assertEquals(upBody.submission.preflight.ok, true);
    assertEquals(upBody.activeFromRound, 1);

    // Broken uploads are rejected with 422 and keep v1 active.
    for (const badCode of [THROWING_CLAN, BAD_EXPORT_CLAN, BAD_IMPORT_CLAN]) {
      const res = await fetch(`${srv.base}/api/clan`, {
        method: "PUT",
        headers: auth,
        body: badCode,
      });
      assertEquals(res.status, 422);
      const body = await res.json();
      assertEquals(body.keptVersion, 1);
      assert(typeof body.hint === "string" && body.hint.length > 0);
    }

    // Empty body -> 400; huge body -> 413.
    const emptyRes = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: auth,
      body: "   ",
    });
    assertEquals(emptyRes.status, 400);
    await emptyRes.body?.cancel();

    const hugeRes = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: auth,
      body: "a".repeat(300 * 1024),
    });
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

    // Freeze blocks uploads with 423 Locked, unfreeze re-enables them.
    const freezeRes = await fetch(`${srv.base}/api/admin/freeze`, {
      method: "POST",
      headers: { authorization: "Bearer admin-secret", "content-type": "application/json" },
      body: JSON.stringify({ frozen: true }),
    });
    assertEquals(freezeRes.status, 200);
    await freezeRes.body?.cancel();

    const lockedRes = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: auth,
      body: VALID_CLAN,
    });
    assertEquals(lockedRes.status, 423);
    await lockedRes.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("running a round updates ladder, serves feedback & replays, streams viewer SSE, and survives restart", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-persist-" });
  try {
    const srv = await startTestServer(undefined, dataDir);
    let gameId = "";
    try {
      // Upload v1 for gnomads before round 1.
      const up = await fetch(`${srv.base}/api/clan`, {
        method: "PUT",
        headers: { authorization: "Bearer tok-gnomads" },
        body: VALID_CLAN,
      });
      assertEquals(up.status, 200);
      await up.body?.cancel();

      // Trigger round 1.
      const roundRes = await fetch(`${srv.base}/api/admin/round`, {
        method: "POST",
        headers: { authorization: "Bearer admin-secret" },
      });
      assertEquals(roundRes.status, 200);
      const round = await roundRes.json();
      assertEquals(round.round, 1);
      assertEquals(round.games.length, 4);
      assert(round.featuredGameId);
      gameId = round.featuredGameId;

      // Ladder reflects round 1.
      const ladder = await (await fetch(`${srv.base}/api/ladder`)).json();
      assertEquals(ladder.currentRound, 1);
      assertEquals(ladder.standings.length, 4);
      const gnomadsRow = ladder.standings.find((s: { team: string }) => s.team === "gnomads");
      assertEquals(gnomadsRow.activeVersion, 1);
      assertEquals(gnomadsRow.gamesPlayed, 4);

      // Per-team round feedback works with `latest`, and is thin.
      const teamDetail = await (await fetch(`${srv.base}/api/rounds/latest/teams/gnomads`)).json();
      assertEquals(teamDetail.round, 1);
      assertEquals(teamDetail.games.length, 4);
      assertEquals(
        Object.keys(teamDetail.games[0].feedback).sort(),
        ["clan", "ignoredOrders", "points", "rank", "stash", "team", "turns"],
      );

      // The replay is the organizer's: no team, and no caller without a token, gets it.
      for (const headers of [{}, { authorization: "Bearer tok-gnomads" }] as HeadersInit[]) {
        const denied = await getJson(`${srv.base}/api/games/${gameId}/replay`, { headers });
        assertEquals(denied.status, 403);
        assertStringIncludes(denied.body.hint, "/api/archive/games/");
      }
      const replayRes = await fetch(`${srv.base}/api/games/${gameId}/replay`, { headers: ADMIN });
      assertEquals(replayRes.status, 200);
      assertStringIncludes(replayRes.headers.get("cache-control")!, "private");
      assertEquals(teamDetail.games[0].replayUrl, undefined);
      const replay = await replayRes.json();
      assertEquals(replay.version, 1);
      assertEquals(replay.turns.length, FAST_CONFIG.turns);

      const fbRes = await fetch(`${srv.base}/api/games/${gameId}/feedback`);
      assertEquals(fbRes.status, 200);
      const fbDoc = await fbRes.json();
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
      assertStringIncludes(sseText, "event: frame\n");
      assertStringIncludes(sseText, `event: end\ndata: {"frames":${FAST_CONFIG.turns + 1}}`);
    } finally {
      await srv.close();
    }

    // Restart server on the same dataDir: round 1, games, and v1 submission survive intact.
    const restarted = await startTestServer(undefined, dataDir);
    try {
      const ladder = await (await fetch(`${restarted.base}/api/ladder`)).json();
      assertEquals(ladder.currentRound, 1);
      const gnomadsRow = ladder.standings.find((s: { team: string }) => s.team === "gnomads");
      assertEquals(gnomadsRow.activeVersion, 1);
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

Deno.test("a team has a clan page and a public profile of its rounds, and nobody else does", async () => {
  const srv = await startTestServer(undefined, undefined, FAST_CONFIG, undefined, {
    retainRounds: 1,
  });
  try {
    // The page is there for a team, with or without a trailing slash, and the lobby links to it.
    for (const path of ["/teams/gnomads", "/teams/gnomads/"]) {
      const page = await fetch(`${srv.base}${path}`);
      assertEquals(page.status, 200);
      assertStringIncludes(page.headers.get("content-type")!, "text/html");
      assertStringIncludes(await page.text(), "Clan page");
    }
    assertStringIncludes(await (await fetch(`${srv.base}/live`)).text(), 'href="/teams/${');

    // Before any round the profile is the team on the starter clan, with no rounds.
    const fresh = (await getJson(`${srv.base}/api/teams/gnomads`)).body;
    assertEquals(fresh.team, "gnomads");
    assertEquals(fresh.activeVersion, 0);
    assertEquals(fresh.roundsPlayed, 0);
    assertEquals(fresh.rounds, []);
    assertEquals(fresh.ladder.team, "gnomads");
    assertEquals(fresh.teamsOnLadder, 4);

    await runRound(srv.base);
    const up = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: { authorization: "Bearer tok-gnomads" },
      body: VALID_CLAN,
    });
    assertEquals(up.status, 200);
    await up.body?.cancel();
    const second = await runRound(srv.base);

    // Rounds come newest first, each with the version that played, and the scores of a
    // round stay when its game files are gone.
    const profile = (await getJson(`${srv.base}/api/teams/gnomads`)).body;
    assertEquals(profile.activeVersion, 1);
    assertEquals(profile.currentRound, 2);
    assertEquals(profile.roundsPlayed, 2);
    assertEquals(
      profile.rounds.map((r: { round: number; version: number; retained: boolean }) => [
        r.round,
        r.version,
        r.retained,
      ]),
      [[2, 1, true], [1, 0, false]],
    );
    assertEquals(profile.ladder.gamesPlayed, 8);

    // Each round lists the team's four games, as the round itself has them.
    for (const round of profile.rounds) {
      assertEquals(round.games.length, 4);
      assertEquals(round.gamesPlayed, 4);
      let points = 0;
      for (const game of round.games) {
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
    assertEquals(latest.versions[latest.seat], 1);

    // It says nothing the public API does not say elsewhere: no token, no source, no paths,
    // and none of the figures that are left for the teams to work out from the archive.
    const text = JSON.stringify(profile);
    assert(!text.includes("tok-gnomads"));
    assert(!text.includes(srv.dataDir));
    assert(!text.includes("does-not-exist-at-runtime"));
    for (const removed of ["stashOverTime", "economy", "movement", "fights", "timing", "errors"]) {
      assert(!text.includes(`"${removed}"`), removed);
    }

    // No page and no profile for a name that is not a team, a house clan included.
    for (const path of ["/teams/nobody", "/api/teams/nobody", "/api/teams/house-starter"]) {
      const res = await getJson(`${srv.base}${path}`);
      assertEquals(res.status, 404);
      assert(res.body.hint);
    }
    const post = await fetch(`${srv.base}/api/teams/gnomads`, { method: "POST" });
    assertEquals(post.status, 405);
    await post.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a team added through the admin API is remembered across a restart, with its clan", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-teams-" });
  const admin = { authorization: "Bearer admin-secret" };
  const me = (base: string, token: string) =>
    fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  try {
    // "lords" is given at startup; "latecomers" is added while the server runs.
    const srv = await startTestServer([{ name: "lords", token: "tok-lords" }], dataDir);
    try {
      const added = await fetch(`${srv.base}/api/admin/teams`, {
        method: "POST",
        headers: admin,
        body: JSON.stringify({ name: "latecomers", token: "tok-late" }),
      });
      assertEquals(added.status, 201);
      await added.body?.cancel();

      const up = await fetch(`${srv.base}/api/clan`, {
        method: "PUT",
        headers: { authorization: "Bearer tok-late" },
        body: VALID_CLAN,
      });
      assertEquals(up.status, 200);
      await up.body?.cancel();
    } finally {
      await srv.close();
    }

    // The token is kept as a hash, never as it was given.
    const kept = await Deno.readTextFile(`${dataDir}/registered-teams.json`);
    assert(!kept.includes("tok-late"));
    assertEquals(Object.keys(JSON.parse(kept).teams), ["latecomers"]);

    // Restarted with no teams given at all: the added team is back, on the
    // clan it uploaded, and the startup team is gone because nothing names it.
    const restarted = await startTestServer([], dataDir);
    try {
      const late = await me(restarted.base, "tok-late");
      assertEquals(late.status, 200);
      const profile = await late.json();
      assertEquals(profile.team, "latecomers");
      assertEquals(profile.submission.version, 1);

      const lords = await me(restarted.base, "tok-lords");
      assertEquals(lords.status, 401);
      await lords.body?.cancel();

      // A new token for the same team replaces the old one, and is remembered too.
      const changed = await fetch(`${restarted.base}/api/admin/teams`, {
        method: "POST",
        headers: admin,
        body: JSON.stringify({ name: "latecomers", token: "tok-later" }),
      });
      assertEquals(changed.status, 200);
      await changed.body?.cancel();
    } finally {
      await restarted.close();
    }

    // A team given at startup under a remembered name takes the startup token.
    const again = await startTestServer([{ name: "latecomers", token: "tok-config" }], dataDir);
    try {
      const old = await me(again.base, "tok-later");
      assertEquals(old.status, 401);
      await old.body?.cancel();
      const configured = await me(again.base, "tok-config");
      assertEquals(configured.status, 200);
      assertEquals((await configured.json()).submission.version, 1);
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

Deno.test("a team registers itself, gets a token once, and is remembered across a restart", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-self-" });
  const me = (base: string, token: string) =>
    fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  try {
    let token: string;
    const srv = await startTestServer([], dataDir, FAST_CONFIG, { maxTeams: 10 });
    try {
      const api = await (await fetch(`${srv.base}/api`)).json();
      assertEquals(api.status.registration, {
        open: true,
        joinCodeRequired: false,
        maxTeams: 10,
      });
      assertStringIncludes(api.endpoints.registerTeam, "POST /api/teams");

      const res = await register(srv.base, { name: "newcomers" });
      assertEquals(res.status, 201);
      assertEquals(res.headers.get("cache-control"), "no-store");
      const joined = await res.json();
      assertEquals(joined.team, "newcomers");
      assertEquals(joined.activeVersion, 0);
      assertEquals(joined.activeFromRound, 1);
      token = joined.token;
      assert(/^[0-9a-f]{32}$/.test(token));

      // The token works at once: the team is on the starter clan and can upload.
      const profile = await me(srv.base, token);
      assertEquals(profile.status, 200);
      assertEquals((await profile.json()).team, "newcomers");
      const up = await fetch(`${srv.base}/api/clan`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}` },
        body: VALID_CLAN,
      });
      assertEquals(up.status, 200);
      await up.body?.cancel();

      const ladder = await (await fetch(`${srv.base}/api/ladder`)).json();
      assertEquals(ladder.standings.map((s: { team: string }) => s.team), ["newcomers"]);

      // The name is taken now, and asking again gives nobody a second token.
      const again = await register(srv.base, { name: "newcomers" });
      assertEquals(again.status, 409);
      const taken = await again.json();
      assertStringIncludes(taken.error, "taken");
      assertEquals("token" in taken, false);
      assertEquals((await me(srv.base, token)).status, 200);

      // Names that cannot be team names, and the house clans' names.
      for (const name of ["Has Spaces", "", "-dash", "x".repeat(33), 7, undefined]) {
        const bad = await register(srv.base, { name });
        assertEquals(bad.status, 400);
        await bad.body?.cancel();
      }
      const house = await register(srv.base, { name: "house-starter" });
      assertEquals(house.status, 400);
      assertStringIncludes((await house.json()).error, "reserved");

      const notJson = await fetch(`${srv.base}/api/teams`, { method: "POST", body: "newcomers" });
      assertEquals(notJson.status, 400);
      await notJson.body?.cancel();
      const huge = await register(srv.base, { name: "big", padding: "x".repeat(8 * 1024) });
      assertEquals(huge.status, 413);
      await huge.body?.cancel();
      const get = await fetch(`${srv.base}/api/teams`);
      assertEquals(get.status, 405);
      await get.body?.cancel();
    } finally {
      await srv.close();
    }

    // Kept as a hash, never as the token.
    const kept = await Deno.readTextFile(`${dataDir}/registered-teams.json`);
    assert(!kept.includes(token));
    assertEquals(Object.keys(JSON.parse(kept).teams), ["newcomers"]);

    const restarted = await startTestServer([], dataDir, FAST_CONFIG, { maxTeams: 10 });
    try {
      const profile = await me(restarted.base, token);
      assertEquals(profile.status, 200);
      assertEquals((await profile.json()).submission.version, 1);
    } finally {
      await restarted.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("self-registration is off unless asked for, closes for the final, and stops at the team limit", async () => {
  // The default test server does not offer it.
  const closed = await startTestServer();
  try {
    const res = await register(closed.base, { name: "newcomers" });
    assertEquals(res.status, 403);
    assertStringIncludes((await res.json()).hint, "organizer");
    const api = await (await fetch(`${closed.base}/api`)).json();
    assertEquals(api.status.registration, { open: false, joinCodeRequired: false, maxTeams: null });
    assertEquals(closed.store.hasTeam("newcomers"), false);
  } finally {
    await closed.close();
  }

  // One team given at startup and room for two: one more gets in.
  const srv = await startTestServer(
    [{ name: "lords", token: "tok-lords" }],
    undefined,
    FAST_CONFIG,
    { maxTeams: 2 },
  );
  try {
    const admin = { authorization: "Bearer admin-secret" };
    const freeze = (frozen: boolean) =>
      fetch(`${srv.base}/api/admin/freeze`, {
        method: "POST",
        headers: admin,
        body: JSON.stringify({ frozen }),
      }).then((res) => res.body?.cancel());

    await freeze(true);
    const sealed = await register(srv.base, { name: "second" });
    assertEquals(sealed.status, 423);
    await sealed.body?.cancel();
    assertEquals((await (await fetch(`${srv.base}/api`)).json()).status.registration.open, false);
    await freeze(false);

    const second = await register(srv.base, { name: "second" });
    assertEquals(second.status, 201);
    await second.body?.cancel();

    const third = await register(srv.base, { name: "third" });
    assertEquals(third.status, 403);
    assertStringIncludes((await third.json()).error, "full");
    assertEquals((await (await fetch(`${srv.base}/api`)).json()).status.registration.open, false);
    assertEquals(srv.store.teamNames(), ["lords", "second"]);

    // The organizer is not held to the limit.
    const byAdmin = await fetch(`${srv.base}/api/admin/teams`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "third", token: "tok-third" }),
    });
    assertEquals(byAdmin.status, 201);
    await byAdmin.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("with a join code, only a request that carries it registers a team", async () => {
  const srv = await startTestServer([], undefined, FAST_CONFIG, {
    maxTeams: 10,
    joinCode: "laundry-day",
  });
  try {
    const api = await (await fetch(`${srv.base}/api`)).json();
    assertEquals(api.status.registration.joinCodeRequired, true);
    assertStringIncludes(api.endpoints.registerTeam, '"code"');
    assert(!JSON.stringify(api).includes("laundry-day"));

    for (const body of [{ name: "newcomers" }, { name: "newcomers", code: "wash-day" }]) {
      const res = await register(srv.base, body);
      assertEquals(res.status, 403);
      assertStringIncludes((await res.json()).error, "join code");
    }
    assertEquals(srv.store.teamNames(), []);

    const res = await register(srv.base, { name: "newcomers", code: "laundry-day" });
    assertEquals(res.status, 201);
    await res.body?.cancel();
  } finally {
    await srv.close();
  }
});

Deno.test("a name asked for many times at once goes to one team, and every team is remembered", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-race-" });
  try {
    const srv = await startTestServer([], dataDir, FAST_CONFIG, { maxTeams: 6 });
    try {
      const same = await Promise.all(
        Array.from({ length: 8 }, () => register(srv.base, { name: "wanted" })),
      );
      const statuses = same.map((res) => res.status).sort();
      assertEquals(statuses, [201, 409, 409, 409, 409, 409, 409, 409]);
      const winner = await same.find((res) => res.status === 201)!.json();
      for (const res of same) if (!res.bodyUsed) await res.body?.cancel();
      const profile = await fetch(`${srv.base}/api/me`, {
        headers: { authorization: `Bearer ${winner.token}` },
      });
      assertEquals(profile.status, 200);
      await profile.body?.cancel();

      // Eight different names at once, with room for five more: five get in.
      const others = await Promise.all(
        Array.from({ length: 8 }, (_, i) => register(srv.base, { name: `team-${i}` })),
      );
      for (const res of others) await res.body?.cancel();
      assertEquals(others.filter((res) => res.status === 201).length, 5);
      assertEquals(others.filter((res) => res.status === 403).length, 3);
      assertEquals(srv.store.teamNames().length, 6);
    } finally {
      await srv.close();
    }
    const kept = JSON.parse(await Deno.readTextFile(`${dataDir}/registered-teams.json`));
    assertEquals(Object.keys(kept.teams).length, 6);
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a name whose uploads are still in the data directory cannot be registered by a newcomer", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-stale-" });
  try {
    // "lords" uploads a clan, then the server restarts without them.
    const first = await startTestServer([{ name: "lords", token: "tok-lords" }], dataDir);
    try {
      const up = await fetch(`${first.base}/api/clan`, {
        method: "PUT",
        headers: { authorization: "Bearer tok-lords" },
        body: VALID_CLAN,
      });
      assertEquals(up.status, 200);
      await up.body?.cancel();
    } finally {
      await first.close();
    }

    const srv = await startTestServer([], dataDir, FAST_CONFIG, { maxTeams: 10 });
    try {
      const res = await register(srv.base, { name: "lords" });
      assertEquals(res.status, 409);
      await res.body?.cancel();
      assertEquals(srv.store.hasTeam("lords"), false);
    } finally {
      await srv.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a registered-teams.json that cannot be read stops the server from starting", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-teams-bad-" });
  try {
    await Deno.writeTextFile(`${dataDir}/registered-teams.json`, "{ not json");
    let message = "";
    try {
      await ServerStore.open(dataDir, [], STARTER);
    } catch (e) {
      message = String(e);
    }
    assertStringIncludes(message, "registered-teams.json is not valid JSON");

    await Deno.writeTextFile(
      `${dataDir}/registered-teams.json`,
      JSON.stringify({ version: 1, teams: { gnomads: { tokenHash: "tok-plain" } } }),
    );
    message = "";
    try {
      await ServerStore.open(dataDir, [], STARTER);
    } catch (e) {
      message = String(e);
    }
    assertStringIncludes(message, 'invalid entry for team "gnomads"');
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("fewer than 4 teams uses house clans for seats and keeps them off the ladder", async () => {
  const srv = await startTestServer([{ name: "solo-gnomes", token: "tok-solo" }]);
  try {
    const roundRes = await fetch(`${srv.base}/api/admin/round`, {
      method: "POST",
      headers: { authorization: "Bearer admin-secret" },
    });
    assertEquals(roundRes.status, 200);
    const round = await roundRes.json();
    assertEquals(round.games.length, 4);
    assertEquals(round.games[0].referenceSeats.filter(Boolean).length, 3);

    const ladder = await (await fetch(`${srv.base}/api/ladder`)).json();
    assertEquals(ladder.standings.map((s: { team: string }) => s.team), ["solo-gnomes"]);

    // Admin can register a second team on the fly, seeded at v0.
    const addRes = await fetch(`${srv.base}/api/admin/teams`, {
      method: "POST",
      headers: { authorization: "Bearer admin-secret", "content-type": "application/json" },
      body: JSON.stringify({ name: "latecomers", token: "tok-late" }),
    });
    assertEquals(addRes.status, 201);
    assertEquals((await addRes.json()).activeVersion, 0);

    const meRes = await fetch(`${srv.base}/api/me`, {
      headers: { authorization: "Bearer tok-late" },
    });
    assertEquals(meRes.status, 200);
    assertEquals((await meRes.json()).team, "latecomers");
  } finally {
    await srv.close();
  }
});

Deno.test("carryCap flows through API discovery, preflight, rounds, games, feedback, and replays", async () => {
  const customConfig = { ...FAST_CONFIG, carryCap: 3 };
  const srv = await startTestServer(undefined, undefined, customConfig);
  try {
    const auth = { authorization: "Bearer tok-gnomads" };

    const api = await (await fetch(`${srv.base}/api`)).json();
    assertEquals(api.rules.carryCap, 3);

    const health = await (await fetch(`${srv.base}/api/health`)).json();
    assertEquals(health.carryCap, 3);

    const ladderBefore = await (await fetch(`${srv.base}/api/ladder`)).json();
    assertEquals(ladderBefore.carryCap, 3);

    const me = await (await fetch(`${srv.base}/api/me`, { headers: auth })).json();
    assertEquals(me.carryCap, 3);

    // A clan that verifies state.carryCap and gnome.carried during preflight & play.
    const carryAwareClan = `
      export default function (state) {
        if (state.carryCap !== 3) throw new Error("expected carryCap 3, got " + state.carryCap);
        if (typeof state.gnomes[0]?.carried !== "number") throw new Error("missing carried count");
        return { actions: {}, recruit: false };
      }
    `;
    const upRes = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: auth,
      body: carryAwareClan,
    });
    assertEquals(upRes.status, 200);
    const upBody = await upRes.json();
    assertEquals(upBody.submission.preflight.carryCap, 3);

    const round = await (await fetch(`${srv.base}/api/admin/round`, {
      method: "POST",
      headers: { authorization: "Bearer admin-secret" },
    })).json();
    assertEquals(round.carryCap, 3);
    assertEquals(round.games[0].carryCap, 3);

    const roundsList = await (await fetch(`${srv.base}/api/rounds`)).json();
    assertEquals(roundsList.rounds[0].carryCap, 3);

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

async function runRound(base: string) {
  const res = await fetch(`${base}/api/admin/round`, {
    method: "POST",
    headers: { authorization: "Bearer admin-secret" },
  });
  assertEquals(res.status, 200);
  return await res.json();
}

/** The ticket for the stream that a viewer page carries. */
function pageTicket(html: string): string {
  const match = /<meta name="viewer-ticket" content="([^"]+)">/.exec(html);
  assert(match, "the viewer page carries no ticket");
  return match[1];
}

/** The organizer's token, as the test server is started with it. */
const ADMIN = { authorization: "Bearer admin-secret" };

async function getJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  return { status: res.status, body: await res.json() };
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

Deno.test("the backlog and every round's games get consecutive game numbers that survive a restart", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-numbers-" });
  try {
    const srv = await startTestServer(undefined, dataDir, FAST_CONFIG, undefined, {
      backlogGames: 2,
    });
    try {
      const backlog = srv.store.backlogGames();
      assertEquals(backlog.map((g) => [g.id, g.round, g.game]), [["r0-g1", 0, 1], ["r0-g2", 0, 2]]);
      // House clans only, turned one seat per game.
      assertEquals(backlog[0].teams, [
        "house-starter",
        "house-idle",
        "house-starter-2",
        "house-idle-2",
      ]);
      assertEquals(backlog[1].teams, [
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
    } finally {
      await srv.close();
    }

    // A restart neither plays the backlog again nor reuses a number.
    const again = await startTestServer(undefined, dataDir, FAST_CONFIG, undefined, {
      backlogGames: 2,
    });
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
    const srv = await startTestServer(undefined, dataDir);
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

    const again = await startTestServer(undefined, dataDir);
    try {
      assertEquals((await getJson(`${again.base}/api/archive/games/r2-g1/roster`)).status, 404);
      const up = await fetch(`${again.base}/api/clan`, {
        method: "PUT",
        headers: { authorization: "Bearer tok-gnomads" },
        body: VALID_CLAN,
      });
      assertEquals((await up.json()).activeFromRound, 3);

      const round = await runRound(again.base);
      assertEquals(round.round, 3);
      const all = await readArchive(again.base, 100);
      const ids = all.games.map((g) => g.id);
      assertEquals(new Set(ids).size, ids.length);
      assertEquals(all.games.map((g) => g.round), [1, 1, 1, 1, 3, 3, 3, 3]);
      const ladder = (await getJson(`${again.base}/api/ladder`)).body;
      assertEquals(ladder.roundsIncluded, [1, 3]);
    } finally {
      await again.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("the laundry has a seed of its own, which no response gives away", async () => {
  const srv = await startTestServer(undefined, undefined, FAST_CONFIG, undefined, {
    backlogGames: 1,
  });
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
          `/api/rounds/${summary.round || 1}/teams/gnomads`,
          `/api/archive?limit=200`,
          `/api/ladder`,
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

Deno.test("clans see their game number and the team names, in preflight and in rounds", async () => {
  const srv = await startTestServer();
  try {
    const namesClan = `
      export default function (state) {
        if (state.teams.length !== 4) throw new Error("expected 4 team names");
        if (state.teams[state.clan] !== "gnomads") throw new Error("not my name: " + state.teams[state.clan]);
        if (typeof state.game !== "number") throw new Error("no game number");
        return { actions: {}, recruit: false };
      }
    `;
    const up = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: { authorization: "Bearer tok-gnomads" },
      body: namesClan,
    });
    assertEquals(up.status, 200);
    await up.body?.cancel();

    const round = await runRound(srv.base);
    const detail = (await getJson(`${srv.base}/api/rounds/${round.round}/teams/gnomads`)).body;
    assertEquals(detail.games.length, 4);
    for (const game of detail.games) {
      assertEquals(game.feedback.turns.crash, 0);
      assertEquals(game.feedback.turns.ok, FAST_CONFIG.turns);
      assertEquals(game.teams[game.seat], "gnomads");
      assert(game.game >= 1);
    }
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
    const up = await fetch(`${srv.base}/api/clan`, {
      method: "PUT",
      headers: { authorization: "Bearer tok-gnomads" },
      body: shakyClan,
    });
    assertEquals(up.status, 200);
    await up.body?.cancel();
    const round = await runRound(srv.base);

    // The round summary has only what the ladder needs per team.
    const summary = (await getJson(`${srv.base}/api/rounds/${round.round}`)).body;
    assertEquals(summary.retained, true);
    assertEquals(
      Object.keys(summary.teams[0]).sort(),
      ["avgPoints", "avgStash", "gamesPlayed", "isReference", "points", "team", "version"],
    );

    // Without the team's token: counts, no messages.
    const open = (await getJson(`${srv.base}/api/rounds/latest/teams/gnomads`)).body;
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
    const own = (await getJson(`${srv.base}/api/rounds/latest/teams/gnomads`, {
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
    assert(!errors[0].message.includes("submissions"), errors[0].message);
    assertStringIncludes(errors[0].message, "clan.ts");
    assertStringIncludes(errors[1].message, '"up"');

    // Another team's token does not show gnomads' messages.
    const other = (await getJson(`${srv.base}/api/rounds/latest/teams/gnomads`, {
      headers: { authorization: "Bearer tok-bandits" },
    })).body;
    assertEquals(other.errorsShown, false);

    // Game feedback is public and has no messages either.
    const gameFb = (await getJson(`${srv.base}/api/games/${round.games[0].id}/feedback`)).body;
    assertEquals(gameFb.clans.length, 4);
    for (const clan of gameFb.clans) assertEquals("errors" in clan, false);

    // /api/me carries the thin round summary.
    const me = (await getJson(`${srv.base}/api/me`, {
      headers: { authorization: "Bearer tok-gnomads" },
    })).body;
    assertEquals(me.latestRound.round, round.round);
    assertEquals("economy" in me.latestRound, false);
  } finally {
    await srv.close();
  }
});

Deno.test("the archive lists every finished game page by page and serves its events and roster", async () => {
  const srv = await startTestServer(undefined, undefined, FAST_CONFIG, undefined, {
    backlogGames: 2,
  });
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
    // No team names anywhere in the file.
    const text = JSON.stringify(lines);
    for (const team of game.teams) assert(!text.includes(`"${team}"`), team);

    const orders = lines.filter((l) => l.t === "orders");
    assertEquals(orders.length, FAST_CONFIG.turns * 4);
    assertEquals(Object.keys(orders[0]).sort(), ["c", "ms", "n", "o", "s", "t"]);
    const starts = lines.filter((l) => l.t === "pos" && l.n === 0);
    assertEquals(starts.length, 4 * FAST_CONFIG.startGnomes);
    const lastTurn = lines.filter((l) => l.t === "pos" && l.n === FAST_CONFIG.turns);
    assert(lastTurn.length >= 4);
    assert(lines.some((l) => l.t === "laundry" && l.n === 0 && l.u > 0));

    // The roster maps clan numbers to team names.
    const roster = (await getJson(`${srv.base}/api/archive/games/${game.id}/roster`)).body;
    assertEquals(roster.game, game.game);
    assertEquals(roster.clans, game.teams.map((team: string, c: number) => ({ c, team })));

    assertEquals((await getJson(`${srv.base}/api/archive/games/r99-g1/roster`)).status, 404);
  } finally {
    await srv.close();
  }
});

Deno.test("only the last rounds are kept: older games answer 410, the backlog and the ladder stay", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-retention-" });
  try {
    const srv = await startTestServer(undefined, dataDir, FAST_CONFIG, undefined, {
      backlogGames: 1,
      retainRounds: 1,
    });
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
          `/api/rounds/1/teams/gnomads`,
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
      const ladder = (await getJson(`${srv.base}/api/ladder`)).body;
      assertEquals(ladder.roundsIncluded, [1, 2]);
      assertEquals(ladder.standings[0].gamesPlayed, 8);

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
    const again = await startTestServer(undefined, dataDir, FAST_CONFIG, undefined, {
      backlogGames: 1,
      retainRounds: 1,
    });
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
  const srv = await startTestServer();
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
  const srv = await startTestServer();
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
      headers: { "x-auth-request-email": "$&$'{{register}}@example.com" },
    })).text();
    assertStringIncludes(
      dollars,
      "Logged in as <strong>$&amp;$&#39;{{register}}@example.com</strong>",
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

Deno.test("the welcome page says how a team registers on this server, never with the code", async () => {
  const withCode = await startTestServer([], undefined, undefined, {
    maxTeams: 10,
    joinCode: "secret-join-code",
  });
  try {
    const html = await (await fetch(`${withCode.base}/welcome`)).text();
    assertStringIncludes(html, "Registering needs a join code, and the organizer has it");
    assertEquals(html.includes("secret-join-code"), false);
  } finally {
    await withCode.close();
  }

  const open = await startTestServer([], undefined, undefined, { maxTeams: 10 });
  try {
    const html = await (await fetch(`${open.base}/welcome`)).text();
    assertStringIncludes(html, "This server needs no join code.");
  } finally {
    await open.close();
  }

  const closed = await startTestServer();
  try {
    const html = await (await fetch(`${closed.base}/welcome`)).text();
    assertStringIncludes(html, "the organizer hands out team names and tokens");
  } finally {
    await closed.close();
  }
});

Deno.test("the lobby points newcomers at the about page, the welcome page and their clan", async () => {
  const srv = await startTestServer();
  try {
    const html = await (await fetch(`${srv.base}/live`)).text();
    assertStringIncludes(html, 'href="/welcome"');
    assertStringIncludes(html, 'href="/about"');
    assertStringIncludes(html, 'href="/clan"');
  } finally {
    await srv.close();
  }
});

Deno.test("the root page is at / and lists the pages in the menu's order, the lobby is at /live", async () => {
  const srv = await startTestServer();
  try {
    const rootRes = await fetch(`${srv.base}/`);
    assertEquals(rootRes.status, 200);
    assertStringIncludes(rootRes.headers.get("content-type")!, "text/html");
    const root = await rootRes.text();
    assertEquals(
      [...root.matchAll(/<li>\s*<a href="([^"]+)">/g)].map((m) => m[1]),
      ["/about", "/welcome", "/clan", "/live", "/api"],
    );
    // It is a list of links and no more: the ladder is not on it.
    assertEquals(root.includes("Rolling Ladder"), false);

    for (const path of ["/live", "/live/"]) {
      const res = await fetch(`${srv.base}${path}`);
      assertEquals(res.status, 200);
      assertStringIncludes(res.headers.get("content-type")!, "text/html");
      assertStringIncludes(await res.text(), "Rolling Ladder");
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

Deno.test("every page's gnome links to the root, and the menus keep one order", async () => {
  const srv = await startTestServer();
  try {
    const page = async (path: string) => await (await fetch(`${srv.base}${path}`)).text();
    const pages = {
      root: await page("/"),
      lobby: await page("/live"),
      about: await page("/about"),
      welcome: await page("/welcome"),
      yourClan: await page("/clan"),
      clan: await page("/teams/gnomads"),
    };
    for (const [name, html] of Object.entries(pages)) {
      // The gnome in the top left is the way back to the root.
      assert(
        /<a class="brand" href="\/">\s*<span class="gnome-badge"/.test(html),
        `${name}: the gnome links to /`,
      );
      // No page has a log-out link.
      assertEquals(/log out/i.test(html), false, `${name}: no log-out link`);
      // The ladder is linked to as /live, never as /.
      assertEquals(/href="\/"[^>]*>[^<]*ladder/i.test(html), false, `${name}: ladder at /live`);
    }

    // The menu: About, Welcome, Your Clan, Live, API, with the page itself marked.
    const menu = (html: string) =>
      [...html.matchAll(/<a class="pill" href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)]
        .map((m) => `${m[3]} ${m[1]}${m[2] ? " *" : ""}`);
    const order = ["About /about", "Welcome /welcome", "Your Clan /clan", "Live /live", "API /api"];
    const marked = (current: number) => order.map((item, i) => i === current ? `${item} *` : item);
    assertEquals(menu(pages.about), marked(0));
    assertEquals(menu(pages.welcome), marked(1));
    assertEquals(menu(pages.yourClan), marked(2));

    // The cards at the foot of a page come in the same order.
    const cards = (html: string) => {
      const onward = html.slice(html.indexOf('<section class="onward"'));
      return [...onward.matchAll(/<a href="([^"]+)">/g)].map((m) => m[1]);
    };
    assertEquals(cards(pages.about), ["/welcome", "/clan", "/live", "/api"]);
    assertEquals(cards(pages.welcome), ["/about", "/clan", "/live", "/api"]);

    // The clan page's way back to the ladder.
    assertStringIncludes(pages.clan, '<a class="back" href="/live">');
  } finally {
    await srv.close();
  }
});

Deno.test("Your Clan sends a member to their clan page, and a token joins a team", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-members-" });
  const anna = { "x-auth-request-email": "Anna.Svensson@Example.com" };
  const join = (srv: TestHarness, token: string, headers: Record<string, string>) =>
    fetch(`${srv.base}/clan`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams({ token }),
    });
  try {
    const srv = await startTestServer(undefined, dataDir);
    try {
      // Without a login the server cannot tell who is asking, and says so.
      const anonymous = await fetch(`${srv.base}/clan`);
      assertEquals(anonymous.status, 200);
      assertEquals(anonymous.headers.get("cache-control"), "no-store");
      assertStringIncludes(anonymous.headers.get("content-security-policy")!, "form-action 'self'");
      const noLogin = await anonymous.text();
      assertStringIncludes(noLogin, "no login in front of it");
      assertEquals(noLogin.includes("<form"), false);
      assertEquals(noLogin.includes("{{"), false);

      // Logged in and on no team: the form, and how to get the token.
      const fresh = (await (await fetch(`${srv.base}/clan`, { headers: anna })).text())
        .replace(/\s+/g, " ");
      assertStringIncludes(fresh, "anna.svensson@example.com");
      assertStringIncludes(fresh, "not on a team yet");
      assertStringIncludes(fresh, '<form class="join" method="post" action="/clan">');
      assertStringIncludes(fresh, "team.env");
      assertStringIncludes(fresh, "ask the team's agent");

      // A token the server does not know joins nothing.
      const wrong = await join(srv, "not-a-token", anna);
      assertEquals(wrong.status, 403);
      assertStringIncludes(await wrong.text(), "does not know that token");
      // Nor does a form sent from another site, or one sent without a login.
      const foreign = await join(srv, "tok-gnomads", { ...anna, "sec-fetch-site": "cross-site" });
      assertEquals(foreign.status, 403);
      await foreign.body?.cancel();
      const nobody = await join(srv, "tok-gnomads", {});
      assertEquals(nobody.status, 403);
      await nobody.body?.cancel();
      assertEquals(srv.store.membersOf("gnomads"), []);

      // The team's token puts the person on the team and sends them to its page.
      const joined = await join(srv, "tok-gnomads", { ...anna, "sec-fetch-site": "same-origin" });
      assertEquals(joined.status, 303);
      assertEquals(joined.headers.get("location"), "/teams/gnomads");
      await joined.body?.cancel();
      assertEquals(srv.store.membersOf("gnomads"), ["anna.svensson@example.com"]);

      // From then on Your Clan goes straight there, however the email is spelled.
      const mine = await fetch(`${srv.base}/clan`, {
        redirect: "manual",
        headers: { "x-auth-request-email": "anna.svensson@example.com" },
      });
      assertEquals(mine.status, 302);
      assertEquals(mine.headers.get("location"), "/teams/gnomads");
      assertEquals(mine.headers.get("cache-control"), "no-store");
      await mine.body?.cancel();

      // `?join` still shows the form, and a second token moves the person.
      const again = await (await fetch(`${srv.base}/clan?join`, { headers: anna })).text();
      assertStringIncludes(again, 'href="/teams/gnomads"');
      assertStringIncludes(again, "<form");
      const moved = await join(srv, "tok-bandits", anna);
      assertEquals(moved.headers.get("location"), "/teams/bandits");
      await moved.body?.cancel();
      assertEquals(srv.store.membersOf("gnomads"), []);
      assertEquals(srv.store.membersOf("bandits"), ["anna.svensson@example.com"]);

      // A hostile email header is shown as text, or not taken as an email at all.
      const hostile = await (await fetch(`${srv.base}/clan`, {
        headers: { "x-auth-request-email": "<script>alert(1)</script>@evil.example" },
      })).text();
      assertEquals(hostile.includes("<script>alert"), false);

      // The clan page says how to join, and nobody's email is on any public page.
      const clanPage = await (await fetch(`${srv.base}/teams/bandits`)).text();
      assertStringIncludes(clanPage, 'href="/clan?join"');
      assertEquals(clanPage.includes("anna.svensson"), false);
      const profile = await (await fetch(`${srv.base}/api/teams/bandits`)).text();
      assertEquals(profile.includes("anna.svensson"), false);

      const put = await fetch(`${srv.base}/clan`, { method: "PUT" });
      assertEquals(put.status, 405);
      await put.body?.cancel();
    } finally {
      await srv.close();
    }

    // Who is on which team survives a restart.
    const restarted = await startTestServer(undefined, dataDir);
    try {
      assertEquals(restarted.store.membersOf("bandits"), ["anna.svensson@example.com"]);
      assertEquals(restarted.store.teamOfMember("anna.svensson@example.com"), "bandits");
    } finally {
      await restarted.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("a team's agent lists, adds and removes its members with the team's token", async () => {
  const srv = await startTestServer();
  try {
    const members = (token: string, method = "GET", email?: unknown) =>
      fetch(`${srv.base}/api/clan/members`, {
        method,
        headers: { authorization: `Bearer ${token}` },
        body: email === undefined ? undefined : JSON.stringify({ email }),
      });

    const noToken = await fetch(`${srv.base}/api/clan/members`);
    assertEquals(noToken.status, 401);
    await noToken.body?.cancel();

    const empty = await (await members("tok-gnomads")).json();
    assertEquals(empty.team, "gnomads");
    assertEquals(empty.members, []);

    const added = await members("tok-gnomads", "POST", " Bo.Ek@Example.com ");
    assertEquals(added.status, 200);
    const addedBody = await added.json();
    assertEquals(addedBody.added, true);
    assertEquals(addedBody.members, ["bo.ek@example.com"]);
    // Adding someone twice changes nothing.
    assertEquals(
      (await (await members("tok-gnomads", "POST", "bo.ek@example.com")).json()).added,
      false,
    );

    for (const bad of ["not an email", "", 7, "a@b"]) {
      const res = await members("tok-gnomads", "POST", bad);
      assertEquals(res.status, 400);
      await res.body?.cancel();
    }

    // Another team's agent cannot take the person: only they can change team.
    const taken = await members("tok-bandits", "POST", "bo.ek@example.com");
    assertEquals(taken.status, 409);
    assertStringIncludes((await taken.json()).hint, "Your Clan");
    assertEquals(srv.store.teamOfMember("bo.ek@example.com"), "gnomads");
    // Nor remove them, and it sees only its own members.
    const notTheirs = await members("tok-bandits", "DELETE", "bo.ek@example.com");
    assertEquals(notTheirs.status, 404);
    await notTheirs.body?.cancel();
    assertEquals((await (await members("tok-bandits")).json()).members, []);

    // A member's Your Clan leads to the team's page.
    const mine = await fetch(`${srv.base}/clan`, {
      redirect: "manual",
      headers: { "x-auth-request-email": "bo.ek@example.com" },
    });
    assertEquals(mine.headers.get("location"), "/teams/gnomads");
    await mine.body?.cancel();

    // A team holds only so many people.
    for (let i = 0; i < 11; i++) {
      await (await members("tok-gnomads", "POST", `gnome${i}@example.com`)).body?.cancel();
    }
    const full = await members("tok-gnomads", "POST", "one-too-many@example.com");
    assertEquals(full.status, 403);
    await full.body?.cancel();

    const removed = await members("tok-gnomads", "DELETE", "bo.ek@example.com");
    assertEquals(removed.status, 200);
    assertEquals((await removed.json()).members.includes("bo.ek@example.com"), false);
    assertEquals(srv.store.teamOfMember("bo.ek@example.com"), null);

    const api = await (await fetch(`${srv.base}/api`)).json();
    assertStringIncludes(api.endpoints.yourClanPage, "GET /clan");
    assertStringIncludes(api.endpoints.members, "GET /api/clan/members");
    assertStringIncludes(api.endpoints.addMember, "POST /api/clan/members");
    assertStringIncludes(api.endpoints.removeMember, "DELETE /api/clan/members");
  } finally {
    await srv.close();
  }
});

Deno.test("the about page tells the game, the setup and the rules with the server's numbers", async () => {
  const config = { ...FAST_CONFIG, turns: 77, vision: 4, sleepTurns: 13, carryCap: 2 };
  const srv = await startTestServer(undefined, undefined, config);
  try {
    const res = await fetch(`${srv.base}/about`);
    assertEquals(res.status, 200);
    assertStringIncludes(res.headers.get("content-type")!, "text/html");
    assertStringIncludes(res.headers.get("content-security-policy")!, "default-src 'none'");
    // Line breaks in the page's source are not part of what it says.
    const html = (await res.text()).replace(/\s+/g, " ");
    assertStringIncludes(html, "About the Underpants Game");
    assertStringIncludes(html, "The setup");
    assertStringIncludes(html, "The rules in short");
    // Every marker is filled in, from this server's settings.
    assertEquals(html.includes("{{"), false);
    assertStringIncludes(html, "A game lasts 77 turns");
    assertStringIncludes(html, "sees 4 tiles");
    assertStringIncludes(html, "for 13 turns");
    assertStringIncludes(html, "up to 2 underpants");
    assertStringIncludes(html, `${DEFAULT_BUDGET.turnMs} ms`);
    assertStringIncludes(html, "over the last 5 rounds");
    // What the teams are left to find out is not on the page.
    assertEquals(/helper|worth 5|walk|washing machine|clothesline|clock hand/i.test(html), false);
    // It links on to the lobby, the welcome page and the API index.
    assertStringIncludes(html, 'href="/"');
    assertStringIncludes(html, 'href="/welcome"');
    assertStringIncludes(html, 'href="/api"');

    // The welcome page links to it, and the API index lists it.
    assertStringIncludes(await (await fetch(`${srv.base}/welcome`)).text(), 'href="/about"');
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

Deno.test("the welcome page shows the join code only when told to, with a join code, to a login", async () => {
  const CODE = "plain-join-code-42";
  const LOGIN = { "x-auth-request-email": "anna.svensson@example.com" };
  const welcome = async (srv: TestHarness, headers: Record<string, string> = {}) =>
    await (await fetch(`${srv.base}/welcome`, { headers })).text();

  const on = await startTestServer([], undefined, undefined, { maxTeams: 10, joinCode: CODE }, {
    showJoinCode: true,
  });
  try {
    const shown = await welcome(on, LOGIN);
    assertStringIncludes(shown, `Here it is: <code class="join-code">${CODE}</code>`);
    assertEquals(shown.includes("the organizer has it"), false);

    // Without the header, or with an empty one, there is no trace of it.
    for (const headers of [{}, { "x-auth-request-email": "   " }] as Record<string, string>[]) {
      const hidden = await welcome(on, headers);
      assertEquals(hidden.includes(CODE), false);
      assertStringIncludes(hidden, "Registering needs a join code, and the organizer has it");
    }

    // Nor in any other response, with or without the header.
    const paths = ["/", "/api", "/api/health", "/api/ladder", "/api/rounds", "/api/archive"];
    for (const path of paths) {
      for (const headers of [{}, LOGIN] as Record<string, string>[]) {
        const res = await fetch(`${on.base}${path}`, { headers });
        assertEquals((await res.text()).includes(CODE), false, path);
        for (const [, value] of res.headers) assertEquals(value.includes(CODE), false, path);
      }
    }
    const jsonRoot = await fetch(`${on.base}/`, { headers: { accept: "application/json" } });
    assertEquals((await jsonRoot.text()).includes(CODE), false);
    // A failed registration does not give it away either.
    const wrong = await fetch(`${on.base}/api/teams`, {
      method: "POST",
      body: JSON.stringify({ name: "sneaky", code: "nope" }),
    });
    assertEquals(wrong.status, 403);
    assertEquals((await wrong.text()).includes(CODE), false);
    // And registration still checks it as before.
    const right = await fetch(`${on.base}/api/teams`, {
      method: "POST",
      body: JSON.stringify({ name: "honest", code: CODE }),
    });
    assertEquals(right.status, 201);
    await right.body?.cancel();
  } finally {
    await on.close();
  }

  // Off by default.
  const off = await startTestServer([], undefined, undefined, { maxTeams: 10, joinCode: CODE });
  try {
    const html = await welcome(off, LOGIN);
    assertEquals(html.includes(CODE), false);
    assertStringIncludes(html, "Registering needs a join code, and the organizer has it");
  } finally {
    await off.close();
  }

  // On, but the server has no join code.
  const noCode = await startTestServer([], undefined, undefined, { maxTeams: 10 }, {
    showJoinCode: true,
  });
  try {
    const html = await welcome(noCode, LOGIN);
    assertStringIncludes(html, "This server needs no join code.");
    assertEquals(html.includes(`class="join-code"`), false);
  } finally {
    await noCode.close();
  }
});

Deno.test("a join code shown on the welcome page is escaped", async () => {
  const CODE = `<b>"x"&'y'</b>`;
  const srv = await startTestServer([], undefined, undefined, { maxTeams: 10, joinCode: CODE }, {
    showJoinCode: true,
  });
  try {
    const html = await (await fetch(`${srv.base}/welcome`, {
      headers: { "x-auth-request-email": "anna@example.com" },
    })).text();
    assertEquals(html.includes(CODE), false);
    assertStringIncludes(
      html,
      '<code class="join-code">&lt;b&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/b&gt;</code>',
    );
  } finally {
    await srv.close();
  }
});

Deno.test("a team gets only its own clan's lines, of its own games; the backlog is open in full", async () => {
  const five = ["gnomads", "bandits", "lords", "goblins", "imps"].map((name) => ({
    name,
    token: `tok-${name}`,
  }));
  const srv = await startTestServer(five, undefined, FAST_CONFIG, undefined, { backlogGames: 1 });
  try {
    const round = await runRound(srv.base);
    const gnomads = { authorization: "Bearer tok-gnomads" };
    type Game = { id: string; teams: string[] };
    const played = round.games.find((g: Game) => g.teams.includes("gnomads"));
    const missed = round.games.find((g: Game) => !g.teams.includes("gnomads"));
    assert(played && missed, "with five teams, a team sits out one game of four");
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
  } finally {
    await srv.close();
  }
});

Deno.test("the viewer stream answers the viewer page's ticket and the organizer, nobody else", async () => {
  const srv = await startTestServer(undefined, undefined, FAST_CONFIG, undefined);
  try {
    const round = await runRound(srv.base);
    const [one, other] = round.games.map((g: { id: string }) => g.id);
    const events = (id: string, query = "") => `${srv.base}/games/${id}/events${query}`;

    // The page hands out a ticket, and no cache may keep it.
    const page = await fetch(`${srv.base}/games/${one}/`);
    assertEquals(page.status, 200);
    assertEquals(page.headers.get("cache-control"), "private, no-store");
    const ticket = pageTicket(await page.text());

    // With the ticket, or the admin token, the stream plays.
    for (
      const [url, headers] of [
        [events(one, `?ticket=${ticket}`), {}],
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
