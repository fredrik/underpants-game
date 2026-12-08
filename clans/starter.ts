// Starter clan: gathers underpants and does nothing else well.
//
// Each gnome carrying a pair walks home. Each empty-handed gnome walks to the
// nearest pile nobody else is heading for, or explores. It recruits while it
// can afford to keep a small reserve. It never fights or raids on purpose.

import type { Clan, Dir, Pos, View } from "../engine/types.ts";

const STEPS: [Dir, number, number][] = [
  ["N", 0, -1],
  ["E", 1, 0],
  ["S", 0, 1],
  ["W", -1, 0],
];

// Memory kept between turns of one game.
let walls: Uint8Array | null = null;
const piles = new Map<number, number>(); // tile -> pairs last seen
const wander = new Map<number, number>(); // gnome id -> explore target tile
const lastMove = new Map<number, { at: number; dir: Dir }>(); // gnome id -> last order

const turn: Clan = (view: View) => {
  const { width, height } = view;
  const key = (x: number, y: number) => y * width + x;
  walls ??= new Uint8Array(width * height);

  // Remember what we see.
  for (const p of view.visible) piles.delete(key(p.x, p.y));
  for (const w of view.walls) walls[key(w.x, w.y)] = 1;
  for (const u of view.underpants) piles.set(key(u.x, u.y), u.count);

  // Burrows can't be walked on. The enemy burrow is opposite ours.
  const blocked = new Set([
    key(view.burrow.x, view.burrow.y),
    key(width - 1 - view.burrow.x, height - 1 - view.burrow.y),
  ]);
  const home = new Set<number>();
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const k = key(view.burrow.x + dx, view.burrow.y + dy);
      if (!walls[k] && !blocked.has(k)) home.add(k);
    }
  }

  const taken = new Set<number>(); // tiles we already move a gnome into
  const claimed = new Set<number>(); // piles a gnome is heading for
  const moves: Record<number, Dir> = {};

  for (const g of view.gnomes) {
    let goals: Set<number>;
    if (g.carrying) goals = home;
    else {
      const free = [...piles.keys()].filter((k) => !claimed.has(k));
      goals = new Set(free);
      if (!free.length) {
        let t = wander.get(g.id);
        if (t === undefined || t === key(g.x, g.y) || walls[t]) {
          t = key(1 + rand(width - 2), 1 + rand(height - 2));
          wander.set(g.id, t);
        }
        goals = new Set([t]);
      }
    }
    const path = firstStep(g, goals);
    if (!path) {
      wander.delete(g.id);
      moves[g.id] = "stay";
      continue;
    }
    if (!g.carrying && piles.has(path.goal)) claimed.add(path.goal);
    let { dir, dx, dy } = path;
    // Ordered to move last turn but still here: blocked, so try a random step.
    const last = lastMove.get(g.id);
    if (last && last.dir !== "stay" && last.at === key(g.x, g.y)) {
      [dir, dx, dy] = STEPS[rand(4)];
      const k = key(g.x + dx, g.y + dy);
      if (walls[k] || blocked.has(k)) [dir, dx, dy] = ["stay", 0, 0];
    }
    const next = key(g.x + dx, g.y + dy);
    if (dir !== "stay" && taken.has(next)) dir = "stay";
    taken.add(dir === "stay" ? key(g.x, g.y) : next);
    moves[g.id] = dir;
    lastMove.set(g.id, { at: key(g.x, g.y), dir });
  }

  const reserve = view.recruitCost * 2;
  return {
    moves,
    recruit: view.stashes[view.me] >= reserve && view.turn < view.turns - 60,
  };

  // Breadth-first search from the gnome to the nearest goal. Unknown tiles
  // count as open.
  function firstStep(from: Pos, goals: Set<number>) {
    const start = key(from.x, from.y);
    if (goals.has(start)) return { dir: "stay" as Dir, dx: 0, dy: 0, goal: start };
    const first = new Map<number, number>([[start, -1]]);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      const k = queue[i];
      const x = k % width, y = Math.floor(k / width);
      for (let s = 0; s < 4; s++) {
        const nx = x + STEPS[s][1], ny = y + STEPS[s][2];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const nk = key(nx, ny);
        if (first.has(nk) || walls![nk] || blocked.has(nk)) continue;
        const step = k === start ? s : first.get(k)!;
        first.set(nk, step);
        if (goals.has(nk)) {
          const [dir, dx, dy] = STEPS[step];
          return { dir, dx, dy, goal: nk };
        }
        queue.push(nk);
      }
    }
    return null;
  }
};

function rand(n: number) {
  return Math.floor(Math.random() * n);
}

export default turn;
