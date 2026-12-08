// Starter clan: gathers underpants and does nothing else well.
import type { ClanView, Dir, Orders, Pos } from "../engine.ts";

const DIRS: [Dir, number, number][] = [["N", 0, -1], ["E", 1, 0], ["S", 0, 1], ["W", -1, 0]];

// `raiders`: how many gnomes go for the enemy stash instead (used by raider.ts).
export default function createClan(opts: { raiders?: number } = {}) {
  const walls = new Set<string>(); // remembered across turns
  const visited = new Set<string>();
  const key = (x: number, y: number) => `${x},${y}`;

  return (v: ClanView): Orders => {
    for (const w of v.walls) walls.add(key(w.x, w.y));
    for (const p of v.seen) visited.add(key(p.x, p.y));
    const blocked = new Set(walls);
    for (const b of v.burrows) blocked.add(key(b.x, b.y));
    blocked.add(key(v.burrow.x, v.burrow.y));

    // BFS from a gnome to the nearest tile matching `goal`; returns the first step.
    const firstStep = (from: Pos, goal: (x: number, y: number) => boolean, avoid: Set<string>): Dir => {
      const prev = new Map<string, Dir>([[key(from.x, from.y), "stay"]]);
      const queue: Pos[] = [from];
      while (queue.length) {
        const p = queue.shift()!;
        if (goal(p.x, p.y) && (p.x !== from.x || p.y !== from.y)) return prev.get(key(p.x, p.y))!;
        if (goal(p.x, p.y)) return "stay";
        for (const [d, dx, dy] of DIRS) {
          const x = p.x + dx, y = p.y + dy, k = key(x, y);
          if (x < 0 || y < 0 || x >= v.width || y >= v.height) continue;
          if (prev.has(k) || blocked.has(k) || avoid.has(k)) continue;
          prev.set(k, p.x === from.x && p.y === from.y ? d : prev.get(key(p.x, p.y))!);
          queue.push({ x, y });
        }
      }
      return "stay";
    };

    const moves: Record<number, Dir> = {};
    const claimed = new Set<string>();
    const nextHeld = new Set<string>();

    const movingTo = new Map<string, string>(); // planned gnome: from -> to
    const free = (x: number, y: number) =>
      x >= 0 && y >= 0 && x < v.width && y < v.height && !blocked.has(key(x, y)) && !nextHeld.has(key(x, y));

    for (const g of v.gnomes) {
      const others = nextHeld; // route around tiles earlier gnomes have reserved
      let dir: Dir;
      if (g.carrying) {
        const b = v.burrow;
        dir = firstStep(g, (x, y) => Math.abs(x - b.x) + Math.abs(y - b.y) === 1, others);
      } else if (v.gnomes.indexOf(g) < (opts.raiders ?? 0)) {
        // In a 1v1 rotated map, the enemy burrow mirrors ours.
        const e = { x: v.width - 1 - v.burrow.x, y: v.height - 1 - v.burrow.y };
        dir = firstStep(g, (x, y) => Math.abs(x - e.x) + Math.abs(y - e.y) === 1, others);
      } else {
        const pants = new Set(v.underpants.map((u) => key(u.x, u.y)).filter((k) => !claimed.has(k)));
        dir = firstStep(g, (x, y) => pants.has(key(x, y)), others);
        if (dir === "stay" && !pants.has(key(g.x, g.y))) {
          dir = firstStep(g, (x, y) => !visited.has(key(x, y)), others); // explore
        }
        // Claim the pants we're heading for so the next gnome picks another pair.
        const target = v.underpants
          .filter((u) => !claimed.has(key(u.x, u.y)))
          .sort((a, b) => Math.abs(a.x - g.x) + Math.abs(a.y - g.y) - (Math.abs(b.x - g.x) + Math.abs(b.y - g.y)))[0];
        if (target) claimed.add(key(target.x, target.y));
      }
      // Never walk into a reserved tile or head-on into a friend: sidestep at random instead.
      const here = key(g.x, g.y);
      const step = (d: Dir) => DIRS.find(([n]) => n === d) ?? ["stay" as Dir, 0, 0];
      const bad = (d: Dir) => {
        const [, dx, dy] = step(d);
        const k = key(g.x + dx, g.y + dy);
        return !free(g.x + dx, g.y + dy) || movingTo.get(k) === here;
      };
      if (dir !== "stay" && bad(dir)) {
        const alts = DIRS.map(([d]) => d).filter((d) => !bad(d));
        dir = alts.length ? alts[(v.turn * 7 + g.id) % alts.length] : "stay";
      }
      const [, dx, dy] = step(dir);
      const next = key(g.x + dx, g.y + dy);
      nextHeld.add(next);
      movingTo.set(here, next);
      moves[g.id] = dir;
    }

    return { moves, recruit: v.stashes[v.me] >= 9 && v.turn < v.turns - 60 };
  };
}
