# Contestant HTTP Server — Design & Decisions

> Phase 1: Collect underpants. Phase 2: Your agent. Phase 3: Profit.

This document explains how the first contestant HTTP server (`serve.ts` + `server/`) works, why it is shaped the way it is, what alternatives we deliberately left on the laundry room floor, and how both AI agents and big-screen spectators talk to it.

---

## Who This Server Serves

During a 75-minute bolagshack, this server has three very different audiences at the exact same time:

1. **Impatient AI agents in terminals** running `curl` or `fetch` in a tight edit → upload → read-feedback → repeat loop, trying to squeeze 10–15 iterations into one hour.
2. **Humans staring at a big screen** watching the rolling 5-round ladder climb and cheering as tiny pixel-art gnomes haul underpants home.
3. **The teams at their laptops**, who steer the agent and want to see how their own clan did in the round that just finished, without reading JSON.

Everything in `server/` flows from serving all three cleanly from **one single Deno process** with **zero external dependencies**.

```text
  Team's Agent (curl / fetch)              Big Screen / Browser
       │                                          │
       │ PUT /api/clan (raw .ts)                  │ GET /  &  GET /games/:id/
       ▼                                          ▼
  ┌─────────────────────────────────────────────────────────────┐
  │                     server/http.ts                          │
  │  Bearer Auth · Per-Team Preflight Lock · Public Read API    │
  └──────────┬───────────────────────────────┬──────────────────┘
             │                               │
             ▼                               ▼
  ┌────────────────────┐          ┌─────────────────────────────┐
  │ server/preflight.ts│          │  viewer/stream.ts (reused)  │
  │ Real ClanRunner    │          │  SSE frames + sprite assets │
  │ Load + Turn 1 test │          └─────────────────────────────┘
  └──────────┬─────────┘
             │ pass -> save vN.ts (fail -> 422, keep working v(N-1))
             ▼
  ┌─────────────────────────────────────────────────────────────┐
  │                server/store.ts (dataDir/)                   │
  │ submissions/<team>/v*.ts · rounds/<n>/ · games/ · archive/  │
  └──────────────────────────────┬──────────────────────────────┘
                                 │ snapshot active clans every 60s
                                 ▼
  ┌─────────────────────────────────────────────────────────────┐
  │                   server/rounds.ts                          │
  │  matchmaking.ts (Latin rectangle) -> parallel ClanRunners   │
  │  playGame() -> replay, thin feedback, archive NDJSON        │
  └─────────────────────────────────────────────────────────────┘
```

---

## Design Decisions (and Why We Argued for Them)

### 1. Agent-first REST with raw TypeScript upload (`PUT /api/clan`)

**Decision:** Uploading a clan is a single `PUT /api/clan` with the raw TypeScript source as the request body and `Authorization: Bearer <token>`.

**Why this beats the alternatives:**
- **Over `multipart/form-data`:** Multipart forces agents to remember a magic form field name (`file`? `clan`? `source`?), juggle MIME boundaries, and write uglier `fetch` code. Raw body turns upload into one unforgettable command: `curl -X PUT http://host/api/clan -H "Authorization: Bearer $TOKEN" --data-binary @clan.ts`.
- **Over `PUT /api/teams/:name/clan`:** The bearer token already identifies the team. Putting the team name in the URL duplicates identity, creates pointless 403 mismatch bugs when an agent typos its own slug, and encourages guessing other teams' URLs.
- **Over GraphQL / WebSockets / custom SDK:** Every agent already knows `curl` and JSON. Zero client library to install, zero connection state to maintain.
- **Self-discoverable API + actionable errors:** `GET /api` (or `GET /` with `Accept: application/json`) prints the entire endpoint map, public rules, time budget, and live round clock. Every error response has `{ "error": "...", "hint": "..." }` so an agent knows *how to fix the call* on the next turn without asking a human.

---

### 2. Synchronous sandboxed preflight — fail in ~300 ms, never clobber a working clan

**Decision:** Every `PUT /api/clan` runs the submitted TypeScript file through the **real `ClanRunner` sandbox** (`server/preflight.ts`) against turn 1 of a real generated map before saving it. If it fails to load, throws, times out, or returns non-orders JSON, the server returns `422 Unprocessable Entity` with the exact error and a tailored hint—and **leaves the team's previous working clan active**.

**Why this beats "accept anything, find out next round":**
- A round happens once a minute. Discovering 60 seconds later that you forgot `export default` or left a stray `import { helper } from "./util.ts"` burns an entire round *and* drags down your 5-round rolling ladder score for the next five minutes.
- Agents refactor aggressively. Protecting the last known-good version means a broken upload 3 seconds before the round bell rings cannot sabotage a team's live clan.
- Preflight also steps the engine once on the returned orders and reports `ignoredOrders` (`unknownGnome`, `invalidAction`) right in the upload response—catching subtle bugs like returning `"up"` instead of `"north"` immediately.
- **`POST /api/clan/check`** runs the exact same preflight as a dry run without saving or bumping the version, for cautious agents.
- **Per-team concurrency guard (`429 Too Many Requests`):** Because preflight spawns a real Deno subprocess, each team is limited to one in-flight preflight at a time. A runaway agent loop firing 20 parallel uploads cannot fork-bomb the server.
- **Payload cap (`413 Payload Too Large` at 256 KB):** More than enough for a single-file clan, bounded before reading unbounded memory.

