// The interface between the engine and a clan. A clan is a module whose
// default export is a `Clan`. It is called once per turn and may keep its own
// memory between turns in module scope.

export type Dir = "N" | "E" | "S" | "W" | "stay";

export interface Pos {
  x: number;
  y: number;
}

export interface MyGnome extends Pos {
  id: number;
  carrying: boolean;
}

export interface OtherGnome extends Pos {
  clan: number;
  carrying: boolean;
}

export interface Burrow extends Pos {
  clan: number;
}

export interface Pile extends Pos {
  count: number;
}

/** What a clan sees on one turn. x grows east, y grows south. */
export interface View {
  turn: number; // 1-based
  turns: number; // total turns in the game
  me: number; // this clan's index
  width: number;
  height: number;
  /** Every clan's stash, indexed by clan. Public throughout the game. */
  stashes: number[];
  recruitCost: number;
  burrow: Pos;
  gnomes: MyGnome[];
  /** Tiles within vision of any own gnome. */
  visible: Pos[];
  /** Walls among the visible tiles. */
  walls: Pos[];
  underpants: Pile[];
  enemies: OtherGnome[];
  enemyBurrows: Burrow[];
}

export interface Orders {
  /** Gnome id to direction. Missing gnomes stay. */
  moves: Record<number, Dir>;
  recruit?: boolean;
}

export type Clan = (view: View) => Orders;
