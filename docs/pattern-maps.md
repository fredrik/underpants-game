# Predictable maps

Behind the scenes. Never show this to the teams, and keep it out of `starter-kit/`.

`engine/pattern/maps.ts` builds each game's map from the game number: `patternMap(game, config)`.
A team that works out how knows every map before its game starts, the final's included. It
replaces the random generator in `engine/map.ts` for games where the pattern is in play. The
proposal is in `docs/proposals/participant-depth.md` ("Predictable maps").

## Layout

Like the random generator, it draws clan 0's quarter (north-west, 24 × 24 tiles on a 48 map) and
turns it three times. Along each axis of the quarter:

| Tiles  | What                                                                       |
| ------ | -------------------------------------------------------------------------- |
| 0      | The map's edge, wall                                                       |
| 1      | Open strip along the edge                                                  |
| 2–8    | Cell column (or row) 0: open ring at 2 and 8, core 3–7                     |
| 9–15   | Cell column 1: open ring at 9 and 15, core 10–14                           |
| 16–22  | Cell column 2: open ring at 16 and 22, core 17–21                          |
| 23     | Open strip along the seam; with the next quarter's 24 and 25, 4 tiles open |

So the quarter is a 3 × 3 grid of 7 × 7 cells. Each cell's ring is always open and its 5 × 5
core holds one block. Cells are numbered `c = 3 · row + column`:

```
0 1 2
3 4 5
6 7 8
```

Cell 4 is the burrow's cell. It is always fully open, and the burrow is in its middle at (12, 12),
so the 7 × 7 ground around the burrow is open, as with the random generator. The other eight cells
take a block from the catalogue, turned 0 to 3 quarter turns clockwise.

Between any two cores there are at least two open tiles (the two rings, or the edge strip and a
ring), and four along the seams. Each block is designed so that, with open ground around it, every
open tile is in an open 2 × 2 block and no 2 × 2 square closes off a dead end. That makes every
mix of blocks pass `validateMap`, which the tests check for game numbers 0 to 3000.

On maps larger than 48 the seam strip gets wider; smaller maps are refused.

## The catalogue

A block's number is its place in `CATALOGUE`. Drawn unturned, `#` wall:

```
 0 field (6)   1 pillar (12)  2 twin pillars (11)  3 spur (13)   4 corner (13)
 ##...         .....          ###..                ..###         #####
 .....         .####          ##...                .####         #....
 ..##.         .####          .....                .####         #....
 ..##.         .####          ..###                ...##         #..##
 .....         .....          ..###                .....         #..##

 5 bastion (16)  6 bracket room (12)  7 diamond (13)  8 stair (12)  9 gate (14)
 ##...           ###..                ..#..           ##...         ##..#
 ##...           #....                .###.           ###..         ##..#
 ##...           #...#                #####           .###.         ##..#
 #####           #..##                .###.           ..###         ##..#
 #####           ..###                ..#..           ...#.         ...##

 10 teeth (13)  11 hall (9)  12 wall (12)
 #..##          ###..        .....
 #..##          #....        #...#
 #..##          .....        #####
 #..##          ...##        #####
 #....          #..##        .....
```

Only the diamond looks the same after a turn, so its turn cannot be seen. No two blocks look alike
in any turn. They average 12 walls each, which gives a wall share (of the inside, as `wallShare`
counts it) between 14.7 % and 20.6 %, 18.1 % on average. The random generator averages 19.4 %.

## The rule

For game number `g` and cell `c` (0–3, 5–8):

```
block = (c² + (c + 4) · g + 5 · ⌊g / 13⌋) mod 13
turns = (g + 3c) mod 4
```

In `engine/pattern/maps.ts` this is `RULE = { q: 1, a: 4, d: 1, e: 5, period: 13, f: 1, h: 3 }`
in `block = (q·c² + (a + d·c)·g + e·⌊g / period⌋) mod 13` and `turns = (f·g + h·c) mod 4`.

What it does:

- **Each cell cycles through the whole catalogue** in 13 games, at its own speed: cell `c` moves
  `c + 4` places along the catalogue per game. The speeds are 4, 5, 6, 7, 9, 10, 11, 12, never 0, so
  no cell gets stuck and no game has the same block in every cell.
