// Eyeball the terminal viewer: a made-up 48 x 48 map and a few made-up frames,
// drawn in every colour mode, one after another.
//
//   mise exec -- deno run viewer/terminal_demo.ts [mode]
//
// Give a mode (truecolor, 256 or plain) to draw only that one.

import type { Event, Frame, FrameGnome, GameMap, Pile, Pos } from "../engine/types.ts";
import { type ColorMode, renderFrame } from "./terminal.ts";

const SIZE = 48;

/** The four rotations of a tile about the map's centre, by clan. */
function rotations(p: Pos): Pos[] {
  const m = SIZE - 1;
  return [p, { x: m - p.y, y: p.x }, { x: m - p.x, y: m - p.y }, { x: p.y, y: m - p.x }];
}

/** A wall round the edge and a few 2-thick blocks, repeated four ways round. */
export function demoMap(): GameMap {
  const grid = Array.from(
    { length: SIZE },
    (_, y) =>
      Array.from(
        { length: SIZE },
        (_, x) => x === 0 || y === 0 || x === SIZE - 1 || y === SIZE - 1 ? "#" : ".",
      ),
  );
  const blocks: [number, number, number, number][] = [
    [10, 4, 2, 9], // x, y, width, height
    [16, 16, 8, 2],
    [4, 20, 7, 2],
    [20, 6, 2, 6],
    [14, 30, 2, 2],
  ];
  for (const [bx, by, w, h] of blocks) {
    for (let y = by; y < by + h; y++) {
      for (let x = bx; x < bx + w; x++) for (const r of rotations({ x, y })) grid[r.y][r.x] = "#";
    }
  }
  return { size: SIZE, rows: grid.map((r) => r.join("")), burrows: rotations({ x: 5, y: 5 }) };
}

const gnome = (clan: number, id: number, x: number, y: number, hp = 3, carrying = false) =>
  ({ clan, id, x, y, hp, carrying }) satisfies FrameGnome;

/** The start: three gnomes by each burrow, laundry in all four quarters. */
function start(): Frame {
  const gnomes: FrameGnome[] = [];
  const underpants: Pile[] = [];
  for (let clan = 0; clan < 4; clan++) {
    [{ x: 6, y: 5 }, { x: 6, y: 6 }, { x: 5, y: 6 }].forEach((p, id) => {
      const r = rotations(p)[clan];
      gnomes.push(gnome(clan, id, r.x, r.y));
    });
    for (const [x, y, count] of [[14, 14, 2], [22, 23, 6], [8, 30, 4]]) {
      const r = rotations({ x, y })[clan];
      underpants.push({ x: r.x, y: r.y, underpants: count });
    }
  }
  return { turn: 0, stashes: [6, 6, 6, 6], gnomes, sleeping: [], underpants, events: [] };
}

/** Mid-game, with a fight in the middle: blue and orange gang up on green. */
function midGame(turn: number, fight: "brewing" | "now" | "after"): Frame {
  const gnomes: FrameGnome[] = [
    // Blue: two carriers on the way home, one damaged fighter in the middle.
    gnome(0, 0, 7, 7, 3, true),
    gnome(0, 3, 12, 14, 2, true),
    gnome(0, 4, 22, 21, fight === "brewing" ? 3 : 2),
    gnome(0, 5, 6, 4),
    // Orange: one carrier, two fighters, one of them hurt.
    gnome(1, 0, 40, 7, 3, true),
    gnome(1, 2, 24, 21, fight === "brewing" ? 2 : 1),
    gnome(1, 6, 30, 12),
    // Green: one carrier, the one in the fight, and one sleeper.
    gnome(2, 1, 38, 40, 3, true),
    gnome(2, 2, 34, 35, 1),
    // Yellow: a crowd at home and one far out.
    gnome(3, 0, 6, 41),
    gnome(3, 1, 4, 42),
    gnome(3, 2, 6, 42, 2),
    gnome(3, 4, 16, 33, 3, true),
  ];
  if (fight !== "after") gnomes.push(gnome(2, 3, 23, 22, fight === "brewing" ? 3 : 1, true));
  const underpants: Pile[] = [
    { x: 14, y: 14, underpants: 1 },
    { x: 33, y: 33, underpants: 2 },
    { x: 24, y: 24, underpants: 3 },
    { x: 15, y: 39, underpants: 5 },
    { x: 39, y: 15, underpants: 8 },
  ];
  const sleeping = [{ clan: 2, id: 0, wakes: turn + 9 }];
  const events: Event[] = [];
  if (fight === "now") {
    events.push(
      { type: "hit", clan: 0, id: 4, damage: 1, by: [{ clan: 2, id: 3 }] },
      { type: "hit", clan: 1, id: 2, damage: 1, by: [{ clan: 2, id: 3 }] },
      { type: "hit", clan: 2, id: 3, damage: 2, by: [{ clan: 0, id: 4 }, { clan: 1, id: 2 }] },
    );
  }
  if (fight === "after") {
    underpants.push({ x: 23, y: 22, underpants: 1 });
    sleeping.push({ clan: 2, id: 3, wakes: turn + 20 });
    events.push(
      { type: "hit", clan: 2, id: 3, damage: 2, by: [{ clan: 0, id: 4 }, { clan: 1, id: 2 }] },
      {
        type: "knockout",
        clan: 2,
        id: 3,
        x: 23,
        y: 22,
        droppedUnderpants: true,
        dropped: 1,
        wakes: turn + 20,
        by: [0, 1],
      },
      { type: "deliver", clan: 0, id: 0, count: 1 },
      { type: "laundry", x: 39, y: 15, underpants: 4 },
    );
  }
  const stashes = stashAt(turn);
  return { turn, stashes, gnomes, sleeping, underpants, events };
}

/** Made-up stashes: blue steady, orange slower, green losing gnomes, yellow late. */
function stashAt(t: number): number[] {
  return [
    6 + Math.floor(t / 9),
    6 + Math.floor(t / 14),
    Math.max(3, 6 - Math.floor(t / 25)),
    6 + Math.floor(Math.max(0, t - 60) / 6),
  ];
}

/** The stashes of every frame before the given turn, for the sparklines. */
const history = (turn: number) => Array.from({ length: turn }, (_, t) => stashAt(t));

if (import.meta.main) {
  const map = demoMap();
  const teams = ["Knicker Kings", "The Elastic Brigade of Upper Sweden", "Lint", "Gusset"];
  const frames = [start(), midGame(85, "brewing"), midGame(86, "now"), midGame(87, "after")];
  const modes: ColorMode[] = Deno.args[0]
    ? [Deno.args[0] as ColorMode]
    : ["truecolor", "256", "plain"];
  for (const mode of modes) {
    for (const frame of frames) {
      console.log(`\n--- ${mode}, turn ${frame.turn} ---\n`);
      console.log(
        renderFrame({ map, teams, turns: 300, history: history(frame.turn) }, frame, mode),
      );
    }
  }
}
