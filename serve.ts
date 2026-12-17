// Starts the Underpants Game contestant HTTP server.
//
//   deno task serve [options]
//
// Run with no flags for an instant local sandbox with 4 demo teams, each of
// which creates its clan through the API when the server starts. For the event
// it runs with --behind-proxy behind the login proxy, where people create their
// teams on the Your Team page. Without the proxy, teams register through
// POST /api/teams. The Containerfile starts it with --no-demo-teams, since the
// demo tokens are in this file.

import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "./engine/config.ts";
import { createServerHandler } from "./server/http.ts";
import { patternLaundry } from "./engine/pattern/laundry.ts";
import { plainMap, RoundCoordinator } from "./server/rounds.ts";
import { phaseStatus } from "./server/phase.ts";
import { normalizeEmail, Players } from "./server/players.ts";
import { DEFAULT_RETAIN_ROUNDS, ServerStore } from "./server/store.ts";
import type { TeamConfig } from "./server/types.ts";

const STARTER = new URL("./clans/starter.ts", import.meta.url).pathname;
const REFERENCES = [
  { name: "house-starter", file: STARTER },
  { name: "house-fighter", file: new URL("./clans/fighter.ts", import.meta.url).pathname },
  { name: "house-insular", file: new URL("./clans/insular.ts", import.meta.url).pathname },
];

/** House clans with clearly different styles for the backlog: one fights, one collects, one shuns contact, one stays home. */
const BACKLOG_CLANS = [
  { name: "house-fighter", file: new URL("./clans/fighter.ts", import.meta.url).pathname },
  { name: "house-starter", file: STARTER },
  { name: "house-insular", file: new URL("./clans/insular.ts", import.meta.url).pathname },
  { name: "house-idle", file: new URL("./clans/idle.ts", import.meta.url).pathname },
];

// Where laundry appears: the server's own laundry, which follows the game number
// (docs/pattern-laundry.md). `PLAIN_LAUNDRY` gives the random laundry of local
// games instead. Maps are random from each game's seed.
const LAUNDRY = { kind: "pattern", make: patternLaundry } as const;
const MAP = plainMap;

const DEMO_TEAMS: TeamConfig[] = [
  { name: "gnomads", token: "dev-gnomads" },
  { name: "burrow-bandits", token: "dev-burrow-bandits" },
  { name: "laundry-lords", token: "dev-laundry-lords" },
  { name: "stash-goblins", token: "dev-stash-goblins" },
];

const ADMIN_TOKEN_ENV = "UNDERPANTS_ADMIN_TOKEN";
const BEHIND_PROXY_ENV = "UNDERPANTS_BEHIND_PROXY";
const ADMIN_EMAILS_ENV = "UNDERPANTS_ADMIN_EMAILS";

const USAGE = `usage: deno task serve [options]

  --port N             port to listen on (default: 8080)
  --host ADDR          hostname to bind (default: 127.0.0.1)
  --data DIR           directory for submissions, rounds, replays (default: server-data)
  --teams FILE         JSON file of teams: [{"name":"...","token":"..."}] or {"name":"token"}
  --team NAME:TOKEN    register one team (may be repeated)
  --interval SEC       seconds between rounds; 0 disables auto rounds (default: 60)
  --parallel N         games played side by side per round (default: 2)
  --practice N         practice games played side by side between rounds; 0 turns them off (default: 1)
  --window N           rounds counted on the rolling rankings (default: 5)
  --retain N           rounds whose archive, replays and feedback are kept (default: ${DEFAULT_RETAIN_ROUNDS})
  --backlog N          games played by house clans on first start (default: 8, 0 for none)
  --carry-cap N        how many underpants one gnome can carry (default: ${DEFAULT_CONFIG.carryCap})
  --seed N             base seed for maps and matchmaking (default: random)
  --admin-token TOK    enable the admin API: POST /api/admin/{round,phase,teams}, and more;
                       without the login proxy it also opens the admin page, /admin
  --admin-email ADDR   behind the login proxy: the organizer's login email, which the admin
                       page, /admin, answers to (may be repeated)
  --players FILE       the list of people, a name,email CSV (default: players.csv in the data
                       directory, if it is there)
  --behind-proxy       the server runs behind the login proxy: people create teams on the Your
                       Team page and see their team's token there (default: off); see below
  --no-self-registration  without the proxy: teams cannot register themselves (POST /api/teams)
  --no-demo-teams      start with no teams when none are given
  --run-first          play round 1 immediately on startup
  -h, --help           show this help

If neither --teams nor --team is passed, 4 demo teams are created automatically,
unless --no-demo-teams is set, and each creates its clan with the starter clan.
Their tokens are public, so never serve them on a public address.

The admin token can also come from the environment, as ${ADMIN_TOKEN_ENV}, which
keeps it out of the process list. --admin-token wins when both are set.

The organizer's login email can come from the environment too, as
${ADMIN_EMAILS_ENV}, several with commas between them, which keeps it out of
scripts that are checked in. Those given with --admin-email are added to it.

--behind-proxy trusts the X-Auth-Request-Email header: it decides who is on
which team, and shows them the team's token. The server cannot tell a real
login's header from one a client made up, so turn it on only behind a proxy
that requires a login for every page, sets that header itself and removes any
value the client sent, and make sure nothing reaches the server's port around
the proxy: bind it where only the proxy can reach it. With it on, POST /api/teams
is off. ${BEHIND_PROXY_ENV}=1 or =true also turns it on; 0, false, empty or
unset leave it off, and any other value stops the server.`;