- **The cells start in different places**: the `c²` term, so cell 0 starts at 0, cell 1 at 1,
  cell 2 at 4, cell 3 at 9, cell 5 at 12, cell 6 at 10, cell 7 at 10, cell 8 at 12.
- **Every 13 games the whole thing jumps** 5 places along the catalogue (the `⌊g / 13⌋` term), so
  the blocks only come round again after 169 games.
- **Turns** go up one quarter per game in every cell, with each cell 3 quarters ahead of the one
  before it.

Together that repeats every 676 games, and the tests check that games 0 to 675 all give different
maps.

## How a team would crack it

The intended path, with a few dozen maps from the archive and their game numbers:

1. **See the grid.** Overlay a handful of maps: the same lines are always open (the edge strip, the
   rings, the seams) and the walls only ever fall in eight 5 × 5 squares per quarter. The burrow
   is in the same place every game.
2. **Build the catalogue.** Cut out the 5 × 5 cores, normalise each under the four turns, and
   group them: 13 shapes. Give them any names or numbers.
3. **Tabulate.** For every game and cell: which shape, turned how. The turns need a reference
   turn per shape, which the team picks. Theirs differ from mine by a fixed amount per shape, which
   a constant shift absorbs.
4. **Find the order of the catalogue.** In one cell, consecutive games always step from shape X
   to the same shape Y. Following those steps gives a cycle of all 13 shapes, the catalogue in a
   fixed order (mine multiplied by a constant mod 13). Number the shapes along it.
5. **Find the speeds.** In that numbering every cell moves a constant number of places per game.
   Numbered along cell 0's cycle, the speeds are 1, 11, 8, 5, 12, 9, 6, 3 for cells 0–3, 5–8:
   down by 3 per cell number, mod 13 (in my numbering they go up by 1). The per-cell
   starting points can simply be read off as a table.
6. **Find the jump.** Games 12 → 13, 25 → 26, … break the pattern by the same shift every time.
7. **Find the turns.** Quarter turns go up by one per game, offset per cell.

With the shape table, the speeds, the starting points, the jump and the turns, the team can draw
any game's map.

### How hard

Honest estimate: a strong team with an AI agent and 30–40 consecutive maps cracks it in 30 to 60
minutes. Steps 1–3 are mechanical and an agent writes that code fast; the time goes into deciding
to look for blocks at all, getting the turns consistent, and spotting the jump every 13 games. A
team without consecutive game numbers will struggle with step 4, because the successor relation
needs pairs of games one apart. A weaker team gets the grid and the catalogue but not the rule,
which still helps: they know what can be in each cell and can recognise a block from one corner
of it.

Shortcuts a team might take instead: a table of maps by `g mod 676` needs hundreds of games, far
more than the archive keeps, and fitting the rule without the catalogue order is much harder than
the intended path.

## Knobs for the dry run

All in `engine/pattern/maps.ts`. After any change run `deno task test`: the tests check every map
for game numbers 0 to 3000 and pin the formula, so update the formula test and this page with it.

- **Easier:** `e: 0` drops the jump every 13 games (the whole pattern then repeats every 52 games).
  `d: 0` gives every cell the same speed. `f: 0, h: 0` stops the turns.
- **Harder:** a larger `d` makes the speeds spread more. A `period` that is not 13 (say 7) puts the
  jumps out of step with the catalogue's cycle. `q` other than 1 scrambles the starting points.
- **Constraints:** the catalogue size must stay prime (13), and `a + d·c` must not be 0 mod 13 for
  any cell `c` in 0–3, 5–8, or that cell holds the same block in every game. Keep `q` non-zero:
  with the cell term linear in `c`, some game in every 13 puts the same block in every cell.
- **New maps without a new rule:** reorder `CATALOGUE`. Every map changes, and a team that cracked
  the old order has to redo steps 2–4.
- **New blocks:** a block must be 5 × 5 and pass with open ground around it in all four turns. The
  tests put every block in every cell in every turn and catch a block that breaks a rule. Watch
  the wall share: the test wants 14 % to 26 % per map and 17 % to 21 % on average.
