# Proposal: more for the teams to do

A proposal for changes to the game and the server, for discussion. Nothing here is decided. Numbers are starting values to be tuned.

## The problem

Today a team's loop is: the agent reads the feedback, edits the clan, uploads it. The server does everything technical for them. It measures, analyses and summarises, and the agent does the rest. That works well for someone who wants to see what agentic development is like. It gives everyone else nothing to steer:

- A **software engineer** has nothing to build around the clan.
- A **data engineer** gets finished statistics, so there is no data to collect or shape.
- A **data scientist** has nothing hidden to infer: the laundry is random by design.
- A **platform engineer** has the time budget, and that is all.

And because a clan is one file with one upload, one person drives while the rest of the team watches.

## The principle

**The server gives facts, not conclusions.** Anything that interprets data for the teams is work they can do themselves, and work that belongs to one of the roles above. Anything that protects a team from disaster, or is part of the show on the big screen, stays.

Harder is not the same as more interesting. Removing a safety net only punishes the teams that cannot rebuild it, and those are the non-coders. Every change below is optional to engage with: a team can still play exactly as today.

## The changes in short

| Change | What it gives | Who it is for |
|---|---|---|
| The laundry follows hidden rules that can be cracked | Something real to infer, in steps | Data scientists |
| The maps can be predicted from the game number | The whole map before the game starts, for anyone who cracks it | Data scientists, software engineers |
| Giant underpants, carried by three gnomes | A coordination problem, a target to fight over, a better show | Software engineers, everyone |
| A raw event archive with short retention | Data that has to be collected, stored and shaped | Data engineers |
| Team names in the state | Strategies against specific opponents | Data scientists, everyone |
| Thinner feedback | The analysis becomes the teams' work | Data engineers, data scientists |
| A local engine with plain generators | Local testing without giving the pattern away | Software engineers |

## 1. The laundry pattern

### What the teams are told

As little as possible. The rules slide says something like:

> Laundry doesn't land just anywhere. Keep your eyes peeled and your mittens ready.

Nothing about rules, game numbers or how many there are. Finding out that there is structure, and what kind, is part of the work.

This reverses a principle in DESIGN.md ("Contestant rules vs. server details"), which keeps laundry spawning a server detail so that teams do not overfit to it. Here, fitting to it is the point.

### One rule per game, chosen by the game number

Every game gets a **game number**, counting up through the day, which the clan sees in its state. The game number picks one of four laundry rules, in a fixed order, and sets that rule's parameters. Since the games in a round have consecutive numbers, every round has all four rules.

The four rules:

| # | Rule | Parameters from the game number | Randomness |
|---|---|---|---|
| 1 | **The walk:** each basket lands a few steps from the previous one | Step length, the direction it drifts in | Where exactly each step lands |
| 2 | **The washing machine:** the laundry room cycles through hidden states, each with its own spots, basket sizes and pace | Order of the states, how long each lasts | The exact length of each state |
| 3 | **Clotheslines:** baskets land on tiles at the same walking distance from two neighbouring burrows | Which clotheslines, the step along them | Small |
| 4 | **Where nobody looks:** baskets land where gnomes have been least over the last turns | How far back it counts, how strongly | Which of the least-visited tiles |

Notes on the rules:

- **Rule 2.** Example states: *wash* (small baskets, often, near the borders), *spin* (baskets near the edge of the map), *dry* (nothing for a while), *fold* (a few large baskets in the middle). Telling the states apart and recognising, during a game, which one you are in is a classic data science problem.
- **Rule 3.** Clotheslines are contested by construction: they lie exactly between two clans.
- **Rule 4.** It is the only rule the clans can steer. A clan that has cracked it can keep its gnomes out of an area and be first there when the basket comes. To stay symmetric, the server adds up visits from all clans over the tile and its three turned copies, picks spots in one quarter, and turns them into the other three, as today.

Every rule stays symmetric: baskets are drawn in one quarter and turned into the other three, as today. Every rule should give about the same number of underpants over a game, so that which rule a game gets is not luck.

### Why this takes real work but can be done

Cracking it happens in steps, and each step pays on its own:

1. **Notice that the laundry is not random** and that games differ from each other. Plots of where baskets landed show it.
2. **Sort the games into groups** and link the groups to the game number.
3. **Crack the rules one at a time.** One cracked rule is an advantage in a quarter of the games. Team members can take a rule each and work in parallel.
4. **Find each rule's parameters** from the game number, so the clan can predict the laundry from turn 1.

The data is scarce on purpose. Each rule only covers a quarter of the games, and the archive only keeps the last rounds (section 4). A single prompt to an agent will not do it: someone has to collect data over time and steer the analysis.

### Predictable maps

The maps are also built from the game number, so a team that cracks it knows the next map before the game starts, including the final's maps, which nobody has seen.

- A quarter is split into a grid of cells, for example 3 × 3 cells of 8 × 8 tiles. The burrow's cell is fixed.
- Each other cell takes a building block from a fixed catalogue, perhaps a dozen of them. The game number decides which block goes where, with a rule that has parameters.
- The blocks are designed so that any combination passes the map rules in DESIGN.md: every open tile reachable, passages at least two tiles wide, open tiles around the burrow.

Cracking it means: discovering that maps are built from blocks, building the catalogue from maps in the archive, and finding the rule that picks the blocks. A clan that has the catalogue and the rule knows the whole map at turn 1 and can plan routes without exploring.

This replaces today's map generator, which is driven by random numbers and cannot be cracked.

## 2. Giant underpants

Rare, worth much more than ordinary underpants, and hard to get home.

- **Four per game,** one in each quarter in turn, so every seat gets one per game. When they appear, and in which order, follow from the game number. None appears too late to be brought home.
- **Worth 8** in the stash. To be tuned with games between the reference clans.
- **Picking up:** an empty-handed gnome orders `pickup` on the giant underpants' tile. A gnome carrying giant underpants carries nothing else, and a gnome carrying underpants cannot pick them up.
- **Carrying needs helpers:** a gnome carrying giant underpants can only move if at least **two** other gnomes of its clan stand next to it at the start of the turn. Otherwise its move fails, with the same consequences as any failed move.
- **The escort:** the carrier counts as carrying, so it does not fight. The helpers are ordinary gnomes, and empty-handed helpers fight. The convoy is its own guard.
- **Knocked out:** the carrier drops the giant underpants on its tile, like any carried underpants.
- **Delivery:** next to its own burrow, like any carried underpants, for 8.
- **Always visible:** every clan sees where every giant underpants is, on the ground or carried, even out of sight.

No new actions are needed. The hard part is in the clan's code: moving three gnomes in step under the simultaneous move rules, and deciding whether to escort, contest or ambush.

## 3. What the clan sees

Two new fields in the state, plus the giant underpants:

- **The game number.** Without it, a cracked pattern cannot be used in the game.
- **The team name for each clan.** Today a clan knows the burrows but not which team plays which clan. With names, a team can write strategies against specific opponents ("team X always goes for the middle on turn 2").
- **The giant underpants,** wherever they are.

## 4. The event archive

The teams get the raw facts about every game and have to collect, store and shape them themselves.

- **Raw:** one line of JSON per event, for every game: orders as given, how each move turned out, hits, knockouts, pickups, drops, deliveries, recruits, every basket that appears (spot and size) and the giant underpants. The whole map, with no fog of war. Clan numbers rather than names, with the team names in a separate roster file. No derived fields.
- **Not broken on purpose:** short keys and no summaries, but nothing is made awkward just to be awkward.
- **One file per game,** published when the game finishes, listed by round. No bulk download, and the list is read page by page. A team has to fetch only what is new and keep track of what it already has.
- **Short retention:** the server keeps only the last 10 rounds. A team that does not collect continuously loses data for good. Whoever starts collecting early has more data for the pattern.
- **A small backlog** from minute 0: about 8 games, played by house clans with clearly different styles (one that fights, one that only collects, one that stays home). Enough to start thinking about the pattern and to practise telling clans apart by their behaviour. Far too little to crack anything.

The engine already produces every event when it plays a replay back for the viewer and the feedback. The archive saves those events instead of only the statistics computed from them.

## 5. Thinner feedback

- **Keep:** points, rank, and a team's own errors: timeouts, crashes and invalid orders, with their error messages. They are about the team's own code, they cannot be derived from the archive, and without them a non-coder team is stuck.
- **Drop:** stash over time, the economy breakdown, movement efficiency, knockouts, recruits, turn timing and the per-team round summaries. All of it can be derived from the archive, and doing that is the data people's work.

