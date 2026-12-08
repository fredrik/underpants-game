// A 1v1 map: the top half is written out, the bottom half is its 180° rotation.
// Legend: # wall, . open, 0 burrow (becomes 1 when rotated), u underpants, L laundry spot.
const TOP = `
################################
#..............#...............#
#.0....u.......#.......u.......#
#..............#...............#
#...####....u......####....L...#
#...#..............#...........#
#...#....L.....u...#.....u.....#
#.......#####..........###.....#
#..u.........................u.#
#.......u......L.......#.......#
#####.......######.....#...#####
#.........u........u...#.......#
#...L...#...............u......#
#.......#......###.........L...#
#..u....#..u.......u...........#
#..............#.......####....#
`;

function rotate(top: string): string {
  const rows = top.trim().split("\n");
  const swap: Record<string, string> = { "0": "1", "1": "0" };
  const bottom = rows.map((r) => [...r].reverse().map((c) => swap[c] ?? c).join("")).reverse();
  return [...rows, ...bottom].join("\n");
}

export const DUEL = rotate(TOP);
