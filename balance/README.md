# Balance harness

Behind the scenes only: it plays with the server's hidden pattern, so it never goes in the starter kit.

Plays many games between chosen clans, in this process and in parallel workers, and reports points per clan, per seat, per laundry rule, and for the seat that got the first giant underpants. No sandbox and no time cap: clans' thinking time is measured, not enforced.

```sh
deno task balance starter fighter insular idle --games 400
deno task balance fair:starter fair:starter fair:starter fair:starter --games 1000 --no-rotate
deno task balance starter starter starter starter --plain --no-giants --games 1000 --no-rotate
deno task balance --help
```

- Clans are names in `clans/` or `balance/clans/`, or paths. Empty seats get the starter clan.
- Seats turn each game by default, so every clan plays every seat equally often. `--no-rotate` keeps them still, for measuring seats.
- `fair:<clan>` (see `fair.ts`) makes a clan see the game as clan 0 does from any seat. Four copies of a fair clan play the same game four times over, so any difference between seats comes from the game itself.
- Every clan gets a fresh module per game and seat, so no memory is shared.
- `--json FILE` writes every game's result for further analysis.

## Findings

- 2026-12-11, 1000 games per line, no rotation:

  | Clans | Laundry and maps | Seat 0 | Seat 1 | Seat 2 | Seat 3 |
  |---|---|---|---|---|---|
  | 4 × starter | plain, no giant underpants | 1.38 | 0.70 | 1.40 | 2.52 |
  | 4 × starter | pattern | 1.47 | 0.88 | 1.57 | 2.08 |
  | 4 × fair:starter | plain, no giant underpants | 1.50 | 1.50 | 1.50 | 1.50 |
  | 4 × fair:starter | pattern | 1.50 | 1.48 | 1.54 | 1.49 |

  The game is fair between seats: a clan that plays the same from every seat ties exactly on plain games, and within noise on the hidden pattern with giant underpants (which come to one quarter at a time). The starter clan is not: its fixed order of directions favours seat 3 and hurts seat 1 by over a point per game. Matchmaking gives every team every seat once a round, so it evens out over a round, but it adds noise to every game.

## Reference clans for giant underpants

Two clans in `balance/clans/` that measure what giant underpants are worth. They share `convoy.ts`, which keeps no state of its own: every clan module creates its own `Memory`, since a module the clans import is loaded once per worker.

- `hauler`: the starter clan's gathering, plus giant underpants. It recruits up to 7 gnomes. When giant underpants lie on the ground within 50 steps of home, its three nearest free gnomes are at most 35 steps away, and the convoy can be home before the end (gathering plus 1.3 × the haul, plus 6 turns), it sends the nearest free gnome to carry them and two helpers (three once it has 6 gnomes awake). The carrier stands guard on the tile, fighting, until two helpers are next to it, then picks up. Each turn it chooses the carrier's step and the steps of the helpers next to it together: the carrier tries the steps that get it closer to home, away from enemy fighters first; every combination of helper steps is tried, and a step counts only if enough helpers end it next to the carrier's new tile, with no two wanting the same tile, no swap, and no one stepping onto a tile whose gnome stays. Among those it prefers helpers that are few steps from a tile next to the carrier's following tile, so they get round corners into passages two tiles wide. Helpers that fell behind walk to a tile next to where the carrier will be. The convoy is rebuilt from who is awake every turn, so a knocked-out member is replaced, giant underpants on the ground are picked up again, and a restarted clan finds its carrier from the state.
- `raider`: the fighter clan, plus the hauler's convoy (for giant underpants up to 70 steps from home), plus a hunt. When another clan carries giant underpants, it sends up to 5 healthy empty-handed gnomes within 40 steps that can get there before the carrier is home. Against an escorted carrier the pack waits 3 tiles off until it outnumbers the escort, then closes in; near the carrier's burrow it goes straight in. Once the carrier is knocked out, its convoy picks the giant underpants up.

`balance/convoy_test.ts` checks that a convoy brings giant underpants home through a passage two tiles wide that turns twice, after a restart mid-haul, and after its carrier is knocked out.

### Results

2026-12-11, 200 games per line, hidden pattern, seats turning. The machine was heavily loaded during these runs (load average up to 190), which put the "max ms" of every clan, starter included, at 100 to 250 ms. On a quiet machine (40 games of raider, hauler and two starters, 2 workers) both clans think 0.7 to 0.8 ms per turn, about what the starter does, and their worst turn, turn 1 included, was 10 ms for the raider and 15 ms for the hauler.