function fail(message: string): never {
  console.error(message + "\n\n" + USAGE);
  Deno.exit(2);
}

async function loadTeamsFile(path: string): Promise<TeamConfig[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(await Deno.readTextFile(path));
  } catch (e) {
    fail(`could not read teams file ${path}: ${e}`);
  }
  if (Array.isArray(raw)) {
    return raw.map((entry) => {
      if (
        typeof entry !== "object" || entry === null ||
        typeof (entry as { name?: unknown }).name !== "string" ||
        typeof (entry as { token?: unknown }).token !== "string"
      ) {
        fail(`invalid team entry in ${path}: expected {"name": "...", "token": "..."}`);
      }
      return { name: (entry as TeamConfig).name, token: (entry as TeamConfig).token };
    });
  }
  if (typeof raw === "object" && raw !== null) {
    return Object.entries(raw as Record<string, unknown>).map(([name, token]) => {
      if (typeof token !== "string") fail(`token for team "${name}" in ${path} must be a string`);
      return { name, token };
    });
  }
  fail(`teams file ${path} must be a JSON array or object`);
}

let port = 8080;
let hostname = "127.0.0.1";
let dataDir = "server-data";
let intervalSec = 60;
let parallel = 2;
let practiceParallel = 1;
let windowRounds = 5;
let retainRounds = DEFAULT_RETAIN_ROUNDS;
let backlogGames = 8;
let carryCap = DEFAULT_CONFIG.carryCap;
let seedBase = Math.floor(Math.random() * 1_000_000) + 1;
let adminToken: string | undefined;
const adminEmails: string[] = [];
let selfRegistration = true;
let behindProxy: boolean | undefined;
let playersFile: string | undefined;
let demoTeams = true;
let runFirst = false;
const teamFiles: string[] = [];
const cliTeams: TeamConfig[] = [];

const args = [...Deno.args];
while (args.length) {
  const arg = args.shift()!;
  const next = () => args.shift() ?? fail(`${arg} needs a value`);
  const num = (label: string) => {
    const v = Number(next());
    if (!Number.isFinite(v) || v < 0) fail(`${label} needs a non-negative number`);
    return v;
  };
  if (arg === "--help" || arg === "-h") {
    console.log(USAGE);
    Deno.exit(0);
  } else if (arg === "--port") {
    port = Math.floor(num("--port"));
  } else if (arg === "--host") {
    hostname = next();
  } else if (arg === "--data") {
    dataDir = next();
  } else if (arg === "--teams") {
    teamFiles.push(next());
  } else if (arg === "--team") {
    const entry = next();
    const colon = entry.indexOf(":");
    if (colon <= 0 || colon === entry.length - 1) {
      fail(`--team expects NAME:TOKEN, got "${entry}"`);
    }
    cliTeams.push({ name: entry.slice(0, colon), token: entry.slice(colon + 1) });
  } else if (arg === "--interval") {
    intervalSec = num("--interval");
  } else if (arg === "--parallel") {
    parallel = Math.max(1, Math.floor(num("--parallel")));
  } else if (arg === "--practice") {
    practiceParallel = Math.floor(num("--practice"));
  } else if (arg === "--window") {
    windowRounds = Math.max(1, Math.floor(num("--window")));
  } else if (arg === "--retain") {
    retainRounds = Math.max(1, Math.floor(num("--retain")));
  } else if (arg === "--backlog") {
    backlogGames = Math.floor(num("--backlog"));
  } else if (arg === "--carry-cap") {
    carryCap = Math.floor(num("--carry-cap"));
    if (carryCap < 1) fail("--carry-cap must be at least 1");
  } else if (arg === "--seed") {
    seedBase = Math.floor(num("--seed"));
  } else if (arg === "--admin-token") {
    adminToken = next();
  } else if (arg === "--admin-email") {
    adminEmails.push(next());
  } else if (arg === "--players") {
    playersFile = next();
  } else if (arg === "--behind-proxy") {
    behindProxy = true;
  } else if (arg === "--no-self-registration") {
    selfRegistration = false;
  } else if (arg === "--no-demo-teams") {
    demoTeams = false;
  } else if (arg === "--run-first") {
    runFirst = true;
  } else {
    fail(`unknown option ${arg}`);
  }
}

