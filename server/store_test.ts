import { assert, assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import { Players } from "./players.ts";
import { DEFAULT_KITS } from "../viewer/browser/kits.js";
import { ServerStore } from "./store.ts";
import type { GameSummary, PreflightResult, RoundSummary } from "./types.ts";

const TEAMS = [{ name: "gnomads", token: "tok-gnomads" }];

function game(round: number, index: number, number: number): GameSummary {
  return {
    id: `r${round}-g${index}`,
    round,
    game: number,
    laundry: "plain",
    seed: 1,
    carryCap: 1,
    clans: ["a", "b", "c", "d"].map((name) => ({ id: name, name })),
    teams: ["a", "b", "c", "d"],
    referenceSeats: [true, true, true, true],
    versions: [0, 0, 0, 0],
    stashes: [0, 0, 0, 0],
    points: [1.5, 1.5, 1.5, 1.5],
    wallMs: 1,
  };
}

function roundSummary(round: number, games: GameSummary[]): RoundSummary {
  return {
    round,
    carryCap: 1,
    startedAt: "",
    finishedAt: "",
    durationMs: 1,
    featuredGameId: null,
    games,
    clans: [],
  };
}

/** Plays a game as far as the store sees it: replay, feedback and archive file. */
async function saveGame(store: ServerStore, summary: GameSummary, body = "{}\n"): Promise<void> {
  // deno-lint-ignore no-explicit-any
  await store.saveGame(summary, {} as any, {} as any);
  await store.saveArchive(summary, body, {});
}

/** Plays `count` games of round `round` and, unless `finish` is false, saves the round. */
async function playRound(
  store: ServerStore,
  round: number,
  count: number,
  finish = true,
): Promise<GameSummary[]> {
  const first = await store.reserveGameNumbers(count);
  const games: GameSummary[] = [];
  for (let i = 0; i < count; i++) {
    const g = game(round, i + 1, first + i);
    await saveGame(store, g, `{"t":"game","g":${g.game}}\n`);
    games.push(g);
  }
  if (finish) await store.saveRound(roundSummary(round, games));
  return games;
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

Deno.test("a round cut short by a restart is taken back and its number is not used again", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    let store = await ServerStore.open(dataDir, TEAMS);
    for (let round = 1; round <= 4; round++) {
      assertEquals(await store.reserveRoundNumber(), round);
      await playRound(store, round, 4);
    }
    // Killed during round 5, after three of its games were archived.
    assertEquals(await store.reserveRoundNumber(), 5);
    await playRound(store, 5, 3, false);
    const before = store.listArchive(0, 100).entries;
    assertEquals(before.length, 19);
    const cursorBeforeRound5 = before[15].seq;

    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(store.currentRound, 4);
    // The unfinished round's games are gone from the listing and from disk.
    const after = store.listArchive(0, 100);
    assertEquals(
      after.entries.map((e) => e.round),
      new Array(16).fill(0).map((_, i) => 1 + (i >> 2)),
    );
    assertEquals(after.missed, 0);
    for (const file of ["archive/r5-g1.ndjson", "games/r5-g1.replay.json"]) {
      assertEquals(await exists(`${dataDir}/${file}`), false, file);
    }
    assertEquals(await store.readArchiveLines("r5-g1"), null);

    // The next round gets a new number, so no game id is used for two games.
    assertEquals(store.nextRoundNumber, 6);
    assertEquals(await store.reserveRoundNumber(), 6);
    const replayed = await playRound(store, 6, 4);
    const ids = store.listArchive(0, 100).entries.map((e) => e.id);
    assertEquals(new Set(ids).size, ids.length);
    assert(!ids.some((id) => id.startsWith("r5-")));
    // Each listed game's number matches the one in its file.
    for (const g of replayed) {
      const header = JSON.parse((await store.readArchiveLines(g.id))!.split("\n")[0]);
      const entry = store.listArchive(0, 100).entries.find((e) => e.id === g.id)!;
      assertEquals(header.g, entry.game);
    }
    // A reader whose cursor was before round 5 missed nothing: those games were taken back.
    const page = store.listArchive(cursorBeforeRound5, 100);
    assertEquals(page.missed, 0);
    assertEquals(page.entries.map((e) => e.round), [6, 6, 6, 6]);

    // And it stays that way after another restart.
    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(store.nextRoundNumber, 7);
    assertEquals(store.listArchive(cursorBeforeRound5, 100).missed, 0);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("a round cut short before any game was archived still leaves its number unused", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    let store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(await store.reserveRoundNumber(), 1);
    await playRound(store, 1, 4);
    assertEquals(await store.reserveRoundNumber(), 2);
    // Killed after a game's replay was written but before it reached the archive.
    // deno-lint-ignore no-explicit-any
    await store.saveGame(game(2, 1, 5), {} as any, {} as any);

    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(store.nextRoundNumber, 3);
    assertEquals(await exists(`${dataDir}/games/r2-g1.replay.json`), false);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("a late reader is told every game that expired inside the page, not only right after its cursor", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    const store = await ServerStore.open(dataDir, TEAMS, { retainRounds: 2 });
    // A backlog cut short by a restart: its games are taken back and played again.
    await playRound(store, 0, 3, false);
    await store.discardUnfinishedBacklog();
    const backlog = await playRound(store, 0, 8, false);
    await store.saveBacklog(backlog);
    for (let round = 1; round <= 10; round++) {
      await store.reserveRoundNumber();
      await playRound(store, round, 4);
    }
    // Backlog seq 4-11 (1-3 were withdrawn), rounds 1-8 (seq 12-43) expired, rounds 9-10 (44-51) kept.
    const all = store.listArchive(0, 200);
    assertEquals(all.entries.map((e) => e.seq), [
      ...Array.from({ length: 8 }, (_, i) => 4 + i),
      ...Array.from({ length: 8 }, (_, i) => 44 + i),
    ]);

    // From the start: the expired games lie inside the page, between the backlog and round 9.
    assertEquals(all.missed, 32);
    // A page that ends inside the backlog has missed nothing yet.
    const firstPage = store.listArchive(0, 5);
    assertEquals(firstPage.missed, 0);
    assertEquals(firstPage.more, true);
    // Reading on from there, the gap shows up once, on the page that crosses it.
    const second = store.listArchive(firstPage.entries[4].seq, 5);
    assertEquals(second.entries.map((e) => e.seq), [9, 10, 11, 44, 45]);
    assertEquals(second.missed, 32);
    const third = store.listArchive(45, 50);
    assertEquals(third.missed, 0);
    // The one case that already worked: a cursor right at the end of the backlog.
    assertEquals(store.listArchive(11, 50).missed, 32);
    // A cursor past the expired games misses nothing.
    assertEquals(store.listArchive(51, 50).missed, 0);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

const PREFLIGHT: PreflightResult = { ok: true, status: "ok", ms: 1 };
const SOURCE = "export default () => ({ actions: {} });\n";

Deno.test("teams, members, invitations and tokens come back after a reopen", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  const players = new Players([
    { name: "Anna Svensson", email: "anna.svensson@example.com" },
    { name: "Erik Öberg", email: "erik.oberg@example.com" },
  ]);
  try {
    let store = await ServerStore.open(dataDir, [], { players });
    const made = await store.createTeam({ createdBy: "anna.svensson@example.com" });
    assert(typeof made === "object");
    const id = made.id;
    assertEquals(
      await store.invite(id, "erik.oberg@example.com", "anna.svensson@example.com"),
      "invited",
    );
    assertEquals(await store.invite(id, "erik.oberg@example.com", null), "already-invited");
    assertEquals(await store.invite(id, "anna.svensson@example.com", null), "member");
    assertEquals(await store.join(id, "erik.oberg@example.com"), "joined");
    assertEquals(await store.invite(id, "bo.ek@example.com", null), "invited");
    assertEquals(store.teamName(id), "Anna & Erik's team");
    const token = (await store.tokenFor(id))!;
    assert(/^[0-9a-f]{32}$/.test(token));
    assertEquals(await store.authenticateTeam(token), id);

    // Nothing in the data directory holds the token.
    const kept = await Deno.readTextFile(`${dataDir}/teams.json`);
    assert(!kept.includes(token));

    store = await ServerStore.open(dataDir, [], { players });
    assertEquals(store.teamName(id), "Anna & Erik's team");
    assertEquals(store.teamOfMember("erik.oberg@example.com"), id);
    assertEquals(store.invitationsFor("bo.ek@example.com").map((i) => i.team), [id]);
    // The secret is the same, so the token is too.
    assertEquals(await store.tokenFor(id), token);
    assertEquals(await store.authenticateTeam(token), id);

    // A replaced token stops working, and stays replaced after a reopen.
    const fresh = (await store.replaceToken(id))!;
    assertNotEquals(fresh, token);
    assertEquals(await store.authenticateTeam(token), null);
    store = await ServerStore.open(dataDir, [], { players });
    assertEquals(await store.authenticateTeam(fresh), id);
    assertEquals(await store.authenticateTeam(token), null);

    // Another data directory has another secret, and another token for the same id.
    const otherDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
    try {
      await Deno.copyFile(`${dataDir}/teams.json`, `${otherDir}/teams.json`);
      const other = await ServerStore.open(otherDir, []);
      assertNotEquals(await other.tokenFor(id), fresh);
    } finally {
      await Deno.remove(otherDir, { recursive: true });
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("a team given at startup keeps its given token until it is replaced", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    let store = await ServerStore.open(dataDir, TEAMS);
    const id = (await store.authenticateTeam("tok-gnomads"))!;
    assert(id);
    assertEquals(store.teamName(id), "gnomads");
    assertEquals(await store.tokenFor(id), "tok-gnomads");

    // Given again, it is the same team.
    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(await store.authenticateTeam("tok-gnomads"), id);
    assertEquals(store.liveTeamIds(), [id]);

    // Not given: it is still a team, but the given token is not known.
    store = await ServerStore.open(dataDir, []);
    assertEquals(store.liveTeamIds(), [id]);
    assertEquals(await store.authenticateTeam("tok-gnomads"), null);

    // Replaced: the derived token works, and the given one no longer does.
    store = await ServerStore.open(dataDir, TEAMS);
    const replaced = (await store.replaceToken(id))!;
    assertNotEquals(replaced, "tok-gnomads");
    assertEquals(await store.authenticateTeam("tok-gnomads"), null);
    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(await store.authenticateTeam("tok-gnomads"), null);
    assertEquals(await store.authenticateTeam(replaced), id);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("clans keep their names, versions and status in clans/<id>/meta.json", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    let store = await ServerStore.open(dataDir, TEAMS);
    const team = (await store.authenticateTeam("tok-gnomads"))!;
    const made = await store.createClan(team, "Laundry Lords!", SOURCE, PREFLIGHT, ["model-a"]);
    assert(typeof made === "object");
    const id = made.clan.id;
    assertEquals(made.clan.slug, "laundry-lords");
    assertEquals(made.submission.version, 1);
    assertEquals(await store.createClan(team, "Other", SOURCE, PREFLIGHT, []), "active");
    await store.saveSubmission(id, SOURCE + "// v2\n", PREFLIGHT, ["model-b"]);
    assertEquals(await store.renameClan(id, "Gnome Sweet Gnome"), {
      id,
      name: "Gnome Sweet Gnome",
      slug: "gnome-sweet-gnome",
    });
    const meta = JSON.parse(await Deno.readTextFile(`${dataDir}/clans/${id}/meta.json`));
    assertEquals(meta.oldSlugs, ["laundry-lords"]);
    assertEquals(meta.history.map((v: { models: string[] }) => v.models), [["model-a"], [
      "model-b",
    ]]);

    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(store.activeClanOf(team), {
      id,
      name: "Gnome Sweet Gnome",
      slug: "gnome-sweet-gnome",
    });
    assertEquals(store.findClan("laundry-lords")?.current, false);
    assertEquals(store.findClan("gnome-sweet-gnome")?.current, true);
    assertEquals(store.findClan(id)?.clan.id, id);
    assertEquals(store.clanSubmissions(id)!.active.version, 2);
    assertEquals(await store.readClanSource(id), SOURCE + "// v2\n");
    // The old dashed name stays taken.
    assertEquals(store.slugFree("laundry-lords"), false);

    assert(await store.retireClan(id));
    assertEquals(store.activeClanOf(team), null);
    assertEquals(store.snapshotActiveClans(), []);
    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(store.getClan(id)?.status, "retired");
    assertEquals(store.clansOf(team).map((c) => c.status), ["retired"]);
    assertEquals(await store.createClan(team, "Laundry Lords", SOURCE, PREFLIGHT, []), "taken");
    const second = await store.createClan(team, "Second Wind", SOURCE, PREFLIGHT, []);
    assert(typeof second === "object");
    assertEquals(store.snapshotActiveClans().map((s) => s.clan.id), [second.clan.id]);
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("the last member leaving ends the team and abandons its clan", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    let store = await ServerStore.open(dataDir, []);
    const made = await store.createTeam({ createdBy: "anna@example.com" });
    assert(typeof made === "object");
    const team = made.id;
    const token = (await store.tokenFor(team))!;
    const clan = await store.createClan(team, "Lonely", SOURCE, PREFLIGHT, []);
    assert(typeof clan === "object");
    assertEquals(await store.removeMember(team, "anna@example.com", { allowLast: false }), "last");
    assertEquals(await store.removeMember(team, "anna@example.com", { allowLast: true }), "ended");
    assertEquals(await store.authenticateTeam(token), null);
    assertEquals(store.isLiveTeam(team), false);
    assertEquals(store.teamName(team), "Anna's team");
    store = await ServerStore.open(dataDir, []);
    assertEquals(store.getClan(clan.clan.id)?.status, "abandoned");
    assertEquals(store.rankedClans(), []);
    assertEquals(await store.authenticateTeam(token), null);
    // The person can make a new team.
    assert(typeof await store.createTeam({ createdBy: "anna@example.com" }) === "object");
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("a teams.json that cannot be read stops the store from opening", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    await Deno.writeTextFile(`${dataDir}/teams.json`, "{ not json");
    await assertRejects(() => ServerStore.open(dataDir, []), Error, "teams.json is not valid JSON");
    await Deno.writeTextFile(`${dataDir}/teams.json`, JSON.stringify({ teams: [{ id: 7 }] }));
    await assertRejects(() => ServerStore.open(dataDir, []), Error, "invalid team entry");
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("every team gets colours no live team wears, and keeps them across a reopen", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  const kit = (i: number) => ({ ...DEFAULT_KITS[i] });
  try {
    let store = await ServerStore.open(dataDir, TEAMS);
    const ids: string[] = [store.liveTeamIds()[0]];
    for (const who of ["a", "b", "c"]) {
      const made = await store.createTeam({ createdBy: `${who}@example.com` });
      assert(typeof made === "object");
      ids.push(made.id);
    }
    assertEquals(ids.map((id) => store.kitOf(id)), [kit(0), kit(1), kit(2), kit(3)]);

    // A team that ends frees its colours for the next one.
    assertEquals(await store.removeMember(ids[2], "b@example.com", { allowLast: true }), "ended");
    const next = await store.createTeam({ createdBy: "d@example.com" });
    assert(typeof next === "object");
    assertEquals(store.kitOf(next.id), kit(2));

    // A team picks colours of its own, unless another live team wears them.
    assertEquals(await store.setKit(ids[1], { hat: "neon-pink", tunic: "charcoal" }), "set");
    assertEquals(await store.setKit(ids[3], { hat: "neon-pink", tunic: "charcoal" }), "taken");
    assertEquals(await store.setKit(ids[3], { hat: "neon-pink", tunic: "nope" }), "invalid");
    assertEquals(await store.setKit(ids[2], { hat: "red", tunic: "red" }), "no-team");
    // Its old colours are free again.
    assertEquals(store.kitTaken(kit(1)), false);
    assertEquals(store.kitColoursOf(ids[1])?.tunic, "#3c4049");

    store = await ServerStore.open(dataDir, TEAMS);
    assertEquals(store.kitOf(ids[1]), { hat: "neon-pink", tunic: "charcoal" });
    assertEquals(store.kitOf(ids[3]), kit(3));
    assertEquals(store.kitOf(next.id), kit(2));
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("a team from before kits gets one when the store opens", async () => {
  const dataDir = await Deno.makeTempDir({ prefix: "underpants-store-" });
  try {
    const store = await ServerStore.open(dataDir, []);
    const made = await store.createTeam({ createdBy: "a@example.com" });
    assert(typeof made === "object");
    const doc = JSON.parse(await Deno.readTextFile(`${dataDir}/teams.json`));
    delete doc.teams[0].kit;
    await Deno.writeTextFile(`${dataDir}/teams.json`, JSON.stringify(doc));
    const again = await ServerStore.open(dataDir, []);
    assertEquals(again.kitOf(made.id), { hat: "sky", tunic: "sky" });
    const kept = JSON.parse(await Deno.readTextFile(`${dataDir}/teams.json`));
    assertEquals(kept.teams[0].kit, { hat: "sky", tunic: "sky" });
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
});