| Clans | Points | Stash | Underpants delivered | Giant underpants delivered |
|---|---|---|---|---|
| hauler | 2.66 | 45.9 | 30.6 | 2.67 |
| 3 × starter (mean) | 1.11 | 35.0 | 34.6 | 0.06 |

Unopposed, the hauler brings home two thirds of the four giant underpants and wins most games. It gives up about 4 underpants of gathering for it. Starters pick up giant underpants now and then, by ordering `pickup` on a tile where they lie, and then stand there unable to move.

Giant underpants value, hauler against three starters (the hauler goes for them whatever they are worth):

| Value | Hauler points | Hauler stash | Starter points (mean) | Starter stash (mean) |
|---|---|---|---|---|
| 4 | 1.62 | 35.2 | 1.46 | 34.8 |
| 6 | 2.46 | 40.6 | 1.18 | 34.9 |
| 8 | 2.66 | 45.9 | 1.11 | 35.0 |
| 12 | 2.83 | 56.6 | 1.05 | 35.3 |
| 16 | 2.90 | 67.3 | 1.03 | 35.5 |

At 4 a convoy barely pays: three gnomes for 20 to 40 turns gather about as much. At 8 a clan that hauls is ahead by over 10 underpants a game, more than the starter's seat bias, so giant underpants are worth chasing but not the only thing that matters.

| Clans | Points | Stash | Giant underpants delivered |
|---|---|---|---|
| raider / hauler / 2 × starter | 1.82 / 1.89 / 1.15 | 36.9 / 38.0 / 34.1 | 1.86 / 1.56 / 0.04 |
| raider / 3 × starter | 2.53 / 1.16 | 44.3 / 34.4 | 2.85 / 0.04 |
| fighter / hauler / 2 × starter | 1.22 / 2.38 / 1.20 | 34.4 / 41.1 / 33.3 | 0.13 / 2.38 / 0.06 |
| raider / fighter / hauler / starter | 1.76 / 1.05 / 2.04 / 1.15 | 36.2 / 32.8 / 38.1 / 33.8 | 1.89 / 0.04 / 1.66 / 0.03 |

Traced over 100 games of raider, hauler and two starters (same game numbers): the raider knocks out 0.30 hauler carriers and 0.19 starter carriers a game and delivers 0.22 giant underpants a game that another clan had carried. The hauler picks up 2.0 a game. Robbing a convoy works but does not pay on its own: the raider's stash is no better than the hauler's, because the hunt pulls gnomes off gathering and the two clans race for the same giant underpants on the ground. A convoy is hard to rob, since its helpers fight for it and the carrier needs three hits.

## Oracles: what cracking the pattern is worth

`balance/clans/oracle-*.ts` are the starter clan told secrets it should not have, to measure how much each part of the hidden pattern is worth. They read `engine/pattern/` and the seed, so they are for measuring only. They change only the state the starter is shown (see `balance/clans/_oracle.ts`):

- `oracle-map` knows the whole map from turn 1: every wall is listed in `walls`, so the starter plans paths and targets on the real map.
- `oracle-laundry` knows the seed. At turn 1 it rebuilds the map and plays the server's laundry ahead in a shadow copy, which gives every basket of the game exactly (no rule looks at the gnomes).
- `oracle-rule` is the honest version: it knows the rule and its whole formula from the game number, as a team that has cracked the rule fully would, but not the seed or the map. It knows where every basket is aimed (`basketTargets`), not the noise, and moves the aim to the nearest legal spot of an open map that is not a wall it has seen.
- `oracle-rule-map` is `oracle-rule` with the map: walls shown to the starter, and the rule's geometry on the real map.
- `oracle-both` is `oracle-map` and `oracle-laundry` together.

A forecast becomes a fake pile of the basket's size at its spot, `lead` = 10 turns before it lands, so the starter's gnomes go and wait on it. Only copies at most 12 steps farther from the clan's burrow than from another are faked. The lead and that margin were tuned on games 5000 to 5399; 10 and 12 were best for both forecasters. None of them does anything with giant underpants, because the starter does not carry them. All stay under 1 ms per turn on average and 15 ms at worst when run on one worker (the max ms in the reports below is the harness' parallel workers and JIT warm-up, and plain starters show the same).

