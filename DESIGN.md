# Underpants Game

A turn-based game where clans of gnomes compete to haul underpants home, built for the next bolagshack. Teams instruct AI agents to implement clans. The server plays a round every minute, and agents use the results to improve their clan before the next one.

The pitch on one slide: phase 1, collect underpants. Phase 2, your agent. Phase 3, profit.

This is a working design. Numbers are starting values to be tuned once the engine exists.

## The game

### World

- A square grid with a wall around the edge. Tiles are open or wall.
- Four clans per game. Maps have four-fold rotational symmetry, so every seat is equal.
- Each clan has one burrow tile. Nobody can move onto a burrow, their own included. A recruited or waking gnome appears on a free tile next to its burrow. If all 8 are occupied, a waking gnome waits and the clan cannot recruit. Enemy gnomes steal from a burrow from those same 8 tiles (see "Stealing from a burrow").
- Burrows are far apart: no tile is next to two of them. The 8 tiles next to a burrow are always open.
- The three starting gnomes stand next to their burrow, at spots that match under the map's rotation.
- Every open tile is reachable from every other open tile, with multiple routes between areas, and every passage is at least two tiles wide: every open tile is part of an open 2 × 2 block.
- At most one gnome per tile. A tile can hold any number of underpants.
- "Next to" always means the 8 surrounding tiles.
- Fresh maps are generated for each game from its seed, so every game is played on a different map.

### A turn

The clan is a central brain: it gets one call per turn and returns orders for all its gnomes.

1. **Orders:** each clan sees its own gnomes (including their HP), its stash, and everything in the 13 × 13 square around each of its gnomes, which is 6 tiles in every direction, diagonals included. That covers walls, underpants and how many lie on each tile, other clans' gnomes (with their clan, id, how many underpants they carry and whether they are stealing, but not their HP), and burrows. Every burrow's alarm is public: each clan sees which burrows have their red light on, wherever its gnomes are. Walls do not block sight. The clan answers with one action per gnome (`north`, `east`, `south`, `west`, `stay`, `pickup` or `drop`) and whether to recruit a new gnome. A missing or invalid action means `stay`.
2. **Move:** all gnomes move at once, and the rule is the same for friends and enemies. `stay`, `pickup` and `drop` keep the gnome on its current tile.
   - A gnome that is stealing stays put, whatever it was ordered.
   - A move into a wall or a burrow fails.
   - A gnome carrying giant underpants moves only if at least two other gnomes of its clan stand next to it at the start of the turn, before anyone moves. Otherwise its move fails.
   - If several gnomes want the same tile, they all fail. If two gnomes want to swap places, both fail.
   - A gnome whose move fails stays put, and any gnome that wanted its tile fails too. This carries on down the line until nothing more fails.
   - Every move that is left then happens. So a gnome may step onto a tile that another gnome leaves, and four or more gnomes may rotate in a ring.
3. **Fight:** all fights are settled at once, from where the gnomes stand after the move.
   - Every gnome starts and wakes with 3 HP.
   - A fighter is an empty-handed gnome that is moving or staying. A gnome carrying any underpants (even if ordering `drop`) or ordering `pickup` is not a fighter and deals no damage this turn. Nor is a gnome that is stealing. An empty-handed gnome ordering `drop` counts as staying.
   - All other clans are hostile. Each gnome takes 1 damage for every enemy fighter next to it.
4. **Knocked out:** any gnome at 0 HP or less drops all its underpants (or its giant underpants) on its tile, leaves the map, and sleeps in its burrow for 20 turns.
5. **Carry:** a gnome carries at most 2 underpants, the carry cap. Three things happen, in this order.
   - **Pick up:** an empty-handed gnome that ordered `pickup` on a tile with giant underpants picks up one of them. Otherwise, a gnome carrying fewer than 2 that ordered `pickup` on a tile with underpants picks up one underpants, so filling up from empty takes two turns. A gnome carrying giant underpants carries nothing else, and a gnome carrying underpants cannot pick up giant underpants.
   - **Steal:** an empty-handed gnome that ordered `pickup` next to an enemy burrow, on a tile with no underpants, starts stealing and trips that burrow's alarm. A gnome whose theft is due this turn takes 5 underpants from that clan's stash and is now carrying them as one giant underpants (see "Stealing from a burrow").
   - **Drop:** a carrying gnome that ordered `drop` drops all its underpants (or its giant underpants) on its tile.
   - **Deliver:** a carrying gnome next to its own burrow adds all its underpants to the stash, becoming empty-handed. Giant underpants add 5. That includes underpants picked up this turn.
