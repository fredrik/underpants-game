// Colour terminal picture of one replay frame, for watching a match live.
// Works from the replay data alone (the `start` header and a `frame`), so a
// viewer needs nothing but the stream.
//
// Layout: one text column per tile and two tiles per text line, using the
// upper half block (fg = upper tile, bg = lower tile). A terminal cell is
// about twice as tall as it is wide, so each tile comes out square and a
// 48x48 board takes 48 columns by 24 lines. With 3 header lines and a legend
// a frame is 28 lines and under 80 columns wide.
//
// Colour depth follows COLORTERM (24-bit if "truecolor"/"24bit", else the
// 256-colour palette). NO_COLOR gives a plain ASCII board.

import type { Frame, ReplayHeader } from "./runner.ts";

export type ColourMode = "truecolor" | "256" | "none";

export interface FrameOptions {
  /** Stashes per turn so far (`frame.stashes` of each frame received), for
   * the sparklines. Omit to draw none. */
  history?: number[][];
  /** Override the colour depth detected from the environment. */
  mode?: ColourMode;
}

// ---- palette (0xRRGGBB) ----

const CLANS = [
  { gnome: 0x4aa8ff, carrying: 0xc4e6ff, burrow: 0x1b4f8f, name: "blue" },
  { gnome: 0xff9a2e, carrying: 0xffe2b0, burrow: 0x8f4a12, name: "amber" },
  { gnome: 0x6ee07a, carrying: 0xd2f7c8, burrow: 0x26702e, name: "green" },
  { gnome: 0xd47cff, carrying: 0xf0d2ff, burrow: 0x5e2a85, name: "violet" },
];
const FLOOR = 0x232b22;
const WALL = 0x5a5f72;
const PANTS_LOW = 0x7a2d5e;
const PANTS_HIGH = 0xff6fc8;
const DIM = 0x8a8f99;
const TEXT = 0xd8dbe2;

const BLOCK = "▀"; // upper half block
const SPARKS = "▁▂▃▄▅▆▇█";
const ESC = "\x1b[";
const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const EMPTY = -1; // no tile (odd height, bottom half of the last line)

/** Colour depth from NO_COLOR and COLORTERM. Without env permission it
 * assumes a truecolor terminal rather than prompting. */
export function detectMode(): ColourMode {
  const get = (name: string): string | undefined => {
    try {
      const { state } = Deno.permissions.querySync({ name: "env", variable: name });
      return state === "granted" ? Deno.env.get(name) : undefined;
    } catch {
      return undefined;
    }
  };
  if (get("NO_COLOR")) return "none";
  const ct = get("COLORTERM");
  if (ct === undefined) return "truecolor";
  return ["truecolor", "24bit"].includes(ct.toLowerCase()) ? "truecolor" : "256";
}

/** Full frame (header, board, legend) as one string with ANSI colours. */
export function renderFrame(
  header: ReplayHeader,
  frame: Frame,
  opts: FrameOptions = {},
): string {
  const mode = opts.mode ?? detectMode();
  const names = clanNames(header.clans);
  if (mode === "none") return plainFrame(header, frame, names);
  const c = mode === "truecolor" ? trueColour : colour256;
  const out: string[] = [];
  top(header, frame, names, opts.history, c, out);
  board(header, frame, c, out);
  legend(header.clans.length, c, out);
  return out.join("\n");
}

// ---- colour escapes ----

interface Painter {
  fg(rgb: number): string;
  bg(rgb: number): string;
}

const trueColour: Painter = {
  fg: (v) => `${ESC}38;2;${v >> 16};${(v >> 8) & 255};${v & 255}m`,
  bg: (v) => `${ESC}48;2;${v >> 16};${(v >> 8) & 255};${v & 255}m`,
};

const colour256: Painter = {
  fg: (v) => `${ESC}38;5;${to256(v)}m`,
  bg: (v) => `${ESC}48;5;${to256(v)}m`,
};

const cache256 = new Map<number, number>();

