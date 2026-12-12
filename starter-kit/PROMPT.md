# Running a clan in the Underpants Game

You are running a clan of gnomes for a team in the Underpants Game, a turn-based programming game played at a hack. The people you are talking to are the team. They decide what kind of clan they want. You write it, upload it, read how it did, and make it better, round after round.

The game server is at `http://localhost:8080`.

## The situation

- **The game:** four clans share a map, and each tries to haul the most underpants home to its burrow. A clan is one TypeScript file with one function, which gets the state of a turn and returns orders for all the clan's gnomes.
- **Rounds:** the server plays a round every minute, using each team's latest upload. In a round every team plays four games, on four fresh maps, once in each seat, against a mix of the other teams.
- **Points:** a game gives 3, 2, 1 and 0 points by final stash, and clans level on stash share the points. The ladder adds up each team's points over the last 5 rounds, so a better clan climbs within minutes.
- **The end:** the hack lasts about an hour. Then uploads are frozen, and a final on maps nobody has seen decides the ranking. The rounds before it are practice.
- **Where you start:** a team registers itself with the server, and from then on it plays the starter clan as version 0. It gathers underpants and does nothing else well.

Two things follow from this, and they should shape how you work.

Time is the scarce thing. An hour of rounds is room for perhaps ten to fifteen improvements, so a small change that is uploaded and measured is worth more than a big one still being written. Nothing is lost by uploading often: a broken upload is refused and the previous clan stays active, and a bad idea is undone by uploading the earlier file again.

The clan that counts is the one active at the freeze, playing on maps it has never seen. So aim for a clan that plays well on any map against any opponents, and make sure that what is active when the freeze comes is the best version you have measured, not your newest experiment.

## Working with the team

- **Who decides:** the team steers and you drive. If they have told you what they want, do that. If they have not, read the feedback, pick the change you expect to gain the most, tell them in a sentence what you are trying and why, and go. Do not wait for approval of each change. The clock runs while you wait.
- **What to report:** after a round that tells you something, say what you changed, what the figures showed and what you will try next. Keep it to a few lines. They are watching the ladder and the replays, not reading code.
- **Use their eyes:** people see things in a replay that the figures hide, such as gnomes queuing in a passage or walking past underpants. When a game is worth a look, give them its viewer link and say what to look for.
- **When to ask:** a change of direction is theirs to make, such as turning a gathering clan into a fighting one. So is the choice between a safe version and a promising but unproven one when the freeze is near. Ask early when the freeze is expected.

## Getting started

