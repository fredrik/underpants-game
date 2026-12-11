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
- `oracle-laundry` knows the seed. At turn 1 it rebuilds the map and plays the server's laundry ahead in a shadow copy, which gives every basket of the walk, the washing machine and clotheslines exactly. Where nobody looks depends on where gnomes stand, so that rule is replayed from the start before each batch, fed the gnomes the clan has seen (its own and enemies in view) and, for the turns still to come, where they stand now. That forecast is only close.
- `oracle-rule` is the honest version: it knows the rule and its parameters from the game number, but not the seed or the map. It guesses from the baskets it sees land. Walk: one step on in the heading from the last basket seen. Washing machine: the state from a clock of the stretch length, re-synced by the size of every basket seen landing, and a gnome waiting where it sees most of that state's area. Clotheslines: the line (worked out on an open map) and the cursor a stride on from the last basket seen. Where nobody looks: the least looked-at spot near home, by the looks it knows of.
- `oracle-rule-map` is `oracle-rule` with the map: walls shown to the starter, and the rule's geometry on the real map.
- `oracle-both` is `oracle-map` and `oracle-laundry` together.

A forecast becomes a fake pile of the basket's size at its spot, `lead` = 10 turns before it lands, so the starter's gnomes go and wait on it. Only copies at most 12 steps farther from the clan's burrow than from another are faked. The lead and that margin were tuned on games 5000 to 5399; 10 and 12 were best for both forecasters. None of them does anything with giant underpants, because the starter does not carry them. All stay under 1 ms per turn on average and 15 ms at worst when run on one worker (the max ms in the reports below is the harness' parallel workers and JIT warm-up, and plain starters show the same).

2026-12-11, 400 games each (games 1000 to 1399), pattern laundry and maps, against three starters (or three `fair:starter` in the fair lines). Points; a clan playing as well as the others gets 1.50.

| Clan | Points | Points, fair | Clotheslines | Machine | Nobody | Walk |
|---|---|---|---|---|---|---|
| starter (baseline, 4 × fair) | 1.50 | 1.50 | 1.50 | 1.50 | 1.50 | 1.50 |
| oracle-map | 1.36 ±0.05 | 1.67 ±0.05 | 1.78 | 1.66 | 1.51 | 1.75 |
| oracle-laundry | 2.14 ±0.05 | 2.16 ±0.05 | 1.97 | 2.69 | 1.44 | 2.55 |
| oracle-rule | 1.60 ±0.05 | 1.53 ±0.05 | 1.66 | 1.50 | 1.23 | 1.75 |
| oracle-rule-map | 1.62 ±0.05 | 1.57 ±0.06 | 1.59 | 1.75 | 1.02 | 1.92 |
| oracle-both | 2.09 ±0.05 | 2.17 ±0.05 | 1.84 | 2.65 | 1.61 | 2.58 |

The rule columns are from the fair runs, 100 games each, ±0.06 to ±0.11. Use the fair runs for anything per rule: seats turn every game and the rule changes every game, both in a cycle of four, so without `fair:` a clan plays every game of a rule from the same seat, and the starter's seat bias lands in the rule columns (in the plain run, `oracle-map` gets 0.77 on the walk and 1.84 on clotheslines).

- **Knowing the seed is worth about two thirds of a point a game.** Exact foreknowledge of the washing machine and the walk lifts the starter from 1.50 to about 2.6, clotheslines to about 2.0. A forecast of where nobody looks, from what the clan can see, is worth nothing.
- **Knowing only the rule is worth little to a clan that just waits where the next basket should land.** Our simple predictors gain about 0.1 points a game, most on the walk and clotheslines, and lose on where nobody looks, where a wrong guess pulls gnomes away from real underpants. The gap to the seed oracle is what better prediction could still win, so a team that cracks a rule has room to gain, but needs more than a naive forecast.
- **The map alone is worth little.** The starter never walks into a wall even without it, since it sees walls 6 tiles ahead and sight goes through walls. The fair run gives +0.17, the plain run −0.14, so call it zero to a sixth of a point. It adds a little to the rule oracle, nothing to the seed oracle.
- **Giant underpants** are not measured: the starter does not carry them, so their schedule is worth nothing to it.

## Giant underpants value (2026-12-11)

`fair:hauler` against three `fair:starter`, 400 games per line, hidden pattern. A clan that plays as well as the others gets 1.50.

| Value | Hauler points | Hauler stash | Starter points | Starter stash |
|---|---|---|---|---|
| 3 | 1.12 | 32.6 | 1.64 | 35.3 |
| 4 | 1.66 | 35.3 | 1.43 | 35.4 |
| 5 | 2.11 | 37.9 | 1.28 | 35.4 |
| 6 | 2.36 | 40.5 | 1.19 | 35.4 |

A convoy breaks even at about 4. At 8 the hauler won most games (2.66 points against unwrapped starters), more than exact knowledge of the laundry is worth (+0.66). The value is set to 5: hauling pays about +0.6 points a game, the same order as cracking the laundry, so neither decides the game alone.