let teams: TeamConfig[] = [];
for (const file of teamFiles) {
  teams.push(...await loadTeamsFile(file));
}
teams.push(...cliTeams);
const usingDemoTeams = teams.length === 0 && demoTeams;
if (usingDemoTeams) {
  teams = DEMO_TEAMS;
}

// An empty variable counts as unset. The variables are then removed, so that
// the clan processes do not inherit them.
adminToken ??= Deno.env.get(ADMIN_TOKEN_ENV) || undefined;
Deno.env.delete(ADMIN_TOKEN_ENV);
adminEmails.push(
  ...(Deno.env.get(ADMIN_EMAILS_ENV) ?? "").split(",").map((email) => email.trim()).filter(
    (email) => email !== "",
  ),
);
Deno.env.delete(ADMIN_EMAILS_ENV);
for (const email of adminEmails) {
  if (normalizeEmail(email) === null) fail(`"${email}" is not an email address`);
}
if (behindProxy === undefined) {
  const raw = Deno.env.get(BEHIND_PROXY_ENV) ?? "";
  if (raw === "1" || raw === "true") behindProxy = true;
  else if (raw === "" || raw === "0" || raw === "false") behindProxy = false;
  else fail(`${BEHIND_PROXY_ENV} must be 1, true, 0 or false, got "${raw}"`);
}
Deno.env.delete(BEHIND_PROXY_ENV);

// The list of people: named, or players.csv in the data directory if it is
// there. A list that cannot be read stops the server.
let players = new Players();
const defaultPlayers = `${dataDir}/players.csv`;
let playersPath = playersFile;
if (playersPath === undefined) {
  try {
    await Deno.stat(defaultPlayers);
    playersPath = defaultPlayers;
  } catch {
    // No list: the server runs without one.
  }
}
if (playersPath !== undefined) {
  try {
    players = await Players.load(playersPath);
  } catch (e) {
    fail(`could not read the list of people ${playersPath}: ${(e as Error).message}`);
  }
}

const config = { ...DEFAULT_CONFIG, carryCap };
const budget = DEFAULT_BUDGET;
const store = await ServerStore.open(dataDir, teams, { retainRounds, players });

const coordinator = new RoundCoordinator({
  store,
  config,
  budget,
  references: REFERENCES,
  parallel,
  intervalMs: Math.round(intervalSec * 1000),
  seedBase,
  laundry: LAUNDRY,
  map: MAP,
  backlog: { games: backlogGames, clans: BACKLOG_CLANS },
  practice: { parallel: practiceParallel, rival: REFERENCES[0] },
  onRoundComplete(round) {
    const leader = round.clans.find((t) => !t.isReference) ?? round.clans[0];
    const leadText = leader ? `${leader.name} (${leader.points} pts)` : "none";
    console.log(
      `[round ${round.round}] ${round.games.length} games in ${
        (round.durationMs / 1000).toFixed(1)
      }s — leader: ${leadText}, featured: ${round.featuredGameId}`,
    );
  },
  onPhaseChange(event, before) {
    console.log(`[phase] ${before} -> ${event.phase}: ${phaseStatus(event).phaseNote}`);
  },
  onError(err) {
    console.error("[scheduler error]", err);
  },
});

