# The pattern laundry: the solution

Behind the scenes only. Never show this file, or anything in `engine/pattern/`, to the teams.

This is the server's laundry (DESIGN.md, "The hidden pattern"): laundry that looks random but follows four hidden rules, chosen and tuned by the game number. The code is `engine/pattern/laundry.ts` (`patternLaundry`), and its tests are next to it.

## The common frame

- **The drawing quarter** is clan 0's quarter, the north-west one: `x < 24` and `y < 24` on a 48 × 48 map. Its burrow is near the middle of it, around (12, 12); maps are random, so it varies a little. Every rule picks spots there, and every basket appears at that spot and its three quarter turns, so every batch is the same for every seat. Quarter `q` is clan `q`'s quarter: the spot turned `q` times clockwise.
- **The same surface for every rule.** Every rule drops baskets exactly as plain laundry does: two baskets of 2 underpants before turn 1, then one basket of 2 at the end of every 15th turn. That is 22 baskets and 44 underpants per quarter per game, whatever the rule. Counting, timing and basket sizes say nothing about the rule: only where the baskets land does.
- **Basket numbers.** The opening's two are baskets 0 and 1; the one after turn `15m` is basket `m + 1`.
- **Every rule is a path.** For each game the rule gives a point in the drawing quarter for every basket number, its *aim*, from the game number alone. Below, `u(θ)` is a step of one tile towards compass bearing `θ`: `(sin θ, −cos θ)`, so 0° is north (towards `y = 0`) and 90° east.
- **Landing (the only randomness).** A basket lands at its aim rounded, moved by a random −1, 0 or +1 in each of x and y (from the game's laundry seed, a random number drawn for each game that never leaves the server; it is not the seed that made the map, which teams could work out from the published map), then on the nearest legal spot (straight-line distance, ties at random; the opening's second basket avoids the first). **Legal spots** are those of `laundrySpots`: the tile and its three turned copies are open, not a burrow and not next to a burrow. On block maps 99 to 100% of baskets landed within 2 tiles of their aim; on the random maps the share is a little lower where walls are thick.
- **The game number `g`** picks the rule and every parameter. `g % n` is the remainder, and `k = g // 4 = floor(g / 4)` counts the games of the same rule. The same map, laundry seed and game number always give the same laundry. No rule looks at the gnomes.

## Which rule

