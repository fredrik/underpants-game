# Design Review & Critique: Underpants Game

A review of [DESIGN.md](DESIGN.md), organized from the biggest structural gameplay risks down to economy tuning, edge cases, and event/runtime ergonomics.

---

## What Works Really Well

Several core pillars of this design are genuinely strong and worth protecting:

- **Carriers can't fight** ([DESIGN.md](DESIGN.md#L34)): Getting an emergent role split (gatherers, escorts, raiders) from a single unit type with no extra commands is elegant and immediately legible.
- **Simultaneous movement with cascading failure** ([DESIGN.md](DESIGN.md#L28-L32)): Order-independent, mathematically clean (functional graph with no 2-cycles), zero seat-order bias, and supports ring rotations cleanly.
- **Deterministic round-robin stealing** ([DESIGN.md](DESIGN.md#L42)): Skipping any round the stash can't cover eliminates tie-break RNG and seat bias.
- **Event loop & tooling**: Single-file TypeScript on Deno, 1-minute live rounds, public replays (private source), and a 5-round rolling ladder fit a 60–90 minute AI-agent hack extremely well.

---

## Critical Gameplay Issues (Fix Before Freezing Rules)

### 1. The Burrow Paradox: Permanent Spawn-Camping AND Invincible Turrets

The combination of four rules—no moving onto burrows ([L15](DESIGN.md#L15)), 4-directional movement ([L27](DESIGN.md#L27)), 8-directional adjacency ([L20](DESIGN.md#L20)), and *"Home is safe"* ([L37](DESIGN.md#L37))—produces two opposite degenerate exploits:

1. **Permanent lock-out (breaks *"Nobody is ever out of the game"*):**
   Place 4 enemy fighters on the 4 cardinal tiles (`N, E, S, W`) around an opponent's burrow.
   - Because movement is 4-directional, any gnome waking on the burrow is **100% trapped forever**—it cannot step off, which permanently blocks all other sleeping gnomes from waking up and blocks all recruiting ([L15](DESIGN.md#L15), [L43-L44](DESIGN.md#L43-L44)).
   - Because adjacency is 8-directional, `N` is adjacent to `E` and `W`, so each of the 4 campers has **3 friendly fighters** (itself + 2 neighbors) vs. the trapped gnome's **1** attacker. Once the victim's outside gnomes are cleared, it is permanently eliminated.
2. **Unbreakable home defense (kills raiding):**
   Conversely, *"Home is safe"* ([L37](DESIGN.md#L37)) makes defenders standing next to their own burrow literally **unkillable**.
   - If a clan parks just 4 fighters on `N, E, S, W` around its own burrow, every open diagonal tile (`NW, NE, SE, SW`) is watched by **2 invincible defenders** (and its own carriers can still deliver via diagonals).
   - Because Fight ([L33](DESIGN.md#L33)) happens before Steal ([L42](DESIGN.md#L42)), a lone raider gets knocked out before stealing, and even an army of 15 enemy fighters can never dislodge those 4 guards.

**Possible fixes:**
- Allow waking/recruited gnomes to spawn on **any free tile** in the 8 tiles around the burrow (or knock out/push away enemies on the 4 cardinal tiles when waking) so 4 gnomes can't seal a spawn.
- Replace total invincibility on the 8 home tiles with either:
  - A **home-turf bonus** (e.g. a defender on/next to its burrow counts as 2 fighters, strongly favored but still breakable by a committed raid), or
  - **Invincibility only on the burrow tile itself**, not the 8 surrounding tiles.

---

### 2. The `attack` List Collapses to a Dominant Strategy (`attack: all`)

Right now ([L27](DESIGN.md#L27), [L35-L36](DESIGN.md#L35-L36), [L42](DESIGN.md#L42)):
- Attacking a clan lets your fighters knock out their gnomes and steal from their stash.
- **Not** attacking has **zero mechanical upside**: it doesn't boost your defense, doesn't prevent them from attacking you, and doesn't save resources.
- Because `attack` is unilateral, instantaneous, and toggled per turn with no cooldown, even a "diplomatic" clan can stay peaceful while out of range and flip `attack: [enemy]` for a single turn to ambush an undefended carrier.

In a 75-minute hackathon with anonymous seatings and AI-written bots, almost every team will converge on hardcoding `attack: all_other_clans` on turn 1. That leaves `attack` as dead API complexity and extra clutter on the 1-slide rules.

**Possible fixes:**
- **Cut it (simplest):** All clans are always hostile to each other. Shorter rules, cleaner API, zero dead mechanics.
- **Or give it a real trade-off:** For example, a clan can attack **at most 1 clan per turn** (forces genuine targeting choices and creates real 3-way dynamics), or declaring/ending war takes a cooldown, or attacking carries a mechanical cost.

---

### 3. "Ties Knock Out Nobody" Creates Unbreakable 2-Wide Choke Stalemates & Lossless Deathballs

Combine *"Ties knock out nobody"* ([L35](DESIGN.md#L35)) with *"Every passage is at least two tiles wide"* ([L18](DESIGN.md#L18)):

```text
# # # # # #
. E E D . .
. E E D . .
# # # # # #
```

Each `D` touches at most 2 `E`s, and has 2 defenders (itself + its partner). `2 vs 2 = tie`. **Two fighters seal any 2-wide passage permanently**, even against 20 attackers behind the front row.

More broadly, lossless 2v1s (the 1 dies while both of the 2 survive unscathed) and bloodless ties mean:
- Equal forces stalemate endlessly unless someone blunders geometrically.
- Slightly larger squads wipe smaller squads with **zero attrition**, rewarding passive deathballing over scrappy skirmishes.

**Possible fixes:**
- **Option A (combat rule):** Make ties **knock out fighters too** (1v1 = mutual knockout, like trading pawns) *while keeping carriers protected on a tie* (so 1 escort still protects 1 carrier against 1 raider). That breaks corridor stalls and rewards aggressive tempo, though it makes combat much bloodier.
- **Option B (map rule):** Keep "ties survive", but guarantee **wide passages (3–4+ tiles)** and **loopy, high-connectivity maps** with no single-corridor bottlenecks so static walls can always be flanked.

---

### 4. Raiding Economics vs. 4-Player FFA Harvesting

Run the numbers from [Starting values](DESIGN.md#L59-L71):
- **Map:** `48 × 48` with 4-directional movement. Distance between neighboring burrows is roughly `24–32` tiles (plus wall detours → ~30–45 turns each way).
- **A raid round-trip** takes **60–90 turns** and needs at least 2–3 gnomes (raider + escorts) to swing the score by `+1 self / -1 target`.
- **Meanwhile**, in a 4-player game, those same 3 gnomes harvesting local baskets (round-trip ~20–25 turns) would pull in **8–12 pairs**, while the two uninvolved clans harvest peacefully and pull ahead of both the raider and the victim.
- **Flip side — Turn-295 denial raids:** Because stolen pairs leave the victim's stash immediately on Step 5 even if never delivered ([L42](DESIGN.md#L42)), the highest-EV raid in the game may be sending a wave of gnomes to the leader's burrow on turns 285–300 purely to delete points from their stash (creating kingmaking by 3rd/4th place).

**Possible fixes:**
- Consider a slightly tighter map (e.g. `32 × 32` or `36 × 36`) so cross-map interaction and raids happen well within 300 turns.
- Make raiding pay better relative to local harvesting—for instance, **scarcity of local laundry** (force conflict over center baskets and enemy stashes), or let a raider carry/steal efficiently enough that raiding the leader is actually profitable, not just mutually destructive.

---

## Underspecified Mechanics & Subtle Edge Cases

### 5. Laundry Spawning Is the Heart of the Game — Needs Concrete Design

[Step 8 (Laundry)](DESIGN.md#L45) is currently one sentence, yet it controls whether the game is **multiplayer PvP** or **4-player solitaire**:
- If plenty of laundry spawns inside each clan's home quarter, the optimal bot ignores combat and optimizes local TSP/collection.
- If laundry is **scarce** and weighted toward the **center and borders between quadrants**, clans are forced into contested territory, making escorts, scouting, and fighting essential.
- Also specify: Does laundry exist on Turn 1 (so Turn 1 isn't blind wandering)? What is the basket size and spawn cadence? (Baskets of 5–10 pairs create temporary supply lines to contest; baskets of 1–2 disappear before a fight can form.)

### 6. Automatic Pickup Turns Underpants Into "Fighter Landmines"

Pickup in [Step 5](DESIGN.md#L40) is mandatory, and there is no `drop` order.
- That means any fighter who steps onto a tile with dropped underpants or a basket **automatically disarms itself** and cannot fight again until it walks all the way back to its burrow (or deliberately gets knocked out).
- If intentional, call it out explicitly in the rules/starter kit—agents will need to path fighters *around* underpants during battles. If unintentional, either add a `pickup: boolean` / `drop` option or let gnomes stay fighters until they choose to haul.

### 7. Minor Spec Ambiguities to Tighten Before Writing the Engine

- **Enemy gnome IDs** ([L27](DESIGN.md#L27), [L52](DESIGN.md#L52)): Clarify whether clans see enemy gnome IDs. Since IDs increment monotonically per clan, seeing `enemy_id: 14` leaks how many gnomes that clan has recruited. (Either hide enemy IDs or keep them intentionally as an intel signal.)
- **Map generation guarantees** ([L18](DESIGN.md#L18), [L21](DESIGN.md#L21), [L75](DESIGN.md#L75)): Explicitly require full connectivity (no unreachable rooms) and multiple paths/loops. Also clarify [L21](DESIGN.md#L21) ("fresh for each round") vs. [L75](DESIGN.md#L75) ("on different maps" across the 3 games in a round).
- **Wake silently blocking Recruit** ([L43-L44](DESIGN.md#L43-L44)): Because Step 6 (Wake) fills the burrow before Step 7 (Recruit), ordering `recruit` on a wakeup turn silently does nothing. It's deterministic (clans know wakeup turns), so make sure the spec highlights this ordering clearly.
- **Starting stash (6) vs. Recruit cost (3)** ([L67-L68](DESIGN.md#L67-L68)): Starting with 6 pairs means every optimal bot blindly recruits on turns 1 and 2, dropping stash to 0 and jumping to 5 gnomes. Starting with 5 gnomes and 0 stash (or 3 gnomes and 3 stash) avoids two "mandatory boilerplate" opening turns—unless you specifically want teams' agents to discover the Turn 1–2 recruit optimization as an early win over the starter clan.

---

## Event, Scoring & Runtime Critiques

### 8. 20 ms Per Turn in a Fresh Deno Process Has a Cold-Start & Infinite-Loop Trap

From [L71](DESIGN.md#L71), [L78](DESIGN.md#L78), and [L104](DESIGN.md#L104):
- **V8 JIT warmup & GC spikes:** In a fresh process per game, Turn 1 pays module evaluation, first-run JIT compilation, and initial map/BFS allocation. A clean bot can easily take 30–60 ms on Turn 1 and 1 ms on Turns 2–300. Under a hard 20 ms cap on every turn, good bots will spuriously time out on Turn 1 (or on an unlucky GC pause under VM CPU contention).
  - **Fix:** Give Turn 1 / startup a generous warmup budget (e.g. `500 ms`), and consider a **per-turn cap + game time bank** (e.g. `50 ms` max turn, `3000 ms` total bank—still finishes in ≤ 3–6 seconds).
- **Infinite loop / stuck process recovery:** [L78](DESIGN.md#L78) says a clan that runs out of time leaves its gnomes standing still *that turn* and is not disqualified. If a single-threaded Deno process is stuck in an infinite loop on Turn 40, the engine can't get Turn 41's response without killing and restarting the process (which wipes the clan's in-memory state). Decide and document what happens on timeout: kill & respawn fresh, or forfeit remaining turns.
- **Memory & worker caps:** Deno's permission sandbox blocks I/O, not RAM exhaustion. Pass `--v8-flags=--max-old-space-size=...` (and verify no runaway memory/workers) so one buggy agent can't OOM the shared 16-vCPU VM.

### 9. Use 4 Games Per Round Instead of 3 to Eliminate Reference-Clan Seating Bias

With 3 games per round ([L75](DESIGN.md#L75)), e.g. 7 teams = 21 seats → 6 games with 3 weak reference clans. Whichever teams land in a game with a reference clan get a big rank-point advantage over teams in 4-human games.
- With **4 games per round**, `4 × N` is *always* divisible by 4 for any `N ≥ 4` teams—**zero reference clans needed** in either practice rounds or the 20-game final. For 10 teams that's 10 games/round (~30s at 2 games in parallel on the 16-vCPU VM, easily under the 1-minute cadence).

### 10. Supercharge the Agent Feedback JSON

Because teams only have ~60 minutes for 10–15 agent iterations ([L83](DESIGN.md#L83)), the richness of the per-round summary JSON ([L108](DESIGN.md#L108)) directly determines how fast agents improve. In addition to what's already listed, consider adding:
- **Movement efficiency:** failed moves (self-collisions vs. enemy blocks) and idle gnome-turns.
- **Economy breakdown:** pairs picked up, delivered, dropped on knockout, stolen, and lost to raids.
- **Performance telemetry:** `p50`, `p95`, and `max` turn duration in ms (so agents notice they're approaching the timeout *before* they start timing out).

---

## Summary of Recommended Priorities

1. **Resolve the burrow rules** (spawn-camp lock + invincible home-ring).
2. **Decide on `attack` list** (either cut it for simplicity, or limit to 1 target / add a real trade-off).
3. **Design and tune the laundry economy & map connectivity** (center-weighted scarcity + multi-route wide maps so PvP and raiding actually beat solitaire).
4. **Fix the 20 ms Turn-1 cold-start & timeout-recovery contract** in the Deno runner before building the engine.
5. **Switch to 4 games/round** (for `≥ 4` teams) so reference clans don't skew the live ladder.
