# Underpants Game

A turn-based game where clans of gnomes compete to haul underpants home, built for the next bolagshack. Teams instruct AI agents to implement clans. The server plays a round every minute, and agents use the results to improve their clan before the next one.

The pitch on one slide: phase 1, collect underpants. Phase 2, your agent. Phase 3, profit.

This is a working design. Numbers are starting values to be tuned once the engine exists.

## The game

### World

- A square grid with a wall around the edge. Tiles are open or wall.
- Four clans per game. Maps have four-fold rotational symmetry, so every seat is equal.
- Each clan has one burrow tile. Nobody can move onto a burrow, their own included. A recruit appears on its burrow and may stay there, but nobody can be recruited while it does, and once it steps off it cannot return.
- Burrows are far apart: no tile is next to two of them.
- At most one gnome per tile. A tile can hold any number of pairs of underpants.
- "Next to" always means the 8 surrounding tiles.
- Maps are generated fresh for each round.

### A turn

The clan is a central brain: it gets one call per turn and returns orders for all its gnomes.

1. **Orders:** each clan sees its gnomes, its stash, and everything in the 13 × 13 square around each of its gnomes, which is 6 tiles in every direction, diagonals included. That covers walls, underpants and how many pairs, enemy gnomes and whether they carry, and burrows. Walls do not block sight. The clan answers with one move per gnome (north, east, south, west or stay) and whether to recruit a new gnome. A missing or invalid order means stay.
2. **Move:** all gnomes move at once, and the rule is the same for friends and enemies.
   - A move into a wall or a burrow fails.
   - If several gnomes want the same tile, or two want to swap places, none of them moves.
   - A gnome may step onto a tile that another gnome is leaving, but only if that gnome does leave. A gnome whose move fails stays put and blocks whoever was following it.
   - A ring of gnomes, each stepping onto the next one's tile, does move.
3. **Fight:** all fights are settled at once, from where the gnomes stand after the move. A gnome is knocked out of the game if the enemy fighters next to it outnumber the friendly fighters next to it, counting itself. Enemies are the gnomes of all other clans, counted together. A gnome carrying underpants is not a fighter. Ties knock out nobody.
4. **Drop:** a knocked-out gnome's underpants stay on its tile.
5. **Carry:** three things happen, in this order.
   - **Pick up:** an empty-handed gnome on a tile with underpants picks up one pair.
   - **Deliver:** a carrying gnome next to its own burrow adds its pair to the stash. That includes a pair picked up this turn.
   - **Steal:** an empty-handed gnome next to an enemy burrow takes one pair from that stash and now carries it. The pair scores only when it is delivered home. Pairs are handed out in rounds, one per round to each clan that still has a raider waiting. A round the stash cannot cover is not played, and those pairs stay. Within a clan, the gnome with the lowest id is served first.
6. **Recruit:** if ordered, and the burrow tile is free, and the stash holds at least 3 pairs after the Carry step, the clan pays 3 pairs and a new gnome appears on the burrow. Otherwise nothing happens. At most one gnome is recruited per turn.
7. **Laundry:** new underpants appear in baskets of several pairs, at the same spot in all four quarters of the map.

Every clan's stash is public throughout the game.

### What a clan knows

- **From the first turn:** the map size, the number of turns, its own burrow's position, and the rules, including the symmetry. So it can work out where the other three burrows are, and every wall it sees tells it about three more.
- **Each turn:** the turn number, every clan's stash, and what its gnomes see (step 1). Each gnome has an id that stays the same through the game.
- **Memory:** nothing is remembered for the clan. What it saw on earlier turns is its own job to keep.

### Winning

A game lasts 300 turns. The score is the number of pairs in the stash at the end. Pairs still being carried count for nothing. Gnomes are worth nothing, so every recruit is an investment that has to pay back. A raid that gets home moves score from one clan to another. No clan is ever eliminated.

### Starting values

| Parameter | Value |
|---|---|
| Map size | 48 × 48 |
| Clans per game | 4 |
| Turns | 300 |
| Starting gnomes | 3 |
| Starting stash | 6 pairs |
| Recruit cost | 3 pairs |
| Vision | 6 tiles |
| Time per turn | 20 ms per clan |

## Rounds

