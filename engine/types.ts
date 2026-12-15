// The shapes shared by the engine, the clan runner, the replay and the viewers.
// DESIGN.md holds the rules; this file holds what the rules look like as data.

/** A tile. x grows east and y grows south, from (0, 0) in the north-west corner. */
export type Pos = { x: number; y: number };

export type Direction = "north" | "east" | "south" | "west";

/** What one gnome does in a turn. `stay`, `pickup` and `drop` keep it on its tile. */
export type Action = Direction | "stay" | "pickup" | "drop";

/** A clan's seat in the game, 0 to 3. Lists "by clan" are indexed by it. */
export type ClanId = number;

/** Gnome ids are counted per clan, so it takes both to name a gnome. */
export type GnomeRef = { clan: ClanId; id: number };

/**
 * Who a clan in the game is: its permanent id, the same in every game it plays,
 * and its name as it was when the game started.
 */
export type ClanName = { id: string; name: string };

// ---------------------------------------------------------------------------
// What a clan gets and gives each turn
// ---------------------------------------------------------------------------

/** One of the clan's own gnomes, awake and on the map. */
export type OwnGnome = Pos & {
  id: number;
  hp: number;
  carrying: boolean;
  /** How many underpants it carries, up to the game's carry cap. */
  carried: number;
  /** True while it carries giant underpants. It is then `carrying` with `carried` 0. */
  giant: boolean;
};

/** One of the clan's gnomes sleeping in the burrow after a knockout. */
export type Sleeper = {
  id: number;
  /** The first turn it can wake. It wakes later if it has to wait for a free tile or its turn. */
  wakes: number;
};

/** Another clan's gnome in view. Its HP is hidden. */
export type EnemyGnome = Pos & GnomeRef & {
  carrying: boolean;
  /** How many underpants it carries. */
  carried: number;
  /** True while it carries giant underpants. */
  giant: boolean;
};

/** Underpants lying on a tile. */
export type Pile = Pos & { underpants: number };

/**
 * Giant underpants, on the ground or carried. Every clan always sees every one,
 * in view or not. `id` counts from 1 in order of appearance. A carried one
 * stands where its carrier stands.
 */
export type Giant = Pos & { id: number; carrier: GnomeRef | null };

/**
 * Everything a clan is told at the start of a turn.
 *
 * It lists things, not tiles: a tile in view that is not in `walls` is open.
 * A clan can see the 13 × 13 square around each of its gnomes.
 */
export type State = {
  // The same every turn, so a clan restarted mid-game needs nothing else.
  /** The map is `size` × `size` tiles. */
  size: number;
  /** How many turns the game lasts. */
  turns: number;
  /** Which clan this state is for. */
  clan: ClanId;
  /** How many underpants one gnome can carry at once. */
  carryCap: number;
  /** Every clan's burrow, by clan. */
  burrows: Pos[];
  /** The game's number. Games are numbered in the order the server plays them. 0 in local games. */
  game: number;
  /** Every clan's id and name, by clan. */
  clans: ClanName[];
  /** The name of the team that plays each clan, by clan. */
  teams: string[];

  /** The turn about to be played, counted from 1. */
  turn: number;
  /** Every clan's stash, by clan. */
  stashes: number[];
  gnomes: OwnGnome[];
  sleeping: Sleeper[];

  // In view this turn.
  enemies: EnemyGnome[];
  walls: Pos[];
  underpants: Pile[];
  /** Every giant underpants in the game, in view or not. */
  giants: Giant[];
};

/**
 * A clan's answer for a turn.
 *
 * A gnome that is left out stays. Unknown ids and invalid actions are ignored.
 * As JSON the ids are strings: `{ "actions": { "3": "north" }, "recruit": true }`.
 */
export type Orders = {
  actions?: { [gnomeId: number]: Action };
  recruit?: boolean;
};

// ---------------------------------------------------------------------------
// The game's settings
// ---------------------------------------------------------------------------

/** The rule numbers from the starting values table in DESIGN.md. */
export type Config = {
  /** The map is `size` × `size` tiles. */
  size: number;
  clans: number;
  turns: number;
  startGnomes: number;
  startStash: number;
  recruitCost: number;
  maxHp: number;
  /** How many underpants one gnome can carry at once. */
  carryCap: number;
  /** HP regained per turn next to the gnome's own burrow. */
  healing: number;
  /** Turns a knocked-out gnome sleeps. */
  sleepTurns: number;
  /** How many tiles a gnome sees in every direction. 6 gives the 13 × 13 square. */
  vision: number;
  laundry: LaundryConfig;
  /** Giant underpants. Missing in replays from before them, which then have none. */
  giant?: GiantConfig;
};

/** Giant underpants: what they are worth and how many helpers a carrier needs to move. */
export type GiantConfig = {
  /** Underpants added to the stash when one is delivered. */
  value: number;
  /** Other gnomes of its clan that must stand next to a carrier at the start of a turn for it to move. */
  helpers: number;
};

/**
 * How laundry appears. Every batch puts the same baskets in all four quarters,
 * at spots that match under the map's rotation. Server detail, not told to clans.
 */