### Before the retune

2026-12-11, 400 games each (games 1000 to 1399), the old laundry (where nobody looks instead of the clock, and the rule oracle guessing from the baskets it saw), against three starters (or three `fair:starter` in the fair lines). Points; a clan playing as well as the others gets 1.50.

| Clan | Points | Points, fair | Clotheslines | Machine | Nobody | Walk |
|---|---|---|---|---|---|---|
| starter (baseline, 4 × fair) | 1.50 | 1.50 | 1.50 | 1.50 | 1.50 | 1.50 |
| oracle-map | 1.36 ±0.05 | 1.67 ±0.05 | 1.78 | 1.66 | 1.51 | 1.75 |
| oracle-laundry | 2.14 ±0.05 | 2.16 ±0.05 | 1.97 | 2.69 | 1.44 | 2.55 |
| oracle-rule | 1.60 ±0.05 | 1.53 ±0.05 | 1.66 | 1.50 | 1.23 | 1.75 |
| oracle-rule-map | 1.62 ±0.05 | 1.57 ±0.06 | 1.59 | 1.75 | 1.02 | 1.92 |
| oracle-both | 2.09 ±0.05 | 2.17 ±0.05 | 1.84 | 2.65 | 1.61 | 2.58 |

Knowing the seed was worth two thirds of a point, but knowing the rule only 0.03 to 0.1: the noise inside each rule was so large that a cracked rule was a poor forecast, and where nobody looks could not be forecast from what a clan sees.

### After the retune

2026-12-11, 400 games each (games 1000 to 1399), the current laundry (see [docs/pattern-laundry.md](../docs/pattern-laundry.md)), against three `fair:starter`. The rule columns have 100 games each, ±0.04 to ±0.11.

| Clan | Points, fair | Clock | Clotheslines | Machine | Walk |
|---|---|---|---|---|---|
| starter (baseline, 4 × fair) | 1.50 | 1.50 | 1.50 | 1.50 | 1.50 |
| oracle-map | 1.52 ±0.05 | 1.61 | 1.38 | 1.59 | 1.51 |
| oracle-laundry | 2.73 ±0.03 | 2.83 | 2.60 | 2.71 | 2.79 |
| oracle-rule | 2.53 ±0.04 | 2.69 | 2.42 | 2.51 | 2.50 |
| oracle-rule-map | 2.52 ±0.04 | 2.60 | 2.46 | 2.58 | 2.46 |
| oracle-both | 2.78 ±0.03 | 2.88 | 2.62 | 2.75 | 2.85 |

Against three plain starters, seats turning: oracle-rule 2.39 ±0.04, oracle-laundry 2.65 ±0.03.

Use the fair runs for anything per rule: seats turn every game and the rule changes every game, both in a cycle of four, so without `fair:` a clan plays every game of a rule from the same seat, and the starter's seat bias lands in the rule columns (in the plain run, oracle-rule gets 1.89 on the walk and 2.69 on clotheslines).

- **A cracked rule is now worth about a point a game, on every rule** (+0.9 to +1.2), close to knowing the seed (+1.1 to +1.3). Every basket is aimed from the game number alone and lands within a tile of its aim, so the formula is nearly as good as the seed. With twice the noise (`NOISE = 2`) the rule oracle still gets 2.49: gnomes see 6 tiles, so waiting near the aim is enough.
- **It is more than giant underpants are worth** (+0.6 for hauling them, below). Cracking is meant to be the bigger prize, since it is the harder work, and the starter-based oracles overstate it: the starters around them do not contest the baskets the oracle waits for. Against teams that also crack, the gain shrinks.
- **The map alone is still worth little**, and adds nothing to the rule oracle: the aims are geometric, and the nearest open tile is found once a gnome is close enough to see the walls.
- **Giant underpants** are not measured: the starter does not carry them, so their schedule is worth nothing to it.

## Guessing without the formula

