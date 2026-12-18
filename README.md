# Underpants Game

![1. Collect underpants, 2. Your agent, 3. Profit!](assets/gnome-comic-strip.jpg)

A turn-based game where clans of gnomes compete to haul underpants home. Teams instruct AI agents to implement clans in TypeScript on Deno.

> Phase 1: Collect underpants. Phase 2: Your agent. Phase 3: Profit.

## Overview

- **4 clans per game** on a 48 × 48 symmetrical grid
- **300 turns per game**, 50 ms per turn cap (500 ms turn-1 warmup, 3 s total game bank)
- **Central brain:** each turn your clan receives visible game state (gnomes, burrow counts, walls, underpants, enemy gnomes, burrows) and returns an action per gnome (move, stay, pickup, or drop) and whether to recruit
- **Winning:** the clan with the most underpants in its burrow after 300 turns wins

## Running it

Deno is pinned in `mise.toml`. With mise, put `mise exec --` in front of the commands below, or have mise activated in your shell.

```sh
deno task play                       # four starter clans, a random seed
deno task play clans/fighter.ts      # the fighter against three starters
deno task play a.ts b.ts c.ts d.ts --seed 7 --watch    # then play it back in the terminal
deno task play --serve               # and watch in a browser at http://127.0.0.1:8017/
deno task view replays/7.json        # play a replay back in the terminal
deno task view replays/7.json --serve       # or in a browser
deno task view replays/7.json --feedback    # every clan's feedback figures as JSON
deno task serve --run-first          # contestant HTTP server + live rankings at http://127.0.0.1:8080/live
podman build -t underpants-game .    # the same server as a container image, see docs/server.md
deno task test
deno task check
```

Every clan runs in its own sandboxed process on the real time budget. A game writes its replay to `replays/<seed>.json`. In the browser, `?turn=120` opens the game paused on that turn. Click a clan in the panel to see the game through that clan's eyes, with what it has not seen in the dark; 0 or Escape shows everything again. `?view=2` opens with that clan's view, and goes with `?turn=N`. Press V to ride along with one gnome and see the game through its eyes, full screen (`fpv.html`). It is an easter egg: nothing on the site, in the kit or on the page hints at it, so keep it that way. On it, left and right switch gnome within the clan, up and down switch clan, Escape goes back to the map.

## Layout

| Directory | What |
|---|---|
| `engine/` | The rules: one turn at a time, no I/O. Also the map generator, laundry, and the shared types in `types.ts`. |
| `runner/` | Runs one clan in a sandboxed Deno process: time caps, the bank, restarts. |
| `play/` | The game loop, replays, the feedback figures and terminal playback. |
| `viewer/` | The terminal renderer, and the browser page with its event stream. |
| `server/` | The contestant HTTP server: upload preflight, matchmaking, round scheduler, rolling rankings, big-screen lobby, and a clan page for every team. |
| `clans/` | The starter clan, reference clans and a bench that plays many games. |
| `starter-kit/` | A pointer to the starter kit, which is what the teams get. It is its own repo, `knowit-solutions-cocreate/underpants-game-starter-kit`. |

## Docs

- [DESIGN.md](DESIGN.md) — full game rules, round structure, and architecture notes
- [docs/server.md](docs/server.md) — contestant HTTP server design decisions, arguments, and API reference
- [CLAUDE.md](CLAUDE.md) — project conventions and worktree workflow
