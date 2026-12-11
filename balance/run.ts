// The balance harness: plays many games between chosen clans and reports
// points per clan, per seat and per laundry rule.
//
//   deno task balance [clan ...] [options]
//
// Behind the scenes only. See balance/README.md.

import { configWith, type GameResult, type Job, report } from "./tournament.ts";

const USAGE = `usage: deno task balance [clan ...] [options]

A clan is a name in clans/ or balance/clans/ (without .ts) or a path to a clan file.
Prefix it with fair: (fair:starter) to make it play the same from every seat.
Up to 4 clans; empty seats are filled with the starter clan.

  --games N        games to play (default: 100)
  --start G        the first game number (default: 1000)
  --seed N         base for the games' seeds (default: 1)
  --plain          plain random laundry and maps instead of the hidden pattern
  --plain-laundry  plain laundry only
  --plain-maps     plain maps only
  --no-rotate      keep every clan in its seat (default: turn the seats each game,
                   so every clan plays every seat equally often)
  --giant-value V  what giant underpants are worth (default: 8)
  --helpers H      helpers a carrier needs (default: 2)
  --no-giants      no giant underpants
  --workers N      games played at once (default: CPU count - 1)
  --json FILE      also write every game's result as JSON`;

function fail(message: string): never {
  console.error(message + "\n\n" + USAGE);
  Deno.exit(2);
}

const clanArgs: string[] = [];
const flags = new Map<string, string>();
const args = [...Deno.args];
const SWITCHES = ["--plain", "--plain-laundry", "--plain-maps", "--no-rotate", "--no-giants"];
const VALUED = [
  "--games",
  "--start",
  "--seed",
  "--giant-value",
  "--helpers",
  "--workers",
  "--json",
];
while (args.length) {
  const arg = args.shift()!;
  if (arg === "--help" || arg === "-h") {
    console.log(USAGE);
    Deno.exit(0);
  } else if (SWITCHES.includes(arg)) flags.set(arg, "yes");
  else if (VALUED.includes(arg)) flags.set(arg, args.shift() ?? fail(`${arg} needs a value`));
  else if (arg.startsWith("-")) fail(`unknown option ${arg}`);
  else clanArgs.push(arg);
}
if (clanArgs.length > 4) fail("at most 4 clans");

const number = (flag: string, fallback: number) => {
  const value = flags.has(flag) ? Number(flags.get(flag)) : fallback;
  return Number.isInteger(value) && value >= 0 ? value : fail(`${flag} needs a whole number`);
};

async function resolveClan(arg: string): Promise<string> {
  if (arg.startsWith("fair:")) {
    const url = new URL("./fair.ts", import.meta.url);
    url.searchParams.set("inner", await resolveClan(arg.slice(5)));
    return url.href;
  }
  const candidates = arg.includes("/") || arg.endsWith(".ts")
    ? [new URL(arg, `file://${Deno.cwd()}/`)]
    : [
      new URL(`../clans/${arg}.ts`, import.meta.url),
      new URL(`./clans/${arg}.ts`, import.meta.url),
    ];
  for (const url of candidates) {
    try {
      await Deno.stat(url);
      return url.href;
    } catch { /* try the next */ }
  }
  return fail(`no clan ${arg}`);
}

const specs = [...clanArgs];
while (specs.length < 4) specs.push("starter");
const urls = await Promise.all(specs.map(resolveClan));
// Two seats with the same clan get numbered names, so the report keeps them apart.
const names = specs.map((s, i) => {
  const base = s.replace(/^fair:/, "fair-").replace(/^.*\//, "").replace(/\.ts$/, "");
  return specs.filter((t) => t === s).length > 1
    ? `${base}#${specs.slice(0, i + 1).filter((t) => t === s).length}`
    : base;
});

const games = number("--games", 100);
const start = number("--start", 1000);
const seedBase = number("--seed", 1);
const rotate = !flags.has("--no-rotate");
const plainLaundry = flags.has("--plain") || flags.has("--plain-laundry");
const plainMaps = flags.has("--plain") || flags.has("--plain-maps");
const config = configWith({
  giantValue: flags.has("--giant-value") ? number("--giant-value", 8) : undefined,
  helpers: flags.has("--helpers") ? number("--helpers", 2) : undefined,
  noGiants: flags.has("--no-giants"),
});

const jobs: Job[] = Array.from({ length: games }, (_, i) => {
  // Clan k sits in seat (k + i) % 4 when the seats turn.
  const turn = rotate ? i % 4 : 0;
  const byseat = <T>(list: T[]) => list.map((_, s) => list[(s - turn + 4) % 4]);
  return {
    game: start + i,
    seed: (Math.imul(seedBase, 0x9e3779b1) ^ Math.imul(start + i + 1, 0x85ebca77)) >>> 0,
    clans: byseat(urls),
    names: byseat(names),
    laundry: plainLaundry ? "plain" : "pattern",
    map: plainMaps ? "plain" : "pattern",
    config,
  };
});

const workerCount = Math.max(
  1,
  Math.min(number("--workers", Math.max(1, navigator.hardwareConcurrency - 1)), games),
);
const results: GameResult[] = [];
const started = performance.now();
let next = 0;

await Promise.all(Array.from({ length: workerCount }, () =>
  new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const send = () => {
      if (next >= jobs.length) {
        worker.terminate();
        resolve();
      } else worker.postMessage(jobs[next++]);
    };
    worker.onmessage = (e) => {
      if (e.data.error) {
        worker.terminate();
        reject(new Error(e.data.error));
        return;
      }
      results.push(e.data.result);
      if (results.length % 10 === 0 || results.length === games) {
        Deno.stderr.writeSync(new TextEncoder().encode(`\r${results.length}/${games} games`));
      }
      send();
    };
    worker.onerror = (e) => {
      e.preventDefault();
      reject(new Error(e.message));
    };
    send();
  })));
Deno.stderr.writeSync(
  new TextEncoder().encode(
    `\r${games} games in ${((performance.now() - started) / 1000).toFixed(1)} s\n\n`,
  ),
);

results.sort((a, b) => a.game - b.game);
console.log(report(results));
if (flags.has("--json")) {
  await Deno.writeTextFile(flags.get("--json")!, JSON.stringify(results, null, 1));
}