6. **Heal:** every surviving gnome next to its own burrow regains 1 HP, up to 3.
7. **Wake:** a gnome that has slept its 20 turns appears at full HP (3) on a free tile next to its burrow, if one is open. One gnome wakes per turn: the one that has slept longest, then the one with the lowest id. The others wait.
8. **Recruit:** if ordered, and a tile next to the burrow is free, and the stash holds at least 3 underpants, the clan pays 3 underpants and a new gnome appears there at full HP (3). Otherwise nothing happens and nothing is paid. A clan cannot recruit while all 8 tiles next to its burrow are occupied, and a gnome that woke this turn may have taken the last one. At most one gnome is recruited per turn.
9. **Laundry:** new underpants appear in baskets of several underpants, in all four quarters at once, at spots that match under the map's rotation. Laundry is scarce, so clans have to contest it. Where and when it lands is not random: it follows hidden rules set by the game number (see "The hidden pattern"). Four times a game, giant underpants appear, one quarter after another, so every seat gets one.

Every clan's stash is public throughout the game.

### Giant underpants

Rare, worth 5 underpants, and hard to bring home. One gnome carries them, but it can only move with two of its clan's gnomes next to it. The carrier does not fight; its helpers do, so the convoy is its own escort. Knocking out the carrier drops the giant underpants on the spot for anyone to take. Every clan always sees where every giant underpants is, in view or not. Besides the 4 a game that come with the laundry, a burglar makes one each time it steals from a burrow (see "Stealing from a burrow").

### Stealing from a burrow

A clan can steal underpants from another clan's stash, but it takes time and everyone knows. Nobody steps onto a burrow, enemy or own: a burglar steals from one of the 8 tiles next to it.

- **Starting:** an empty-handed gnome next to an enemy burrow, on a tile with no underpants, starts stealing by ordering `pickup`. Underpants on its tile come first: there, `pickup` picks them up as usual.
- **The alarm:** the moment a theft starts, a red light goes on in the burrow. Every clan sees it in its state, and the big screen shows it. It stays on while any theft from that burrow is under way.
- **No way back:** a theft takes 3 to 5 turns, drawn at random when it starts and told to nobody, the burglar's clan included. Until then the burglar is stuck: it stays put whatever it is ordered, and it is not a fighter. Only being knocked out stops it, and then it gets nothing.
- **The take:** when the theft is due, in the Carry step, the burglar takes 5 underpants from the stash and carries them as one giant underpants. If the stash holds fewer than 5 by then, it gets nothing: a small stash is not worth robbing. If the stash cannot cover every theft due from it, the theft that started first goes first, then the clan in the lower seat, then the lower id.
- **Why 5:** the nearest enemy burrow is a walk of about 30 turns each way, so a heist keeps its gnomes away for 60 turns or more. One underpants would never pay for that; 5 does, if the heist gets home.
- **The defence is a fight:** a burglar deals no damage, and every defender next to it hits it once a turn, before the Carry step. With 3 HP it is knocked out by its third hit, so a defender who is next to it for the last three turns of the theft stops it. After the alarm, that leaves the defenders one turn to arrive on a 3-turn theft and three turns on a 5-turn one, and nobody knows which it is. To get through, burglars bring their own fighters to keep the defenders off, or come when nobody is home.
- **Getting away:** the stolen giant underpants follow the giant underpants rules. The carrier does not fight and moves only with two of its clan beside it, so a heist needs a crew of three, and every clan sees where it is all the way home. Knocked out, the carrier drops the giant underpants on its tile for anyone to take. If that tile is next to the burrow they came from, a defender can pick them up and deliver them in the same turn.
- **Crowding:** burglars on the 8 tiles next to a burrow also take tiles that waking and recruited gnomes need. While all 8 are taken, the clan cannot wake or recruit gnomes.

### What a clan knows

- **From the first turn:** the map size, the number of turns, the carry cap, every clan's burrow position, the game number, every clan's name and which team plays it, and the rules, including the symmetry. So every wall it sees tells it about three more. These facts are repeated in every turn's state, so a clan that is restarted mid-game needs nothing else.
- **Each turn:** every giant underpants, the turn number, every clan's stash, every burrow's alarm, its own gnomes' HP, how many underpants each carries and which of them are stealing, what its gnomes see (step 1), and its sleeping gnomes with the turn each is due to wake. Enemy gnomes' HP is hidden. Each gnome has an id that stays the same through the game. Ids are counted per clan in order of appearance and are never reused.
- **Memory:** nothing is remembered for the clan. What it saw on earlier turns—including hits dealt to enemy gnomes—is its own job to keep.

### State and orders

- **State:** lists things, not tiles: the walls, underpants and gnomes in view right now. Which tiles a clan can see follows from where its gnomes stand, and the starter kit has a helper for it.
- **Orders:** an object with one action per gnome id and a recruit flag.

  ```json
  { "actions": { "3": "north", "5": "pickup" }, "recruit": true }
  ```

  A gnome that is left out stays. Unknown ids and invalid actions are ignored and counted in the feedback.

### The hidden pattern

The laundry looks random but follows rules set by the game number. Cracking them is meant to be real work for the teams' data people, done step by step during the hack, with each step paying off on its own. The teams are told only: "Laundry doesn't land just anywhere. Keep your eyes peeled and your mittens ready."