`deno task baselines --games 200` (`baselines.ts`) plays games of four starters on the server's maps and laundry, records every basket in the drawing quarter, as a team would from the archive, and reports per rule the surface statistics (underpants per quarter, basket sizes, baskets per batch, gaps) and how often naive online guesses put the next basket within 2 tiles: the same spot as the last basket, and the last basket plus the last displacement (also on the quarter as a torus). Results, before and after the retune, are in [docs/pattern-laundry.md](../docs/pattern-laundry.md#measured-guessing-without-the-formula): before, the counts told the rules apart and the walk and clotheslines could be extrapolated 34% and 57% of the time; after, the counts are the same for every rule and no naive guess gets above 7%.

## Giant underpants value (2026-12-11)

`fair:hauler` against three `fair:starter`, 400 games per line, hidden pattern. A clan that plays as well as the others gets 1.50.

| Value | Hauler points | Hauler stash | Starter points | Starter stash |
|---|---|---|---|---|
| 3 | 1.12 | 32.6 | 1.64 | 35.3 |
| 4 | 1.66 | 35.3 | 1.43 | 35.4 |
| 5 | 2.11 | 37.9 | 1.28 | 35.4 |
| 6 | 2.36 | 40.5 | 1.19 | 35.4 |

A convoy breaks even at about 4. At 8 the hauler won most games (2.66 points against unwrapped starters), more than exact knowledge of the laundry is worth (+0.66). The value is set to 5: hauling pays about +0.6 points a game, the same order as cracking the laundry, so neither decides the game alone.

## After the laundry retune and value 5 (2026-12-11)

400 games per line, fair clans, hidden pattern.

Four `fair:starter`, seats still: 1.51, 1.54, 1.49, 1.46 points by seat (±0.04). The seats stay fair.

| Clans | Points | Stash | Giant underpants delivered | Knockouts given |
|---|---|---|---|---|
| raider / hauler / starter / starter | 1.26 / 1.58 / 1.64 / 1.52 | 38.1 / 39.2 / 39.9 / 39.3 | 1.88 / 1.58 / 0.05 / 0.03 | 16.6 / 12.7 / 7.4 / 6.5 |

Alone, the hauler gains about +0.6 a game. With a raider in the game, the two spend their gnomes fighting each other over giant underpants and the starters come out level with them: hauling pays when nobody contests it, and contesting it costs both sides.

## Red teams (2026-12-11)

Fresh agents get only archive files (no code, no docs) and try to crack the pattern. "One prompt": a single instruction and about 25 tool calls (15 minutes). "Guided": steered like a strong team, about 90 tool calls (an hour). Hits are baskets predicted within 2 tiles at the right turn.

