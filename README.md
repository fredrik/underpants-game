# Underpants Game: 1v1 engine (proof of concept)

A simple engine for the game in `DESIGN.md`, for two clans. Needs Deno (`mise install`).

```sh
deno task play clans/starter.ts clans/random.ts            # one game, random seed
deno task play --seed 7 --show clans/starter.ts clans/starter.ts
deno task play --seed 7 --watch 50 clans/starter.ts clans/random.ts   # colour, in the terminal
deno task play --seed 7 --replay replay.json a.ts b.ts
deno task play --seed 7 --view clans/starter.ts clans/random.ts   # stream live to a browser
deno task view --pace 50 replay.json                      # stream a saved replay
deno task watch http://127.0.0.1:8000/                    # watch a stream in the terminal
deno task test
deno task check                                           # types, lint, format
```

## Layout

| Path | What |
|---|---|
| `engine/types.ts` | The clan interface: `View` in, `Orders` out |
| `engine/game.ts` | The rules. Pure and deterministic for a seed |
| `engine/map.ts` | Map generation (180° rotational symmetry) and a text map parser for tests |
| `engine/runner.ts` | Runs a game with each clan in its own sandboxed Deno process |
| `engine/host.ts` | The process a clan runs in: JSON lines over stdin and stdout |
| `clans/` | Reference clans: `starter` (gathers) and `random` |
| `engine/stream.ts` | Streams a game over Server-Sent Events on 127.0.0.1 (port 8000, or the next free) |
| `viewer/index.html` | Browser viewer: a thin `EventSource` client of `/events` |
| `engine/terminal.ts` | Colour terminal renderer of one frame (half blocks, 48×48 fits 80×30) |
| `watch.ts` | Terminal viewer: a thin client of `/events` using `engine/terminal.ts` |
| `play.ts` | Command line for one local game |
| `view.ts` | Command line to stream a saved replay |

## Viewing a game

`--view` and `deno task view` print a URL; open it in a browser, or pass it to `deno task watch`
for the terminal. `GET /` is the viewer and
`GET /events` the game as Server-Sent Events, one JSON object per `data:` line:

- `event: start`, the replay header: `Replay` from `engine/runner.ts` without `frames`
- `event: frame`, one `Replay` frame per turn, frame 0 (before turn 1) first
- `event: end`, `{ scores, winner, stats }`; `stats` is null for a saved replay

Each connection gets the game from frame 0, one frame every `--pace` ms (default 100). A live game
plays at full speed into a buffer, so a late viewer starts from the beginning. The server stays up
until Ctrl-C. In the viewer: space plays or pauses, the arrows step.

## A clan

One file whose default export takes a `View` and returns `Orders`:

```ts
import type { Clan } from "../engine/types.ts";

const turn: Clan = (view) => ({
  moves: Object.fromEntries(view.gnomes.map((g) => [g.id, "N"])),
  recruit: view.stashes[view.me] >= 9,
});

export default turn;
```

Module-level variables persist between turns of one game. `console.log` goes to stderr.

## Choices the design leaves open

These are what the engine does now; all are easy to change.

- **Vision** is a circle: a tile is seen if its squared distance to an own gnome is at most 36.
- **Next to a burrow** means the 8 tiles around it, as for fighting.
- **Carry order:** all deliveries, then pick-ups, then raids in gnome id order. A pair delivered this turn can be stolen this turn.
- **A carrier** counts as neither fighter nor friend, including for itself.
- **Moves:** a move into a wall or any burrow is cancelled. Conflicts are cancelled repeatedly until none remain, so a blocked gnome blocks the one behind it. Following a gnome that moves away is allowed; so is a rotating cycle of three or more.
- **Laundry:** 4 baskets per seat at the start, then one every 8 turns, of 3 to 6 pairs, at a random open tile and its mirror.
- **Timing:** 20 ms per turn, but 1 s for the first turn (warm-up) and 5 s to start the process. A late answer is discarded.
- **Sandbox:** a clan process gets read access to its own file and nothing else.
- **Replays are exact:** `Math.random` in a clan is seeded from the game seed and seat.
- **Score:** final stash; equal stashes are a tie.