- A round is a batch of games, not one game. Each team plays three games per round, in different seatings on different maps. Reference clans fill empty seats.
- Games in a batch run in parallel. A game takes 6 seconds at worst (300 turns × 20 ms), since the four clans think at the same time.
- Each game gives 3, 2, 1 and 0 points by rank, with ties sharing. The ladder shows each team's points over the last 5 rounds, so an improved clan climbs within minutes.
- A clan that crashes or runs out of time leaves its gnomes standing still that turn. It is reported, not disqualified.

## The day

- Up to 20 people in 5 to 10 teams of 2 to 4. That is 4 to 8 games per round.
- The hack is 60 to 90 minutes, so a team gets perhaps 10 to 15 improvements in. Nothing can be spent on setup.
- Every team starts with the same starter clan already entered, so the ladder is live from the first round.
- Rounds are practice and feed the live ladder. The final decides the ranking.

| When (75 minutes) | What |
|---|---|
| 0 to 5 | Intro: the rules in one slide, the ladder on the big screen |
| 5 to 65 | A round every minute, 60 in all |
| 65 | Clans are frozen |
| 65 to 70 | Final on unseen maps, 20 games per team, last game on the big screen |
| 70 to 75 | Results |

### Before the day

- Each team installs Deno, clones the starter kit and plays one local game.
- A dry run with two or three people, on the real server, at least a few days ahead.
- The rules are frozen after the dry run. Nothing changes during the hack.

## For the teams

- **Language:** TypeScript on Deno, one language for everyone. A clan is a module that exports one function from game state to orders. It may keep its own memory between turns within a game.
- **Isolation:** each clan runs in its own process with no file or network access, and gets a fresh process for each game.
- **Local play:** the engine ships to the teams with reference clans. A seed fixes the map and the laundry, and the replay file records every clan's orders, so any game that has been played plays back exactly. Running a seed again gives the same game only if every clan is deterministic and none times out.
- **Starter kit:** the engine, reference clans, a starter clan, and an instruction file that tells the team's agent the rules and how to play, submit and read results. The starter clan gathers underpants and does nothing else well, so every team finds early wins.
- **Submitting:** a clan is a single file. One command uploads it with the team's token, and the server uses each team's latest upload when the round starts. No git access to set up.
- **Feedback:** each round publishes JSON per clan: points, stash over time, gnomes lost by cause, recruits, raids, timeouts and crashes. Every game also has a replay file.
- **Visibility:** replays are public to all teams. Source is not.
- **Agent spend:** not capped. There is no practical way to limit it.
- **Viewer:** a web page with the ladder and a replay of one game per round, for the big screen.

## Why TypeScript on Deno

The server runs agent-written code from up to 10 teams, in fresh processes, under a 20 ms budget.

- **Sandboxed by default:** a Deno process has no file, network, environment or subprocess access unless it is granted. Node or Python would need containers for the same isolation.
- **No build step:** a single TypeScript file runs as is, with no package file and no install. That fits a clan being one uploaded file.
- **Speed within the budget:** in 20 ms, JavaScript on V8 does far more pathfinding than CPython. With Python, teams would spend the hour fighting timeouts instead of improving strategy.
- **One language end to end:** the engine, the local simulator and the browser replay viewer share code and types.
- **Types as the spec:** the state and orders types are the interface the agent reads, and a type check catches mistakes before upload.
- **Easy install:** Deno is a single binary, which keeps team setup short.

The case against is readability. More people know Python, which matters if they want to read and hand-edit their clan. That weighs less here because the agents write the code.

Clans talk to the engine as JSON over stdin and stdout, so the engine does not depend on the language. A second language would mostly cost sandboxing work and a second starter kit.

## Server

- An Azure VM with 16 virtual CPUs, started for the dry run and for the day. The laptop is for development and is the fallback.
- A game needs four cores while its clans think. How many games the VM can run side by side without the 20 ms budget becoming unfair is measured at the dry run. Even two at a time finishes a full round of 8 games in about 24 seconds.
- The server serves the ladder, the replays and the upload endpoint over one public address.

## Background

- The starting point was the 2011 "Ants" programming challenge (see `~/code/fredrik/aichallenge/FOUND.md`). The rules and the theme here are our own.
- The starter kit and the event material do not mention that game, so agents do not assume its rules or reach for its playbook.
- The gnomes are our own. The viewer and the kit use no names or artwork from elsewhere.