- **Game number:** games are numbered in the order the server plays them, and the clan sees the number in its state.
- **Laundry:** the game number picks one of four rules (the walk, the washing machine, clotheslines, the clock) and sets its parameters. Each rule is a path through the quarter, one point per basket, worked out from the game number alone; a seed of its own only moves each basket a tile or so. A cracked rule tells a clan where every basket of the game lands, to within a tile, from turn 1. Every rule drops the same baskets on the same turns as plain laundry, so the rules can be told apart only by where the baskets land, and guessing the next basket from the last ones, without the formula, does not work. Giant underpants have no schedule of their own: they come at the rule's turning points (the walk wrapping round the edge, the washing machine starting its programmes over, a clothesline peg starting over, the clock hand passing into the next quarter), four a game, one per quarter in turn, by turn 210. A cracked rule predicts them exactly, and they are clues to the rule for a team that has not cracked it.
- **Maps** stay random. Predictable maps were tried and dropped: knowing the map from turn 1 was worth nothing, since gnomes see 6 tiles through walls, and the random maps look more natural.
- **Secret:** the rules and their formulas are in [docs/pattern-laundry.md](docs/pattern-laundry.md), together with the intended cracking path and knobs for the dry run. Their code lives in `engine/pattern/` and never goes in the starter kit.

### Contestant rules vs. server details

We are deliberate about which mechanics we spell out to contestants and which stay server implementation details. Contestants get the core rules needed to play well, without over-specifying internal tie-breakers or tuning formulas that invite overfitting to the engine.