/** Nearest xterm-256 colour: the 6x6x6 cube or the grey ramp. */
function to256(v: number): number {
  const hit = cache256.get(v);
  if (hit !== undefined) return hit;
  const r = v >> 16, g = (v >> 8) & 255, b = v & 255;
  const steps = [0, 95, 135, 175, 215, 255];
  const idx = (c: number) => (c < 48 ? 0 : c < 115 ? 1 : Math.floor((c - 35) / 40));
  const ri = idx(r), gi = idx(g), bi = idx(b);
  const dist = (x: number, y: number, z: number) => (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
  const greyIdx = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
  const grey = 8 + greyIdx * 10;
  const result = dist(grey, grey, grey) < dist(steps[ri], steps[gi], steps[bi])
    ? 232 + greyIdx
    : 16 + 36 * ri + 6 * gi + bi;
  cache256.set(v, result);
  return result;
}

function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t) << s;
  return ch(16) | ch(8) | ch(0);
}

function shade(v: number, d: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, ((v >> s) & 255) + d)) << s;
  return ch(16) | ch(8) | ch(0);
}

// ---- board ----

/** Floor and wall colours never change during a game, so work them out once
 * per header object. */
const terrainCache = new WeakMap<ReplayHeader, Int32Array>();

function terrain(header: ReplayHeader): Int32Array {
  const hit = terrainCache.get(header);
  if (hit) return hit;
  const { width, height, walls } = header;
  const isWall = (x: number, y: number) => walls[y]?.[x] === "#";
  const px = new Int32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const h = hash(x, y);
      if (isWall(x, y)) {
        // Stone: a little noise, lighter where the tile above is open.
        const lit = y > 0 && !isWall(x, y - 1) ? 14 : 0;
        px[y * width + x] = shade(WALL, (h % 13) - 6 + lit);
      } else {
        // Moss and earth: mostly flat, with the odd darker or greener speck.
        const n = h % 100;
        px[y * width + x] = n < 8
          ? shade(FLOOR, -6)
          : n < 14
          ? mix(FLOOR, 0x2f4a2a, 0.7)
          : shade(FLOOR, ((h >> 8) % 5) - 2);
      }
    }
  }
  terrainCache.set(header, px);
  return px;
}

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function pantsColour(n: number): number {
  // 1 pair is a faint smudge, 6+ is full pink.
  return mix(PANTS_LOW, PANTS_HIGH, Math.min(1, (n - 1) / 5));
}

function clanColour(clan: number) {
  return CLANS[clan % CLANS.length];
}

function board(header: ReplayHeader, frame: Frame, c: Painter, out: string[]) {
  const { width, height } = header;
  const px = Int32Array.from(terrain(header));
  for (const [x, y, n] of frame.underpants) px[y * width + x] = pantsColour(n);
  header.burrows.forEach((b, clan) => px[b.y * width + b.x] = clanColour(clan).burrow);
  for (const [, clan, x, y, carrying] of frame.gnomes) {
    const k = clanColour(clan);
    px[y * width + x] = carrying ? k.carrying : k.gnome;
  }

  for (let y = 0; y < height; y += 2) {
    let line = "";
    let fg = EMPTY - 1, bg = EMPTY - 1; // nothing emitted yet
    for (let x = 0; x < width; x++) {
      const upper = px[y * width + x];
      const lower = y + 1 < height ? px[(y + 1) * width + x] : EMPTY;
      if (upper !== fg) {
        line += c.fg(upper);
        fg = upper;
      }
      if (lower !== bg) {
        line += lower === EMPTY ? `${ESC}49m` : c.bg(lower);
        bg = lower;
      }
      line += BLOCK;
    }
    out.push(line + RESET);
  }
}

// ---- header and legend ----

function clanNames(clans: string[]): string[] {
  return clans.map((raw, c) => {
    const base = (raw ?? "").split(/[\\/]/).pop()!.replace(/\.[jt]sx?$/, "");
    if (!base) return clanColour(c).name;
    return base.length > 16 ? base.slice(0, 15) + "…" : base;
  });
}

