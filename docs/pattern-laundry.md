# The pattern laundry: the solution

Behind the scenes only. Never show this file, or anything in `engine/pattern/`, to the teams.

This is the server's laundry from [proposals/participant-depth.md](proposals/participant-depth.md), sections 1 and 2: laundry that looks random but follows four hidden rules, chosen and tuned by the game number. The code is `engine/pattern/laundry.ts` (`patternLaundry`), and its tests are next to it.

## The common frame

- **The drawing quarter** is clan 0's quarter, the north-west one: `x < 24` and `y < 24` on a 48 × 48 map. Every rule picks spots there, and every basket appears at that spot and its three quarter turns, so every batch is the same for every seat. Quarter `q` is clan `q`'s quarter: the spot turned `q` times clockwise.
- **Legal spots** are those of `laundrySpots`: the tile and its three turned copies are open, not a burrow and not next to a burrow.
- **The game number `g`** picks the rule and its parameters. The seed only adds noise inside the rule. The same map, config, seed and game number always give the same laundry (for the last rule, given the same gnome moves).
- Below, `g % n` is the remainder and `g // 4` is `floor(g / 4)`, which counts the games of the same rule.

## Which rule

| `g % 4` | Rule | Cadence (per quarter) | Underpants per quarter per game |
|---|---|---|---|
| 0 | Where nobody looks | Before turn 1 and every 30 turns: 2 baskets of 2 | 44 |
| 1 | The walk | Before turn 1: 2 baskets of 2. Every 15 turns: 1 basket of 2 | 44 |
| 2 | The washing machine | Irregular: baskets of 1, 2 or 3 depending on the state, none while drying | 40 to 47 |
| 3 | Clotheslines | Before turn 1: 2 baskets of 2. Every 21 turns: 1 basket of 3 | 46 |

Plain laundry gives 44. Every round of four or more consecutive games has all four rules.

## 1. The walk (`g % 4 == 1`)

A walker wanders around the drawing quarter, and each basket lands where it is.

- **Parameters:** `step = 3 + g % 5` tiles (3 to 7) and `heading = (g // 4) % 8`, a compass direction in the drawing quarter's frame: 0 north, 1 north-east, 2 east, and so on clockwise. Consecutive walk games turn the heading 45° clockwise and shorten the step by one, from 3 back round to 7.
- **Start:** a random legal spot.
- **Each batch:** the walker moves `step` tiles at the angle `heading × 45°`, give or take a uniform random 40°. North is towards `y = 0`. It wraps round the quarter like a torus: going off one side of the 24 × 24 quarter brings it back on the other.
- **Landing:** the walker's position rounded, moved by a random −1, 0 or +1 in each of x and y, then snapped to the nearest legal spot.
- **Before turn 1:** a basket where the walker starts, then one step, then a second basket.

In each team's own frame the walk looks the same, because the four copies are turned with the quarters: heading "north" in the drawing quarter is "away from the middle, past my burrow" for every seat.

## 2. The washing machine (`g % 4 == 2`)

The laundry room runs through four hidden states, always in the order **wash, spin, dry, fold**, round and round.

| State | Baskets | Where |
|---|---|---|
| wash | 1 underpants, about every 5.6 turns | Near the borders between quarters: within 3.5 tiles of a border and at least 6 from the middle |
| spin | 2 underpants, about every 11 turns | The outer part of the map: within 6 tiles of the map's edge (Chebyshev distance from the middle at least 17.5) |
| dry | none | |
| fold | 3 underpants, about every 17 turns | The middle: Chebyshev distance from the middle at most 8 |

- **Parameters:** each state lasts about `length = 15 + 5 × (g % 3)` turns (15, 20 or 25), and the game starts in state `(g // 4) % 4` of the order above (0 wash, 1 spin, 2 dry, 3 fold).
- **Noise:** each stretch of a state lasts `length` plus a uniform whole number between −20% and +20% of it. The errors add up, so the machine drifts out of step with a fixed clock as the game goes on: after 10 states the drift is typically 5 to 10 turns.
- **Pace:** the machine earns 0.18 underpants per turn outside dry and pays them out in baskets of the current state's size whenever it has enough. It starts with 4, so the first state opens with baskets (4 of 1 in wash, 2 of 2 in spin, 1 of 3 in fold; a dry start saves them for fold). Leftover credit carries from one state to the next.
- **Spots:** uniform among the state's legal spots.

## 3. Clotheslines (`g % 4 == 3`)

Baskets land on lines between neighbouring burrows and move along them.