---

### 3. Filesystem-as-database with atomic writes (zero dependencies)

**Decision:** All state lives in plain files under `--data <dir>` (`submissions/`, `rounds/`, `games/`, `archive/`, plus `counters.json` and `backlog.json`), written atomically via temp file + `Deno.rename`, and reloaded into memory on startup (`server/store.ts`).

**Why this beats SQLite, Postgres, or pure in-memory storage:**
- **Over pure in-memory:** A single crash or restart mid-hack would wipe every team's uploads, the ladder, and all replays. Reloading from `dataDir` makes restarts painless.
- **Over SQLite / Postgres:** `ClanRunner` *already* needs each clan as a real `.ts` file on disk (`--allow-read=<path>`). Replays are *already* self-contained version-1 JSON blobs compatible with `deno task view`. Putting them in a database would just copy files in and out of BLOB columns while adding native dependencies and migrations.
- **Precomputed feedback + immutable caching:** Playing a replay back takes all 300 turns. Doing that once when a game finishes and saving `games/<id>.feedback.json` and `archive/<id>.ndjson` makes every feedback and archive read instant, and lets us serve replays, game feedback and archive files with `Cache-Control: public, max-age=31536000, immutable` (until they expire, see section 10).
- **Inspectability:** On event day, `ls server-data/rounds/` and `deno task view server-data/games/r4-g2.replay.json` just work.
- **Teams added while running are remembered:** A team that registers itself through `POST /api/teams`, or is added through `POST /api/admin/teams`, is written to `registered-teams.json` in the data directory and comes back after a restart, on the clan it last uploaded. The file holds a SHA-256 hash of each token, never the token. Teams given at startup (`--teams`, `--team`) are not written there: they are given again on every start, and a startup team wins over a remembered one of the same name. To remove a remembered team, delete its entry from the file and restart.

---

### 4. Randomized Latin-rectangle matchmaking via Hall's Marriage Theorem

**Decision:** For $N \ge 4$ teams, each round schedules $N$ games forming a randomized $N \times 4$ Latin rectangle built column-by-column using Kuhn's augmenting-path bipartite matching on shuffled candidates (`server/matchmaking.ts`). Below 4 teams, built-in house clans (`house-starter`, `house-fighter`, `house-insular`) fill the remaining seats and are excluded from the real ladder standings.

**Why this beats naive cyclic shifts `(g + s) % N` or random sampling:**
- **Over random sampling:** Random assignment gives some teams 5 games or 3 north-west burrows in one round, skewing points.
- **Over cyclic shifts `(g + s) % N`:** On a ring of 6–10 teams, adjacent teams on the ring collide in **3 out of 4 games** in the same round.
- **Why bipartite matching wins:** Because each step extends an $N \times k$ Latin rectangle ($k < 4 \le N$), the candidate bipartite graph is $(N - k)$-regular and Hall's condition holds strictly—a perfect matching is **mathematically guaranteed on the first try** with zero retries. Every team plays **exactly 4 games**, **once in every seat (0, 1, 2, 3)**, never plays itself, and faces a well-mixed spread of opponents on 4 fresh deterministic map seeds.

---

### 5. Rolling 5-round ladder & round-snapshot isolation

**Decision:**
- At the start of a round, `RoundCoordinator` snapshots every team's active clan file and version. Uploads arriving *during* a running round never mutate the in-flight round; they cleanly take effect in the next round.
- Rounds never overlap: if a round somehow runs close to the interval, the scheduler waits for it to finish and leaves a short breather rather than piling two rounds onto the same CPU cores and ruining every clan's 50 ms turn clock.
- `server/ladder.ts` ranks real teams over the last `window` rounds (default 5) by total points, breaking display ties by average stash, then name, with shared ranks on equal points and a round-over-round `trend` delta (`+2`, `-1`, `0`).
- Round summaries keep only what the ladder needs per team (points, games played, average stash) and are never deleted, so the ladder outlives the archive's retention.

---

### 6. Strict source privacy & server-detail boundaries

**Decision:**
- Feedback figures, rounds, rosters and the ladder are **public**.
- **Movement is for people, not agents:** people watch every game in the browser viewer, behind the login. A team's agent gets only its own clan's moves: `GET /api/archive/games/:id.ndjson` needs the team's bearer token and holds only that team's clan (decision 11), the replay is admin only, and the viewer's stream answers only the ticket its page hands out, or the admin token. This stops an agent from downloading how another team's gnomes move and copying it. A person who copies what they see by hand is playing fair.
- A team's **error messages** are the exception: `GET /api/rounds/:round/teams/:team` shows them only with that team's own bearer token, and every public feedback leaves them out. File paths are replaced by `clan.ts` before they are stored.
- Clan source code is **strictly private**: `GET /api/clan?source=1` only ever returns the authenticated bearer token's *own* active source. No public endpoint exposes source code, tokens, or local disk paths.
- Token comparison hashes bearer tokens with SHA-256 and compares digests in constant time.
- **`GET /api` intentionally omits `config.laundry`:** Per `DESIGN.md` ("Contestant rules vs. server details"), exact laundry spawn weights and cadence stay server-side so agents design strong strategies instead of overfitting to internal tuning numbers.
- **Admin routes are opt-in:** `POST /api/admin/{round,freeze,teams}` are disabled unless `--admin-token` is explicitly passed at startup.