const stop = new AbortController();
const handler = createServerHandler({
  store,
  coordinator,
  config,
  budget,
  windowRounds,
  adminToken,
  adminEmails,
  intervalMs: Math.round(intervalSec * 1000),
  behindProxy,
  selfRegistration,
  signal: stop.signal,
});

/**
 * The demo teams create their clans through the API, like every team, the
 * first time the server starts with them: each named after its team, with the
 * starter clan.
 */
async function createDemoClans(base: string): Promise<void> {
  const source = await Deno.readTextFile(STARTER);
  for (const team of teams) {
    const res = await handler(
      new Request(`${base}/api/clan`, {
        method: "POST",
        headers: { authorization: `Bearer ${team.token}`, "content-type": "application/json" },
        body: JSON.stringify({ name: team.name, source, models: [] }),
      }),
    );
    // 409: it has its clan from an earlier start. 423: the clans were frozen then.
    if (res.status !== 201 && res.status !== 409 && res.status !== 423) {
      console.error(`  demo team ${team.name} could not create its clan: ${await res.text()}`);
    } else {
      await res.body?.cancel();
    }
  }
}

const server = Deno.serve(
  {
    port,
    hostname,
    signal: stop.signal,
    onListen(addr) {
      const base = `http://${addr.hostname}:${addr.port}`;
      console.log(`Underpants Game server listening at ${base}`);
      console.log(`  root:     ${base}/`);
      console.log(`  lobby:    ${base}/live`);
      console.log(`  welcome:  ${base}/welcome`);
      console.log(`  team:     ${base}/team`);
      console.log(`  api:      ${base}/api`);
      console.log(`  data dir: ${dataDir}`);
      console.log(
        `  rounds:   ${
          intervalSec > 0 ? `every ${intervalSec}s` : "manual only"
        } (parallel=${parallel}, window=${windowRounds}, retain=${retainRounds}, carryCap=${config.carryCap})`,
      );
      console.log(
        `  practice: ${
          practiceParallel > 0
            ? `POST /api/practice, ${practiceParallel} at a time, between rounds`
            : "off"
        }`,
      );
      console.log(`  phase:    ${coordinator.phase}`);
      if (usingDemoTeams) {
        console.log("  demo teams:");
        for (const t of teams) console.log(`    - ${t.name}  (token: ${t.token})`);
      } else if (store.liveTeamIds().length > 0) {
        console.log(
          `  teams:    ${store.liveTeamIds().map((id) => store.teamName(id)).join(", ")}`,
        );
      } else {
        console.log("  teams:    none yet");
      }
      console.log(
        behindProxy
          ? "  teams:    made on the Your Team page, behind the login proxy (POST /api/teams is off)"
          : selfRegistration
          ? "  teams:    register with POST /api/teams (no login proxy)"
          : "  teams:    from startup and the admin API only",
      );
      console.log(
        `  people:   ${
          playersPath ? `${players.size} on the list from ${playersPath}` : "no list of people"
        }`,
      );
      if (behindProxy && (hostname === "0.0.0.0" || hostname === "::")) {
        console.log(
          "  warning:  listening on every address while trusting the login header: make sure only the proxy reaches this port",
        );
      }
      if (adminToken) console.log("  admin:    enabled (POST /api/admin/round|phase|teams)");
      console.log(
        behindProxy
          ? adminEmails.length > 0
            ? `  admin page: ${base}/admin, for ${adminEmails.length} login${
              adminEmails.length === 1 ? "" : "s"
            }`
            : "  admin page: off (no --admin-email)"
          : adminToken
          ? `  admin page: ${base}/admin, with the admin token`
          : "  admin page: off (no --admin-token)",
      );
      console.log("Press Ctrl-C to stop.");
    },
  },
  handler,
);

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\nShutting down gnomes cleanly...");
  stop.abort();
  await coordinator.stop();
  await server.finished;
};

Deno.addSignalListener("SIGINT", shutdown);
Deno.addSignalListener("SIGTERM", shutdown);

if (usingDemoTeams) {
  await createDemoClans(`http://${hostname}:${port}`);
}
if (!store.hasBacklog && backlogGames > 0) {
  console.log(`Playing the backlog: ${backlogGames} games between house clans...`);
}
await coordinator.ensureBacklog();
if (runFirst) {
  await coordinator.runRoundNow();
}
coordinator.startScheduler();

await server.finished;