- **Walking distance** `d_c(t)` is the number of steps (north, east, south, west) from burrow `c` to tile `t` over open tiles, never through a burrow.
- **A clothesline** between burrow `a` and its clockwise neighbour `b = (a + 1) % 4` is every tile where `a` and `b` are the two nearest burrows by walking distance and `d_a − d_b == offset`. On an open map it is a straight line one tile wide, parallel to the border between the two quarters. Walls bend it. `d_a − d_b` is always odd on these maps, which is why the offsets are odd.
- **Parameters:** `offset = 2 × ((g // 4) % 4) − 3`, so −3, −1, 1 or 3. Negative is nearer the anticlockwise burrow `a`, positive nearer `b`. In the drawing quarter, −3 and −1 are the columns at about x = 22 and x = 23, and 1 and 3 are the rows at about y = 23 and y = 22. `stride = 2 + g % 5`, from 2 to 6.
- **Position along the line** is walking distance from the middle of the map (from the open tiles of the central 4 × 4 block). In the drawing quarter the line runs from the middle out to the map's edge.
- **Each batch:** a cursor moves `stride` further out along the line and starts again from the middle after the far end (modulo the line's length). The basket lands on a line spot whose distance from the middle is nearest to the cursor's, give or take 1, ties broken at random.
- **Start:** the cursor starts at a random place. Before turn 1: a basket at the cursor, then one stride, then another.

## 4. Where nobody looks (`g % 4 == 0`)

Baskets land where gnomes have looked least over the last turns. It is the only rule the clans can steer.

- **Parameters:** `reach = 1 + g % 3` (1 to 3) and `window = 10 + 10 × (g % 5)` turns (10 to 50).
- **Looks:** at each Laundry step (before turn 1 and after every turn), every awake gnome of every clan looks at every tile within `reach` of it, diagonals included: a `(2 × reach + 1)`-tile square. Each look counts for the tile's turned copy in the drawing quarter, so a spot's count is the sum over the tile and its three turned copies, from all four clans. Counts older than `window` steps drop out.
- **Choosing:** the legal spots are ranked by their count. A basket lands on a uniformly random spot among those tied for the lowest count, or among the six lowest if fewer than six are tied. The second basket of a batch avoids the first.
- In practice that means corners and dead ends nobody has been near, and, once clans know the rule, an area a clan has deliberately kept clear.

## Giant underpants

Four per game, the same schedule for every rule.

- **Turns:** the first comes at the end of turn `20 + 5 × (g % 7)` (20 to 50), and then every `35 + 5 × (g % 5)` turns (35 to 55). The last comes by turn 215 at the latest.
- **Quarters:** the first lands in quarter `(g // 4) % 4` (clan 0, 1, 2 or 3's quarter), then on round clockwise, so each quarter gets exactly one.
- **Spot:** chosen by the game's rule, as if a basket landed now: the walker's current position (with landing noise, without a step), the washing machine's current state's area (in dry, the area of fold, which comes next), the clothesline cursor's current place, or the least looked-at spot. Its own random draws do not disturb the baskets'.
- The schedule has no noise, so it is the quickest win once found.

## The intended cracking path

The archive gives every basket (turn, spot, size), every giant underpants, and every gnome's position every turn. A clan sees the game number in its state.

### Step 0: one frame

Teams know the four quarters are the same. Keep one copy of every basket, turned into one quarter, best their own. Without this, everything looks four times as noisy.

### Step 1: the laundry is not random (5 to 10 minutes)

**Evidence:** two or three games, plotted basket by basket in one quarter.

- The walk draws a trail of baskets, each a few tiles from the last.
- Clotheslines put every basket on one column or row next to a border.
- The washing machine has baskets of three sizes, coming in bursts with gaps.
- Where nobody looks looks random on a plot. It stands out only against gnome positions, or by its cadence.

### Step 2: four kinds of game, by game number mod 4 (5 to 15 minutes)

**Evidence:** 8 to 12 games with their numbers. The cadence and basket sizes alone tell the rules apart: every 15 turns of 2 (walk), every 21 of 3 (clotheslines), every 30 of 2, two at a time (nobody), and irregular sizes 1, 2 and 3 (washing machine). Line the games up by number and the cycle of four shows. This step is deliberately the easy one; see the knobs for making it harder.

### Step 3: fit each rule within a game

Each rule can be worked on by a different team member.

- **Washing machine (easiest).** The basket size labels the state (1 wash, 2 spin, 3 fold), and gaps with no baskets are dry. Segment a game into stretches, measure their lengths and read off the order. **Evidence:** one game shows the order and the zones; three or four show that the length is constant within a game and differs between games.
- **Walk.** Take consecutive baskets in one quarter and their displacements, allowing for the wrap round the quarter (a jump of about 24 tiles is a wrap). The mean displacement gives the heading, its length gives the step. **Evidence:** one game gives both to within the noise (about 21 displacements: the heading to ±10°, the step to ±0.5).
- **Clotheslines.** The baskets are on one line, so its position (x = 22 or 23, or y = 22 or 23 in the north-west quarter) is the offset. The line is defined by walking distance, which only shows where walls bend it; a straight-line approximation gets most games right. The order along the line gives the stride: the distance from the middle grows by `stride` per basket and wraps. **Evidence:** two or three games, plus a BFS to confirm the bends.
- **Where nobody looks (hardest).** Needs the gnome positions. For each basket, count gnome looks near it over the recent turns and compare with random legal spots: baskets land where the count is zero or near it. Then scan `reach` and `window` for the values that make every basket a minimum. **Evidence:** several games with full gnome tracks, and a parameter search.

### Step 4: parameters from the game number

**Evidence:** the fitted parameters of five or more games of the same rule, against their game numbers.

- Parameters that use `(g // 4)` step by one per game of the same rule: the walk's heading (turns 45° clockwise each walk game), the machine's first state, the clothesline offset, the giant underpants' first quarter.
- Parameters that use `g % 5`, `g % 3` or `g % 7` cycle through their values in a scrambled-looking order, because consecutive games of a rule are 4 apart: the walk's step goes 4, 3, 7, 6, 5, 4, …; the machine's length cycles through 25, 15, 20; the clothesline stride and the giant underpants' gap cycle in steps of −1 modulo 5; the giant underpants' first turn in steps of +4 modulo 7. Plotting the parameter against `g` modulo 3, 5 and 7 finds them.

### Step 5: use it in the clan

- **Walk:** after seeing one basket, the next lands about `step` tiles further in the heading direction.
- **Washing machine:** the size of the latest basket seen tells the state; the length and order tell what comes next. The drift means a clan should re-sync from what it sees.
- **Clotheslines:** the whole line is known from turn 1, and so is roughly where the next basket lands. Contested by construction: it lies between two clans.
- **Where nobody looks:** keep gnomes out of an area and be next to it when the batch comes (every 30 turns).
- **Giant underpants:** the turn and quarter of every one from turn 1, and roughly where, by the rule.

## How hard each rule is

Honest guesses, for a good data scientist with an agent, a few dozen games of data and the archive:

| Rule | Spot that it is structured | Fit one game | Parameters from the game number |
|---|---|---|---|
| Washing machine | minutes | 10 to 15 minutes | 20 to 30 minutes in all |
| Walk | minutes | 15 to 20 minutes | 30 to 40 minutes in all |
| Clotheslines | minutes | 20 to 30 minutes | 40 to 60 minutes in all |
| Where nobody looks | 15+ minutes | 30+ minutes | probably not in an hour |
| Giant underpants schedule | minutes | exact | 15 to 25 minutes, once ten or so games are collected |

A single naive prompt to an agent will likely find step 1 and maybe step 2, and describe the walk or the clotheslines in words, but will not have the per-rule parameter formulas, because those need games of the same rule collected over time (5 or more per rule, so 20 or more games), and the moduli 3, 5 and 7 need someone to look for them.

## Knobs for the dry run

All of them are constants or formulas at the top of each rule in `engine/pattern/laundry.ts`.

### Easier

- **Same parameter per rule cycle:** use `g // 4` instead of `g % 5` and `g % 3`, so every parameter steps by one per game of the rule.
- **Fewer parameter values:** for example `step = 3 + g % 3`.
- **Less noise:** `WALK_SPREAD` (40°), `MACHINE_JITTER` (20%), the clothesline's ±1, `NOBODY_POOL` (6).
- **A stronger hint** on the rules slide, such as "the game number matters".
- **Longer archive retention** or a bigger backlog.

### Harder

- **Same cadence and basket size for every rule** (every 15 turns, 1 basket of 2): grouping the games then needs spatial analysis rather than counting. This is the strongest single knob, and it makes step 2 real work. The washing machine would then need its states told apart by place and pace alone.
- **A less obvious rule cycle:** for example the order of the four rules permuted within each block of four games by `g // 4`. Every aligned block of four still has all four rules, but a round of five or six games may miss one.
- **More noise,** or the walk's heading noise up to ±60°.
- **More parameter values,** or moduli 7 and 11.

## Open points

- The engine does not place giant underpants yet; this laundry returns their spots in `LaundryBatch.giants`.
- The server does not use this laundry yet. Wiring it in means passing `patternLaundry(map, config, seed, game)` as the `laundry` option of `Game`, on the server only.
- The amounts are tuned for the default config (300 turns, 48 × 48). Other turn counts change the totals.
