// Starter colony: gathers food and does nothing else well.
import type { Dir, Orders, Pos, State } from "../types.ts";

const STEPS: [Dir, number, number][] = [["N", 0, -1], ["E", 1, 0], ["S", 0, 1], ["W", -1, 0]];

// Memory between turns: walls seen so far, and each ant's wander direction.
const walls = new Set<number>();
const heading = new Map<number, number>();

export default function turn(s: State): Orders {
  const n = s.size;
  const key = (x: number, y: number) => y * n + x;
  for (const w of s.walls) walls.add(key(w.x, w.y));
  const blocked = (x: number, y: number) =>
    walls.has(key(x, y)) || (x === s.nest.x && y === s.nest.y) || s.nests.some((p) => p.x === x && p.y === y);

  // Distance from a set of goal tiles over known terrain (unknown counts as open).
  const field = (goals: Pos[]) => {
    const dist = new Int32Array(n * n).fill(-1);
    const queue: number[] = [];
    for (const g of goals) {
      if (dist[key(g.x, g.y)] < 0) {
        dist[key(g.x, g.y)] = 0;
        queue.push(key(g.x, g.y));
      }
    }
    for (let q = 0; q < queue.length; q++) {
      const x = queue[q] % n;
      const y = Math.floor(queue[q] / n);
      for (const [, dx, dy] of STEPS) {
        const i = key(x + dx, y + dy);
        if (x + dx < 0 || y + dy < 0 || x + dx >= n || y + dy >= n) continue;
        if (dist[i] >= 0 || blocked(x + dx, y + dy)) continue;
        dist[i] = dist[queue[q]] + 1;
        queue.push(i);
      }
    }
    return dist;
  };

  const homeGoals: Pos[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) if (dx || dy) homeGoals.push({ x: s.nest.x + dx, y: s.nest.y + dy });
  }
  const toHome = field(homeGoals.filter((p) => !blocked(p.x, p.y)));
  const toFood = field(s.food);

  const taken = new Set<number>(s.ants.map((a) => key(a.x, a.y)));
  const moves: Record<number, Dir> = {};

  for (const a of s.ants) {
    const dist = a.carrying ? toHome : toFood;
    let options = STEPS.filter(([, dx, dy]) => !blocked(a.x + dx, a.y + dy));
    if (dist[key(a.x, a.y)] > 0) {
      // walk downhill
      options = options
        .filter(([, dx, dy]) => dist[key(a.x + dx, a.y + dy)] >= 0)
        .sort((p, q) => dist[key(a.x + p[1], a.y + p[2])] - dist[key(a.x + q[1], a.y + q[2])]);
    } else if (dist[key(a.x, a.y)] < 0) {
      // nothing to go for: wander in a persistent direction
      const h = heading.get(a.id) ?? Math.floor(Math.random() * 4);
      options.sort((p) => (p === STEPS[h] ? -1 : 0));
      if (options[0] !== STEPS[h] || Math.random() < 0.05) heading.set(a.id, Math.floor(Math.random() * 4));
    } else {
      continue; // on the goal already
    }
    for (const [d, dx, dy] of options) {
      const t = key(a.x + dx, a.y + dy);
      if (taken.has(t)) continue;
      taken.delete(key(a.x, a.y));
      taken.add(t);
      moves[a.id] = d;
      break;
    }
  }

  return { moves, hatch: s.stock[s.me] >= 6 && s.turn < s.turns - 50 };
}