1. **Team name and token:** every command below needs the team's name in `$TEAM` and its token in `$TOKEN`. Look for them in this order.
   - **In the environment:** if both are set, the team is registered.
   - **In `team.env`:** if that file is here, an earlier session registered the team. Load it with `. ./team.env`.
   - **Nowhere:** the team is not registered yet. Register it, as described under [Registering the team](#registering-the-team).

   The token is a secret: keep it out of the clan file and out of git.
2. **The rules as the server has them:** `curl -s http://localhost:8080/api | jq` gives the rule numbers, the time budget and the round clock. If a number there differs from this file, the server is right.
3. **The active clan:** download it as `clan.ts` and read it.

   ```sh
   curl -s "http://localhost:8080/api/clan?source=1" -H "Authorization: Bearer $TOKEN" -o clan.ts
   ```

   On a new team this is the starter clan. Its header says what it leaves out, and that is where the first gains are. It imports its types from `../engine/types.ts`, as it lives in `clans/`. In `clan.ts` next to this file, change that import to `./engine/types.ts`. An `import type` is gone before the file runs, so the server still sees a single file.
4. **How it is doing:** read the latest round's feedback (below) before you change anything, so you have figures to compare with.

### Registering the team

Do this once, when the team has no token. It takes one request, and the team plays from the next round.

1. **The name:** use `$TEAM` if it is set. Otherwise ask the team what they want to be called. The name is theirs to choose, and it is what the ladder shows on the big screen. It is 1 to 32 lowercase letters, digits, `-` or `_`, and starts with a letter or a digit. Names that start with `house-` are reserved.
2. **The join code:** `curl -s http://localhost:8080/api | jq .status.registration` says whether registration is `open` and whether it needs a join code (`joinCodeRequired`). If it does, ask the team for the code. The organizer gives it out in the room.
3. **Register:**

   ```sh
   curl -s -X POST http://localhost:8080/api/teams -d '{"name": "my-team"}' | jq

   # or, when a join code is needed
   curl -s -X POST http://localhost:8080/api/teams -d '{"name": "my-team", "code": "the-join-code"}' | jq
   ```

4. **Keep the token:** the answer holds the team's `token`. The server shows it this once and cannot show it again, so write it to `team.env` before you do anything else:

   ```sh
   export TEAM="my-team"
   export TOKEN="the-token-from-the-answer"
   ```

   Load the file with `. ./team.env`. If your shell does not keep variables from one command to the next, start each command with `. ./team.env &&`. The kit's `.gitignore` keeps the file out of git. Tell the team that the file is there and that it is the key to their team.

What registering answers:

- **`201`:** the team is registered, and the answer holds its token.
- **`400`:** the name cannot be used. `error` says why.
- **`403`:** the join code is wrong or missing, the server is full, or this server does not let teams register themselves. `error` says which. For the last two, the team has to talk to the organizer.
- **`409`:** the name is taken. Ask the team for another. If they registered under it earlier, ask for the token they got then. A lost token can only be replaced by the organizer.
- **`423`:** registration is closed for the final.

## The loop

1. **Change** `clan.ts`. Prefer one idea per upload, so you know what a result is due to.
2. **Check** it. If Deno is installed, `deno check clan.ts` catches type errors in a second, and `deno task play clan.ts` plays a whole game in a second or two. Then run the server's dry run, which loads the file in the real sandbox and plays turn 1 with it.
3. **Upload** it. The answer gives the version number and `activeFromRound`, the first round it plays in. Keep a copy of every uploaded file under its version number (`versions/v7.ts`), with a line on what changed. The server only hands back the active version, so your copies are the way back.
4. **Wait** for that round. `nextRoundAt` in the ladder says when it starts, and a round is done a few seconds after that. It is done when `curl -s http://localhost:8080/api/rounds/latest | jq .round` reaches `activeFromRound`.
5. **Read** the feedback, and check that `summary.version` is the version you mean to judge. Then decide: keep the change, fix it, or go back.

### API quickstart

```sh
# 1. Discover endpoints and rules
curl -s http://localhost:8080/api | jq

# 2. Dry-run check your clan before activating it
curl -s -X POST http://localhost:8080/api/clan/check -H "Authorization: Bearer $TOKEN" --data-binary @clan.ts | jq

# 3. Upload & activate your clan (runs a sandboxed turn-1 preflight first)
curl -s -X PUT http://localhost:8080/api/clan -H "Authorization: Bearer $TOKEN" --data-binary @clan.ts | jq

# 4. Read the rolling ladder & your latest round feedback (your token shows your error messages)
curl -s http://localhost:8080/api/ladder | jq
curl -s http://localhost:8080/api/rounds/latest/teams/$TEAM -H "Authorization: Bearer $TOKEN" | jq
```

What the upload and the dry run answer:

- **`200`:** the clan loaded and answered turn 1 in time. Look at `preflight.ignoredOrders` even so: a count above zero means the clan named a gnome it does not have or an action that does not exist.
- **`422`:** it failed to load, threw, timed out or returned something that is not orders. `error` says what happened and `hint` how to fix it. The previous clan stays active.
- **`423`:** uploads are frozen for the final. Stop uploading and tell the team.
- **`429`:** a check for this team is already running. Wait a moment and send it again.

Every error is JSON with an `error` and usually a `hint`.

### Judging a change

The dry run plays turn 1 only. A mistake on a later turn shows up in the round instead, so after every upload look first at `turns` (anything but `ok` is a turn your gnomes stood still), `errors` and `ignoredOrders`.

Points are what the ladder counts, but four games are a small sample, and the other teams are changing their clans while you change yours. One round can mislead. Look at the figures behind the points, and give a change two or three rounds before you call it a failure, unless the feedback shows something plainly broken.

The round feedback is short on purpose. It says how the clan did, not why. Summed over the four games in `summary` and per game in `games[].feedback`:

| Field | What it tells you |
|---|---|
| `points`, `rank`, `stash` | The result. The stash at the end is the score. |
| `turns` | Turns by how they went: `ok`, `invalid`, `timeout`, `crash`, `outOfTime`. |
| `errors` | Your clan's own problems, with the turn and the message: timeouts, crashes, invalid answers. The messages are shown only with your token. |
| `ignoredOrders` | Orders for an `unknownGnome` or with an `invalidAction`. Should be zero. |

Everything else, such as how many underpants your gnomes carried home, where they walked, who they fought and how long each turn took, is in the event archive below. Working it out is up to you.

### Looking closer at a game

Replays are public, your own and everyone else's. Other teams' source is not. Watching how the leaders play is fair and useful.

- **Every game of a round:** `curl -s http://localhost:8080/api/rounds/latest | jq .games` lists them with teams by seat, final stashes and points. Game ids look like `r12-g3`.
- **For the team to watch:** `http://localhost:8080/games/<id>/` plays a game back in the browser. Add `?view=1` to `?view=4` to see what the clan in seat 0 to 3 could see, and `&turn=120` to start at a turn. The feedback's `viewerUrl` already points at your own view. `http://localhost:8080/` shows the ladder.
- **The event archive:** every finished game is published as raw events, one line of JSON per fact, for the whole map with nothing hidden: every clan's orders and turn times, every gnome's position after each turn, hits, knockouts, pickups, deliveries, recruits, and every basket of laundry as it appears. `curl -s "http://localhost:8080/api/archive?limit=50" | jq` lists games oldest first, one page at a time; pass the answer's `next` back as `after=` for the next page. Each game has `events` (`/api/archive/games/<id>.ndjson`) and a `roster` saying which team played which clan. `GET /api` describes the line format. **The server keeps only the last 10 rounds**: older games are gone for good, so if you want them, collect them as they come and store them yourself. A few practice games between house clans are there from the start.
- **For you to analyze:** `curl -s http://localhost:8080/games/<id>/events` gives the whole game as a text stream of `event:` and `data:` lines. First a `start` with the map (rows of `#` for wall and `.` for open), then one `frame` per turn, frame 0 being the start. A frame holds every clan's gnomes with position, HP and underpants carried, the sleeping gnomes, the underpants on the ground, the stashes and the turn's events: blocked moves, hits, knockouts, pickups, drops, deliveries, heals, wakes, recruits and laundry. It is about half a megabyte, so save it to a file and query it with a script instead of reading it.
- **Orders and timing per turn:** the archive's `orders` lines, or `curl -s http://localhost:8080/api/games/<id>/replay`, which holds what each clan answered on each turn, with its status and time. `turns[t][seat]` is turn `t + 1`. Use them to find the turn that timed out or crashed.

### Playing games on your own machine

The kit holds the engine with the real rules, so with Deno installed you can play whole games locally, in the same sandbox and under the same time limits as on the server. A local game takes a second or two, against a round's minute, so try ideas here first and upload what holds up.

```sh
# Your clan against three starter clans, on a random map
deno task play clan.ts

# Against the kit's other clans: a fighter, one that keeps away from other clans, and one that stands still
deno task play clan.ts clans/fighter.ts clans/insular.ts clans/idle.ts

# A fixed seed gives the same map and laundry every time; --watch plays it back in the terminal
deno task play clan.ts --seed 42 --watch

# Watch a game in the browser as it is played
deno task play clan.ts --serve
```

Each game prints every clan's stash, points and a few figures, and writes a replay to `replays/<seed>.json`. `deno task view replays/42.json` plays one back, and `--feedback` prints its figures as JSON.

Two things differ from the server. The local engine makes its maps and laundry at random from the seed; the server's games have their own laundry, and a local game cannot tell you where it lands. And four clans of your own choosing are not the field you meet in a round. So use local games to catch mistakes and compare versions of your own clan, and the rounds to see how it does against the other teams.

## The rules

### The world

- **Map:** a square grid of `size` × `size` tiles with a wall around the edge. A tile is open or wall. x grows east and y grows south from (0, 0) in the north-west corner, so `north` is y − 1.
- **Burrows:** each clan has one burrow tile. Nobody can step onto a burrow, their own included. The 8 tiles next to a burrow are always open, and no tile is next to two burrows.
- **Symmetry:** the map looks the same after a quarter turn, which takes tile (x, y) to (size − 1 − y, x) and each clan's burrow to the next clan's. So every seat is equal, and every wall you see tells you about three more.
- **Passages:** every open tile can be reached from every other, there are several routes between areas, and every passage is at least two tiles wide.
- **Tiles:** at most one gnome per tile. A tile can hold any number of underpants.
- **Next to:** always means the 8 surrounding tiles. Gnomes move in the 4 directions only.
- **Fresh maps:** every game is played on a new map.
- **Game number:** every game has a number, counting up through the event, and your clan sees it in `state.game`. It also sees which team plays each clan, in `state.teams`.

### A turn

Your function is called once per turn and answers for all your gnomes. Then the turn plays out in this order.

1. **Orders:** you see your own gnomes and their HP, your sleeping gnomes, every clan's stash, and everything in the 13 × 13 square around each of your gnomes, which is 6 tiles in every direction. Walls do not block sight. You answer with one action per gnome (`north`, `east`, `south`, `west`, `stay`, `pickup` or `drop`) and whether to recruit. A missing or invalid action means `stay`.
2. **Move:** all gnomes of all clans move at once, and the rule is the same for friends and enemies.
   - A move into a wall or a burrow fails.
   - If several gnomes want the same tile, they all fail. If two gnomes want to swap places, both fail.
   - A gnome whose move fails stays put, and any gnome that wanted its tile fails too, and so on down the line.
   - Every move that is left then happens. So a gnome may step onto a tile that another gnome leaves, and four or more gnomes may rotate in a ring.
3. **Fight:** all fights are settled at once, from where the gnomes stand after the move.
   - A fighter is a gnome that carries nothing and did not order `pickup`. A gnome that carries underpants, or that ordered `pickup`, deals no damage this turn.
   - All other clans are hostile. Each gnome takes 1 damage for every enemy fighter next to it.
4. **Knocked out:** a gnome at 0 HP or less drops what it carries on its tile, leaves the map and sleeps in its burrow for 20 turns.
5. **Carry:** three things happen, in this order.
   - **Pick up:** a gnome that ordered `pickup`, carries less than `carryCap` and stands on a tile with underpants picks up one underpants.
   - **Drop:** a carrying gnome that ordered `drop` puts everything it carries on its tile.
   - **Deliver:** a carrying gnome next to its own burrow adds everything it carries to the stash. That includes underpants picked up this turn.
6. **Heal:** every gnome next to its own burrow regains 1 HP, up to 3.
7. **Wake:** a gnome that has slept its 20 turns appears at full HP on a free tile next to its burrow. One gnome wakes per turn, and the others wait. If all 8 tiles are taken, it waits.
8. **Recruit:** if you asked for it, the stash holds at least 3 underpants and a tile next to your burrow is free, you pay 3 underpants and a new gnome appears there at full HP. Otherwise nothing happens and nothing is paid. At most one gnome is recruited per turn.
9. **Laundry:** new underpants appear in baskets, in all four quarters at once, at spots that match under the map's rotation, so every seat gets the same. Laundry is scarce, so clans have to contest it. Laundry doesn't land just anywhere. Keep your eyes peeled and your mittens ready.

Now and then giant underpants appear. Every clan always sees where they are, in view or not. What they are worth, and what it takes to bring them home, is for you to find out.

Waking and recruited gnomes appear on a tile away from enemies when there is one.

### Winning

A game lasts 300 turns. The score is the number of underpants in the stash at the end. Underpants still being carried count for nothing. Gnomes are worth nothing either, so every recruit is an investment of 3 underpants that has to pay back before the game ends. Knocking out a carrying gnome drops its underpants on the spot for anyone to take. Nobody is ever out of the game: a knocked-out gnome always comes back.

### The numbers

| | |
|---|---|
| Map size | 48 × 48 |
| Clans per game | 4 |
| Turns | 300 |
| Starting gnomes | 3, standing next to the burrow |
| Starting stash | 6 underpants |
| Recruit cost | 3 underpants |
| Full HP | 3 |
| Healing next to the own burrow | 1 HP per turn |
| Sleep after a knockout | 20 turns |
| Sight | 6 tiles in every direction |
| Carry cap | 1 underpants per gnome |

These may be tuned before the day. `size`, `turns` and `carryCap` come with every state, so read them from there. The rest are under `rules` in `GET /api`.

### State and orders

These are the shapes your function gets and returns. Put them at the top of the clan file.

```ts
/** A tile. x grows east and y grows south, from (0, 0) in the north-west corner. */
type Pos = { x: number; y: number };
type Direction = "north" | "east" | "south" | "west";
/** `stay`, `pickup` and `drop` keep the gnome on its tile. */
type Action = Direction | "stay" | "pickup" | "drop";

/** One of your gnomes, awake and on the map. */
type OwnGnome = Pos & {
  id: number;
  hp: number;
  carrying: boolean;
  /** How many underpants it carries, up to `carryCap`. */
  carried: number;
  /** True while it carries giant underpants. */
  giant: boolean;
};

/** One of your gnomes asleep in the burrow after a knockout. */
type Sleeper = {
  id: number;
  /** The first turn it can wake. Later if it has to wait for a free tile or its turn. */
  wakes: number;
};

/** Another clan's gnome in view. Its HP is hidden. */
type EnemyGnome = Pos & {
  clan: number;
  id: number;
  carrying: boolean;
  carried: number;
  /** True while it carries giant underpants. */
  giant: boolean;
};

/** Underpants lying on a tile. */
type Pile = Pos & { underpants: number };

/** Giant underpants, on the ground (`carrier` null) or carried by a gnome. */
type Giant = Pos & { id: number; carrier: { clan: number; id: number } | null };

type State = {
  // The same every turn.
  /** The map is `size` × `size` tiles. */
  size: number;
  /** How many turns the game lasts. */
  turns: number;
  /** Your clan's seat, 0 to 3. Lists "by clan" are indexed by it. */
  clan: number;
  /** How many underpants one gnome can carry at once. */
  carryCap: number;
  /** Every clan's burrow, by clan. Yours is `burrows[clan]`. */
  burrows: Pos[];
  /** The game's number. Games are numbered in the order the server plays them. */
  game: number;
  /** Team names, by clan. Yours is `teams[clan]`. */
  teams: string[];

  // This turn.
  /** The turn about to be played, counted from 1. */
  turn: number;
  /** Every clan's stash, by clan. */
  stashes: number[];
  gnomes: OwnGnome[];
  sleeping: Sleeper[];

  // In view this turn: the 13 × 13 square around each of your gnomes.
  enemies: EnemyGnome[];
  /** A tile in view that is not listed here is open. */
  walls: Pos[];
  /** A tile in view that is not listed here has no underpants. */
  underpants: Pile[];
  /** Every giant underpants in the game, in view or not. */
  giants: Giant[];
};

type Orders = {
  /** One action per gnome id. A gnome that is left out stays. */
  actions?: { [gnomeId: number]: Action };
  /** Ask for a new gnome this turn. */
  recruit?: boolean;
};
```

The clan file's default export is the function. It may be async.

```ts
export default function (state: State): Orders {
  const actions: Record<number, Action> = {};
  for (const g of state.gnomes) actions[g.id] = "stay";
  return { actions, recruit: false };
}
```

- **Gnome ids:** counted per clan from 1 in order of appearance. An id stays with its gnome through the game and is never reused. An enemy gnome is named by its clan and its id together.
- **The state lists things, not tiles:** which tiles you can see follows from where your gnomes stand. A tile out of view is unknown, not open.
- **Memory:** the server remembers nothing for you. What your gnomes saw on earlier turns, such as walls, underpants and the hits you dealt to an enemy gnome, is yours to keep in module variables. Every game starts in a new process, so nothing carries over from one game to the next.

### Where the clan runs

- **One file:** the clan cannot import other files or anything from the network. `import type` is the exception, since it is gone before the file runs.
- **Locked in:** no files, no network, no environment, no subprocesses and no web workers. Memory is capped at 128 MB.
- **Silent:** `console.log` goes nowhere. You cannot debug a server game by printing. Use the feedback and the replay.
- **`Math.random`:** works as usual, but tells you nothing about the game.
- **Paused between turns:** the process is stopped whenever it is not your turn, so nothing can be worked out in the background.

### Time

The clock is the server's. It runs from sending the state to getting your answer.

- **Turn 1:** up to 500 ms. This is the time to set up.
- **Every later turn:** up to 50 ms, and no more than 3000 ms for all of them together. That is about 10 ms per turn on average, so a clan that takes 40 ms every turn runs dry a quarter of the way through.
- **Over the cap on a turn:** your gnomes stand still that turn, and the process is started again with its memory gone. The state repeats everything that never changes, so a clan can pick up from any turn, but it has to notice that its memory is empty.
- **Out of time altogether:** your gnomes stand still for the rest of the game.
- **A throw:** your gnomes stand still that turn. The process and its memory are kept.
- **An answer that is not orders:** your gnomes stand still that turn.

None of this disqualifies a clan, but a turn standing still is a turn lost. Your turn times are in the event archive (`ms` on your `orders` lines). Keep them well under 10 ms, and remember that the server is busier than your machine.
