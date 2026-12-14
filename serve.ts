// Starts the Underpants Game contestant HTTP server.
//
//   deno task serve [options]
//
// Run with no flags for an instant local sandbox with 4 demo teams, or pass
// --teams <file.json> / --team name:token for a real event. The Containerfile
// starts it with --no-demo-teams, since the demo tokens are in this file.
// Teams can also register themselves while it runs, through POST /api/teams.

import { DEFAULT_BUDGET, DEFAULT_CONFIG } from "./engine/config.ts";
import { createServerHandler } from "./server/http.ts";
import { patternLaundry } from "./engine/pattern/laundry.ts";
import { plainMap, RoundCoordinator } from "./server/rounds.ts";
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
const JOIN_CODE_ENV = "UNDERPANTS_JOIN_CODE";
const SHOW_JOIN_CODE_ENV = "UNDERPANTS_SHOW_JOIN_CODE";
const VIEWER_NEEDS_LOGIN_ENV = "UNDERPANTS_VIEWER_NEEDS_LOGIN";
// The day is planned for 5 to 10 teams, and every team adds a game to each round.
const DEFAULT_MAX_TEAMS = 10;

const USAGE = `usage: deno task serve [options]

  --port N             port to listen on (default: 8080)
  --host ADDR          hostname to bind (default: 127.0.0.1)
  --data DIR           directory for submissions, rounds, replays (default: server-data)
  --teams FILE         JSON file of teams: [{"name":"...","token":"..."}] or {"name":"token"}
  --team NAME:TOKEN    register one team (may be repeated)
  --interval SEC       seconds between rounds; 0 disables auto rounds (default: 60)
  --parallel N         games played side by side per round (default: 2)
  --window N           rounds counted on the rolling ladder (default: 5)
  --retain N           rounds whose archive, replays and feedback are kept (default: ${DEFAULT_RETAIN_ROUNDS})
  --backlog N          games played by house clans on first start (default: 8, 0 for none)
  --carry-cap N        how many underpants one gnome can carry (default: ${DEFAULT_CONFIG.carryCap})
  --seed N             base seed for maps and matchmaking (default: random)
  --admin-token TOK    enable POST /api/admin/{round,freeze,teams}
  --max-teams N        teams the server holds before it turns self-registration away (default: ${DEFAULT_MAX_TEAMS})
  --join-code CODE     a code a team must send to register itself (default: none)
  --no-self-registration  teams cannot register themselves through POST /api/teams
  --no-demo-teams      start with no teams when none are given, and let them register
  --show-join-code     show the join code on the welcome page to logged-in people (default: off);
                       only behind a login proxy, see below
  --viewer-needs-login  serve a game's viewer stream (/games/:id/events) only to logged-in
                       people and the admin token (default: off); only behind a login proxy,
                       see below
  --run-first          play round 1 immediately on startup
  -h, --help           show this help

If neither --teams nor --team is passed, 4 demo teams are created automatically,
unless --no-demo-teams is set. Their tokens are public, so never serve them on a
public address.

The admin token can also come from the environment, as ${ADMIN_TOKEN_ENV}, which
keeps it out of the process list. --admin-token wins when both are set.
The join code can come from ${JOIN_CODE_ENV} in the same way.

--show-join-code shows the join code on /welcome to any request that carries an
X-Auth-Request-Email header. The server cannot tell a real login's header from one
a client made up, so turn it on only behind a proxy that requires a login for
/welcome, sets that header itself and removes any value the client sent. Without
such a proxy it hands the code to anyone. ${SHOW_JOIN_CODE_ENV}=1 or =true also
turns it on; 0, false, empty or unset leave it off, and any other value stops
the server.

--viewer-needs-login answers /games/:id/events, the stream behind the browser
viewer, only to a request with an X-Auth-Request-Email header or the admin token.
Every clan's moves are in that stream, and the teams' agents are to get only
their own clan's. It keeps agents out only behind a proxy that requires a login
for /games/, sets that header itself and removes any value the client sent.
Without the proxy, no browser sends the header and the viewer shows nothing.
${VIEWER_NEEDS_LOGIN_ENV} takes the same values as ${SHOW_JOIN_CODE_ENV}.`;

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
let windowRounds = 5;
let retainRounds = DEFAULT_RETAIN_ROUNDS;
let backlogGames = 8;
let carryCap = DEFAULT_CONFIG.carryCap;
let seedBase = Math.floor(Math.random() * 1_000_000) + 1;
let adminToken: string | undefined;
let selfRegistration = true;
let maxTeams = DEFAULT_MAX_TEAMS;
let joinCode: string | undefined;
let showJoinCode: boolean | undefined;
let viewerNeedsLogin: boolean | undefined;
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
  } else if (arg === "--max-teams") {
    maxTeams = Math.floor(num("--max-teams"));
    if (maxTeams < 1) fail("--max-teams must be at least 1");
  } else if (arg === "--join-code") {
    joinCode = next();
  } else if (arg === "--show-join-code") {
    showJoinCode = true;
  } else if (arg === "--viewer-needs-login") {
    viewerNeedsLogin = true;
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
joinCode ??= Deno.env.get(JOIN_CODE_ENV) || undefined;
Deno.env.delete(JOIN_CODE_ENV);
/** An on/off setting from the environment: 1 or true, or 0, false, empty or unset. */
function envSwitch(name: string): boolean {
  const raw = Deno.env.get(name) ?? "";
  Deno.env.delete(name);
  if (raw === "1" || raw === "true") return true;
  if (raw === "" || raw === "0" || raw === "false") return false;
  fail(`${name} must be 1, true, 0 or false, got "${raw}"`);
}
const showJoinCodeEnv = envSwitch(SHOW_JOIN_CODE_ENV);
showJoinCode ??= showJoinCodeEnv;
const viewerNeedsLoginEnv = envSwitch(VIEWER_NEEDS_LOGIN_ENV);
viewerNeedsLogin ??= viewerNeedsLoginEnv;

const config = { ...DEFAULT_CONFIG, carryCap };
const budget = DEFAULT_BUDGET;
const store = await ServerStore.open(dataDir, teams, STARTER, { retainRounds });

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
  onRoundComplete(round) {
    const leader = round.teams.find((t) => !t.isReference) ?? round.teams[0];
    const leadText = leader ? `${leader.team} (${leader.points} pts)` : "none";
    console.log(
      `[round ${round.round}] ${round.games.length} games in ${
        (round.durationMs / 1000).toFixed(1)
      }s — leader: ${leadText}, featured: ${round.featuredGameId}`,
    );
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
  selfRegistration: selfRegistration ? { maxTeams, joinCode } : undefined,
  signal: stop.signal,
  showJoinCode,
  viewerNeedsLogin,
});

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
      console.log(
        `  welcome:  ${base}/welcome${
          showJoinCode && joinCode ? " (shows the join code to logged-in people)" : ""
        }`,
      );
      console.log(`  api:      ${base}/api`);
      if (viewerNeedsLogin) {
        console.log("  viewer:   only for logged-in people and the admin token");
      }
      console.log(`  data dir: ${dataDir}`);
      console.log(
        `  rounds:   ${
          intervalSec > 0 ? `every ${intervalSec}s` : "manual only"
        } (parallel=${parallel}, window=${windowRounds}, retain=${retainRounds}, carryCap=${config.carryCap})`,
      );
      if (usingDemoTeams) {
        console.log("  demo teams:");
        for (const t of teams) console.log(`    - ${t.name}  (token: ${t.token})`);
      } else if (store.teamNames().length > 0) {
        console.log(`  teams:    ${store.teamNames().join(", ")}`);
      } else if (selfRegistration) {
        console.log("  teams:    none yet (they register with POST /api/teams)");
      } else {
        console.log(
          adminToken
            ? "  teams:    none yet (add them with POST /api/admin/teams)"
            : "  teams:    none, and no admin token to add any with",
        );
      }
      console.log(
        selfRegistration
          ? `  register: open, POST /api/teams (up to ${maxTeams} teams, ${
            joinCode ? "join code needed" : "no join code"
          })`
          : "  register: closed (teams come from startup and the admin API)",
      );
      if (adminToken) console.log("  admin:    enabled (POST /api/admin/round|freeze|teams)");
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

if (!store.hasBacklog && backlogGames > 0) {
  console.log(`Playing the backlog: ${backlogGames} games between house clans...`);
}
await coordinator.ensureBacklog();
if (runFirst) {
  await coordinator.runRoundNow();
}
coordinator.startScheduler();

await server.finished;