## 6. The local engine

If the teams get the engine, they get the pattern's source code, and there is nothing left to crack. So the engine in the starter kit has the real rules (movement, fights, carrying, giant underpants) but plain generators: random maps and random laundry. The real generators stay on the server.

Local play works from the first day, and the pattern stays secret. A team that wants realistic local games has to crack the pattern and write its own generator, which is a reward in itself.

This settles the open "Local play" question in DESIGN.md.

## What stays as it is

- **The check on upload.** A broken upload never replaces a working clan.
- **Replays and the browser viewer.** The big screen, and the non-coders' way into the game.
- **The ladder.**
- **Uploading with one command.**
- **No memory between games.** Everything a team learns goes into the clan's code. The server keeps nothing for the clan.

## The day for a participant

**At the start:** the starter clan is already on the ladder. The team has the rules slide, its token, the starter kit with the local engine, and the backlog of 8 games. A team with several people can split up at once: one drives the clan, one starts collecting the archive, one looks at the backlog.

**During the session:** a round every minute, as today. The team uploads whenever it wants. New games appear in the archive as they finish and disappear after 10 rounds. The team can crack the pattern rule by rule, scout opponents, and write what it learns into the clan.

**The final:** clans frozen, 20 games per team on unseen maps. The maps and the laundry follow the same rules, so a team that has cracked them knows what is coming.

**What each role does:**

| Role | What they steer |
|---|---|
| Non-coder | As today: prompt the agent, upload, watch the ladder |
| Software engineer | Fast clan code within 50 ms a turn, the giant underpants convoy, a local test harness |
| Data engineer | Collecting the archive before it expires, storing and shaping it |
| Data scientist | Cracking the laundry rules and the maps, modelling opponents, judging whether an improvement is real |
| Platform engineer | Still the weakest fit; see open questions |

## Risks

- **Is it solvable in time?** Four rules with parameters, plus the maps, in 60 minutes, with data that has to be collected. A good team should crack two or three rules and nobody everything. That is a guess. Ways to make it easier if needed: longer retention, a bigger backlog, a stronger hint on the rules slide.
- **Calibration before the dry run.** Give the backlog and an archive to fresh agents: one gets a single prompt and 15 minutes and should not get past the first step; one gets guidance and 60 minutes and should crack at least one rule. Then the dry run checks it with a real person.
- **A team that cracks everything dominates.** That is the reward working, but it can make the final one-sided. The randomness in the rules keeps a cracked pattern from being a perfect forecast.
- **Teams sharing what they cracked.** Nothing stops one team from telling another. Probably fine at a company hack.
- **More rules text.** Giant underpants add a rule to the slide. The laundry adds one line. If the slide gets too full, giant underpants are the first to cut.
- **Building cost.** Four laundry rules, a block-based map generator with a catalogue of blocks that always pass the map rules, giant underpants in the engine and the viewer, the archive with retention, and the thinner feedback. The map generator is the largest piece.

## What changes in DESIGN.md

- **World:** maps built from blocks chosen by the game number.
- **A turn:** step 9 (laundry) follows the game's rule; giant underpants in the move and carry steps.
- **Contestant rules vs. server details:** the laundry and the maps move from "server detail" to "hidden on purpose, meant to be cracked".
- **What a clan knows:** the game number, team names, giant underpants.
- **Starting values:** giant underpants (value 8, two helpers, four per game), retention (10 rounds), backlog (8 games).
- **For the teams:** feedback, local play, the archive.
- **Server:** the archive's endpoints and retention.

## Open questions

- **The platform engineer.** Nothing here is really theirs. A candidate from earlier discussions: the server kills clan processes at random on purpose, and the clan may hand back a small checkpoint each turn that it gets back after a restart.
- **How each laundry rule's parameters follow from the game number.** Simple enough to find, hard enough not to be one prompt. This is worth working out with someone outside the design, so we do not judge our own puzzle.
- **How much randomness** each rule should have.
- **Giant underpants per rule.** They follow one shared rule here. They could instead follow the game's laundry rule, for example appear when the washing machine completes a cycle.
- **Retention:** 10 rounds is a first guess.
