import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "../engine/config.ts";
import { createServerHandler } from "./http.ts";
import { RoundCoordinator } from "./rounds.ts";
import { ServerStore } from "./store.ts";

const STARTER = new URL("../clans/starter.ts", import.meta.url).pathname;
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
): Promise<TestHarness> {
  const dataDir = existingDir ?? await Deno.makeTempDir({ prefix: "underpants-server-" });
  const store = await ServerStore.open(dataDir, teams, STARTER);
  const coordinator = new RoundCoordinator({
    store,
    config,
    budget: DEFAULT_BUDGET,
    references: [{ name: "house-starter", file: STARTER }],
    parallel: 2,
    intervalMs: 0,
    seedBase: 101,
  });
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

      // Deep per-team round feedback works with `latest`.
      const teamDetail = await (await fetch(`${srv.base}/api/rounds/latest/teams/gnomads`)).json();
      assertEquals(teamDetail.round, 1);
      assertEquals(teamDetail.games.length, 4);
      assertEquals(teamDetail.games[0].feedback.stashOverTime.length, FAST_CONFIG.turns + 1);

      // Replay and feedback endpoints are public and immutable.
      const replayRes = await fetch(`${srv.base}/api/games/${gameId}/replay`);
      assertEquals(replayRes.status, 200);
      assertStringIncludes(replayRes.headers.get("cache-control")!, "immutable");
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
      assertStringIncludes(await viewerHtml.text(), 'src="viewer.js"');

      const sseRes = await fetch(`${srv.base}/games/${gameId}/events`);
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
      const replayRes = await fetch(`${restarted.base}/api/games/${gameId}/replay`);
      assertEquals(replayRes.status, 200);
      await replayRes.body?.cancel();
    } finally {
      await restarted.close();
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true }).catch(() => {});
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

    const replay = await (await fetch(`${srv.base}/api/games/${gameId}/replay`)).json();
    assertEquals(replay.config.carryCap, 3);
  } finally {
    await srv.close();
  }
});
