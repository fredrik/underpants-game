# Contestant HTTP Server — Design & Decisions

> Phase 1: Collect underpants. Phase 2: Your agent. Phase 3: Profit.

This document explains how the first contestant HTTP server (`serve.ts` + `server/`) works, why it is shaped the way it is, what alternatives we deliberately left on the laundry room floor, and how both AI agents and big-screen spectators talk to it.

---

## Who This Server Serves

During a 75-minute bolagshack, this server has three very different audiences at the exact same time:

1. **Impatient AI agents in terminals** running `curl` or `fetch` in a tight edit → upload → read-feedback → repeat loop, trying to squeeze 10–15 iterations into one hour.
2. **Humans staring at a big screen** watching clans climb the rolling 5-round rankings and cheering as tiny pixel-art gnomes haul underpants home.
3. **The teams at their laptops**, who steer the agent and want to see how their own clan did in the round that just finished, without reading JSON.

Everything in `server/` flows from serving all three cleanly from **one single Deno process** with **zero external dependencies**.

```text
  Team's Agent (curl / fetch)              Big Screen / Browser
       │                                          │
       │ POST/PUT/PATCH/DELETE /api/clan          │ GET /live, /team, /clans/:clan, /games/:id/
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
  │ teams.json · clans/<id>/v*.ts · rounds/ · games/ · archive/ │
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
- **Over `PUT /api/teams/:name/clan`:** The bearer token already identifies the team, and a team has at most one active clan, so `/api/clan` is always the team's own. Putting a name in the URL duplicates identity, creates pointless 403 mismatch bugs when an agent typos its own slug, and encourages guessing other teams' URLs.
- **Over GraphQL / WebSockets / custom SDK:** Every agent already knows `curl` and JSON. Zero client library to install, zero connection state to maintain.
- **Self-discoverable API + actionable errors:** `GET /api` (or `GET /` with `Accept: application/json`) prints the entire endpoint map, public rules, time budget, and live round clock. Every error response has `{ "error": "...", "hint": "..." }` so an agent knows *how to fix the call* on the next turn without asking a human.

---

### 2. Synchronous sandboxed preflight — fail in ~300 ms, never clobber a working clan

**Decision:** Every `PUT /api/clan` runs the submitted TypeScript file through the **real `ClanRunner` sandbox** (`server/preflight.ts`) against turn 1 of a real generated map before saving it. If it fails to load, throws, times out, or returns non-orders JSON, the server returns `422 Unprocessable Entity` with the exact error and a tailored hint—and **leaves the team's previous working clan active**.

**Why this beats "accept anything, find out next round":**
- A round happens once a minute. Discovering 60 seconds later that you forgot `export default` or left a stray `import { helper } from "./util.ts"` burns an entire round *and* drags down your score in the 5-round rolling rankings for the next five minutes.
- Agents refactor aggressively. Protecting the last known-good version means a broken upload 3 seconds before the round bell rings cannot sabotage a team's live clan.
- Preflight also steps the engine once on the returned orders and reports `ignoredOrders` (`unknownGnome`, `invalidAction`) right in the upload response—catching subtle bugs like returning `"up"` instead of `"north"` immediately.
- **`POST /api/clan/check`** runs the exact same preflight as a dry run without saving or bumping the version, for cautious agents.
- **Per-team concurrency guard (`429 Too Many Requests`):** Because preflight spawns a real Deno subprocess, each team is limited to one in-flight preflight at a time. A runaway agent loop firing 20 parallel uploads cannot fork-bomb the server.
- **Payload cap (`413 Payload Too Large` at 256 KB):** More than enough for a single-file clan, bounded before reading unbounded memory.

---

### 3. Filesystem-as-database with atomic writes (zero dependencies)

**Decision:** All state lives in plain files under `--data <dir>` (`clans/`, `rounds/`, `games/`, `archive/`, plus `teams.json`, `token-secret`, `counters.json` and `backlog.json`), written atomically via temp file + `Deno.rename`, and reloaded into memory on startup (`server/store.ts`).

**Why this beats SQLite, Postgres, or pure in-memory storage:**
- **Over pure in-memory:** A single crash or restart mid-hack would wipe every team's uploads, the rankings, and all replays. Reloading from `dataDir` makes restarts painless.
- **Over SQLite / Postgres:** `ClanRunner` *already* needs each clan as a real `.ts` file on disk (`--allow-read=<path>`). Replays are *already* self-contained version-1 JSON blobs compatible with `deno task view`. Putting them in a database would just copy files in and out of BLOB columns while adding native dependencies and migrations.
- **Precomputed feedback + immutable caching:** Playing a replay back takes all 300 turns. Doing that once when a game finishes and saving `games/<id>.feedback.json` and `archive/<id>.ndjson` makes every feedback and archive read instant, and lets us serve replays, game feedback and archive files with `Cache-Control: public, max-age=31536000, immutable` (until they expire, see section 10).
- **Inspectability:** On event day, `ls server-data/rounds/` and `deno task view server-data/games/r4-g2.replay.json` just work.
- **Teams and clans are files too:** `teams.json` holds every team, ended ones included: its random id, its members by login email in the order they joined, its open invitations, the generation its token is at, and its kit: the ids of the hat and tunic colours its gnomes wear (see `viewer/browser/kits.js`). A live team without a kit, or with a colour no longer offered, gets one when the server starts. Each clan has a directory `clans/<id>/`, with its uploads as `v1.ts`, `v2.ts`, ... and a `meta.json` with its names, old dashed names, whether it is active, retired or abandoned, and its versions with the models each was built with. No clan is ever deleted. A `teams.json` or a clan's `meta.json` that cannot be read stops the server, so it never starts as one that has forgotten everyone. Teams given at startup (`--teams`, `--team`, the demo teams) are found again by their name on every start.
- **No token is stored:** a team's token is an HMAC of its id and its generation, keyed by `token-secret`, which the server makes in the data directory on first start (mode 600). So the server can show a member the token without keeping it, and replacing the token bumps the generation. Keep `token-secret` with the rest of the data directory: without it, every token changes. A team given at startup keeps the token in the configuration until it is replaced.
- **Data from before teams and clans were apart:** round summaries, game summaries and feedback written by an older server are read with the team's name standing in for the clan's id and name, so old rankings still read. Teams and uploads from `registered-teams.json`, `members.json` and `submissions/` are not carried over: start the event on a fresh data directory.

---

### 4. Randomized Latin-rectangle matchmaking via Hall's Marriage Theorem

**Decision:** For $N \ge 4$ teams, each round schedules $N$ games forming a randomized $N \times 4$ Latin rectangle built column-by-column using Kuhn's augmenting-path bipartite matching on shuffled candidates (`server/matchmaking.ts`). Below 4 teams, built-in house clans (`house-starter`, `house-fighter`, `house-insular`) fill the remaining seats and are left out of the rankings.

**Why this beats naive cyclic shifts `(g + s) % N` or random sampling:**
- **Over random sampling:** Random assignment gives some teams 5 games or 3 north-west burrows in one round, skewing points.
- **Over cyclic shifts `(g + s) % N`:** On a ring of 6–10 teams, adjacent teams on the ring collide in **3 out of 4 games** in the same round.
- **Why bipartite matching wins:** Because each step extends an $N \times k$ Latin rectangle ($k < 4 \le N$), the candidate bipartite graph is $(N - k)$-regular and Hall's condition holds strictly—a perfect matching is **mathematically guaranteed on the first try** with zero retries. Every team plays **exactly 4 games**, **once in every seat (0, 1, 2, 3)**, never plays itself, and faces a well-mixed spread of opponents on 4 fresh deterministic map seeds.

---

### 5. Rolling 5-round rankings & round-snapshot isolation

**Decision:**
- At the start of a round, `RoundCoordinator` snapshots every active clan's latest upload, with its id, its name and its team's name as they are then. Uploads arriving *during* a running round never mutate the in-flight round; they cleanly take effect in the next round.
- Rounds never overlap: if a round somehow runs close to the interval, the scheduler waits for it to finish and leaves a short breather rather than piling two rounds onto the same CPU cores and ruining every clan's 50 ms turn clock.
- `server/rankings.ts` lists the active clans, and ranks them over the last `window` rounds (default 5) by **points per game**, breaking display ties by average stash, then name, with shared ranks on equal points per game and a round-over-round `trend` delta (`+2`, `-1`, `0`). A clan with no games yet comes last. Points per game rather than total points, because a team may retire its clan and create a new one: the new clan, with one round behind it, is ranked as fairly as one that has played all five. Elo was considered and not chosen: it needs many games to settle, and the day has about 60 rounds.
- A row names the clan first (`name`, `slug`, `clan` for its id) and its team after it (`team`, the team's name as it is now). A retired or abandoned clan is not in the rankings.
- Round summaries keep only what the rankings need per clan (points, games played, average stash, and the clan's and team's names in that round) and are never deleted, so the rankings outlive the archive's retention.

---

### 6. Strict source privacy & server-detail boundaries

**Decision:**
- Feedback figures, rounds, rosters and the rankings are **public**.
- **Movement is for people, not agents:** people watch every game in the browser viewer, behind the login. A team's agent gets only its own clan's moves: `GET /api/archive/games/:id.ndjson` needs the team's bearer token and holds only that team's clan (decision 11), the replay is admin only, and the viewer's stream answers only the ticket its page hands out, or the admin token. This stops an agent from downloading how another team's gnomes move and copying it. A person who copies what they see by hand is playing fair.
- A clan's **error messages** are the exception: `GET /api/rounds/:round/clans/:clan` shows them only with the bearer token of the team that plays it. Its twin for the clan's page, `GET /clans/:clan/rounds/:round`, behind the login, shows them to a member of that team too, by their login (decision 14). Every public feedback leaves them out. File paths are replaced by `clan.ts` before they are stored.
- Clan source code is **strictly private**: `GET /api/clan?source=1` only ever returns the authenticated team's *own* active source. No public endpoint exposes source code, tokens, or local disk paths. A token is shown only to the team's members on the Your Team page, behind the login proxy.
- Token comparison hashes bearer tokens with SHA-256 and compares digests in constant time.
- **`GET /api` intentionally omits `config.laundry`:** Per `DESIGN.md` ("Contestant rules vs. server details"), exact laundry spawn weights and cadence stay server-side so agents design strong strategies instead of overfitting to internal tuning numbers.
- **Admin routes are opt-in:** `/api/admin/*` are disabled unless `--admin-token` is explicitly passed at startup.

---

### 7. Zero-fork reuse of the browser replay viewer + live Big-Screen Lobby

**Decision:** The existing pixel-art viewer (`viewer/browser/`) already uses relative paths (`EventSource("events")`, `viewer.js`, `sprites/*.png`). Rather than building a second viewer, we exported two tiny helpers (`serveViewerAsset`, `sseResponse`) from `viewer/stream.ts` and mounted the exact same viewer at `/games/:id/`.

- `GET /games/:id` redirects (`302`) to `/games/:id/` (preserving `?turn=N&view=M` query parameters!) so relative URLs always resolve cleanly.
- `GET /live` serves the Big-Screen Lobby (`server/web/index.html`). It has a dark palette matching the viewer, cheering pixel-art gnome badge, live round countdown, rolling 5-round rankings with trend arrows and a line of each team's points per round, an embedded `<iframe>` playing the round's auto-picked **featured game** (scored by real teams, knockouts, deliveries, and closeness of the top two stashes), plus a card for every game in every round, with its game number and a link to watch it while the round is still kept. It has no links to the events or the replay, which need a token the browser does not have. A clan's name in the rankings, with its team's name under it, links to the clan's page (decision 14). The last column is points per game, what the rankings go by.

---

### 8. Playful where it delights, crisp where it's parsed

**Decision:** Every response carries two harmless Easter-egg HTTP headers:
- `X-Underpants-Phase: 2`
- `X-Gnome-Wisdom: <rotating gnome maxim>` (e.g. `"Empty hands swing hardest; full hands run home."`)

Humans and curious agents running `curl -i` get a smile; JSON parsers never stumble; error messages stay warm yet laser-specific (`"The burrows are sealed! Clan uploads are frozen for the final."`).

---

### 9. Teams are made on the web, clans through the API

**Decision:** A team is the people; a clan is what plays. A logged-in person creates a team on the Your Team page (`/team`) with one button, becomes its first member and sees its token there. The team's agent creates the team's clan with that token (`POST /api/clan`), uploads new versions to it (`PUT`), renames it (`PATCH`) and, when the team asks, retires it (`DELETE`). A team has at most one active clan. The web pages never change a clan, and there is no API for creating a team behind the login.

**Why:**
- **Every team has a person behind it:** two teammates can no longer both register, and the team sees the site before it starts working with its agent.
- **A clan can be retired:** a team that wants to start over retires its clan and creates a new one, which starts a history of its own. The retired clan stops playing from the next round and leaves the live rankings; its games, archive and page stay, and its name stays taken, so a name never stands for two clans. No clan is ever deleted.
- **Clan names are the team's choice, and stable:** a clan has a permanent id, a random UUID, which is what the archive, the clans' state, the rounds and the server go by. On top of it, a display name, 1 to 32 characters with at least one letter or digit ("Laundry Lords!"), and a dashed name made from it for URLs (`laundry-lords`), with accents taken off. A rename changes both; the old dashed name stays reserved for that clan and `/clans/<old>` sends the browser on to the new one, so no link breaks or points at another clan. A dashed name in use or reserved by any clan, retired and abandoned ones included, cannot be taken (`409`). Names starting with `house` belong to the house clans. A game keeps the names its clans had when it started.
- **Team names are made, not chosen:** a team is named after its members, in the order they joined: "Anna's team", "Anna & Fredrik & Erik's team". A member goes by their first name from the list of people (see below), with the first letter of their last name added when two members share a first name; someone not on the list by the first name in their address, or the part before the `@`. The name changes as people join and leave; a game keeps the names its teams had when it started. A team with no members, added by the organizer or on a development server, keeps the name it was given.
- **The token is all the agent keeps:** `GET /api/team` tells it the team's id and name, its members and invitations, and its active clan (id, display name, dashed name) or `null`, and every clan the team has had.
- **Models:** creating takes the name, the source and the models that built it in one JSON body; later uploads send the source as is, with the models in an `X-Models` header (`X-Models: model-a, model-b`). It is the team's own word, optional, at most 8 names of up to 64 characters. It is kept per version, shown on the clan page, and in its public profile.
- **Every team creates its clan this way:** organizer-added and development teams too. The demo teams create theirs through the API when the server starts.

**What each call answers:** creating while the team has an active clan, or with a dashed name that is taken, is `409`; uploading to, renaming, retiring or reading a clan the team does not have is `404`; a name that cannot be used is `400`; a source that fails the preflight is `422` and creates nothing. Uploads and creating are `423` while frozen.

**Members and invitations:** a member invites a teammate by email on the Your Team page, or the agent does it (`POST /api/team/members`). An invited person is not on the team until they press Join on their own Your Team page, which may be the first time they log in, and does not count towards its name or see its token. Any member can withdraw an invitation. A person can also join by entering the team's token. A person is on one team at a time: someone on a team can be invited elsewhere, but to join they leave their team first. A member leaves on the Your Team page. When the last member leaves, the team ends: its token stops working and its active clan is **abandoned**, which is a retired clan whose page says its team left it. The agent can withdraw invitations and take members off (`DELETE /api/team/members`), but never the last one (`409`), so it can never end its team. A team holds at most 12 people and 20 open invitations, so a stolen token cannot fill the disk.

**Without the login:** on a development laptop there is no login proxy, and the server cannot tell who is asking. Then `POST /api/teams` with `{"name": "gnomads"}` registers a team with that name and no members, and answers `201` with its token; Your Team explains this and changes nothing. Behind the proxy, `POST /api/teams` answers `403`. `--no-self-registration` turns it off without the proxy too. Registering is `423` while frozen, and creating a team on the Your Team page too.

**No team limit and no join code:** every active clan adds a game to each round, and a round simply takes longer with more clans. The login already keeps strangers out.

#### The list of people

The organizer gives the server the company's list of people as a `name,email` CSV file, with or without a header line: `--players FILE`, or `players.csv` in the data directory when the flag is not given (`server/players.ts`). The server reads it once and will not start on a list it cannot read, or one with a malformed line or an address twice; a change takes a restart, which loses nothing. Without a list the server still runs. Names and emails are matched without regard to case or accents. It never goes in this repo or the starter kit.

On the Your Team page, the invite field offers the list as you type (an HTML `datalist`, so it needs no script of its own), with who is already on a team. What is sent is matched again on the server: an address is taken as it is, and a name that matches one person on the list is taken as that person's address. Any address can be invited, on the list or not.

---

### 10. Game numbers and the backlog

**Decision:** Every game gets a **game number** from one counter for the whole event, persisted in `counters.json`. The clans see it in `state.game`, the replay records it as `game`, and the archive header has it as `g`.

- Numbers are handed out in the order games are scheduled. A round reserves one block, so its games have consecutive numbers in schedule order (`r5-g1` is n, `r5-g2` is n + 1, ...), even though they finish in any order.
- On first start, before any round, the server plays the **backlog**: `--backlog` games (default 8) between house clans with clearly different styles (`house-fighter`, `house-starter`, `house-insular`, `house-idle`), turned one seat per game. They take the first numbers, are round 0 with ids `r0-g1 ...`, use the same laundry and map makers as every other game, and are archived like any game. They never touch the rankings. `backlog.json` records that the backlog is done; a backlog cut short by a restart is thrown away and played again.
- Every game's state also carries every clan's **id and name** (`state.clans`, `{ id, name }` by clan) and its **team's name** (`state.teams`), in rounds, in the backlog and in the upload preflight (where the uploading clan sits in seat 0, with its id once it has one). A house clan's id is its name, and its team is `house`.
- Round numbers come from a counter in `counters.json` too, reserved when a round starts. A round cut short by a restart is thrown away on the next start: its archive entries, archive files, replays and feedback are deleted, and it never gets a summary. Its number is not used again, so the next round skips it. Its games may already have been fetched, and are served as immutable, so a game id must never come back with another game behind it.

---

### 11. The raw event archive, with short retention

**Decision:** For every finished game the server writes `archive/<id>.ndjson`: one line of JSON per raw fact, short keys, the whole map with no fog of war, and no figures worked out from the facts. A team gets only its own clan's part of it (see **Who gets what** below). Clans appear by number only; `archive/<id>.roster.json` maps clan numbers to clan ids, clan names and team names. The file is made by playing the replay back, so it holds exactly what the viewer shows.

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
- `GET /api/archive/games/:id/roster` is `{ id, game, round, clans: [{ c, id, name, team }] }`: the clan's id, and its name and its team's name as they were when the game started.

**Who gets what:**

- **A team, with its bearer token, for a game it played:** the `game` line, the `laundry` and `giant` lines, and every line whose `c` is its own clan: its orders, its gnomes' positions, and its own events (blocked moves, hits taken with who dealt them, pickups, drops, deliveries, heals, wakes, recruits, ignored orders). A `knockout` of another clan's gnome that the team took part in is kept too: it happened next to one of its gnomes, in plain view. Other clans' orders, positions and events are left out. The answer is `Cache-Control: private` with `Vary: Authorization`, so no shared cache hands one team's lines to another.
- **The backlog (round 0):** house clans only, open to anyone in full, with no token.
- **The admin token:** every game in full.

The point is that an agent cannot download how another team's gnomes move and copy it. People still watch every game in the viewer.

**Retention:** the server keeps only the last `--retain` rounds (default 10). After each round it deletes the archive files, replays and per-game feedback of the round that just fell out, from disk and from memory. The backlog is exempt and stays all event. Round summaries and the rankings stay too. Every endpoint for an expired game (`/api/games/:id/replay`, `/feedback`, the viewer, the archive file and roster, and `/api/rounds/:round/clans/:clan`) answers **`410 Gone`** with a hint that the archive only keeps recent rounds; `GET /api/games/:id` still answers, with `expired: true` and no links.

**Why:** the data has to be collected over time, stored and shaped by the teams. A team that does not collect continuously loses games for good.

---

### 12. Thinner feedback

**Decision:** per clan and game, feedback is `points`, `rank` (1 for the biggest stash, shared on ties), final `stash`, and the team's own errors: `turns` (`ok`, `invalid`, `timeout`, `crash`, `outOfTime`), `ignoredOrders` (`unknownGnome`, `invalidAction`), and, for the team itself only, `errors`: the first 20 errors in turn order, each `{ turn, kind, message }`, with `moreErrors` counting the rest. A crash carries the clan's error and stack, a timeout the cap it missed, an ignored order which key or action was wrong, cut to its first 40 characters. Only the listed errors are built; the rest are counted from what the engine already counted, so a clan that sends thousands of bad keys a turn costs the server nothing more at the end of the game.

Stash over time, the economy breakdown, movement efficiency, knockouts, recruits, turn timing and the rich per-team round summaries are gone from every endpoint. All of it can be derived from the team's own part of the archive, and doing that is the teams' work. The rankings stay as it was.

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

### 14. A page per clan (`/clans/:clan`), and Your Team (`/team`)

**Decision:** Every clan has a page at `/clans/<dashed name>`, and the rankings on the lobby link to it. It is the round feedback for people: the agent reads the JSON, and the team reads the page (`server/web/clan.html`). A clan keeps its page after it is retired or abandoned. `/clans/<id>` and `/clans/<old dashed name>` answer `301` to the current one.

- **What it shows:** the clan's name, the team that plays it, its place in the rankings, a bar per round with the points it took and a mark where each new version first played, and one round read closely. A round opens with what to check after an upload (turns lost and ignored orders), then its points and stash against the round before, then its four games: every clan's final stash, the clan's place, and links to watch the game from the clan's own view and over the whole map. A table at the foot gives each uploaded version's averages and the models it was built with, which is what a team needs when it picks the version to have active at the freeze. A retired clan's page says its team retired it, and an abandoned clan's that its team left it.
- **The feedback and no more:** the page shows what decision 12 left in the feedback, and none of what it took out. Stash over time, the economy, fights and timing are still the teams' to work out from the archive.
- **It follows the rounds:** the page shows the latest round and moves on when a new one is done. Picking an older round holds it there until the team asks for the latest again.
- **Scores outlive the game files:** points, stashes and places come from the round summaries, which are kept all event. The turn figures and the links to a round's games go when the round expires (decision 11), and the page says so.
- **Public, with one thing for the team:** the page shows what the public API serves to anyone, and a team can look at a rival's page just as its people can watch a rival's games. The clan's own error messages are the exception, as they are in the API (decision 12). Behind the login proxy, a member of the clan's team sees them under each game, by their login: the turn, what went wrong, and the message with its stack. On a server without the proxy, anyone who enters the team's token on the page sees them instead: the page checks the token against `GET /api/team`, refuses another team's, and keeps it in that browser's local storage until it is forgotten.
- **Your Team shows a person their team:** `GET /team` (`server/web/your-team.html`, filled in by `server/your_team.ts`) shows a logged-in person on a team its name, its members and open invitations, a field to invite a teammate, the token with one line (give this to your agent), the active clan and the retired and abandoned ones, the team's colours, and a button to leave, which asks the last member to confirm that the team ends.
- **Your colours:** a member picks the team's hat and tunic colours from sixteen swatches each and presses Wear these (`POST /team`, `action=kit`, `hat`, `tunic`). Colours another live team wears are refused (`409`), so no two teams look alike. The picture of the gnomes and burrow is drawn by the server (`GET /kit.png?hat=…&tunic=…`, `server/kit_image.ts`, painted as the viewer paints them), so the form works without a script: Preview (`GET /team?hat=…&tunic=…`) shows picked colours before they are worn. A script of the server's own (`/kit-picker.js`, `server/web/kit-picker.js`) redraws the picture as colours are picked and marks the ones other teams wear. The agent has no API for colours. A person on no team gets their invitations with a Join button each, a button to create a team, and a form to join with a team's token. Its forms post back to `/team` (`POST /team`, with an `action`), refuse a request from another site, and send the browser back to `/team` with a note of what was done. `/clan`, its old address, answers `301` to it.
- **Teams shows every team:** `GET /teams` (`server/web/teams.html`, filled in by `server/teams.ts`) lists the live teams in the order they were created, each with its colours, its name, its members by their names on the list of people, its active clan with its place in the rankings or "No clan yet", and its retired and abandoned clans, each linked to its page. It answers who is on which team, which the rankings cannot, since they list only active clans. It shows nothing private: no tokens, invitations, error messages or email addresses. A team that has ended is not on it. Behind the login proxy it marks the person's own team, with a link to Your Team; that is all the login does there. It has no API twin: an agent has no use for it.
- **Only behind the login:** who is asking comes from `X-Auth-Request-Email`, which the login proxy sets (see [Behind a login](#behind-a-login)). The server cannot check it, so Your Team does any of this, and shows a token, only with `--behind-proxy`. Without it, Your Team says that teams register through the API on this server and points to the rankings.
- **One request for the history:** `GET /api/clans/:clan` gives the clan's names, status, team, versions, row in the rankings and its latest 60 rounds, about what the day holds, each with the version that played and the clan's four games. How the turns went in a round comes from `GET /api/rounds/:round/clans/:clan`.
- **Self-contained, like the lobby:** one HTML file with its styles and script inline, no build step and nothing from the network.

---

### 15. Practice games (`POST /api/practice`)

**Decision:** A team sends a clan as it would upload one, and the server plays one game with it right away and answers with everything there is to know about that game. Nothing is saved.

**Why on the server:** the teams do not get the engine. Handing it out compiled or obfuscated would not keep it from an agent with a shell (`deno compile` keeps the source in the binary as text, and a container image is a directory of files). And an engine with the server's laundry in it, however well sealed, would answer where the laundry lands for any game number, which is the puzzle. A game played on the server gives the teams what they wanted from a local game: a result now, not at the next round, that nobody else sees and that does not touch the rankings.

- **Who plays:** the clan in the request, the team's active clan as it plays in the rounds across the map from it, and the house starter clan in the other two seats. The active clan is there so that one game answers "is this better than what we have", so a team without one gets `404`. In the game the clan in the request goes by the active clan's id and name, the active clan by `<id>-v<version>` and `<name> v<version>`, so no two clans share an id, and the house clans by `house-starter` and `house-starter-2`, of the team `house`.
- **Played on a finished game:** the map, the laundry seed and the game number come from the replay of a game in the archive: `?game=<n>` picks it, and left out the server picks one at random. So practice has the server's real laundry and a real game number in `state.game`, and the same game can be practised on again with another clan or from another seat (`?seat=<c>`, random if left out).
- **It gives nothing away:** that game's laundry is in the viewer for anyone to watch, and in the archive file of every team that played it, and laundry does not look at the gnomes, so the baskets of a practice game are the ones already shown. A test holds this: the laundry lines of a practice game equal those of the game it was played on. A game not in the archive cannot be practised on, so no laundry is shown before its game has been played. Only games played with the config and laundry the server has now are used, so a game from before a restart with other settings answers `409`.
- **Nothing kept:** no game number is used up, and no replay, archive entry, feedback file, version or point in the rankings is written. The clan's source lives in a temp file for the length of the request. So there is no viewer link either: the answer is all there is.
- **The answer:** `basedOn` (the game it was played on), `seat`, `clans` (who sat where: the `clan` id and name, the `team`, and what it `is`: `practice`, `live` or `house`), `feedback` for all four clans as a round gives it, with error messages for the team's own two clans, `waitedMs`, `wallMs`, and `events`: the game as NDJSON text, line for line what its archive file would hold, with `"practice": true` on the first line. It is in full, every clan's orders and positions included, since each clan in it is the team's own or a house clan. `jq -r .events` writes it out as a file the team's archive tooling reads unchanged.
- **Preflight first:** the clan goes through the upload's preflight, and a clan that fails it answers `422` as an upload does, with no game played.
- **Rounds come first:** practice games are played `--practice N` at a time (default 1, 0 turns them off) and wait their turn in the order they were asked for. None starts while a round or the backlog is being played, nor in the last 5 seconds before a round is due (a quarter of the interval if that is shorter), and a round waits for a practice game that is still going. A waiting request stays open: `waitedMs` says how long it waited. A game between quick clans takes about a third of a second, so the queue moves fast.
- **One per team at a time (`429`):** like the preflight, so one team's loop cannot fill the queue.
- **Closed for the final (`423`):** once clans are frozen there is nothing left to try out, and the final gets the cores. Waiting requests are turned away at the freeze.

---

### 16. The phases of the event

**Decision:** the event is in one of six phases, always in this order: `rounds`, `last-rounds`, `last-call`, `frozen`, `final`, `results`. Nothing moves it on but the organizer and, for the two steps in between, the last round finishing and the last call running out. `DESIGN.md` ("The final") says what each is for.

- **One state, kept on disk:** the phase, the rounds left, the length of the last call, when uploads close and when the clans were frozen are one small file, `event.json` in the data directory, written atomically at every change. It replaces a `frozen` flag that lived in memory and was lost in a restart. A file that cannot be read stops the server at startup, since a guess could unfreeze the clans.
- **The round coordinator owns it:** rounds are what the phase starts and stops, so `RoundCoordinator.organize()` is the one place it changes, for the API and the admin page alike. It answers a sentence when something cannot be done in the phase, which the API gives as `409`.
- **Counting the last rounds:** a round counts if it started in the last rounds, so the one in play when the organizer ends the rounds does not. The last call starts when the last of them has finished and its results are out, not at a time worked out in advance, so a slow round does not eat into it.
- **The deadline holds to the millisecond:** every look at the phase first freezes the clans if the last call has run out, so an upload a millisecond late is refused even if the timer that announces the freeze has not fired yet. An upload is let in or refused when all of it has arrived, before its preflight, so one that arrived in time is saved even if its check finishes after the freeze, and one whose first bytes came in time but whose source came after is refused.
- **What is closed when frozen (`423`):** uploading, creating and retiring a clan, practice games, creating a team, and the last member leaving one. Renaming a clan and picking colours stay open: they change nothing that plays.
- **No rounds from the last call on:** the clock stops and `POST /api/admin/round` answers `409`. Going back to rounds starts the clock again. A round being played when the organizer freezes the clans is played to its end; one that had not yet taken its clans is dropped.
- **Every status answer says it:** `GET /api/health`, `GET /api/rankings`, `GET /api/team` and the `status` of `GET /api` all carry `phase`, `roundsLeft` (in the last rounds), `lastCallMinutes` (in the last rounds and the last call), `uploadsCloseAt` (in the last call), `frozen`, and `phaseNote`: the same in a sentence, for an agent to pass on to its team. An agent that waits for a round that never comes finds out why wherever it looks.
- **The pages say it too:** the rankings page (`/live`) and every clan page show a banner under the header from the last rounds on: how many rounds are left, then the last call counting down in large figures, then that the burrows are sealed. The status pill and the clock beside it follow. Both pages take the wording from one script, `/phase.js`, so the big screen and the laptops never disagree. `roundsLeft` is how many more rounds start, so while the last one is being played it is 0 and the pages say so. The game on the rankings page is headed as a replay of a game from its round, and once the last round is over, from the last call on, no replay is shown there: a game going on beside "no more rounds are played" looks like one more round. The round's games keep their Watch links.
- **An upload says where it plays:** `activeFromRound` is the next round while another round starts, and `null` once the last round has begun and from the last call on, when the message says that the version plays the final. Retiring a clan then says that a team without an active clan is not in the final.
- **Undoing:** until the final starts, every step can be taken back (see `POST /api/admin/phase`). From the last call, one more round goes back to the last rounds for that round and then starts the last call again in full.

---

### 17. The admin page (`/admin`)

**Decision:** the organizer runs the day from a web page, not from `curl`: the phase of the event with the six phases in a row, what is happening right now in one large line, the one step that comes next with what can be taken back, and every team with its clan, its version and its last upload. A team without a clan is listed first and marked, since it is not in the final as things stand. `server/admin.ts` draws it and `server/http.ts` decides who sees it.

- **Behind the login proxy, the organizer's login:** the server is given the organizer's login email at startup (`--admin-email`, or `UNDERPANTS_ADMIN_EMAILS` with commas between several, so that the address is in the deployment and not in the repo). The page and its forms answer to that login and no other: anyone else gets `403` and a page that shows nothing. The admin token is no second way in there, as a cookie or as a form, so on the public server there is one way to be the organizer. With no email given the page is off (`403`).
- **Without the proxy, the admin token:** nobody is logged in on a development laptop, and the email header is anyone's to send, so it lets nobody in. The page asks for the admin token instead (`401` until it has it), checks it as the admin API does, and keeps it in a cookie for the browser session: `HttpOnly`, `SameSite=Strict`, and for `/admin` only. Without `--admin-token` the page is off.
- **Forms, like Your Team:** every step is a form that posts to `/admin`, answered with `303` back to the page, or with the page and a sentence at the top when something cannot be read (`400`) or cannot be done in this phase (`409`). A form sent from another site is refused (`403`, by `Sec-Fetch-Site`). The page is outside `/api`, where the proxy requires the login and sets the email header itself.
- **The same steps as the API:** a form's fields go through the same reader as the body of `POST /api/admin/phase`, and through `RoundCoordinator.organize()`, so the page can do nothing the API cannot and the other way round.
- **It keeps itself current:** a small script of the server's own (`/admin.js`) ticks the countdowns every second and fetches the page again every two seconds, swapping in the cards that changed. A card with a number being typed in is left alone until the phase changes under it. The page's Content-Security-Policy lets it fetch from the server itself and nowhere else.
- **Every upload (`/admin/uploads`):** the same access as the page, and a `GET` only. `ServerStore.allUploads()` gives every kept version of every clan, newest first, with its team and clan. Each is a `<details>` row: a line to scan, and all the metadata when opened. Each upload also keeps the `User-Agent` it came with (`userAgent` in the clan's `meta.json`), shown here and never to the team. `/admin.js` fetches the list every five seconds, puts new uploads on top and swaps only rows that are folded, so one being read stays open.
- **A link for the organizer:** behind the proxy the footer of every page says who is logged in; the organizer's also links to `/admin`. Nothing else on the site points there.
- **The final too:** from the frozen phase the page starts the final, and in it offers the one step that comes next: nothing while the qualifier shows itself, then each grand final game and its result in turn, then the results (decision 18). Starting the final and discarding it are forms with a box to tick first. The card with the step is swapped as the final moves on, so the button on the screen is always the next one.

---

### 18. The final

**Decision:** the final is a qualifier that plays and shows itself and a grand final that the organizer runs game by game. `DESIGN.md` ("The final") says why it has two stages. `server/final.ts` holds what a final is and what the pages are shown of it; the round coordinator plays the games.

- **Kept apart from the rounds:** the final is one file, `final.json` in the data directory, and its replays are in `final/`. Its games get game numbers like any game, since the laundry goes by them, but they are in no round, so nothing that lists or serves a round's games comes across them: not `/api/games`, the feedback, the archive, the rankings or the clan pages' rounds. A team's agent cannot ask for them.
- **The clans it starts with:** every active clan at its latest version when the organizer starts it, seeded by its place in the rankings then. The seed breaks ties. A team without an active clan is not in it, and with no clan at all the final does not start (`409`).
- **The qualifier, in five waves:** a wave is every clan playing four games, once in each seat: the matchmaking of a round, on maps that no round has. With fewer than four clans, house clans fill the seats and take no place. The waves are played one after another, as fast as they go.
- **Shown from a time the server sets:** a wave is shown from when it has been played, or from 15 seconds after the wave before it was, whichever is later. So the qualifier is on the screen for at least 75 seconds, and with many clans for as long as its games take. The final's page is given a wave only from its time (`GET /final/state` holds back the rest), and that answer carries the server's clock, so every screen shows the same moment and a reloaded page picks the show up where it is.
- **Who is through:** by points, then by underpants hauled home over the 20 games, then by seed. The best four are named when the last wave has had its time on the screen, not before.
- **The grand final:** four games between the four, moved round one seat each game, so each sits in each seat once. The organizer starts a game: it is played at once, and from then on the game viewer plays it back, which is how the big screen shows it. Its stashes and points are held back from the page until the organizer shows the result. A tie on points goes to the bigger stash over the four games, then to the better place in the qualifier.
- **The results:** shown by the organizer after the fourth game's result. The phase becomes `results`, and only then does `GET /api/final` give the ranking, and a clan's page its place.
- **Restarts:** every wave and every grand final game is written down when it has been played. A server stopped in the qualifier plays on from the first wave it had not finished; one stopped with a grand final game on the screen still has it, waiting for its result to be shown.
- **Discarding:** the one way back. The final and every game in it are deleted and the phase is `frozen` again, as before it started. It is for dry runs, and for a final that went wrong.
- **The final's page (`/final`):** one page for the big screen that shows whatever the final is at: the line-up, the qualifier with its games flying in and its table moving, the four who are through, each grand final game in the viewer, its result, and the results. It asks `GET /final/state` every second. `/final?rehearsal` runs the same show from made-up clans, with no final, for trying it on the room's projector. A grand final game is shown in the game viewer inside the page, opened with `?screen`: the viewer's own controls and key hints go, and the viewer takes the whole width of the screen. The finalists' table is left out while a game plays: it shows between games, with each result. The rankings page sends itself to `/final` if it is open when the final starts, and the banner on it and on the clan pages links there.

---


## HTTP API Reference

### Public Endpoints

| Method & Path | Description |
|---|---|
| `GET /` | The root page: the command that clones the starter kit, then a list of what is on the site, with links to the about page, the welcome page, Your Team, the Teams page, the rankings, the API quickstart and the API (returns API index JSON if `Accept: application/json`). |
| `GET /live` | Big-screen Web Lobby & Rankings. |
| `GET /quickstart` | The API quickstart: the calls a team's agent makes, in order, as `curl`. |
| `GET /admin` | The admin page (decision 17), for the organizer: `200` for the organizer's login behind the proxy, or with the admin token's cookie without it; `401` with a form for the token on a server without the login; `403` for anyone else, and where nobody can be the organizer. |
| `POST /admin` | The admin page's forms: `action` is `end-rounds` (with `rounds` and `lastCallMinutes`), `add-round`, `add-minute`, `freeze`, `reopen` (with `lastCallMinutes`) or `back-to-rounds`, as `POST /api/admin/phase` takes them; `final-start`, `final-play-game`, `final-show-result`, `final-show-results` or `final-discard`, as `POST /api/admin/final` takes them (`final-start` and `final-discard` with `confirm=yes`); or `login` (with `token`) without the proxy. `303` back to the page; `400`, `409` with the page and a sentence; `403` from another site or another person. |
| `GET /clans/:clan` | A clan's page, by its dashed name: its standing, each round it played with its four games, and its versions side by side, each with when it was uploaded, how long it was live and its first places as a share of its games. An id or an old dashed name answers `301` to the current one; `404` for no clan. |
| `GET /kit.png?hat=…&tunic=…` | A kit as a picture: two gnomes and a burrow in those colours, 320 × 96. The colours are the ids in `viewer/browser/kits.js`. |
| `GET /team` | The Your Team page (decision 14). Behind the login proxy: a person's team, members, invitations, token and clans, or the forms to create or join one. Without it: how teams get going on this server. |
| `POST /team` | The Your Team page's forms, from a logged-in browser behind the proxy, as form data with `action`: `create`, `invite` (`who`: an address or a name on the list), `withdraw` (`email`), `accept` (`team`: the inviting team's id), `join-token` (`token`), `leave` (`confirm=end` for the last member). `303` back to `/team?done=<what>`; the page again with the problem otherwise (`400`, `403`, `404`, `409`, `423`). |
| `GET /clan` | `301` to `/team`. |
| `GET /teams` | The Teams page (decision 14): every live team, oldest first, with its colours, its members by name, its active clan and its place in the rankings, and its retired and abandoned clans. |
| `GET /api` | Self-documenting API map, public game rules (including `carryCap`), time budget, archive line format and retention, and live server status (including `nextGame`). |
| `GET /final` | The final's page, for the big screen (decision 18): the line-up, the qualifier, the grand final and the results. `/final?rehearsal` runs the show from made-up clans. |
| `GET /final/state` | What the final's page is shown: the server's clock, the phase, the clans of the final, the waves shown so far with the table after each, who is through, the grand final's games (their figures held back until each result is shown) and the results. Outside `/api`, so behind the login where there is one. |
| `GET /api/final` | For a team's agent: `phase`, and `results`, the final ranking (`place`, `clan`, `name`, `slug`, `team`, `decidedIn`, `points`, `stash`), which is `null` until the results have been shown. The final's games are in no API. |
| `GET /api/health` | Health check (`ok`, `round`, `carryCap`, `roundInProgress`, `nextRoundAt`, the phase fields, `uptimeMs`). The phase fields are `phase` (`rounds`, `last-rounds`, `last-call`, `frozen`, `final` or `results`), `roundsLeft`, `lastCallMinutes`, `uploadsCloseAt`, `frozen` and `phaseNote` (decision 16). |
| `GET /api/rankings` | Rolling rankings of the active clans, ranked by points per game (`clan`, `name`, `slug`, `team`, `avgPointsPerGame`, `points`, round-by-round points, rank trends, the team's `kit` colours), active `carryCap`, featured game, next round timestamp. |
| `GET /api/rounds` | List of completed rounds (newest first), including each round's `carryCap` and its leading clan. |
| `GET /api/rounds/latest` | Summary of the latest completed round (`carryCap`, games with game numbers, clans, teams, stashes and points, per-clan points for the rankings in `clans`, `retained`). |
| `GET /api/rounds/:round` | Summary of round `:round`. |
| `GET /api/rounds/:round/clans/:clan` | One clan's feedback for round `:round` (or `latest`), by id or dashed name: per game `points`, `rank`, `stash`, `turns`, `ignoredOrders`; with its team's bearer token also its `errors` messages (`errorsShown`). `410` once the round has expired. |
| `GET /clans/:clan/rounds/:round` | The same, for the clan's page, behind the login: a member of the clan's team logged in also gets the `errors` messages. |
| `GET /api/clans/:clan` | One clan's public profile, by id or dashed name (current or old): `id`, `name`, `slug`, `oldSlugs`, `status` (`active`, `retired`, `abandoned`), `team`, `versions` (with `models`), its row in the rankings, and its latest 60 rounds, newest first, each with the version that played, points, average stash, `retained`, and the clan's games (seat, clans, teams, versions, stashes and points by seat). Also `loginProxy`. |
| `GET /clans/:clan/profile` | The same, for the clan's page, behind the login, with `member`: whether the person logged in is on the clan's team. |
| `GET /api/games/:id` | Summary (game number, `carryCap`, clans, teams, stashes, points) and links for one game; `expired: true` once its files are gone. |
| `GET /api/games/:id/replay` | Raw version-1 `Replay` JSON (with `game`, `laundry`, `clans`, `config.carryCap`), admin token only: it holds every clan's orders. `403` for anyone else, with a hint to the archive. (Private and immutable; `410` once expired.) |
| `GET /api/games/:id/feedback` | Public feedback for all 4 clans in that game, in `feedback` by seat: points, rank, stash, turn statuses and ignored order counts (immutable; `410` once expired). |
| `GET /api/archive?after=<cursor>&limit=<n>` | Archived games, oldest first, page by page (`games`, `next`, `more`, `missed`). With a team's bearer token, each game has `clan`: the clan number the team played in it, or `null`. |
| `GET /api/archive/games/:id.ndjson` | One game's raw events, one JSON line per fact. A team's bearer token gets its own clan's lines of a game it played (`401` without one, `403` if it did not play); the backlog is open in full; the admin token gets every game in full (decision 11; `410` once expired). |
| `GET /api/archive/games/:id/roster` | Which clan (id, name) and which team played which clan number in that game (`410` once expired). |
| `GET /games/:id/` | Animated pixel-art browser replay viewer (supports `?turn=N&view=1..4`; `410` once expired). |
| `GET /games/:id/events` | Server-Sent Events stream of frames for the browser viewer, with every clan's moves. Needs `?ticket=`, which the viewer page `/games/:id/` carries, or the admin token; `401` otherwise (see [The viewer's ticket](#the-viewers-ticket)). |
| `GET /welcome` | Welcome page for people who have just logged in: what the game is and what to do next, greeting by the login's `X-Auth-Request-Email` when there is one (see [Behind a login](#behind-a-login)). |
| `GET /about` | About page for people: a quick intro to the game and its rules, with the numbers from the server's own settings (`server/web/about.html`, filled in by `server/about.ts`). |
| `POST /api/teams` | Only on a server without the login proxy: register a team, `{"name": "gnomads"}` (1 to 32 characters with a letter or digit). `201` with `team` (`id`, `name`) and its `token`. `400` for a name that cannot be used, `403` behind the proxy or with `--no-self-registration`, `409` if a team goes by that name, `423` if frozen. |

### Team Endpoints (`Authorization: Bearer <team-token>`)

| Method & Path | Description |
|---|---|
| `GET /api/team` | The team: `team` (`id`, `name`), `members` (`email`, `name`, `joinedAt`), `invitations`, `clan` (the active clan's `id`, `name`, `slug`, or `null`), `clans` (every clan it has had, with `status`), and the round clock. |
| `GET /api/team/members` | The people on the team and the people invited, by login email (`members`, `invitations`, `maxMembers`). |
| `POST /api/team/members` | Invite a teammate: `{"email": "anna@example.com"}`, the address they log in to the site with. `200` with `invited` (or `member` if they are on the team already) and the lists; `400` for something that is not an address, `403` with 20 open invitations. They join on their own Your Team page. |
| `DELETE /api/team/members` | `{"email": "..."}`: withdraws the person's invitation, or takes a member off. `409` for the last member, `404` if they are neither on the team nor invited. |
| `POST /api/clan` | Create the team's clan: `{"name": "Laundry Lords", "source": "<TypeScript>", "models": ["model-a"]}` (`models` optional). Runs the sandboxed preflight first. `201` with `clan` (`id`, `name`, `slug`), `clanPage`, `submission` (version 1) and `activeFromRound`. `400` for a name that cannot be used or bad models, `409` if the team has an active clan or the dashed name is taken, `422` if the source fails the preflight (nothing is created), `423` if frozen, `429` if a check is already in flight. |
| `GET /api/clan` | The active clan's `clan`, `active` version and `history` (`?source=1` downloads its active source). `404` without an active clan. |
| `PUT /api/clan` | Upload a new version of the active clan (raw TypeScript body), with the models in `X-Models: model-a, model-b` (optional). Runs the sandboxed preflight first; `200` on pass, `422` on failure (keeping the previous version active), `404` without an active clan, `423` if frozen, `429` if a check is already in flight. |
| `PATCH /api/clan` | Rename the active clan: `{"name": "New Name"}`. `200` with the new `clan` and `oldSlugs`; `400`, `404`, or `409` if the dashed name belongs to another clan. |
| `DELETE /api/clan` | Retire the active clan: it stops playing from the next round and leaves the rankings; its games, archive, page and name stay. `200`; `404` without an active clan, `423` if frozen. |
| `POST /api/clan/check` | Dry-run sandboxed preflight (raw TypeScript body), with or without an active clan. Returns `200` on pass or `422` with diagnostics; never saves. |
| `POST /api/practice?game=<n>&seat=<c>` | Play one practice game now with the clan in the body (raw TypeScript), against the team's active clan and two starter clans, on the map and laundry of archived game `n` (random if left out), in seat `c` (random if left out). Returns `200` with `basedOn`, `seat`, `clans` (each with its `clan` id and name, `team` and what it `is`), `feedback` and `events` (the game as archive NDJSON, in full); saves nothing. `400` for a bad `game` or `seat` or an empty body, `404` for a game not played yet or without an active clan, `409` if there is no finished game to play on, `410` for a game that has left the archive, `422` if the clan fails preflight, `423` if frozen, `429` if the team has a practice game in flight, `503` if practice games are off. |

### Admin Endpoints (`Authorization: Bearer <admin-token>`, opt-in via `--admin-token`)

| Method & Path | Description |
|---|---|
| `POST /api/admin/round` | Trigger a round immediately (joins the in-flight round if one is already running). `409` with no active clans, and from the last call on, when no rounds are played. |
| `GET /api/admin/phase` | The phase fields, as every status answer has them. |
| `POST /api/admin/phase` | Move the event on or back: `{"do": "end-rounds", "rounds": 3, "lastCallMinutes": 2}` (three and two if left out), `{"do": "add-round"}`, `{"do": "add-minute"}`, `{"do": "freeze"}`, `{"do": "reopen", "lastCallMinutes": 1}` (frozen clans get a new last call) or `{"do": "back-to-rounds"}`. `200` with the phase fields, `400` for a body that cannot be read, `409` for what cannot be done in this phase. |
| `POST /api/admin/final` | Run the final: `{"do": "start"}` (from frozen clans), `{"do": "play-game"}` (the next grand final game, once the qualifier has been shown to its end), `{"do": "show-result"}`, `{"do": "show-results"}`, or `{"do": "discard"}` (throws the final away and goes back to frozen). `200` with the phase fields and `step`, what comes next; `400` for an unknown step, `409` for one that cannot be taken now. |
| `POST /api/admin/freeze` | The old way to freeze the clans at once (`{"frozen": true}`) or go back to rounds from any phase before the final (`{"frozen": false}`), kept for scripts. `200` with the phase fields. Unlike before, the freeze outlasts a restart. |
| `GET /api/admin/teams` | Every live team: id, name, members, invitations, active clan and clans. |
| `POST /api/admin/teams` | Add a team with a name and no members: `{"name": "gnomads"}`. `201` with its `id` and `token`. Its agent creates its clan like any team's. |
| `POST /api/admin/teams/:id/token` | Replace a team's lost token. `200` with the new one; the old one stops working. |
| `PATCH /api/admin/clans/:clan` | Rename a clan, by id or dashed name: `{"name": "New Name"}`, as `PATCH /api/clan` does. |

---

## Agent `curl` Cookbook

```sh
export SERVER="http://127.0.0.1:8080"
export TOKEN="dev-gnomads"   # from the Your Team page; a demo team's here

# Discover endpoints, rules, and countdown
curl -s "$SERVER/api" | jq

# Your team, its members and its active clan (or null)
curl -s "$SERVER/api/team" -H "Authorization: Bearer $TOKEN" | jq

# Create the team's clan, once (the demo teams have theirs already)
jq -n --arg name "Laundry Lords" --rawfile source clan.ts '{name: $name, source: $source, models: ["model-a"]}' \
  | curl -s -X POST "$SERVER/api/clan" -H "Authorization: Bearer $TOKEN" -d @- | jq
export CLAN="$(curl -s "$SERVER/api/team" -H "Authorization: Bearer $TOKEN" | jq -r .clan.id)"

# Dry-run test a draft clan before activating it
curl -s -X POST "$SERVER/api/clan/check" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @clan.ts | jq

# Upload a new version (fails fast with 422 if broken, keeping your previous working version)
curl -s -X PUT "$SERVER/api/clan" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Models: model-a" \
  --data-binary @clan.ts | jq

# Rename the clan, or retire it (only when the team asks)
curl -s -X PATCH "$SERVER/api/clan" -H "Authorization: Bearer $TOKEN" -d '{"name": "Gnome Sweet Gnome"}' | jq
curl -s -X DELETE "$SERVER/api/clan" -H "Authorization: Bearer $TOKEN" | jq

# Play a practice game now: nothing is saved, so keep the answer
curl -s -X POST "$SERVER/api/practice" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @clan.ts -o practice.json
jq 'del(.events)' practice.json
jq -r .events practice.json > practice.ndjson

# Invite a teammate: they press Join on their own Your Team page
curl -s -X POST "$SERVER/api/team/members" -H "Authorization: Bearer $TOKEN" -d '{"email": "anna@example.com"}' | jq

# Inspect the rolling 5-round rankings
curl -s "$SERVER/api/rankings" | jq

# Your feedback from the latest round: points, rank, stash and your own errors
curl -s "$SERVER/api/rounds/latest/clans/$CLAN" -H "Authorization: Bearer $TOKEN" | jq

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

Open `http://127.0.0.1:8080/` in your browser to see the live rankings and featured game replay. On the first start each demo team creates its clan through the API, named after the team, with the starter clan.

To try the Your Team page on a laptop, start the server with `--behind-proxy` and send the login header yourself, for instance with a browser extension that sets `X-Auth-Request-Email`, or with `curl -H "X-Auth-Request-Email: anna@example.com"`. Never do that on an address anyone else can reach.

### Event / dry-run setup

People create their teams on the Your Team page, so the server starts with none. It runs behind the login proxy, listening only where the proxy reaches it:

```sh
deno task serve \
  --host 127.0.0.1 \
  --behind-proxy \
  --no-demo-teams \
  --players ./players.csv \
  --data ./event-data \
  --admin-token "$ADMIN_TOKEN" \
  --admin-email "$ORGANIZER_EMAIL"
```

The organizer then runs the day from the admin page, `/admin`: it answers to that login alone (decision 17).

The list of people may instead be `players.csv` in the data directory. The organizer can still add a team with a name and no members (`POST /api/admin/teams`), or give teams at startup in a `teams.json` file (never commit real tokens!):

```json
[
  { "name": "gnomads", "token": "replace-with-random-token-1" },
  { "name": "burrow-bandits", "token": "replace-with-random-token-2" }
]
```

```sh
deno task serve \
  --host 127.0.0.1 \
  --port 8080 \
  --behind-proxy \
  --teams teams.json \
  --data ./event-data \
  --interval 60 \
  --parallel 2 \
  --practice 1 \
  --window 5 \
  --retain 10 \
  --backlog 8 \
  --carry-cap 2 \
  --admin-token "$ADMIN_TOKEN" \
  --run-first
```

Each such team's agent creates its clan with `POST /api/clan`, like every team's.

When it is time to end the rounds, the organizer presses End the rounds on the admin page: three more are played, then comes a last call of two minutes with uploads still open, and then the clans are frozen for the final. The same through the API:

```sh
curl -s -X POST "http://127.0.0.1:8080/api/admin/phase" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"do": "end-rounds", "rounds": 3, "lastCallMinutes": 2}' | jq
```

### As a container

The `Containerfile` in the repo root packages the server as an image: the Deno runtime plus the source files `serve.ts` imports. There is no build step, and the server needs nothing from the network when it runs.

The image is built where it runs: on the laptop, or on the server from a checkout of this repo. It is not pushed to a registry, and nothing builds it automatically.

```sh
podman build -t underpants-game .
podman run --rm -p 127.0.0.1:8080:8080 \
  -v underpants-data:/data \
  -v ./players.csv:/data/players.csv:ro \
  -e UNDERPANTS_ADMIN_TOKEN="$ADMIN_TOKEN" \
  -e UNDERPANTS_BEHIND_PROXY=1 \
  -e UNDERPANTS_ADMIN_EMAILS="$ORGANIZER_EMAIL" \
  underpants-game
```

- **Docker:** works the same. It does not look for a `Containerfile` by itself, so name it: `docker build -f Containerfile -t underpants-game .`.
- **Flags:** anything after the image name replaces the default flags, which are `--host 0.0.0.0 --data /data --no-demo-teams`. Repeat the ones you still want: `podman run ... underpants-game --host 0.0.0.0 --data /data --no-demo-teams --interval 120`.
- **Teams:** the image starts with none. Behind the login proxy (`UNDERPANTS_BEHIND_PROXY=1`, or `--behind-proxy`), people create them on the Your Team page; without it, teams register through `POST /api/teams`. The demo teams' tokens are in `serve.ts`, so a server on a public address must not have them. The organizer can also add teams through `POST /api/admin/teams`, or mount a teams file and pass `--teams`.
- **Only the proxy reaches it:** inside the container the server listens on every address, so publish its port where only the proxy can reach it (`-p 127.0.0.1:8080:8080` with the proxy on the same host), never on a public address. Anyone who reaches the port around the proxy can send any login email.
- **The list of people:** mount it read-only as `/data/players.csv`, as above, or anywhere with `--players`. It is not copied into the data volume, and it is not in the image.
- **Admin token:** set `UNDERPANTS_ADMIN_TOKEN` rather than passing `--admin-token`, which would show in the process list. If the variable is unset or empty, the admin routes stay disabled.
- **The organizer's login:** set `UNDERPANTS_ADMIN_EMAILS` to the organizer's login email (several with commas between them), or pass `--admin-email`. Behind the proxy that login gets the admin page, `/admin`; without it nobody does.
- **Behind the proxy:** `UNDERPANTS_BEHIND_PROXY` set to `1` or `true` turns it on; `0`, `false`, empty or unset leave it off, and any other value stops the server.
- **Data:** everything the server keeps is under `/data`, including `token-secret`, which the tokens are worked out from. Mount a volume there, or it is gone with the container.
- **Lockdown:** the image runs as the unprivileged `deno` user (uid 1993) and writes only to `/data`, so it works with a read-only root filesystem and all capabilities dropped (`--read-only --cap-drop ALL`).
- **CPU:** do not give the container a CPU limit below four cores. A game's four clans think at the same time, and a throttled container makes them miss the 50 ms turn cap through no fault of their own.
- **Deno version:** `DENO_VERSION` in the `Containerfile` must match `mise.toml`. Clans run on that binary, so a different version means different timing and a different sandbox from a local game.

### Behind a login

The public server sits behind a reverse proxy, not part of this repo, that asks for a login before any browser page outside `/api`. `/api` stays open, since the teams' agents call it with `curl` and a bearer token. The game server itself checks no login and uses no cookies: it is told it runs behind the proxy with `--behind-proxy`, and then trusts `X-Auth-Request-Email` on every path outside `/api`, where the proxy has required a login and set the header itself. On `/api` it never trusts the header, since the proxy lets anything through there. That is why the clan page reads its profile and its rounds from `/clans/:clan/profile` and `/clans/:clan/rounds/:round`, which answer as their `/api` twins do and add what a member may see. That is safe only if nothing reaches the server around the proxy, so behind the proxy it listens only where the proxy can reach it.

#### The viewer's ticket

`/games/:id/events` holds every clan's moves, and the teams' agents are to get only their own clan's. The proxy need not ask for the login there: the server guards the stream itself (`server/viewer_ticket.ts`).

- **The page hands out a ticket:** each time the server serves the viewer page `/games/:id/`, it puts a ticket for that game in the page's `<meta name="viewer-ticket">`, and the viewer passes it on as `/games/:id/events?ticket=`. A ticket is an expiry and an HMAC of the game id and the expiry, good for 15 minutes. The page is sent with `Cache-Control: private, no-store`.
- **The stream checks it:** without a good ticket for that game, and without the admin token, the stream answers `401` with a hint pointing to the event archive.
- **Why it keeps agents out:** the viewer page is behind the login, so an agent with `curl` never gets a ticket. Whoever can open the page can watch, the password login included. On a laptop with no proxy, anyone can.
- **No setting:** the key is random, made at startup and kept in memory only. A restart voids every ticket, and an open viewer gets a new one when the page is loaded again. A local viewer (`deno task play`, `deno task view`) serves the page with no ticket and its stream needs none.

`GET /welcome` (`server/web/welcome.html`, filled in by `server/welcome.ts`) is where the proxy sends someone back to after the login. It says in a few lines what the game is, then what to do, in order: create the team on Your Team or join it (behind the proxy; it says so when the person is on a team already), get the starter kit, start the agent in it, and improve the clan round after round. Without the proxy, the first step says that the agent registers the team through the API, or that the organizer hands out tokens. It links to the lobby and to `GET /api`, and the lobby links to it with a small "New here?" under the rankings, next to a link to the API quickstart.

`GET /quickstart` (`server/web/quickstart.html`) is the API quickstart: the calls a team's agent makes, in order, as `curl` with `jq`, each with a copy button, filled in with the server's own address. The root page links to it between the lobby and `GET /api`.

`GET /about` (`server/web/about.html`, filled in by `server/about.ts`) is the page to read before any of that: what the game is, how rounds and the rankings work, and the rules in short. The lobby's "New here?" line and the welcome page link to it.

**One menu, one order.** The about page, the welcome page, the Your Team page, the Teams page and the Live page carry the same menu in the same order: About, Welcome, Your Team, Teams, Live, API, with the page itself marked. Once uploads freeze for the final, the server adds Final after Live, linking to `/final`, and Final takes Live's green. The cards at the foot of a page follow that order too. The root page, `GET /` (`server/web/root.html`), is the way into the site: a list of the same links in the same order, with the API quickstart between Live and API, each with a line on what it is. On every page the gnome in the top left links to it. No page has a log-out link.

The root page is the game's own, not the proxy's, so that the list and the menu are kept in step in one place and the site is the same on a laptop as on the public server. The rankings are at `/live`, not at `/`, on both.

- **The numbers are the server's:** the page's rule numbers, time caps and rankings window are filled in from the server's settings, the same public rules `GET /api` gives out, so a tuned number shows up on the page without an edit.
- **No more than the teams are told:** it says what `AGENTS.md` in the starter kit says, shorter. Giant underpants and the laundry get the same hints as there and nothing else.
- **The same for everyone:** it uses no login header and runs no script.

- **What the login email is trusted with:** the proxy puts the person's address in `X-Auth-Request-Email`, and removes any value a client sent. The welcome page greets by it: the name is the part of the address before the `@`, up to the first `.`, `_` or `+`, capitalised (`anna.svensson@...` is "Anna"), and only if that is letters (with `-` or `'` between them). Otherwise, and without the header, the greeting has no name. Every page has a footer with the address, in lower case and escaped, as "Logged in as", and, behind the proxy, the person's team as "You are in team '...'". A page with that footer is sent with `Cache-Control: no-store`. Only with `--behind-proxy`, and only outside `/api`, does the address decide anything: who is on which team, who sees a team's token on Your Team, and who sees a clan's error messages on its page. Without the flag it is used for the greeting and nothing else, since anyone can send the header.
- **Never cached, little run:** the page is `Cache-Control: no-store`, since it greets one person, and its `Content-Security-Policy` allows inline styles, and images and scripts from the server only. The one script is `/copy.js`, behind the copy buttons.