| `g % 4` | Rule | Shape in one quarter |
|---|---|---|
| 0 | The clock | An arc round the middle of the map (the quarter's inner corner), sweeping across and starting over |
| 1 | The walk | Loops that drift across the quarter and wrap round its edges |
| 2 | The washing machine | Four rings round one point, one basket on each in turn, jumping round |
| 3 | Clotheslines | Two crossing straight lines, baskets on each in turn |

Every round of four or more consecutive games has all four rules.

## 1. The walk (`g % 4 == 1`)

A walker loops round the drawing quarter, blown by the wind, and each basket is aimed where it stands.

- **Parameters:**
  - start `S = (2 + (7k mod 20), 2 + ((11k + 5) mod 20))`
  - first heading `h = 45° × (k mod 8)`
  - turn `τ = 60° + 15° × (g mod 3)` (60°, 75° or 90°), clockwise when `k` is even, anticlockwise when it is odd
  - step `s = 4 + g mod 5` tiles (4 to 8)
  - wind `w = 1.5 × u(h + 90°)`: 1.5 tiles a step, to the right of the first heading
- **Path:** `P₀ = S`, and `P(i+1) = wrap(P(i) + s × u(h ± i × τ) + w)`. The aim of basket `i` is `P(i)`.
- **Wrap:** the quarter inside its edge wall is a torus: each coordinate is kept in `[0.5, 23.5)` (`0.5 + (v − 0.5) mod 23`), so it rounds to tiles 1 to 23.
- Without the wind the walker would go round a circle of radius `s / (2 sin(τ/2))` (3 to 8 tiles) for ever; the wind makes the circle drift 1.5 tiles a step, 30 tiles a game, so the loops cross the quarter and wrap.

## 2. The washing machine (`g % 4 == 2`)

A drum turns, and the machine runs four programmes in a fixed order, **wash, spin, dry, fold**, one basket each, round and round. Each programme puts its basket on its own ring round the drum's centre and turns the drum at its own pace.

| Programme | Ring radius (tiles) | Drum turn after its basket |
|---|---|---|
| wash | 4.5 | 100° + extra |
| spin | 8.5 | 170° + extra |
| dry | 6.5 | 60° + extra |
| fold | 2.5 | 130° + extra |

- **Parameters:**
  - first programme `(k mod 4)` (0 wash, 1 spin, 2 dry, 3 fold); basket `i` is programme `(k + i) mod 4`
  - drum centre `C = (12, 12) + 3 × u(45° × ((k + 3) mod 8))`: three tiles off the middle of the quarter (12, 12), not the burrow itself, so the rule needs only the game number
  - first angle `φ₀ = 30° × (g mod 7)`
  - extra `= 10° × (g mod 5)` (0° to 40°)
  - the drum turns clockwise unless `g mod 3 == 1`
- **Aim of basket `i`:** `C + r(programme) × u(φᵢ)`, and then the drum turns: `φ(i+1) = φᵢ ± (turn of the programme + extra)`.
- Consecutive baskets are on different rings and 60° to 210° apart round the drum, so they jump about; every fourth basket is on the same ring.

## 3. Clotheslines (`g % 4 == 3`)

Two clotheslines cross the drawing quarter. Baskets are hung on each line in turn, and on each line a peg moves along by a fixed stride every time that line gets a basket.

- **Parameters:**
  - crossing `X = (6 + 3 × (g mod 5), 6 + 3 × (k mod 5))`
  - bearing of line a: `α = 15° + 30° × (k mod 6)` (15° to 165°, never along a row or column)
  - bearing of line b: `β = α + 40° + 10° × (g mod 7)` (40° to 100° from line a)
  - stride `σ = 4 + g mod 3` tiles (4 to 6; it was 3 to 5 until giant underpants followed the pegs, which then wrapped too seldom)
  - pegs start at `pegA = (5 + 3k) mod 11` and `pegB = (2 + 5k) mod 11` tiles
- **A line** is the straight line through `X` at its bearing, from where it enters the square `1 ≤ x, y ≤ 23` to where it leaves, measured from its north end (its west end if it were level). Call its length `L`.
- **Aim of basket `i`:** even `i` on line a at `(pegA + (i/2) × σ) mod L` tiles from its north end; odd `i` on line b at `(pegB + ((i−1)/2) × σ) mod L`.
- Unlike the old clotheslines, these do not run along the open strips between quarters: they cut across the quarter, and the baskets snap to the open tiles next to the line.

## 4. The clock (`g % 4 == 0`)

A clock hand turns round the middle of the map, and each basket is aimed at its tip, turned into the drawing quarter. Its length swings in and out as it goes.

- **Parameters:**
  - first angle `θ₀ = 15° × (k mod 6)`
  - pace `ω = 36° + 4° × (g mod 5)` (36° to 52°) per basket, clockwise when `k` is even
  - length `R = 10 + 3 × (g mod 3)` (10, 13 or 16 tiles), swing `A = 4` tiles, beat `β = 40° + 20° × (k mod 3)`
- **Aim of basket `i`:** `M + rᵢ × u(270° + ((θ₀ ± i × ω) mod 90°))`, where `M = (23.5, 23.5)` is the middle of the map and `rᵢ = R + A × cos(i × β)`.
- Turned into the north-west quarter the hand only ever points between west (270°) and north (360°): every quarter turn it starts over from the west seam. Near the seams the baskets are about as close to a neighbour as to the clan, so they are contested.

## Giant underpants

Four per game, one in each quarter. They are not on a schedule of their own: they come at the rule's **turning points**, the moments its motion turns over, so a team that has cracked the rule knows exactly when and where they come, and a team that has not can use them as clues to the rule.

- **When:** a turning point happens on the way from basket `i − 1` to basket `i`, and the giant underpants come with basket `i`, at the same Laundry step (after turn `15 (i − 1)`). Only baskets 2 to 15 count, so they come after turns 15 to 210 and there are at least 90 turns left to bring them home. Never two on one turn.
- **Where:** aimed at the turning point in the drawing quarter, with the usual landing noise (its own random draws, which do not disturb the baskets'), then turned into their quarter.
- **Which quarter:** the first goes to quarter `i mod 4`, where `i` is its basket number, and the rest on round clockwise. On the clock, each goes to the quarter the hand turns into, so they go round the way the hand does (anticlockwise when it turns back).
- **Exactly four.** Each rule has a first kind of turning point, and fallbacks of its own: if the first kind has fewer than four among baskets 2 to 15, the earliest turning points of the next kind fill in (never on a basket already taken), and so on. Then the four are put in basket order. Every game number gets exactly four (checked for every combination of parameters, `engine/pattern/laundry_test.ts`).

| Rule | Turning point (first kind) | Aimed at | Fallbacks, in order |
|---|---|---|---|
| Walk | the path wraps round the edge of the quarter | where it comes back in: the tile inside the opposite edge wall (x or y = 1 or 23), along the path | it crosses one of the quarter's middle lines (x or y = 12), aimed at the crossing; then it turns past north (its heading passes a multiple of 360°), aimed where it stands as it turns (basket `i − 1`'s aim) |
| Washing machine | the programme starts over: the wash after a fold | the middle of the drum, `C` | the drum turns past north (its angle passes a multiple of 360°), also at `C` |
| Clotheslines | a peg wraps back to the north end of its line | where the two lines cross, `X` | a peg passes the crossing, also at `X` |
| Clock | the hand passes from one quarter of the map into the next (in the drawing quarter: it passes north and starts over from the west, or the other way round when it turns back) | the tip of the hand as it passes, `M + r × u(270°)` (or `u(360°)` turning back), `r` the swinging length at that moment | none needed: the hand turns at least 36° a basket, so it passes four seams by basket 12 |

How often the fallbacks are used (every combination of parameters): the walk in 49% of games (middle lines for 20% of its giant underpants, north for 1%); the machine in half (whenever the first programme is wash or fold, the fourth wash comes too late; the drum's turn past north fills in one); clotheslines in 89% (one or two peg passes at the crossing per game; wraps alone come four times by basket 15 only on short lines); the clock never.

When they come: on the clock all four come by turn 90 to 150 (the hand passes a seam every two baskets or so); on the machine the fourth comes after turn 165 to 210, on the walk after turn 60 to 210, on clotheslines after turn 105 to 210. See the measured spread below.

The old schedule (an arithmetic sequence in the game number: turns `20 + 5 (g mod 7) + i (35 + 5 (g mod 5))`, quarters `(g // 4 + i) mod 4`, aimed at the basket after next) is gone. Red teams found it exactly within a few tool calls, because it was independent of everything else.

## The intended cracking path

The archive gives every basket (turn, spot, size), every giant underpants, and every gnome's position every turn. A clan sees the game number in its state.

### Step 0: one frame

Teams know the four quarters are the same. Keep one copy of every basket, turned into one quarter, best their own. Without this, everything looks four times as noisy.

### Step 1: the laundry is not random (10 to 20 minutes)

**Evidence:** two or three games, all 22 baskets plotted in one quarter, in order. Every game has the same timing and basket sizes, so the only clue is the picture: points on two straight lines, points on rings round one spot, an arc round the map's middle, or a chain of loops. A plot coloured by basket number shows that consecutive baskets are far apart in every rule (2 to 15 tiles): no basket lands near the last one.

Giant underpants are a second clue. They always come with a basket, on a turn that is a multiple of 15, but not on the same baskets in every game, and they land on a few telling places: on the machine and clotheslines four times on (nearly) the same spot in a game, turned into four quarters; on the walk on the edge of the quarter; on the clock on the seams between quarters.

### Step 2: four kinds of game, by game number mod 4 (20 to 40 minutes)

**Evidence:** 8 to 12 games with their numbers, plotted. Counting is no help: cadence, basket size and totals are the same in every game. The games have to be told apart by shape, for example by checking which simple model fits best (two lines, rings round a centre, polar round the map's middle, loops). Line the games up by number and the cycle of four shows.

### Step 3: fit each rule within a game

Each rule can be worked on by a different team member.

- **Clotheslines (easiest).** Split the baskets into even and odd: each half is on a straight line (fit a line to each). Project the baskets on their line: the position moves by the stride and starts over at the end of the line. **Evidence:** one game.
- **Clock.** Take every basket's angle and distance from the middle of the map (23.5, 23.5). The angle steps by the same amount every basket and starts over every 90°; the distance swings in a cosine. **Evidence:** one game for the pace, two or three for the swing.
- **Washing machine.** Every fourth basket is on the same ring. Find the centre that makes the distances of baskets 0, 4, 8, … equal (and the same for 1, 5, 9, …): four rings, radii 2.5, 4.5, 6.5 and 8.5. The ring order gives the first programme; the angles round the centre give each programme's turn, and from two games the shared extra. **Evidence:** one or two games and a small search for the centre.
- **Walk (hardest).** Take the displacements between consecutive baskets, allowing for the wrap (a jump of about 23 tiles is a wrap). They lie on a circle round the wind vector: their mean is the wind, their distance from it the step, and the angle between consecutive ones the turn. **Evidence:** one game, but only once someone thinks of plotting the displacements rather than the spots.

Giant underpants point at the turning points, which helps with each fit: on the machine, the spot they keep landing on is the drum's centre, and they come with the wash baskets, which gives the programme order; on clotheslines, they mark the crossing, and come when a peg starts over (or passes the crossing); on the clock, each comes on the basket where the hand has just passed into a new quarter, which settles the direction and the 90° wrap; on the walk, they mark the wraps, the very jumps that make the displacements hard to read. Once the rule is fitted, predicting giant underpants is exact: list the rule's turning points among baskets 2 to 15 and apply the fallbacks.

### Step 4: parameters from the game number

**Evidence:** the fitted parameters of five or more games of the same rule, against their game numbers.

- Parameters that use `k = g // 4` step by one per game of the same rule: the walk's first heading (45° clockwise each walk game) and turn direction, the walk's start (7 and 11 tiles a game, wrapping at 20), the machine's first programme and drum centre, the clotheslines' first bearing, crossing row and pegs, the clock's first angle, direction and beat.
- Parameters that use `g % 3`, `g % 5` or `g % 7` cycle through their values in a scrambled-looking order, because consecutive games of a rule are 4 apart: the walk's step goes 5, 4, 8, 7, 6, 5, … (steps of −1 modulo 5); the machine's extra, the clothesline crossing's x and the clock's pace the same way; the walk's turn, the machine's direction, the clock's length and the clothesline stride in steps of +1 modulo 3; the machine's first angle and the angle between the clotheslines in steps of +4 modulo 7. Giant underpants have no parameters of their own: they follow from the rule's. Plotting the parameter against `g` modulo 3, 5 and 7 finds them.
- A team that has the motion but not the starting point (the walk's start, the machine's first angle, the pegs, the clock's first angle) can still forecast from the second basket it sees in a game.

### Step 5: use it in the clan

Every basket's aim is known from turn 1, to within a tile, so a clan can send a gnome to wait at the next basket in its own quarter, and a convoy to wait at its giant underpants' spot before they come. Gnomes see 6 tiles, so being near is enough.

## How hard each rule is

Honest guesses, for a good data scientist with an agent, a few dozen games of data and the archive:

| Rule | Spot that it is structured | Fit one game | Parameters from the game number |
|---|---|---|---|
| Clotheslines | minutes | 15 to 20 minutes | 40 to 60 minutes in all |
| Clock | 10 minutes, once someone thinks of polar coordinates round the middle | 20 to 30 minutes | 45 to 60 minutes in all |
| Washing machine | 10 to 20 minutes | 30 to 45 minutes | an hour or more |
| Walk | 10 to 20 minutes | 30 to 60 minutes | an hour or more |
| Giant underpants | minutes (they come with baskets, at telling spots) | exact once the rule is fitted | comes with the rule's parameters; no formula of their own to find |

A single prompt to an agent will likely find that the laundry is not random and see lines and rings, but not the grouping by game number (the counts are identical), and not the formulas: naive extrapolation within a game gets almost nothing (below), each rule has five or six parameters, and those need games of the same rule collected over time (5 or more per rule, so 20 or more games) and someone to look for the moduli 3, 5 and 7.

### Measured: guessing without the formula

`deno task baselines --games 200` (`balance/baselines.ts`) plays games of four starters and measures, per rule, how often a naive online guess puts the next basket within 2 tiles (Chebyshev): "same spot as the last basket", and "last basket plus the last displacement" (also on the quarter as a torus). "Cracked" is the formula's aim. "Giant near last" is giant underpants within 2 tiles of the last basket before them.

Before this retune (96 games), the rules gave themselves away by their counts, and the walk and clotheslines could be extrapolated:

| Rule | Underpants per quarter | Basket sizes | Gaps | Same spot | Naive | Naive torus | Giant near last |
|---|---|---|---|---|---|---|---|
| Clotheslines | 46 | 2, 3 | 21 | 21% | 39% | 57% | 98% |
| Machine | 43.6 | 1, 2, 3 | 1 to 47 | 7% | 2% | 6% | 9% |
| Nobody | 44 | 2 (two a batch) | 30 | 12% | 3% | 6% | 11% |
| Walk | 44 | 2 | 15 | 10% | 18% | 34% | 96% |

After (200 games): every rule has 44 underpants per quarter, baskets of 2, 1.05 baskets a batch and gaps of 15 turns.

| Rule | Same spot | Naive | Naive torus | Giant near last | Cracked |
|---|---|---|---|---|---|
| Clock | 0% | 2% | 2% | 15% | 100% |
| Clotheslines | 7% | 2% | 5% | 15% | 100% |
| Machine | 0% | 1% | 6% | 5% | 100% |
| Walk | 4% | 2% | 4% | 0% | 100% |

Giant underpants after they moved to the rule's turning points (200 games): the old standalone formula names their turn 8–13% of the time and turn and quarter 2–3%, by chance. Their turns spread over 15–210 (clock 15–150); 9 to 47 distinct schedules in 50 games of a rule (machine fewest, clotheslines most). The cracked rule puts 94–100% of them within 2 tiles. Full table in [balance/README.md](../balance/README.md#giant-underpants-at-the-rules-turning-points-2026-12-12).

What cracking is worth is in [balance/README.md](../balance/README.md): a starter that knows the formula gains about a point a game on every rule.

## Knobs for the dry run

All of them are constants or formulas at the top of each rule in `engine/pattern/laundry.ts`.

### Easier

- **Same parameter per rule cycle:** use `k` instead of `g % 3`, `g % 5` and `g % 7`, so every parameter steps by one per game of the rule.
- **Fewer parameters:** no wind (`WIND = 0`) makes the walk a plain circle; one radius for every programme makes the machine a plain drum; no swing (`CLOCK_SWING = 0`) makes the clock a circle.
- **Smaller jumps:** a smaller turn for the walk or pace for the clock makes "last basket plus last displacement" work again.
- **Tell the rules apart by counts again:** give one rule another cadence or basket size. This makes step 2 a matter of counting.
- **A stronger hint** on the rules slide, such as "the game number matters".

### Harder

- **A less obvious rule cycle:** for example the order of the four rules permuted within each block of four games by `g // 4`. Every aligned block of four still has all four rules, but a round of five or six games may miss one.
- **More noise:** `NOISE` (1 tile). Noise barely changes what a cracked rule is worth (with `NOISE = 2` the rule oracle still gains about a point), since gnomes see 6 tiles, but it makes fitting slower.
- **More parameter values,** or moduli 7 and 11.