- **Burrow spawn tile:** contestants are told that waking and recruited gnomes appear on an open tile next to their burrow, avoiding enemies when possible. Internally, the server picks the free tile among the 8 around the burrow with the fewest adjacent enemy fighters, breaking ties in a fixed clockwise order rotated with the map's four-fold symmetry.
- **Laundry:** hidden on purpose and meant to be cracked (see "The hidden pattern"). Contestants are told only that the laundry does not land just anywhere. Amounts are tuned against four starter clans: they should run short of underpants, so that a clan gains by reaching a basket first rather than by hauling alongside the others, while recruiting the first few gnomes still pays.
- **Map generation:** contestants know the symmetry, full connectivity and minimum passage width; the layout algorithm stays a server detail.
- **Giant underpants:** contestants can see that they exist (they are in every clan's state and on the big screen), but the rules slide and the instruction file do not say what they are worth or that a carrier needs two helpers to move. Teams find out by looking: in their own clan's event archive (a delivery of 5, moves of a carrier blocked as `heavy`, and when they are not) and in the replays people watch.
- **Seeds:** a game has two. The game's seed makes its map, which the archive publishes in full, so the seed could be worked out from the map. The laundry's noise therefore comes from a second seed, drawn at random for each game and kept only in the replay on the server's disk. Neither seed is in the archive, any API response or the viewer's events. Clans' `Math.random` is seeded from a fresh random number too, not from either seed.

### Winning

A game lasts 300 turns. The score is the number of underpants in the stash at the end. Underpants still being carried count for nothing. Gnomes are worth nothing, so every recruit is an investment that has to pay back. Knocking out a carrying gnome drops all its underpants on the spot for anyone to take, so a gnome with two risks twice as much on the way home. A stash is not safe either: a burglar can steal from it (see "Stealing from a burrow"). Nobody is ever out of the game: a knocked-out gnome always comes back.

### Starting values

| Parameter | Value |
|---|---|
| Map size | 48 × 48 |
| Clans per game | 4 |
| Turns | 300 |
| Starting gnomes | 3 |
| Starting stash | 6 underpants |
| Recruit cost | 3 underpants |
| Giant underpants | 4 per game from the laundry, worth 5, carrier needs 2 helpers |
| Max HP | 3 |
| Carry cap | 2 underpants |
| Burrow healing | 1 HP / turn |
| Sleep after a knockout | 20 turns |
| Vision | 6 tiles |
| Theft | 3–5 turns, random, for one giant underpants (5 from the stash) |
| Time budget | 500 ms on turn 1, then 50 ms/turn (3 s total bank) |

## Rounds

- A round is a batch of games, not one game. Each active clan plays four games per round, in different seatings on different maps. Because 4 × N is always divisible by 4, no reference clans are needed once at least four clans are active (reference clans only fill seats below four).
- Games in a batch run in parallel. A game takes about 3.5 seconds at worst (500 ms turn-1 warmup plus a 3-second game time bank), plus the time to start the clan processes, since the four clans think at the same time.
- The clock is the server's. It runs from sending the state to receiving the reply, so it includes handling the JSON and passing it between processes. Starting a process is off the clock: the server waits for a ready signal before turn 1 and after a restart.
- Each game gives 3, 2, 1 and 0 points by rank, with ties sharing. The rankings list the active clans, clan name first and team name after it, cut short when it is long. They order them by points per game over the last 5 rounds, so an improved clan climbs within minutes, and a clan created a minute ago is ranked as fairly as one that has played all five.
- Practice games (see "For the teams") are played between rounds. A round does not start while one is still being played, and none starts in the last seconds before a round, so the rounds keep their cores.
- A clan that exceeds the per-turn time cap leaves its gnomes standing still that turn; its process is killed and restarted fresh for the next turn (losing its in-memory state), so an infinite loop cannot stall a game. A clan whose function throws also stands still that turn, but keeps its process and its memory; if the process itself dies, it is restarted fresh. A reply that is not an orders object means standing still too. A clan that exhausts its total time bank stands still for the rest of the game. Timeouts, crashes and invalid replies are reported, not penalized with disqualification.

## The day

- The company is about 40 people, in teams of 2 to 4, so perhaps 10 to 20 teams. Every active clan adds a game to each round. The server takes as many teams as come: there is no limit, and a round simply takes longer with more clans.
- The hack is 60 to 90 minutes, so a team gets perhaps 10 to 15 improvements in. Nothing can be spent on setup.
- A team creates itself on the web page, and its agent creates its clan within a minute or two, starting from the starter clan, so the rankings are live from the first rounds.
- Rounds are practice and feed the live rankings. The final decides the ranking: teams are ranked by the clan they have active when the clans are frozen (see "The final").
- Nothing on the day runs on a timer of its own. The organizer ends the rounds and starts the final by hand, so the times below are a plan, not a schedule.

| When (80 minutes) | What |
|---|---|
| 0 to 5 | Intro: the rules in one slide, the rankings on the big screen |
| 5 to 60 | A round every minute |
| 60 | The organizer ends the rounds: three more are played |
| 63 to 65 | Last call: no rounds, uploads still open |
| 65 | Clans are frozen |
| 65 to 75 | The final: the qualifier, then the grand final, on the big screen |
| 75 to 80 | Results |

### Before the day

- Each team installs Deno, clones the starter kit and plays one local game.
- A dry run with two or three people, on the real server, at least a few days ahead.
- The rules are frozen after the dry run. Nothing changes during the hack.

## The final

The event goes through six phases, always in this order: rounds, last rounds, last call, frozen, the final, results. The organizer moves it on from the admin page.

| Phase | Rounds | Uploads | Ends when |
|---|---|---|---|
| Rounds | every minute | open | the organizer ends the rounds |
| Last rounds | a set number more | open | the last of them has finished |
| Last call | none | open | its minutes run out |
| Frozen | none | closed | the organizer starts the final |
| The final | the final's games | closed | the last game has been shown |
| Results | none | closed | |

### Winding down

- **Ending the rounds:** the organizer ends the rounds and says how many more are played and how long the last call is. Three rounds and two minutes unless changed.
- **Last rounds:** rounds go on as usual until that many have been played. A round already running when the organizer ends the rounds does not count as one of them.
- **Last call:** no rounds are played, and uploads stay open. It starts when the last round's results are out, so a slow round does not eat into it. It is for acting on the last round, usually by uploading the best version again. Anything new uploaded now goes into the final unplayed. Practice games stay open through the last call and close at the freeze, so a late change can still be tried against the team's active clan.
- **Frozen:** when the last call runs out, the clans are frozen. An upload counts if it reached the server before the deadline, even if its check finishes after. Each team's active clan, at its latest version, is what plays the final. Nothing more happens until the organizer starts the final.
- **Everyone is told:** the rankings page shows how many rounds are left, then counts the last call down, then says the burrows are sealed. The API says the same (the phase, the rounds left and when uploads close), since an agent waiting for a round that never comes needs to know why.
- **Stepping back:** until the final starts, the organizer can add a round, add a minute to the last call, freeze the clans at once, open uploads again after the freeze for a last call of a minute or so, or go back to rounds, so a mistake or a team in trouble on the day can be put right. One more round asked for in the last call goes back to the last rounds for that round, and the last call then starts over in full. Once the final has started there is no way back to the rounds. All that can be done is to discard the whole final, for a dry run or a final that went wrong: every game played in it is thrown away, the clans are frozen as they were before it, and it can be started anew.
- **Restarts:** the phase, the rounds left and the deadline are kept with the rest of the server's state. A server restarted in the last call counts down to the same deadline, and one restarted in the final plays only the games it had not finished.

### The final's page

- The final has a page of its own for the big screen, `/final`. It shows the line-up before the final starts, then the qualifier, the grand final game by game, and the results, and it follows the organizer by itself: nobody touches the big screen's computer during the final. A rankings page that is open when the final starts goes there by itself.
- **Rehearsal:** `/final?rehearsal` runs the whole show with made-up clans and no final, so the organizer can see it on the room's projector beforehand.

### The qualifier

- Every frozen clan plays 20 games on maps nobody has played: five rounds' worth of matchmaking, so each clan sits in each seat five times. A game gives points as in a round.
- The clans are ordered by points, then by total stash over the 20 games, then by their place in the rankings when they were frozen. The top four go on to the grand final. Places five and down are settled by the qualifier.
- **Five waves:** the qualifier is played and shown in five waves of four games per clan, so that after every wave each clan has played as many games as the others and the table is fair to read.
- **On the big screen:** every clan is a row in its team's colours. In a wave the games come in fast, one card each: four clans, their stashes counting up, underpants flying from the card to the rows and points landing on them. When the wave is in, the rows move to their new places. A line under fourth place shows who is through. After the fifth wave the top four are lifted out.
- **At least a minute:** a wave is on the screen for at least 15 seconds, so the qualifier takes at least 75 seconds however few clans there are. With many clans it takes as long as the games take to play.
- **The server keeps the time:** the server sets the time each wave is shown from and gives the page a wave's results only then, so every open page shows the same thing, nobody is ahead of the big screen, and a reloaded page picks the show up where it is.

### The grand final

- The top four play four games, each clan in each seat once. With fewer than four clans, house clans fill the seats as in a round and take no place.
- The organizer starts each game from the admin page. The game is played at once, in a few seconds; the big screen then plays it back from start to end, and shows its result when the organizer says so, not before.
- Points over the four games decide places one to four. Ties go to the bigger total stash over the four games, then to the better place in the qualifier.
- **Why two stages:** a fair ranking needs many games and a show needs few. One game is not fair, since a seat can be worth over a point (see "Starter clan"). Twenty games per clan cannot be watched. So the qualifier ranks everyone, and the four best play for the podium in games the whole room watches.

### Results

- The big screen shows the podium and then the whole table: the grand final's four, then the qualifier's order from fifth place down.
- The final's page keeps the results up from then on, and the rankings page and the clan pages link to it. No more rounds are played.

### The final and the API

- The final's games are kept apart from the rounds' games. They are not in the rounds, the rankings, the feedback, the archive or the clan pages' rounds, and a team's agent cannot ask for them. Only the final's own pages read them.
- **Why:** after the freeze an agent can change nothing, so the games are of no use to it. And a result that is in no API cannot get out ahead of the big screen, so there is one feed to time, not four places to guard.
- **What the API does say:** the phase, all the way through, and the final ranking once the results have been shown (`GET /api/final`). That is enough for an agent to tell its team how it went.
- **Afterwards:** the rounds' rankings and every clan's rounds stay as they were when the clans were frozen. A clan's page adds its place in the final.
- **The viewer:** the game viewer plays a grand final game from the moment the organizer starts it, since that is how the big screen shows it, and a qualifier game once the qualifier is over. A person in the room could open a grand final game and skip to its end before the big screen gets there; that is theirs to spoil for themselves.

### The admin page

- `/admin` is for the organizer only. Behind the login proxy the server is told the organizer's login email when it starts, and the page and everything it does answer to that login alone: the admin token is no second way in there. The admin token still works for the admin API, and on a development laptop, where there is no login, the page asks for it once and remembers it for the browser session.
- The page keeps itself current: its countdowns tick, and a team's upload shows within a couple of seconds, with nobody reloading it.
- It shows the phase and one button for the next step, with the numbers that step takes. It shows what is running: the round or wave in play, the rounds left, the countdown.
- In the final the steps are: start the final, then, when the qualifier has shown itself to its end, play grand final game one, show its result, and so on through game four, and show the results. Starting the final and discarding it ask for a tick in a box first.
- It lists every team with its active clan, its latest version and when that was uploaded, and marks a team that has no clan, so the organizer can see who is not ready before the clans are frozen.

## For the teams

- **Language:** TypeScript on Deno, one language for everyone. A clan is a module that exports one function from game state to orders. The function may be async. It may keep its own memory between turns within a game.
- **Isolation:** each clan runs in its own process with no file or network access, a V8 memory cap (e.g. 128 MB) and no web workers, and gets a fresh process for each game. Between its turns the process is paused, so a clan cannot think off the clock.
- **Local play:** the teams do not get the engine, so they cannot play whole games on their own machines. An engine handed out compiled or obfuscated would not stay hidden from an agent with a shell, and any engine that held the server's laundry would give the pattern away one game number at a time, however well it was sealed. Their own clan's event archive, the games people watch in the viewer, and practice games on the server are what they learn from. Behind the scenes, `deno task play` runs the real rules with plain generators: random maps and random laundry, with giant underpants on fixed turns. The server's laundry never leaves the server. A seed fixes a local game's map and laundry. The replay file records the seed, the map, the game number, the team names, which laundry it had and every clan's orders, so any game plays back exactly where its laundry is available. Running a seed again gives the same game only if every clan is deterministic and none times out.
- **Practice games:** a team's agent sends a clan to the server (`POST /api/practice`) and the server plays one game with it at once, without waiting for a round and without anyone else seeing it. The clan meets the team's active clan, which sits across the map, and two starter clans; a team without an active clan has nothing to practise against. The game is played on the map, the laundry and the game number of a finished game that is still in the archive, picked at random or by its number, in a seat picked at random or by the team. So a practice game looks like a round game, and it can be played again on the same map with another clan. It shows nothing of the hidden pattern that has not been shown already: that game's laundry is in the viewer for anyone to watch, and in the archive of every team that played it, and laundry does not depend on what the gnomes do. The answer holds the feedback for all four clans, with the team's own error messages, and the game's events in the archive's format, in full, since every clan in it is the team's own or a starter clan. Nothing is kept: no game number, no archive entry, no points, no version, and so no replay to watch. A team plays one practice game at a time. The server plays them one at a time unless told otherwise, never during a round or in the seconds before one, and not once clans are frozen.
- **Starter kit:** its own repo (`knowit-solutions-cocreate/underpants-game-starter-kit`), with only what a team needs to get going: a short README for the team, the starter clan, and an instruction file, `AGENTS.md`, that most agents read on their own. It tells the team's agent the rules and how to create its clan, submit, read results and use its clan's event archive. The engine and the hidden pattern are not part of it.
- **Steering:** the team gets no script for what to say to its agent. The instruction file tells the agent to lead: it says what the game is, gets the team's token (or sends the team to the web page to create the team), names and creates the clan with them, shows where the clan stands and offers directions to choose between. From there the team steers, and finding out how to steer well is part of the game. Until the team says otherwise, the agent works one improvement at a time and reports back.
- **Starter clan:** a new clan starts from it, and the kit holds the same clan as `clan.ts` for the agent to build on. It gathers underpants and does nothing else well, so every team finds early wins. It breaks ties with a fixed order of directions, so it plays differently from different seats (seat 3 does best and seat 1 worst, by over a point per game; see balance/README.md). That is left in on purpose: matchmaking gives every clan every seat once a round, so it evens out, and a team that spots it in its archive or in the viewer has found something worth fixing.
- **Teams and clans:** a team is the people; a clan is what plays. A clan has its own name, its own uploaded versions and its own history in the rankings. A team has at most one active clan. Inside the server a team is known by a random id, since its name changes with its members.
- **Clan names:** a clan has a permanent id, a random UUID given when it is created, which never changes and is what the archive, the clans' state and the server go by. On top of that it has a display name, chosen freely ("Laundry Lords!") but 1 to 32 characters with at least one letter or digit, since it goes on the big screen, and a dashed name made from it (`laundry-lords`) for URLs: `/clans/laundry-lords`. The team's agent can rename the clan through the API, and the organizer through the admin API, so a clan created by mistake as "starter-kit" can become a proper name later. Renaming changes the display name and the dashed name; the old dashed name stays reserved for that clan and leads to its page, so no link ever breaks or points at another clan. A dashed name in use or reserved by any clan, retired and abandoned ones included, cannot be taken. A game keeps the names its clans had when it started, beside their ids.
- **Models:** each upload says which model or models the team's agent used to build it. The kit's instructions ask the agent to send it with every upload. It is the team's own word, not checked, and it is optional. It is kept per version and shown on the clan page, and the results show which models the clans were built with.
- **Teams are made on the web:** a logged-in person creates a team on the Your Team page with one button, becomes its first member, and gets the team's token. Every member sees the token on the Your Team page, with one line: give this to your agent. So a teammate who starts an agent of their own, or the one who lost it, just looks it up. There is no API for creating a team, so every team has a person behind it, two teammates cannot both register, and the team sees the site before it starts working with its agent. A team cannot replace its own token: the organizer replaces one that has leaked, through the admin API, and the old one stops working at once, for the team's agents too. The web page never changes a clan.
- **Clans are made through the API:** the team's agent creates and renames the clan with the team's token, naming it with the team and uploading its first version, usually the kit's `clan.ts`. The clan plays from the next round. Creating takes the name, the source and the models in one JSON body; later uploads send the source as is, with the models in a header. Creating while a clan is active, or with a dashed name that is taken, is refused (`409`); uploading to, renaming or retiring a clan the team does not have finds nothing (`404`). The agent finds out where it stands from `GET /api/team`: for its token, the team's id and current name, its members and invitations, and its active clan (id, display name, dashed name) or none. The token is all the agent needs to keep. Every team gets its clan this way, with no exceptions: one created by the organizer or on a development server too.
- **Retiring a clan:** the team's agent retires the clan through the API when the team asks it to. A retired clan stops playing from the next round and leaves the live rankings. Its games, archive and page stay, and its name stays taken, so a name never stands for two clans. The team can then create a new clan, which starts a history of its own. No clan is ever deleted. A team ends only when its last member leaves.
- **After the freeze:** no clan is created, uploaded to or retired, from the moment the last call runs out (see "The final"). A team without an active clan is not in the final.
- **Team names:** a team does not pick a name. It is named after its members, in the order they joined: "Anna's team", "Anna & Fredrik & Erik's team". A member's name is their first name from the list of people (see below), with the first letter of their last name added when two members share a first name. Someone not on the list goes by the first name the welcome page greets them by, or the part of their address before the `@`. The name changes as people join and leave; a game keeps the names its teams had when it started, in the clans' state and in the archive's roster. The clan's name is the one that stays: it is chosen, and it is what the rankings show first. A team added by the organizer or on a development server, with no members, keeps the name it was given.
- **The list of people:** the organizer gives the server the company's list of people, about 40 names with their emails, as a `name,email` CSV file named at startup (`--players FILE`, like the teams file), or as `players.csv` in the data directory when the flag is not given. The server reads it once and will not start if it is malformed; a change to the list takes a restart, which loses nothing. In the container it is mounted read-only rather than copied into the data volume. Without a list, the server still runs. Names and emails are matched without regard to case or accents. It never goes in this repo or the kit. On the Your Team page, inviting a teammate is a field that matches what is typed against names and emails in the list, and shows who is already on a team. Any email can be invited, on the list or not.
- **Teammates:** a team is several people, and the server knows who they are by their login email. A member invites teammates by email on the Your Team page, straight after creating the team, so nobody has to pass the token around to get the team together. An invited person is not on the team until they press Join on their own Your Team page, which shows their invitations the first time they log in, since they may not have signed in yet. Until then they do not count towards the team's name and do not see its token, and any member can withdraw the invitation. A person can have several invitations and accepts one. A person can also join by entering the team's token, and the team's agent can invite by email through the API (`/api/team/members`): an invitation all the same. The agent cannot remove the last member, so it can never end its team. A member can leave the team on the same page, after ticking a box to confirm it. A person is on one team at a time: someone on a team can be invited elsewhere, but to join they leave their team first. A member is warned before leaving if they are the last one. When the last member leaves, the team no longer exists: its token stops working and its clan is abandoned. An abandoned clan stops playing and leaves the live rankings just as a retired one does, and keeps its games, page and name, but its page says it was abandoned: its team left it, rather than retiring it. After the freeze the last member cannot leave, so the final keeps its teams. Being on a team is what makes Your Team show the team, its token and its error messages.
- **Submitting:** a clan is a single file. One command uploads it with the team's token, as a new version of the team's active clan, and the server uses each active clan's latest upload when the round starts. It carries the models that built it (see "Models"). No git access to set up.
- **Feedback:** each game gives every clan its points, rank and final stash, and the team's own errors: timeouts, crashes and invalid replies with their error messages (shown only to the team), and ignored orders (unknown gnome ids and invalid actions). Everything else (stash over time, economy, movement, fights, timing) is left for the teams to derive from their clan's event archive. Every game also has a replay file, which only the organizer can download.
- **Event archive:** every finished game is kept as one NDJSON file of raw facts (orders as given, every gnome's position after each turn, every engine event, the whole map), with clans by number and a separate roster of clan and team names. A team's agent gets, with its token, only its own clan's part of a game it played: the map, the laundry, the giant underpants, and its own orders, positions and events, plus the knockouts it gave. Other clans' orders, positions and events are left out, so an agent cannot download how another team's gnomes move and copy it. The server keeps only the last 10 rounds, so a team has to collect it as it goes. A backlog of 8 games between house clans with different styles is played before the first round, kept all event and open to anyone in full.
- **Game numbers and names:** every game has a number, counting up through the event in the order games are scheduled, and the clans see it and every clan's name and team name in their state.
- **Visibility:** people watch every game in the browser viewer, which is behind the login. A team's agent gets only its own clan's moves through the API: other teams' moves and source are not given out. A person can still copy what they see by hand; that is fair game.
- **Agent spend:** not capped. There is no practical way to limit it.
- **Clan page:** every clan has a web page of its own, for the people at the laptops rather than the big screen, and keeps it after it is retired. It shows the clan's place in the rankings, its points and stash in each round, the four games of a round with every clan's final stash and the turns the clan lost, and each uploaded version's averages, so the team can tell whether a change helped. It shows the feedback and no more: nothing a team is meant to work out from the event archive. Members of the team also see its own error messages there. On a server without the login proxy, anyone who enters the team's token sees them instead. "Your Team" in the menu shows a person their team: its members, its active clan and its retired ones. A person on no team gets the forms to create a team or join one there.
- **Teams page:** "Teams" in the menu, after Your Team, lists every team in the order they were created, so anyone can see who is on which team, including teams that have no clan yet and so are not in the rankings. Each team shows its colours, its name, its members' names, its active clan with its place in the rankings, and the clans it has retired or abandoned, linked to their pages. It shows nothing private: no tokens, invitations or email addresses. A team that has ended is not on it. The person's own team is marked, with a link to Your Team.
- **Viewer:** a web page with the rankings and a replay of one game per round, for the big screen. It shows frames that the engine derives by playing a replay back, each with the turn's events (hits, knockouts, deliveries). The replay's orders stay the source of truth, and the viewer sets the playback speed. A second page rides along with one gnome and shows the game through its eyes, full screen. It is an easter egg: V on the map opens it, and nothing hints at it, not the key help, the site or the kit. The stream behind it holds every clan's moves, so it answers only a short-lived ticket that the viewer page hands out: whoever can open the page can watch, and on the public server the page is behind the login.
- **Team colours:** every team has a kit, a hat colour and a tunic colour, that its clan's gnomes wear in every game, so people can follow a team on the big screen. Its burrow's bunting and awning wear the same two colours, and the rankings, the clan pages and Your Team show them. The colours belong to the team, not the clan, so a team that retires its clan and makes a new one keeps them.
- **Picking colours:** there are sixteen colours, any of them for the hat and any for the tunic: the four seat colours, seven more (six of them chosen with the four to stay apart for colour-blind viewers), and five neon ones. A team's members pick on the Your Team page, which shows their gnomes and burrow in the colours as they pick; the agent cannot. No two live teams wear the same kit: colours another team wears cannot be picked, and a team that ends frees its kit. A new team starts in one of ten ready-made kits, the first that no live team wears. Any two of the ten differ clearly in hat or in tunic, for colour-blind viewers too, and the first four are the old seat colours. A game keeps the colours its teams wore when it started, as it keeps their names, so new colours show from the next round and replays keep theirs. Games without a server, played locally, show each seat in its own colours.

## Why TypeScript on Deno

The server runs agent-written code from every team, in fresh processes, under a tight per-turn budget.

- **Sandboxed by default:** a Deno process has no file, network, environment or subprocess access unless it is granted. Node or Python would need containers for the same isolation.
- **No build step:** a single TypeScript file runs as is, with no package file and no install. That fits a clan being one uploaded file.
- **Speed within the budget:** within a few milliseconds per turn, JavaScript on V8 does far more pathfinding than CPython. With Python, teams would spend the hour fighting timeouts instead of improving strategy.
- **One language end to end:** the engine, the local simulator and the browser replay viewer share code and types.
- **Types as the spec:** the state and orders types are the interface the agent reads, and a type check catches mistakes before upload.
- **Easy install:** Deno is a single binary, which keeps team setup short.

The case against is readability. More people know Python, which matters if they want to read and hand-edit their clan. That weighs less here because the agents write the code.

Clans talk to the engine as JSON over stdin and stdout, so the engine does not depend on the language. A second language would mostly cost sandboxing work and a second starter kit.

## Server

- An Azure VM with 16 virtual CPUs, started for the dry run and for the day. The laptop is for development and is the fallback.
- The server is also packaged as a container image (`Containerfile`), so the VM and the laptop can run the same thing. The image is built where it runs. There is no registry and no CI.
- A game needs four cores while its clans think. How many games the VM can run side by side without the time budget becoming unfair is measured at the dry run. Even two at a time finishes a full round of 10 games in under 20 seconds, and 20 games in under 40, inside the minute between rounds. If a round still runs when the next is due, the next waits.
- The server serves a root page that lists what is on the site (`/`), the rankings (`/live`), the event archive (`/api/archive`), the browser replay viewer (`/games/:id/`), the clan pages (`/clans/:clan`), the about, welcome, Your Team and Teams pages, the clan endpoints (`POST`, `PUT`, `PATCH` and `DELETE /api/clan` to create, upload to, rename and retire the team's clan) and practice games (`POST /api/practice`) over one public address.
- Creating a team needs only a login, whether or not the person is on the list of people. The game server cannot check the login itself: the login proxy sets the email header. So teams are created on the web, and members are shown their token and errors, only when the server is told it runs behind that proxy. That is safe only if nothing reaches the server around the proxy, since anyone who reaches its port directly can send any email: behind the proxy, the server listens only where the proxy can reach it. To show a token without storing it, the server works each one out as an HMAC of the team's id and a generation number, keyed by a secret it creates in its data directory on first start. Replacing a token bumps the generation. Without the proxy, as on a development laptop, `POST /api/teams` registers a team and the web form is off. The local playground's demo teams create their clans through the API like everyone else when the server starts. Either way there is no limit on teams and no join code: the login already keeps strangers out. Creating teams closes when the clans are frozen. The organizer can still add a team or replace a lost token through the admin API.
- The organizer runs the day from the admin page (`/admin`, see "The final"). Behind the login proxy it answers to the organizer's login email, which the server is given when it starts and which is kept out of the repo; without the proxy it takes the admin token.
- Archive files, replays and per-game feedback older than the last 10 rounds are deleted after each round and answer `410 Gone`; the backlog, round summaries and the rankings stay.
- Uploads run a synchronous sandboxed turn-1 preflight via `ClanRunner`: broken uploads fail fast (`422`) with diagnostics and never overwrite the team's previous working clan.
- State (versioned submissions, rounds, replays, precomputed feedback, the archive and the game counter) is persisted atomically as plain files under a data directory so restarts mid-event lose nothing.
- Full server architecture, design decisions, and HTTP API reference live in [docs/server.md](docs/server.md).

## Background

- The starting point was the 2011 "Ants" programming challenge (see `~/code/fredrik/aichallenge/FOUND.md`). The rules and the theme here are our own.
- The starter kit and the event material do not mention that game, so agents do not assume its rules or reach for its playbook.
- The gnomes are our own. The viewer and the kit use no names or artwork from elsewhere.
