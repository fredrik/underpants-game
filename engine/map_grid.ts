// Graph checks on a square grid of walkable tiles, shared by the map generator and its validator.
//
// A grid is `walk[y * size + x] === 1` for a tile a gnome can step onto: open and not a burrow.
// Movement is four-way, so "connected" always means through north, east, south and west steps.

/** Calls `visit` with the index of each tile one step from tile `i`, inside the map. */
function forSteps(i: number, size: number, visit: (j: number) => void): void {
  const x = i % size;
  if (i >= size) visit(i - size);
  if (x < size - 1) visit(i + 1);
  if (i < size * (size - 1)) visit(i + size);
  if (x > 0) visit(i - 1);
}

export type Components = {
  /** The component of each walkable tile, from 0; -1 for a tile that is not walkable. */
  label: Int32Array;
  /** The number of tiles in each component. */
  sizes: number[];
};

/** The connected areas of walkable tiles. */
export function components(size: number, walk: Uint8Array): Components {
  const label = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  const sizes: number[] = [];
  for (let start = 0; start < walk.length; start++) {
    if (!walk[start] || label[start] !== -1) continue;
    const id = sizes.length;
    let head = 0, tail = 0;
    queue[tail++] = start;
    label[start] = id;
    while (head < tail) {
      forSteps(queue[head++], size, (j) => {
        if (walk[j] && label[j] === -1) {
          label[j] = id;
          queue[tail++] = j;
        }
      });
    }
    sizes.push(tail);
  }
  return { label, sizes };
}

/** Walkable tiles that are not part of any 2 × 2 block of walkable tiles. */
export function narrowTiles(size: number, walk: Uint8Array): number[] {
  const inBlock = new Uint8Array(size * size);
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const i = y * size + x;
      if (walk[i] && walk[i + 1] && walk[i + size] && walk[i + size + 1]) {
        inBlock[i] =
          inBlock[i + 1] =
          inBlock[i + size] =
          inBlock[i + size + 1] =
            1;
      }
    }
  }
  const narrow: number[] = [];
  for (let i = 0; i < walk.length; i++) if (walk[i] && !inBlock[i]) narrow.push(i);
  return narrow;
}

/** Walkable tiles whose blocking would split the area they are in. */
export function cutTiles(size: number, walk: Uint8Array): number[] {
  // Tarjan's articulation points, without recursion so large maps cannot overflow the stack.
  const n = size * size;
  const order = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const parent = new Int32Array(n).fill(-1);
  const nextStep = new Uint8Array(n);
  const stack = new Int32Array(n);
  const isCut = new Uint8Array(n);
  const steps = [-size, 1, size, -1];
  let counter = 0;
  for (let root = 0; root < n; root++) {
    if (!walk[root] || order[root] !== -1) continue;
    let rootChildren = 0;
    let top = 0;
    stack[top++] = root;
    order[root] = low[root] = counter++;
    while (top > 0) {
      const v = stack[top - 1];
      if (nextStep[v] < 4) {
        const k = nextStep[v]++;
        const x = v % size;
        if ((k === 1 && x === size - 1) || (k === 3 && x === 0)) continue;
        const w = v + steps[k];
        if (w < 0 || w >= n || !walk[w]) continue;
        if (order[w] === -1) {
          parent[w] = v;
          order[w] = low[w] = counter++;
          if (v === root) rootChildren++;
          stack[top++] = w;
        } else if (w !== parent[v]) {
          low[v] = Math.min(low[v], order[w]);
        }
      } else {
        top--;
        const p = parent[v];
        if (p !== -1) {
          low[p] = Math.min(low[p], low[v]);
          if (p !== root && low[v] >= order[p]) isCut[p] = 1;
        }
      }
    }
    if (rootChildren > 1) isCut[root] = 1;
  }
  const cuts: number[] = [];
  for (let i = 0; i < n; i++) if (isCut[i]) cuts.push(i);
  return cuts;
}

/** A 2 × 2 square whose blocking splits the area around it. */
export type CutSquare = {
  /** The square's north-west tile. */
  x: number;
  y: number;
  /** The pieces the area falls into with the square blocked, largest first, as tile indices. */
  parts: number[][];
};

/**
 * Every 2 × 2 square whose blocking splits the area it is in.
 *
 * A passage two tiles wide can be closed by a square, so this finds every area that hangs off
 * the rest of the map by a single passage. Areas that were apart already are not counted.
 */
export function cutSquares(size: number, walk: Uint8Array, comps: Components): CutSquare[] {
  const n = size * size;
  const seen = new Int32Array(n);
  const queue = new Int32Array(n);
  let stamp = 0;
  const found: CutSquare[] = [];

  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const i = y * size + x;
      const square = [i, i + 1, i + size, i + size + 1];
      if (!square.some((t) => walk[t])) continue;

      // The walkable tiles just outside the square, grouped by the area they were in.
      const groups = new Map<number, number[]>();
      for (const t of square) {
        forSteps(t, size, (j) => {
          if (!walk[j] || square.includes(j)) return;
          const group = groups.get(comps.label[j]) ?? [];
          if (!group.includes(j)) group.push(j);
          groups.set(comps.label[j], group);
        });
      }

      for (const group of groups.values()) {
        if (group.length < 2) continue;
        // A search from one tile with the square blocked, the square itself marked as seen.
        // With `until`, it stops as soon as every tile of the group is met, which is usually
        // close by; it returns null then.
        const flood = (start: number, until: number[] | null): number[] | null => {
          const part: number[] = [];
          let head = 0, tail = 0;
          queue[tail++] = start;
          seen[start] = stamp;
          while (head < tail) {
            const v = queue[head++];
            part.push(v);
            forSteps(v, size, (j) => {
              if (walk[j] && seen[j] !== stamp) {
                seen[j] = stamp;
                queue[tail++] = j;
              }
            });
            if (until && until.every((g) => seen[g] === stamp)) return null;
          }
          return part;
        };
        stamp++;
        for (const t of square) seen[t] = stamp;
        if (flood(group[0], group) === null) continue;

        stamp++;
        for (const t of square) seen[t] = stamp;
        const parts: number[][] = [];
        for (const g of group) if (seen[g] !== stamp) parts.push(flood(g, null)!);
        parts.sort((a, b) => b.length - a.length);
        found.push({ x, y, parts });
      }
    }
  }
  return found;
}
