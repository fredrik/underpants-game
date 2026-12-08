// The interface between the engine and a colony.
// A colony is a module whose default export is `(state: State) => Orders`.
// Module-level variables persist between turns within one game.

export type Dir = "N" | "E" | "S" | "W" | "-";

export interface Pos {
  x: number;
  y: number;
}

export interface MyAnt extends Pos {
  id: number;
  carrying: boolean;
}

export interface State {
  turn: number; // 1-based
  turns: number; // total turns in the game
  size: number; // the map is size × size, edge tiles are walls
  me: number; // your seat index
  nest: Pos; // your nest
  stock: number[]; // every colony's food stock, by seat (public)
  ants: MyAnt[];
  // Everything within vision of your ants and your nest, this turn:
  walls: Pos[];
  food: (Pos & { amount: number })[];
  enemies: (Pos & { owner: number; carrying: boolean })[];
  nests: (Pos & { owner: number })[]; // enemy nests in view
}

export interface Orders {
  moves: Record<number, Dir>; // ant id -> direction; missing means stay
  hatch: boolean;
}

export type Colony = (state: State) => Orders;