function gnomeCounts(frame: Frame, clans: number): number[] {
  const n = Array(clans).fill(0);
  for (const g of frame.gnomes) n[g[1]]++;
  return n;
}

const SPARK_LEN = 24;

function top(
  header: ReplayHeader,
  frame: Frame,
  names: string[],
  history: number[][] | undefined,
  c: Painter,
  out: string[],
) {
  const total = header.config.turns;
  const barLen = 24;
  const frac = Math.min(1, frame.turn / Math.max(1, total));
  const done = Math.round(frac * barLen);
  out.push(
    `${c.fg(PANTS_HIGH)}${BOLD}Underpants${RESET}  ${c.fg(TEXT)}turn ` +
      `${String(frame.turn).padStart(String(total).length)}/${total}${RESET}  ` +
      `${c.fg(PANTS_HIGH)}${"━".repeat(done)}${c.fg(0x3a3f4a)}` +
      `${"━".repeat(barLen - done)}${RESET} ` +
      `${c.fg(DIM)}${String(Math.round(frac * 100)).padStart(3)}%${RESET}`,
  );

  // Sparklines share one scale so the clans can be compared.
  const recent = (history ?? []).slice(-SPARK_LEN);
  let max = 1;
  for (const s of recent) for (const v of s) if (v > max) max = v;
  const counts = gnomeCounts(frame, names.length);
  const nameW = Math.max(...names.map((n) => n.length));
  names.forEach((name, clan) => {
    const k = clanColour(clan);
    const spark = recent
      .map((s) => SPARKS[Math.min(7, Math.floor(((s[clan] ?? 0) / max) * 8))])
      .join("");
    out.push(
      `${c.fg(k.gnome)}● ${BOLD}${name.padEnd(nameW)}${RESET}  ` +
        `${c.fg(TEXT)}stash ${c.fg(k.gnome)}${BOLD}` +
        `${String(frame.stashes[clan] ?? 0).padStart(3)}${RESET}  ` +
        `${c.fg(TEXT)}gnomes ${String(counts[clan]).padStart(2)}${RESET}  ` +
        `${c.fg(k.carrying)}${spark}${RESET}`,
    );
  });
}

function legend(clans: number, c: Painter, out: string[]) {
  const sw = (v: number) => `${c.fg(v)}█${RESET}`;
  const label = (s: string) => `${c.fg(DIM)} ${s} ${RESET}`;
  const k0 = clanColour(0);
  let gnomes = "";
  for (let i = 0; i < clans; i++) gnomes += sw(clanColour(i).gnome);
  out.push(
    gnomes + label("gnome") + sw(k0.carrying) + label("carrying") + sw(k0.burrow) +
      label("burrow") + sw(pantsColour(1)) + sw(pantsColour(6)) + label("underpants") +
      sw(WALL) + `${c.fg(DIM)} wall${RESET}`,
  );
}

// ---- plain fallback ----

/** Same symbols as `render` in game.ts: digits are burrows, lowercase letters
 * gnomes, uppercase letters gnomes carrying, `*` underpants. */
function plainFrame(header: ReplayHeader, frame: Frame, names: string[]): string {
  const rows = header.walls.map((r) => [...r]);
  for (const [x, y] of frame.underpants) rows[y][x] = "*";
  header.burrows.forEach((b, clan) => rows[b.y][b.x] = String(clan));
  for (const [, clan, x, y, carrying] of frame.gnomes) {
    const ch = String.fromCharCode(97 + clan);
    rows[y][x] = carrying ? ch.toUpperCase() : ch;
  }
  const counts = gnomeCounts(frame, names.length);
  const head = `turn ${frame.turn}/${header.config.turns}   ` +
    names.map((n, c) =>
      `${String.fromCharCode(97 + c)} ${n}: ${frame.stashes[c]} (${counts[c]} gnomes)`
    ).join("   ");
  return `${head}\n${rows.map((r) => r.join("")).join("\n")}`;
}
