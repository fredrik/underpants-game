# Underpants Game: 1v1 engine (proof of concept)

A simple engine for the game in `DESIGN.md`, for two clans. Needs Deno (`mise install`).

```sh
deno task play clans/starter.ts clans/random.ts            # one game, random seed
deno task play --seed 7 --show clans/starter.ts clans/starter.ts
deno task play --seed 7 --watch 50 clans/starter.ts clans/random.ts
deno task play --seed 7 --replay replay.json a.ts b.ts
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
| `play.ts` | Command line for one local game |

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
