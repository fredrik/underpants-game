# Ant game design

A turn-based game where ant colonies compete for food, built for the next bolagshack. Teams instruct AI agents to implement colonies. The server plays a round every minute, and agents use the results to improve their colony before the next one.

Inspired by the 2011 "Ants" challenge (see `~/code/fredrik/aichallenge/FOUND.md`), but the rules below are our own.

This is a working design. Numbers are starting values to be tuned once the engine exists.

## The game

### World

- A square grid with a wall around the edge. Tiles are open or wall.
- Four colonies per game. Maps have four-fold rotational symmetry, so every seat is equal.
- Each colony has one nest tile. Nobody can stand on a nest except an ant that has just hatched there.
- At most one ant per tile.
- Maps are generated fresh for each round.

### A turn

The colony is a central brain: it gets one call per turn and returns orders for all its ants.

1. **Orders:** each colony sees its ants, its food stock, and everything within 6 tiles of any of its ants: walls, food, enemy ants and nests. It answers with one move per ant (north, east, south, west or stay) and whether to hatch a new ant.
2. **Move:** all ants move at once. If two ants want the same tile, or want to swap places, neither moves.
3. **Fight:** an ant dies if the enemy fighters in the 8 tiles around it outnumber the friendly fighters there, counting itself. An ant carrying food is not a fighter. Ties kill nobody.
4. **Drop:** a dead ant's food stays on its tile.
5. **Carry:** an empty-handed ant on a food tile picks up one unit. A carrying ant next to its own nest banks its food. An empty-handed ant next to an enemy nest steals one unit from that nest's stock.
6. **Hatch:** if ordered and the nest tile is free, the colony pays 3 food and a new ant appears on the nest.
7. **Grow:** new food appears in piles of several units, at the same spot in all four quarters of the map.

Every colony's stock is public throughout the game.

### Winning

A game lasts 300 turns. The score is the food in the nest's stock at the end. Ants are worth nothing, so every hatch is an investment that has to pay back, and a raid moves score directly from one colony to another. No colony is ever eliminated.

### Starting values

| Parameter | Value |
|---|---|
| Map size | 48 × 48 |
| Colonies per game | 4 |
| Turns | 300 |
| Starting ants | 3 |
| Starting stock | 6 |
| Hatch cost | 3 food |
| Vision | 6 tiles |
| Time per turn | 20 ms per colony |

## Rounds

- A round is a batch of games, not one game. Each team plays three games per round, in different seatings on different maps. Reference colonies fill empty seats.
- Games in a batch run in parallel. A game takes 6 seconds at worst (300 turns × 20 ms), since the four colonies think at the same time.
- Each game gives 3, 2, 1 and 0 points by rank, with ties sharing. The ladder shows each team's points over the last 5 rounds, so an improved colony climbs within minutes.
- A colony that crashes or runs out of time leaves its ants standing still that turn. It is reported, not disqualified.

## The day

- Up to 20 people in 5 to 10 teams of 2 to 4. That is 4 to 8 games per round.
- The hack is 60 to 90 minutes, so a team gets perhaps 10 to 15 improvements in. Nothing can be spent on setup.
- Every team starts with the same starter colony already entered, so the ladder is live from the first round.
- Rounds are practice and feed the live ladder. The final decides the ranking.

| When (75 minutes) | What |
|---|---|
| 0 to 5 | Intro: the rules in one slide, the ladder on the big screen |
| 5 to 65 | A round every minute, 60 in all |
| 65 | Colonies are frozen |
| 65 to 70 | Final on unseen maps, 20 games per team, last game on the big screen |
| 70 to 75 | Results |

### Before the day

- Each team installs Deno, clones the starter kit and plays one local game.
- A dry run with two or three people, on the real server, at least a few days ahead.
- The rules are frozen after the dry run. Nothing changes during the hack.

## For the teams

- **Language:** TypeScript on Deno, one language for everyone. A colony is a module that exports one function from game state to orders. It may keep its own memory between turns within a game.
- **Isolation:** each colony runs in its own process with no file or network access, and gets a fresh process for each game.
- **Local play:** the engine ships to the teams with reference colonies and takes a seed, so any game can be replayed exactly.
- **Starter kit:** the engine, reference colonies, a starter colony, and an instruction file that tells the team's agent the rules and how to play, submit and read results. The starter colony gathers food and does nothing else well, so every team finds early wins.
- **Submitting:** a colony is a single file. One command uploads it with the team's token, and the server uses each team's latest upload when the round starts. No git access to set up.
- **Feedback:** each round publishes JSON per colony: points, food over time, ants lost by cause, hatches, raids, timeouts and crashes. Every game also has a replay file.
- **Visibility:** replays are public to all teams. Source is not.
- **Agent spend:** not capped. There is no practical way to limit it.
- **Viewer:** a web page with the ladder and a replay of one game per round, for the big screen.

## Why TypeScript on Deno

The server runs agent-written code from up to 10 teams, in fresh processes, under a 20 ms budget.

- **Sandboxed by default:** a Deno process has no file, network, environment or subprocess access unless it is granted. Node or Python would need containers for the same isolation.
- **No build step:** a single TypeScript file runs as is, with no package file and no install. That fits a colony being one uploaded file.
- **Speed within the budget:** in 20 ms, JavaScript on V8 does far more pathfinding than CPython. With Python, teams would spend the hour fighting timeouts instead of improving strategy.
- **One language end to end:** the engine, the local simulator and the browser replay viewer share code and types.
- **Types as the spec:** the state and orders types are the interface the agent reads, and a type check catches mistakes before upload.
- **Easy install:** Deno is a single binary, which keeps team setup short.

The case against is readability. More people know Python, which matters if they want to read and hand-edit their colony. That weighs less here because the agents write the code.

Colonies talk to the engine as JSON over stdin and stdout, so the engine does not depend on the language. A second language would mostly cost sandboxing work and a second starter kit.
## Server

- An Azure VM with 16 virtual CPUs, started for the dry run and for the day. The laptop is for development and is the fallback.
- A game needs four cores while its colonies think. How many games the VM can run side by side without the 20 ms budget becoming unfair is measured at the dry run. Even two at a time finishes a full round of 8 games in about 24 seconds.
- The server serves the ladder, the replays and the upload endpoint over one public address.
