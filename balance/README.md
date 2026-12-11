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