export type LaundryConfig = {
  /** Baskets per quarter placed before turn 1. */
  first: number;
  /** A batch appears at the end of every turn divisible by this. 0 turns later batches off. */
  every: number;
  /** Baskets per quarter in each later batch. */
  baskets: number;
  /** Underpants in one basket. */
  underpants: number;
  /**
   * A spot's weight is `1 + center * c^sharpness + border * b^sharpness`, where c and b
   * run from 0 to 1 as the spot gets closer to the middle of the map and to the
   * nearest border between quarters.
   */
  center: number;
  border: number;
  sharpness: number;
};

/** A clan's thinking time, on the server's clock. */
export type TimeBudget = {
  /** The cap on turn 1, in ms. */
  firstTurnMs: number;
  /** The cap on every later turn, in ms. */
  turnMs: number;
  /** The total a clan may spend after turn 1, in ms. */
  bankMs: number;
};

/** A map before anything moves on it. */
export type GameMap = {
  size: number;
  /** One string per row, north to south: `#` is a wall and `.` is open. */
  rows: string[];
  /** Every clan's burrow, by clan. A burrow's tile is `.` in `rows`. */
  burrows: Pos[];
};

// ---------------------------------------------------------------------------
// What happened in a turn
// ---------------------------------------------------------------------------

/**
 * Why a move failed. `own` and `enemy` name whose gnome was in the way.
 * `heavy` is a gnome carrying giant underpants without enough of its clan next to it: the
 * name hints at the rule without saying it.
 */
export type Blocker = "wall" | "burrow" | "own" | "enemy" | "heavy";

/** Why part of a clan's orders was ignored. */
export type IgnoredReason = "unknown-gnome" | "invalid-action";

/**
 * One thing the engine did in a turn, in the order of the turn's steps.
 * The feedback figures and the viewers' effects are computed from these.
 */
export type Event =
  | (GnomeRef & { type: "blocked"; by: Blocker })
  | (GnomeRef & { type: "hit"; damage: number; by: GnomeRef[] })
  | (GnomeRef & Pos & {
    type: "knockout";
    droppedUnderpants: boolean;
    dropped: number;
    wakes: number;
    by: ClanId[];
    /** The giant underpants it dropped, if it carried one. */
    giant?: number;
  })
  | (GnomeRef & { type: "pickup"; giant?: number })
  | (GnomeRef & { type: "drop"; count: number; giant?: number })
  | (GnomeRef & { type: "deliver"; count: number; giant?: number })
  | (Pos & { type: "giant"; id: number })
  | (GnomeRef & { type: "heal" })
  | (GnomeRef & Pos & { type: "wake" })
  | (GnomeRef & Pos & { type: "recruit" })
  | (Pile & { type: "laundry" })
  | { type: "ignored"; clan: ClanId; reason: IgnoredReason; count: number };

// ---------------------------------------------------------------------------
// The replay and what the viewers show
// ---------------------------------------------------------------------------

/**
 * How a clan's turn went on the runner's side.
 *
 * - `ok`: it answered in time.
 * - `invalid`: it answered in time, but not with an orders object.
 * - `timeout`: it went over the turn's cap and was restarted.
 * - `crash`: its function threw, which keeps the process and its memory, or its
 *   process died and was restarted, or it never managed to start.
 * - `out-of-time`: its bank is spent, so it is no longer asked.
 */
export type TurnStatus = "ok" | "invalid" | "timeout" | "crash" | "out-of-time";

/** One clan's part in one turn, as the replay records it. */
export type ClanTurn = {
  status: TurnStatus;
  /** What the engine was given. Null unless the status is `ok`; on null the clan's gnomes stand still. */
  orders: Orders | null;
  /** Time from sending the state to getting the answer, on the server's clock. */
  ms: number;
};

/**
 * A played game. The orders are the source of truth: the engine plays them back
 * on the map with the seed and gets the same game, turn for turn.
 */
export type Replay = {
  version: 1;
  /**
   * Fixes the laundry. In local games it also made the map; the server makes
   * its maps from another seed and keeps this one to itself. The map is kept
   * here in full either way.
   */
  seed: number;
  config: Config;
  budget: TimeBudget;
  map: GameMap;
  /** Team names, by clan. */
  teams: string[];
  /** Clan ids and names, by clan. Missing in replays from before them: no ids, team names. */
  clans?: ClanName[];
  /** The game's number, which the clans see. Missing in replays from before it: 0. */
  game?: number;
  /**
   * Which laundry the game had: `plain` (random, the default) or `pattern` (the
   * server's own, which only the server can play back).
   */
  laundry?: "plain" | "pattern";
  /** `turns[t][clan]` is that clan's part in turn `t + 1`. */
  turns: ClanTurn[][];
};

/** A gnome as a viewer draws it. */
export type FrameGnome = Pos & GnomeRef & {
  hp: number;
  carrying: boolean;
  /** How many underpants it carries. Missing in replays from before the carry cap. */
  carried?: number;
  /** True while it carries giant underpants. Missing in replays from before them. */
  giant?: boolean;
};

/**
 * The whole game after one turn, for the viewers. Frames are derived by playing
 * a replay back. Frame 0 is the start, before turn 1, and has no events.
 */
export type Frame = {
  /** The turn this frame is the result of. 0 for the start. */
  turn: number;
  /** Every clan's stash, by clan. */
  stashes: number[];
  gnomes: FrameGnome[];
  sleeping: (GnomeRef & { wakes: number })[];
  underpants: Pile[];
  /** Every giant underpants. Missing in frames from before them. */
  giants?: Giant[];
  events: Event[];
};