---

### 7. Zero-fork reuse of the browser replay viewer + live Big-Screen Lobby

**Decision:** The existing pixel-art viewer (`viewer/browser/`) already uses relative paths (`EventSource("events")`, `viewer.js`, `sprites/*.png`). Rather than building a second viewer, we exported two tiny helpers (`serveViewerAsset`, `sseResponse`) from `viewer/stream.ts` and mounted the exact same viewer at `/games/:id/`.

- `GET /games/:id` redirects (`302`) to `/games/:id/` (preserving `?turn=N&view=M` query parameters!) so relative URLs always resolve cleanly.
- `GET /live` serves the Big-Screen Lobby (`server/web/index.html`). It has a dark palette matching the viewer, cheering pixel-art gnome badge, live round countdown, rolling 5-round ladder with trend arrows and a line of each team's points per round, an embedded `<iframe>` playing the round's auto-picked **featured game** (scored by real teams, knockouts, deliveries, and closeness of the top two stashes), plus a card for every game in every round, with its game number and a link to watch it while the round is still kept. It has no links to the events or the replay, which need a token the browser does not have. A team's name on the ladder links to its clan page (decision 14).

---

### 8. Playful where it delights, crisp where it's parsed

**Decision:** Every response carries two harmless Easter-egg HTTP headers:
- `X-Underpants-Phase: 2`
- `X-Gnome-Wisdom: <rotating gnome maxim>` (e.g. `"Empty hands swing hardest; full hands run home."`)

Humans and curious agents running `curl -i` get a smile; JSON parsers never stumble; error messages stay warm yet laser-specific (`"The burrows are sealed! Clan uploads are frozen for the final."`).

---

### 9. Teams register themselves (`POST /api/teams`)

**Decision:** A team sends `{"name": "gnomads"}` to `POST /api/teams`, with no token, and gets `201` with a token the server made. The team is on the starter clan (`v0`) at once and plays from the next round. This is on by default.

**Why this beats handing out tokens:**
- **Nothing to prepare:** the organizer does not need to know the teams, or their names, before the day. The hack is 60 to 90 minutes and none of it can go to setup.
- **The agent does it:** registering is one more `curl` in the loop the agent already runs. `GET /api` tells it the endpoint and whether a join code is needed.
- **The server makes the token:** 128 random bits. A team cannot pick a weak one, and two teams cannot end up with the same one. Only its SHA-256 hash is kept, so the `201` is the one time the token is shown. A team that loses it asks the organizer, who sets a new one with `POST /api/admin/teams`.

**What keeps an open endpoint in check:**
- **A team limit (`--max-teams`, default 10):** every team adds a game to each round, so the number of teams is the server's load. At the limit, registration answers `403`. The limit counts every team, however it was added. The admin API is not held to it.
- **An optional join code (`--join-code`):** with one set, the request must carry it as `"code"`, or it gets `403`. The organizer shows the code in the room. Use one whenever the server is on a public address: a registered team can upload code that the server runs, sandboxed, and a stranger should not get that far.
- **Closed for the final:** while clans are frozen, registration answers `423`, like uploads do.
- **One name, one team:** the name is checked and claimed in one step, so two requests for the same name at the same moment give one `201` and one `409`. A name is also taken if uploads under it are still in the data directory, from a team that is no longer registered: its source stays private.
- **Reserved names:** names starting with `house-` belong to the house clans.
- **Off switch:** `--no-self-registration` leaves teams to `--teams`, `--team` and the admin API.

---

### 10. Game numbers and the backlog

**Decision:** Every game gets a **game number** from one counter for the whole event, persisted in `counters.json`. The clans see it in `state.game`, the replay records it as `game`, and the archive header has it as `g`.

- Numbers are handed out in the order games are scheduled. A round reserves one block, so its games have consecutive numbers in schedule order (`r5-g1` is n, `r5-g2` is n + 1, ...), even though they finish in any order.
- On first start, before any round, the server plays the **backlog**: `--backlog` games (default 8) between house clans with clearly different styles (`house-fighter`, `house-starter`, `house-insular`, `house-idle`), turned one seat per game. They take the first numbers, are round 0 with ids `r0-g1 ...`, use the same laundry and map makers as every other game, and are archived like any game. They never touch the ladder. `backlog.json` records that the backlog is done; a backlog cut short by a restart is thrown away and played again.
- Every game's state also carries **team names** by clan (`state.teams`), in rounds, in the backlog and in the upload preflight (where the uploading team sits in seat 0).
- Round numbers come from a counter in `counters.json` too, reserved when a round starts. A round cut short by a restart is thrown away on the next start: its archive entries, archive files, replays and feedback are deleted, and it never gets a summary. Its number is not used again, so the next round skips it. Its games may already have been fetched, and are served as immutable, so a game id must never come back with another game behind it.

---

### 11. The raw event archive, with short retention

**Decision:** For every finished game the server writes `archive/<id>.ndjson`: one line of JSON per raw fact, short keys, the whole map with no fog of war, and no figures worked out from the facts. A team gets only its own clan's part of it (see **Who gets what** below). Clans appear by number only; `archive/<id>.roster.json` maps clan numbers to team names. The file is made by playing the replay back, so it holds exactly what the viewer shows.

Lines, in file order:

| `t` | When | Keys |
|---|---|---|
| `game` | first line | `g` game number, `r` round, `size`, `turns`, `clans`, `burrows` (`{x, y}` by clan), `map` (rows, `#` is a wall). No team names. |
| `laundry`, `giant` | `n` 0 | what lies on the map before turn 1: `x`, `y`, `u` (underpants), or giant underpants `id`, `x`, `y` |
| `pos` | `n` 0 | every gnome before turn 1: `c`, `id`, `x`, `y` |
| `orders` | each turn `n` | one per clan: `c`, `s` (turn status: `ok`, `invalid`, `timeout`, `crash`, `out-of-time`), `ms` (server clock), `o` (the orders as given; null unless `ok`) |
| any engine event | each turn `n` | `t` is the event's type: `blocked`, `hit`, `knockout`, `pickup`, `drop`, `deliver`, `heal`, `wake`, `recruit`, `laundry`, `giant`, `ignored`, and any type the engine adds later. Fields keep their names, except `clan` → `c`, `damage` → `dmg`, `count`/`dropped` → `k`, `underpants` → `u`, `wakes` → `w`, `reason` → `why`, `giant` → `gi`, `carrier` → `car`. |
| `pos` | each turn `n` | every gnome on the map after the turn: its position after the move step, plus gnomes that woke or were recruited this turn. A gnome knocked out this turn has no `pos`; its `knockout` line holds where it fell. |

Example (shortened):

```text
{"t":"game","g":17,"r":3,"size":48,"turns":300,"clans":4,"burrows":[{"x":7,"y":7},{"x":40,"y":7},{"x":40,"y":40},{"x":7,"y":40}],"map":["################################################","#..............................................#", ...]}
{"t":"laundry","n":0,"x":20,"y":22,"u":2}
{"t":"pos","n":0,"c":0,"id":1,"x":8,"y":8}
{"t":"orders","n":1,"c":0,"s":"ok","ms":3.12,"o":{"actions":{"1":"east","2":"south"},"recruit":false}}
{"t":"orders","n":1,"c":1,"s":"timeout","ms":50,"o":null}
{"t":"blocked","n":1,"c":2,"id":3,"by":"own"}
{"t":"pos","n":1,"c":0,"id":1,"x":9,"y":8}
...
{"t":"hit","n":9,"c":1,"id":2,"dmg":1,"by":[{"c":0,"id":1}]}
...
{"t":"knockout","n":11,"c":1,"id":2,"x":19,"y":21,"k":1,"w":31,"by":[0]}
...
{"t":"deliver","n":14,"c":0,"id":2,"k":1}
```

**Endpoints:**