**Before the retune** (48 games, the first laundry rules):
- One prompt, 20 calls: grouped the games by rule from cadence and basket size, cracked the walk (51–65% hits) and the clotheslines (they lay on the maps' open central cross), and the giant underpants schedule.
- Guided, 55 calls: exact formulas for the walk (call 8) and the clotheslines (call 14, 95% hits), the giant underpants schedule and quarters, most of the machine. Map blocks found, but not how the game number picks them.
- Verdict: far too easy, and with too much noise to be worth cracking (honest oracle +0.03 to +0.1).

**After the retune** (68 games, 6 teams, the current rules):
- One prompt, 17 calls: timing (the same in every game) and symmetry, the giant underpants schedule, and that the laundry wave 20–30 turns after giant underpants lands where they appeared. It did not notice that games follow different rules. 24% hits overall (98% on waves after giant underpants, 8% on the rest, against 7% for the best fixed spot).
- Guided, 45 calls: grouped the games by rule from spatial spread (call 7). Clock and machine: the orbits and their speeds from the game number (calls 16–22), but not the starting angle, so it learns that from the first baskets: 55–64% hits. Walk and clotheslines: only the kind of movement, 21–31% hits. Giant underpants: schedule and quarters exact, spot not found. Maps: the exact rule for which block goes where (call 40, 544/544 blocks), but not their turns, so 89% of tiles right against 83% for a per-tile majority.
- Verdict: about where we want it. Within an hour a strong team cracks parts of two rules and the start of the maps; nobody cracks everything. A fully cracked rule is worth about +1 point a game (oracle-rule), so the partial cracks above should be worth roughly half that.

## Maps back to random (2026-12-12)

The predictable block maps are dropped. Knowing the map from turn 1 was worth about nothing (oracle-map: 1.52 against 1.50), the effort to crack it paid nothing, and the random maps look more natural. The server plays the hidden laundry on random maps from each game's seed. The laundry's aims depend only on the game number, so the rules are unchanged; only where a basket snaps to the nearest open tile depends on the map. The map oracles are removed; the tables above that mention them are kept as history.

On random maps (400 fair games each): `oracle-rule` 2.11 ±0.05 (+0.61; clock 1.92, clotheslines 1.99, machine 2.29, walk 2.23), `oracle-laundry` 2.42 ±0.04 (+0.92). Seats 1.48, 1.54, 1.49, 1.50. A cracked rule's aim is within 2 tiles of the basket 97–99% of the time; naive guessing stays at 1–6%, and all four rules still share one surface (44 underpants, size 2, every 15 turns). Cracking is worth a little less than on block maps, whose open lanes made waiting at a spot easy, and now about the same as hauling giant underpants (+0.6).

## Giant underpants at the rule's turning points (2026-12-12)

Giant underpants no longer have a schedule of their own (an arithmetic sequence in the game number, which red teams found within a few tool calls). They come with the basket after one of the rule's turning points, aimed at it: four a game, one per quarter in turn, after turns 15 to 210 (see [docs/pattern-laundry.md](../docs/pattern-laundry.md#giant-underpants)). The clotheslines' stride went from 3–5 to 4–6 tiles so their pegs turn over often enough.

`fair:hauler` against three `fair:starter`, 400 games (1000 to 1399), value 5, random maps, the same code but for the schedule:

| Giant underpants | Hauler points | Hauler stash | Giant underpants delivered | Starter points (mean) |
|---|---|---|---|---|
| old schedule | 2.11 ±0.06 | 40.8 | 2.36 | 1.30 |
| turning points | 2.07 ±0.06 | 40.6 | 2.39 | 1.31 |

Hauling is still worth about +0.6 a game: the giant underpants come a little earlier on average (on the clock all four by turn 90 to 150), but each quarter still gets one, with at least 90 turns left. By rule the hauler gets 2.25 on the clock, 1.86 on clotheslines, 2.10 on the machine and 2.04 on the walk (±0.12).

`oracle-rule` against three `fair:starter` with the new stride: 2.11 ±0.05 (clock 2.13, clotheslines 2.23, machine 2.10, walk 1.97), the same as before. The oracles still ignore giant underpants: the starter does not carry them.

`deno task baselines --games 200`, giant underpants columns:

| Rule | Giant turns (mean 1st, 2nd, 3rd, 4th) | Distinct schedules | Old formula: turn / turn and quarter | Giant near last basket | Cracked (within 2 tiles) |
|---|---|---|---|---|---|
| Clock | 15–150 (24, 55, 86, 116) | 16/50 | 13% / 3% | 35% | 94% |
| Clotheslines | 15–210 (53, 86, 133, 174) | 47/50 | 11% / 2% | 24% | 100% |
| Machine | 15–210 (23, 69, 128, 188) | 9/50 | 8% / 2% | 9% | 100% |
| Walk | 15–210 (37, 75, 109, 146) | 44/50 | 13% / 2% | 53% | 97% |

The old formula names the turn only by chance (its turns are multiples of 5, the new ones of 15), and turn and quarter together 2–3% of the time. The machine has few schedules (its turning points depend only on the first programme and the drum's turn), so a team could learn them by table; the clock's are bunched early. "Giant near last" is now high on the walk and the clock because the giant underpants land on the edge or seam next to the basket that comes with them: a clue that they belong to the laundry, not a forecast, since both appear at once.

## Red teams on random maps (2026-12-12)

68 games from a 6-team server on random maps, with the retuned laundry (before giant underpants were tied to the rules' turning points).

- One prompt, 21 calls: timing, symmetry and the giant underpants schedule (since changed). Did not notice the four rules and did not find the giant-to-laundry shortcut. 11% hits (naive 4–8%).
- Guided, 53 calls: grouping by game number at call ~10, giant underpants schedule, value and quarters, then online fits per rule from baskets already seen: walk 80–89%, clotheslines ~50%, machine 31–35%, clock 34–38% (overall ~50%, naive 3%). It did not get starts, radii or phases from the game number, so from turn 1 it predicts barely better than guessing (13% against 8%).
- Verdict: a strong team gains a clear edge within an hour, and the full formula (predictions from turn 1) is left for teams that keep digging. The giant underpants schedule was the easy way in; it now follows each rule's turning points.