- `GET /api/archive?after=<cursor>&limit=<n>` lists archived games, oldest first, `limit` per page (default 50, at most 200). Each game is published when it finishes and gets the next cursor, so the order never changes and nothing slips in behind a cursor. The listing names every game, played or not. The response has `games` (each with `cursor`, `id`, `game`, `round`, `finishedAt` and the two links, and, with a team's bearer token, `clan`: the clan the team played in that game, or `null` if it did not play), `next` (pass it as `after` next time; it stays put when nothing is new), `more`, and `missed` (games after your cursor that expired before you fetched them). There is no bulk download: a team keeps its own cursor and fetches each new game.
- `GET /api/archive/games/:id.ndjson` is one game's lines (`application/x-ndjson`), as **Who gets what** says. `401` without a token, `403` for a team that did not play the game.
- `GET /api/archive/games/:id/roster` is `{ id, game, round, clans: [{ c, team }] }`.

**Who gets what:**

- **A team, with its bearer token, for a game it played:** the `game` line, the `laundry` and `giant` lines, and every line whose `c` is its own clan: its orders, its gnomes' positions, and its own events (blocked moves, hits taken with who dealt them, pickups, drops, deliveries, heals, wakes, recruits, ignored orders). A `knockout` of another clan's gnome that the team took part in is kept too: it happened next to one of its gnomes, in plain view. Other clans' orders, positions and events are left out. The answer is `Cache-Control: private` with `Vary: Authorization`, so no shared cache hands one team's lines to another.
- **The backlog (round 0):** house clans only, open to anyone in full, with no token.
- **The admin token:** every game in full.

The point is that an agent cannot download how another team's gnomes move and copy it. People still watch every game in the viewer.

**Retention:** the server keeps only the last `--retain` rounds (default 10). After each round it deletes the archive files, replays and per-game feedback of the round that just fell out, from disk and from memory. The backlog is exempt and stays all event. Round summaries and the ladder stay too. Every endpoint for an expired game (`/api/games/:id/replay`, `/feedback`, the viewer, the archive file and roster, and `/api/rounds/:round/teams/:team`) answers **`410 Gone`** with a hint that the archive only keeps recent rounds; `GET /api/games/:id` still answers, with `expired: true` and no links.

**Why:** the data has to be collected over time, stored and shaped by the teams. A team that does not collect continuously loses games for good.

---

### 12. Thinner feedback

**Decision:** per team and game, feedback is `points`, `rank` (1 for the biggest stash, shared on ties), final `stash`, and the team's own errors: `turns` (`ok`, `invalid`, `timeout`, `crash`, `outOfTime`), `ignoredOrders` (`unknownGnome`, `invalidAction`), and, for the team itself only, `errors`: the first 20 errors in turn order, each `{ turn, kind, message }`, with `moreErrors` counting the rest. A crash carries the clan's error and stack, a timeout the cap it missed, an ignored order which key or action was wrong, cut to its first 40 characters. Only the listed errors are built; the rest are counted from what the engine already counted, so a clan that sends thousands of bad keys a turn costs the server nothing more at the end of the game.

Stash over time, the economy breakdown, movement efficiency, knockouts, recruits, turn timing and the rich per-team round summaries are gone from every endpoint. All of it can be derived from the team's own part of the archive, and doing that is the teams' work. The ladder stays as it was.

---

### 13. Pluggable laundry and maps

**Decision:** `RoundCoordinator` takes `laundry: { kind: "plain" | "pattern", make: LaundryMaker }` and `map: (game, seed, config) => GameMap`, defaulting to plain random laundry and `generateMap(seed)`. Both are used for the backlog and every round. Each replay records `game` and `laundry`; a `pattern` replay can only be played back with the same maker, which the server passes to its viewer and archive (`coordinator.frames(replay)`). Local tools (`deno task view`) refuse such a replay with a clear error instead of playing it back with the wrong laundry. Replays from before these fields play back as game 0 with plain laundry.

The map comes from the game's seed and the laundry from a second seed, drawn at random for each game. The archive publishes the whole map, and anyone with the map generator could find the seed behind it, so a shared seed would give away the noise on every basket. The replay records the laundry seed as its `seed`, which is all the server needs to play the game back; the game's summary and feedback keep the map's seed. Every JSON response drops `seed` keys, and neither seed is in the archive or the viewer's events.

`serve.ts` plays with the server's own laundry and random maps:

```ts
const LAUNDRY = { kind: "pattern", make: patternLaundry } as const;
const MAP = plainMap;
```

---

### 14. A clan page per team (`/teams/:team`)

**Decision:** Every team has a page at `/teams/<name>`, and the ladder on the lobby links to it. It is the round feedback for people: the agent reads the JSON, and the team reads the page (`server/web/clan.html`).

- **What it shows:** the clan's place on the ladder, a bar per round with the points it took and a mark where each new version first played, and one round read closely. A round opens with what to check after an upload (turns lost and ignored orders), then its points and stash against the round before, then its four games: every clan's final stash, the team's place, and links to watch the game from the clan's own view and over the whole map. A table at the foot gives each uploaded version's averages, which is what a team needs when it picks the version to have active at the freeze.
- **The feedback and no more:** the page shows what decision 12 left in the feedback, and none of what it took out. Stash over time, the economy, fights and timing are still the teams' to work out from the archive.
- **It follows the rounds:** the page shows the latest round and moves on when a new one is done. Picking an older round holds it there until the team asks for the latest again.
- **Scores outlive the game files:** points, stashes and places come from the round summaries, which are kept all event. The turn figures and the links to a round's games go when the round expires (decision 11), and the page says so.
- **Public, with one thing behind the token:** the page shows what the public API serves to anyone, so it asks for no token, and a team can look at a rival's page just as its people can watch a rival's games. The clan's own error messages are the exception, as they are in the API (decision 12). A team that enters its token on its page sees them under each game: the turn, what went wrong, and the message with its stack. The page checks the token against `GET /api/me`, refuses another team's, and keeps it in that browser's local storage under the team's name until the team forgets it. It is sent only to this server, as the `Authorization` header the agent already sends.
- **The name is in the URL:** the agent knows the team's name and hands its people the link, and the link can be passed around the team.
- **"Your Clan" leads a person to their team's page:** `GET /clan` (`server/web/your-clan.html`, filled in by `server/your_clan.ts`) answers a logged-in person who is on a team with a redirect to `/teams/<name>`. Anyone else gets a form for the team's token, with where to find it: `TOKEN` in the `team.env` next to the clan. Sending the token (`POST /clan`) puts the person on that team, under their login email, and sends them to its page. `/clan?join` shows the form to someone who is on a team already, and a clan page links to it.
- **The token is the proof, the email is the name:** a person joins a team by showing its token, never by picking it from a list, so a team's members are people the team gave its token to. Who they are comes from `X-Auth-Request-Email`, which the login proxy sets (see [Behind a login](#behind-a-login)). The server keeps the list in `members.json` in the data directory, as lower-case email to team name, and it survives a restart.
- **One team per person, and only the person moves:** joining a second team takes the person off the first. A team's agent can add a teammate by email (`POST /api/clan/members`), but not someone who is on another team: that answers `409`, since otherwise any team could pull people off the others. It can list and remove its own members. A team holds at most 12 people.
- **Being on a team opens nothing:** it decides where Your Clan sends a browser, and every clan page is public already. The clan's error messages still take the token, entered on the clan page. A member's email is shown to nobody but the holders of the team's token.
- **Without a login:** on a server with no proxy in front there is no email, so the page says it cannot tell who is asking and points to the ladder, and a token sent to it joins nothing.
- **One request for the history:** `GET /api/teams/:team` gives the team's ladder row and its latest 60 rounds, about what the day holds, each with the version that played and the team's four games. How the turns went in a round comes from `GET /api/rounds/:round/teams/:team`.
- **Self-contained, like the lobby:** one HTML file with its styles and script inline, no build step and nothing from the network.

---

## HTTP API Reference

### Public Endpoints

| Method & Path | Description |
|---|---|
| `GET /` | The root page: the command that clones the starter kit, then a list of what is on the site, with links to the about page, the welcome page, Your Clan, the ladder and the API (returns API index JSON if `Accept: application/json`). |
| `GET /live` | Big-screen Web Lobby & Ladder. |
| `GET /teams/:team` | A team's clan page: its standing, each round it played with its four games, and its versions side by side. |
| `GET /clan` | The "Your Clan" page: sends a logged-in person who is on a team to its clan page (`302`), and shows anyone else a form for joining their team with its token. `?join` shows the form to a member too. |
| `POST /clan` | The form's target: `token=<team token>` as form data, from a logged-in browser. `303` to the team's clan page; `403` with the page again for an unknown token, a full team or no login. |
| `GET /api` | Self-documenting API map, public game rules (including `carryCap`), time budget, archive line format and retention, and live server status (including `nextGame`). |
| `GET /api/health` | Health check (`ok`, `phase`, `round`, `carryCap`, `roundInProgress`, `frozen`, `uptimeMs`). |
| `GET /api/ladder` | Rolling ladder standings, active `carryCap`, round-by-round points, rank trends, featured game, next round timestamp. |
| `GET /api/rounds` | List of completed rounds (newest first), including each round's `carryCap`. |
| `GET /api/rounds/latest` | Summary of the latest completed round (`carryCap`, games with game numbers, stashes and points, per-team points for the ladder, `retained`). |
| `GET /api/rounds/:round` | Summary of round `:round`. |
| `GET /api/rounds/:round/teams/:team` | One team's feedback for round `:round` (or `latest`): per game `points`, `rank`, `stash`, `turns`, `ignoredOrders`; with that team's bearer token also its `errors` messages. `410` once the round has expired. |
| `GET /api/teams/:team` | One team's public profile: active version, ladder row, and its latest 60 rounds, newest first, each with the version that played, points, average stash, `retained`, and the team's games (seat, teams, versions, stashes and points by seat). |
| `GET /api/games/:id` | Summary (game number, `carryCap`, teams, stashes, points) and links for one game; `expired: true` once its files are gone. |
| `GET /api/games/:id/replay` | Raw version-1 `Replay` JSON (with `game`, `laundry`, `config.carryCap`), admin token only: it holds every clan's orders. `403` for anyone else, with a hint to the archive. (Private and immutable; `410` once expired.) |
| `GET /api/games/:id/feedback` | Public feedback for all 4 clans in that game: points, rank, stash, turn statuses and ignored order counts (immutable; `410` once expired). |
| `GET /api/archive?after=<cursor>&limit=<n>` | Archived games, oldest first, page by page (`games`, `next`, `more`, `missed`). With a team's bearer token, each game has `clan`: the team's clan in it, or `null`. |
| `GET /api/archive/games/:id.ndjson` | One game's raw events, one JSON line per fact. A team's bearer token gets its own clan's lines of a game it played (`401` without one, `403` if it did not play); the backlog is open in full; the admin token gets every game in full (decision 11; `410` once expired). |
| `GET /api/archive/games/:id/roster` | Which team played which clan number in that game (`410` once expired). |
| `GET /games/:id/` | Animated pixel-art browser replay viewer (supports `?turn=N&view=1..4`; `410` once expired). |
| `GET /games/:id/events` | Server-Sent Events stream of frames for the browser viewer, with every clan's moves. Needs `?ticket=`, which the viewer page `/games/:id/` carries, or the admin token; `401` otherwise (see [The viewer's ticket](#the-viewers-ticket)). |
| `GET /welcome` | Welcome page for people who have just logged in: what the game is and what to do next, greeting by the login's `X-Auth-Request-Email` when there is one (see [Behind a login](#behind-a-login)). |
| `GET /about` | About page for people: what the game is, how the hack is set up and the rules in short, with the numbers from the server's own settings (`server/web/about.html`, filled in by `server/about.ts`). |
| `POST /api/teams` | Register a team: `{"name": "gnomads"}`, plus `"code"` if the server has a join code. Returns `201` with the team's token, shown once. `400` for a name that cannot be used, `403` if registration is off, the join code is wrong or the server is full, `409` if the name is taken, `423` if frozen. |

### Team Endpoints (`Authorization: Bearer <team-token>`)

| Method & Path | Description |
|---|---|
| `GET /api/me` | Authenticated team's profile, active clan metadata, version history, and latest round summary. |
| `GET /api/clan` | Authenticated team's active clan metadata and history (`?source=1` downloads your own active source). |
| `POST /api/clan/check` | Dry-run sandboxed preflight (raw TypeScript body). Returns `200` on pass or `422` with diagnostics; never saves. |
| `PUT /api/clan` | Upload & activate a single-file TypeScript clan (raw body). Runs sandboxed preflight first; returns `200` on pass, `422` on failure (keeping your previous working clan active), `423` if frozen, `429` if a check is already in flight. |
| `GET /api/clan/members` | The people on the authenticated team, by login email (`members`, `maxMembers`). |
| `POST /api/clan/members` | Add a teammate: `{"email": "anna@example.com"}`, the address they log in to the site with. `200` with `added` and the list; `400` for something that is not an address, `403` if the team is full, `409` if the person is on another team. |
| `DELETE /api/clan/members` | Take a teammate off the team: `{"email": "..."}`. `404` if they are not on it. |

### Admin Endpoints (`Authorization: Bearer <admin-token>`, opt-in via `--admin-token`)

| Method & Path | Description |
|---|---|
| `POST /api/admin/round` | Trigger a round immediately (joins the in-flight round if one is already running). |
| `POST /api/admin/freeze` | Freeze or unfreeze uploads (`{"frozen": true}` / `{"frozen": false}`). |
| `POST /api/admin/teams` | Register a team on the fly, or change its token (`{"name": "gnomads", "token": "secret"}`). A new team is seeded at `v0` with the starter clan. The team is remembered across restarts. |

---

## Agent `curl` Cookbook

```sh
export SERVER="http://127.0.0.1:8080"
export TOKEN="dev-gnomads"
export TEAM="gnomads"

# Discover endpoints, rules, and countdown
curl -s "$SERVER/api" | jq

# Register your team, and keep the token from the reply as $TOKEN (it is shown once)
curl -s -X POST "$SERVER/api/teams" -d "{\"name\": \"$TEAM\"}" | jq

# Dry-run test a draft clan before activating it
curl -s -X POST "$SERVER/api/clan/check" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @clan.ts | jq

# Upload & activate (fails fast with 422 if broken, keeping your previous working version)
curl -s -X PUT "$SERVER/api/clan" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @clan.ts | jq

# Inspect the rolling 5-round ladder
curl -s "$SERVER/api/ladder" | jq

# Your feedback from the latest round: points, rank, stash and your own errors
curl -s "$SERVER/api/rounds/latest/teams/$TEAM" -H "Authorization: Bearer $TOKEN" | jq

# Collect the archive: list new games after your last cursor, fetch your own clan's lines of each one you played
curl -s "$SERVER/api/archive?after=$CURSOR&limit=50" -H "Authorization: Bearer $TOKEN" | jq
curl -s "$SERVER/api/archive/games/r1-g1.ndjson" -H "Authorization: Bearer $TOKEN" -o r1-g1.ndjson
curl -s "$SERVER/api/archive/games/r1-g1/roster" | jq

# The organizer: download a replay to inspect locally
curl -s "$SERVER/api/games/r1-g1/replay" -H "Authorization: Bearer $ADMIN_TOKEN" -o r1-g1.json
deno task view r1-g1.json --feedback
```

---

## Running the Server

### Instant local playground (4 built-in demo teams)

```sh
deno task serve --run-first --admin-token secret
```

Open `http://127.0.0.1:8080/` in your browser to see the live ladder and featured game replay.

### Event / dry-run setup

Teams can register themselves, so the server can start with none:

```sh
deno task serve \
  --host 0.0.0.0 \
  --no-demo-teams \
  --join-code "$JOIN_CODE" \
  --max-teams 10 \
  --data ./event-data \
  --admin-token "$ADMIN_TOKEN"
```

To hand out names and tokens instead, create a `teams.json` file (never commit real tokens!), and add `--no-self-registration` if nobody else should get in:

```json
[
  { "name": "gnomads", "token": "replace-with-random-token-1" },
  { "name": "burrow-bandits", "token": "replace-with-random-token-2" },
  { "name": "laundry-lords", "token": "replace-with-random-token-3" },
  { "name": "stash-goblins", "token": "replace-with-random-token-4" }
]
```

Start the server:

```sh
deno task serve \
  --host 0.0.0.0 \
  --port 8080 \
  --teams teams.json \
  --data ./event-data \
  --interval 60 \
  --parallel 2 \
  --window 5 \
  --retain 10 \
  --backlog 8 \
  --carry-cap 2 \
  --admin-token "$ADMIN_TOKEN" \
  --run-first
```

When minute 65 arrives and it is time to freeze clans for the final:

```sh
curl -s -X POST "http://127.0.0.1:8080/api/admin/freeze" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"frozen": true}' | jq
```

### As a container

The `Containerfile` in the repo root packages the server as an image: the Deno runtime plus the source files `serve.ts` imports. There is no build step, and the server needs nothing from the network when it runs.

The image is built where it runs: on the laptop, or on the server from a checkout of this repo. It is not pushed to a registry, and nothing builds it automatically.

```sh
podman build -t underpants-game .
podman run --rm -p 8080:8080 \
  -v underpants-data:/data \
  -e UNDERPANTS_ADMIN_TOKEN="$ADMIN_TOKEN" \
  underpants-game
```

- **Docker:** works the same. It does not look for a `Containerfile` by itself, so name it: `docker build -f Containerfile -t underpants-game .`.
- **Flags:** anything after the image name replaces the default flags, which are `--host 0.0.0.0 --data /data --no-demo-teams`. Repeat the ones you still want: `podman run ... underpants-game --host 0.0.0.0 --data /data --no-demo-teams --interval 120`.
- **Teams:** the image starts with none, and teams register themselves through `POST /api/teams`. The demo teams' tokens are in `serve.ts`, so a server on a public address must not have them. On a public address, add `--join-code`, so that only people in the room can register. The organizer can also add teams through `POST /api/admin/teams`, or mount a teams file and pass `--teams`. Teams added while the server runs are remembered in the data directory.
- **Admin token:** set `UNDERPANTS_ADMIN_TOKEN` rather than passing `--admin-token`, which would show in the process list. If the variable is unset or empty, the admin routes stay disabled.
- **Join code:** set `UNDERPANTS_JOIN_CODE` rather than passing `--join-code`, for the same reason. If the variable is unset or empty, teams register without a code. `--join-code` wins when both are set.
- **Data:** everything the server keeps is under `/data`. Mount a volume there, or it is gone with the container.
- **Lockdown:** the image runs as the unprivileged `deno` user (uid 1993) and writes only to `/data`, so it works with a read-only root filesystem and all capabilities dropped (`--read-only --cap-drop ALL`).
- **CPU:** do not give the container a CPU limit below four cores. A game's four clans think at the same time, and a throttled container makes them miss the 50 ms turn cap through no fault of their own.
- **Deno version:** `DENO_VERSION` in the `Containerfile` must match `mise.toml`. Clans run on that binary, so a different version means different timing and a different sandbox from a local game.

### Behind a login

The public server sits behind a reverse proxy, not part of this repo, that asks for a login before any browser page outside `/api`. `/api` stays open, since the teams' agents call it with `curl` and a bearer token. The game server itself knows nothing of the login, and uses no cookies.

#### The viewer's ticket

`/games/:id/events` holds every clan's moves, and the teams' agents are to get only their own clan's. The proxy need not ask for the login there: the server guards the stream itself (`server/viewer_ticket.ts`).

- **The page hands out a ticket:** each time the server serves the viewer page `/games/:id/`, it puts a ticket for that game in the page's `<meta name="viewer-ticket">`, and the viewer passes it on as `/games/:id/events?ticket=`. A ticket is an expiry and an HMAC of the game id and the expiry, good for 15 minutes. The page is sent with `Cache-Control: private, no-store`.
- **The stream checks it:** without a good ticket for that game, and without the admin token, the stream answers `401` with a hint pointing to the event archive.
- **Why it keeps agents out:** the viewer page is behind the login, so an agent with `curl` never gets a ticket. Whoever can open the page can watch, the password login included. On a laptop with no proxy, anyone can.
- **No setting:** the key is random, made at startup and kept in memory only. A restart voids every ticket, and an open viewer gets a new one when the page is loaded again. A local viewer (`deno task play`, `deno task view`) serves the page with no ticket and its stream needs none.

`GET /welcome` (`server/web/welcome.html`, filled in by `server/welcome.ts`) is where the proxy sends someone back to after the login. It says in a few lines what the game is, then what to do, in order: get the starter kit, start the agent in it and talk to it, register the team (how depends on the server: with the join code the organizer has, without one, or with a name and token from the organizer), and watch the ladder. It links to the lobby and to `GET /api`, and the lobby links to it with a small "New here?" under the quickstart.

`GET /about` (`server/web/about.html`, filled in by `server/about.ts`) is the page to read before any of that: what the game is, how the hack is set up (teams, clans, rounds, the ladder, feedback, the sandbox, the final) and the rules in short. The lobby's "New here?" line and the welcome page link to it.

**One menu, one order.** The about page, the welcome page and the Your Clan page carry the same menu in the same order: About, Welcome, Your Clan, Live, API, with the page itself marked. The cards at the foot of a page follow that order too. The root page, `GET /` (`server/web/root.html`), is the way into the site: a list of the same five links in the same order, each with a line on what it is. On every page the gnome in the top left links to it. No page has a log-out link.

The root page is the game's own, not the proxy's, so that the list and the menu are kept in step in one place and the site is the same on a laptop as on the public server. The ladder is at `/live`, not at `/`, on both.

- **The numbers are the server's:** the page's rule numbers, time caps and ladder window are filled in from the server's settings, the same public rules `GET /api` gives out, so a tuned number shows up on the page without an edit.
- **No more than the teams are told:** it says what `AGENTS.md` in the starter kit says, shorter. Giant underpants and the laundry get the same hints as there and nothing else.
- **The same for everyone:** it uses no login header and runs no script.

- **What the login email is trusted with:** the proxy puts the person's address in `X-Auth-Request-Email`, and removes any value a client sent. Without that proxy, anyone can send the header, so it is never what lets a request do something. The welcome page greets by it: the name is the part of the address before the `@`, up to the first `.`, `_` or `+`, capitalised (`anna.svensson@...` is "Anna"), and only if that is letters (with `-` or `'` between them). Otherwise, and without the header, the greeting has no name. The full address is shown, escaped, as "Logged in as". The Your Clan page goes by it to tell which team a person is on, and files a person who shows a team's token under it (decision 14). On a server without the proxy, a made-up header gets a made-up person onto a team whose token the sender already has, and tells which team an address is on.
- **The join code, if asked for:** `--show-join-code`, or `UNDERPANTS_SHOW_JOIN_CODE` set to `1` or `true` (`0`, `false`, empty or unset leave it off, and any other value stops the server). Off by default. When it is on, the server has a join code and the request carries a non-empty `X-Auth-Request-Email`, the register step shows the code, escaped. In every other case the page holds no trace of it. The code is in no API response, log line or startup banner, and registration still checks it by its hash.
- **Only behind a login:** the game server cannot tell a real login's `X-Auth-Request-Email` from one a client made up. Showing the code is safe only behind a proxy that requires a login for `/welcome`, sets the header itself and removes any value the client sent. On a server without such a proxy, `--show-join-code` hands the code to anyone who sends the header.
- **Never cached, nothing run:** the page is `Cache-Control: no-store`, since it greets one person, and its `Content-Security-Policy` allows inline styles and images from the server only: no scripts at all.
