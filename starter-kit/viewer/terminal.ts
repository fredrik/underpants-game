// One game frame as text for a terminal: a panel with each clan's figures,
// the map with gnomes and underpants on it, and a legend.
//
// The map uses the upper half block: fg is the upper tile, bg the lower one.
// A terminal cell is about twice as tall as it is wide, so each tile comes out
// square and a 48 x 48 map takes 48 columns by 24 lines. The whole frame is
// 7 + 24 + 1 = 32 lines and at most 80 columns. A game with giant underpants
// has a second legend line, so 33.
//
// Plain mode has no escape codes at all. It draws one character per tile, so
// a 48 x 48 map is 48 lines and the frame 56 lines (57 with giant underpants),
// still at most 80 columns.

import { DEFAULT_CONFIG } from "../engine/config.ts";
import type { Frame, GameMap } from "../engine/types.ts";

export type ColorMode = "truecolor" | "256" | "plain";

/** What stays the same through a game. */
export type GameInfo = {
  map: GameMap;
  /** Team names, by clan. */
  teams: string[];
  /** How many turns the game lasts. */
  turns: number;
  /** Stashes of earlier frames, by frame then clan, for the sparklines. */
  history?: number[][];
  /** A gnome's full HP, for the panel's HP column. Defaults to the rules' value. */
  maxHp?: number;
  /** The game has giant underpants, which adds them to the legend. */
  giants?: boolean;
};

/** Widest a frame gets, in columns, in any mode, for maps up to 80 tiles across. */
export const MAX_WIDTH = 80;

/** Picks a colour mode from the environment (COLORTERM, NO_COLOR, TERM), given as a plain object so it can be tested. */
export function colorMode(env: Record<string, string | undefined>): ColorMode {
  // no-color.org: any non-empty value turns colour off.
  if (env.NO_COLOR) return "plain";
  const term = (env.TERM ?? "").toLowerCase();
  if (term === "dumb") return "plain";
  const ct = (env.COLORTERM ?? "").toLowerCase();
  if (ct === "truecolor" || ct === "24bit") return "truecolor";
  // Most terminals that do not say otherwise still take the 256-colour palette,
  // and it degrades better than assuming 24-bit.
  return "256";
}

/** One frame of a game as text for a terminal: the map, the gnomes and underpants on it, and a panel with each clan's figures. */
export function renderFrame(game: GameInfo, frame: Frame, mode: ColorMode): string {
  const p = painters[mode];
  const out: string[] = [];
  panel(game, frame, p, out);
  if (mode === "plain") plainMap(game.map, frame, out);
  else blockMap(game.map, frame, p, out);
  out.push(legend(game.teams.length, p));
  if (game.giants) out.push(giantLegend(game.teams.length, p));
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Palette (0xRRGGBB)
// ---------------------------------------------------------------------------

// The clan colours are taken from the Okabe-Ito set, which is built to stay
// apart for the common kinds of colour blindness, lightened where needed to
// stand out on a dark terminal. They differ in lightness as well as hue:
// yellow is lightest, then sky blue and orange, then green.
const CLANS = [
  { name: "blue", gnome: 0x56b4e9, letter: "a" },
  { name: "orange", gnome: 0xe69f00, letter: "b" },
  { name: "green", gnome: 0x1fbf8f, letter: "c" },
  { name: "yellow", gnome: 0xf0e442, letter: "d" },
];
// A carrying gnome is a pale tint of its clan colour; a burrow a dark shade.
const carrying = (clan: number) => mix(clanOf(clan).gnome, 0xffffff, 0.6);
const burrow = (clan: number) => mix(clanOf(clan).gnome, 0x000000, 0.5);

// Neutral, so that no clan colour blends into the ground.
const FLOOR = 0x25231f;
const WALL = 0x5a5f72;
// Pink is the one hue no clan uses: underpants stand apart from every gnome.
const PANTS_LOW = 0x6a2a55;
const PANTS_HIGH = 0xff6fc8;
// Giant underpants are violet, apart from the pink of ordinary underpants and
// from every clan. Their carrier is its clan's colour half way to violet.
const GIANT = 0xb05cff;
const giantCarrier = (clan: number) => mix(clanOf(clan).gnome, GIANT, 0.55);
const HIT = 0xff2a2a;
const KNOCKOUT = 0xffffff;
const DIM = 0x8a8f99;
const TEXT = 0xd8dbe2;
const TRACK = 0x3a3f4a;

/** 1 underpants is a faint smudge, 6 or more full pink. */
const pantsColour = (underpants: number) =>
  mix(PANTS_LOW, PANTS_HIGH, Math.min(1, (underpants - 1) / 5));

const clanOf = (clan: number) => CLANS[clan % CLANS.length];

function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t) << s;
  return ch(16) | ch(8) | ch(0);
}

function shade(v: number, d: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, ((v >> s) & 255) + d)) << s;
  return ch(16) | ch(8) | ch(0);
}

// ---------------------------------------------------------------------------
// Escape codes
// ---------------------------------------------------------------------------

const ESC = "\x1b[";

type Painter = {
  fg(rgb: number): string;
  bg(rgb: number): string;
  /** Background off, for the empty half of the last line of an odd-sized map. */
  noBg: string;
  bold: string;
  reset: string;
};

const rgb = (v: number) => `${v >> 16};${(v >> 8) & 255};${v & 255}`;

const painters: Record<ColorMode, Painter> = {
  truecolor: {
    fg: (v) => `${ESC}38;2;${rgb(v)}m`,
    bg: (v) => `${ESC}48;2;${rgb(v)}m`,
    noBg: `${ESC}49m`,
    bold: `${ESC}1m`,
    reset: `${ESC}0m`,
  },
  "256": {
    fg: (v) => `${ESC}38;5;${to256(v)}m`,
    bg: (v) => `${ESC}48;5;${to256(v)}m`,
    noBg: `${ESC}49m`,
    bold: `${ESC}1m`,
    reset: `${ESC}0m`,
  },
  plain: { fg: () => "", bg: () => "", noBg: "", bold: "", reset: "" },
};

const cache256 = new Map<number, number>();

/** Nearest xterm-256 colour: the 6 x 6 x 6 cube or the grey ramp. */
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

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

const NAME_W = 14;
const SPARK_LEN = 24;
const SPARKS = "▁▂▃▄▅▆▇█";
const BAR_LEN = 24;

function panel(game: GameInfo, frame: Frame, p: Painter, out: string[]) {
  const plain = p === painters.plain;
  const clans = game.teams.length;
  const maxHp = game.maxHp ?? DEFAULT_CONFIG.maxHp;

  const frac = Math.min(1, frame.turn / Math.max(1, game.turns));
  const done = Math.round(frac * BAR_LEN);
  out.push(
    `${p.fg(PANTS_HIGH)}${p.bold}Underpants${p.reset}  ${p.fg(TEXT)}turn ` +
      `${String(frame.turn).padStart(String(game.turns).length)}/${game.turns}${p.reset}  ` +
      `${p.fg(PANTS_HIGH)}${"━".repeat(done)}${p.fg(TRACK)}` +
      `${(plain ? "─" : "━").repeat(BAR_LEN - done)}${p.reset} ` +
      `${p.fg(DIM)}${String(Math.round(frac * 100)).padStart(3)}%${p.reset}`,
  );

  out.push(
    `${p.fg(DIM)}  ${"clan".padEnd(NAME_W)}  stash  awake  asleep     hp  carry` +
      (game.history ? "  stash over time" : "") + p.reset,
  );

  // The sparklines share one scale so the clans can be compared. It runs from
  // the lowest to the highest stash in view rather than from 0, so that a
  // stash of 30 going to 31 still shows.
  const series = game.history ? [...game.history, frame.stashes].slice(-SPARK_LEN) : [];
  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const v of s) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  const level = (v: number) => hi > lo ? Math.min(7, Math.floor(((v - lo) / (hi - lo)) * 8)) : 0;

  for (let clan = 0; clan < clans; clan++) {
    const own = frame.gnomes.filter((g) => g.clan === clan);
    const asleep = frame.sleeping.filter((g) => g.clan === clan).length;
    const hp = own.reduce((sum, g) => sum + g.hp, 0);
    const carried = own.filter((g) => g.carrying).length;
    const k = clanOf(clan);
    const mark = plain ? k.letter : "●";
    const spark = series.map((s) => SPARKS[level(s[clan] ?? 0)]).join("");
    out.push(
      `${p.fg(k.gnome)}${mark} ${p.bold}${fit(game.teams[clan], k.name)}${p.reset}  ` +
        `${p.fg(k.gnome)}${p.bold}${num(frame.stashes[clan] ?? 0, 5)}${p.reset}  ` +
        `${p.fg(TEXT)}${num(own.length, 5)}  ${num(asleep, 6)}  ` +
        `${`${hp}/${own.length * maxHp}`.padStart(5)}  ${num(carried, 5)}${p.reset}` +
        (spark ? `  ${p.fg(carrying(clan))}${spark}${p.reset}` : ""),
    );
  }

  out.push(eventLine(frame, p));
}

function fit(name: string | undefined, fallback: string): string {
  const s = name || fallback;
  return (s.length > NAME_W ? s.slice(0, NAME_W - 1) + "…" : s).padEnd(NAME_W);
}

const num = (n: number, w: number) => String(n).padStart(w);

/** This turn's events, counted, so a fight shows even where it is hard to see on the map. */
function eventLine(frame: Frame, p: Painter): string {
  if (frame.turn === 0) return `${p.fg(DIM)}the start${p.reset}`;
  const count = (type: string) => frame.events.filter((e) => e.type === type).length;
  const delivered = (giant: boolean) =>
    frame.events.filter((e) => e.type === "deliver" && (e.giant !== undefined) === giant).length;
  const parts = [
    [count("hit"), "hit", "hits", HIT],
    [count("knockout"), "knockout", "knockouts", KNOCKOUT],
    [delivered(false), "underpants delivered", "underpants delivered", TEXT],
    [delivered(true), "giant underpants delivered", "giant underpants delivered", GIANT],
    [count("recruit"), "recruit", "recruits", TEXT],
    [count("wake"), "wake", "wakes", TEXT],
    [count("laundry"), "basket of laundry", "baskets of laundry", TEXT],
    [count("giant"), "giant underpants appeared", "giant underpants appeared", GIANT],
  ] as const;
  const shown = parts.filter(([n]) => n > 0)
    .map(([n, one, many, colour]) => `${p.fg(colour)}${n} ${n === 1 ? one : many}${p.reset}`);
  return `${p.fg(DIM)}turn ${frame.turn}:${p.reset} ` +
    (shown.length ? shown.join(`${p.fg(DIM)},${p.reset} `) : `${p.fg(DIM)}quiet${p.reset}`);
}

function legend(clans: number, p: Painter): string {
  if (p === painters.plain) {
    const last = clanOf(Math.max(1, clans) - 1).letter;
    return `a-${last} gnome  A-${last.toUpperCase()} carrying  0-${clans - 1} burrow  ` +
      `* @ underpants (@ 3+)  X knockout  # wall`;
  }
  const sw = (v: number) => `${p.fg(v)}█${p.reset}`;
  const label = (s: string) => `${p.fg(DIM)} ${s}  ${p.reset}`;
  let gnomes = "", carriers = "", burrows = "";
  for (let c = 0; c < clans; c++) {
    gnomes += sw(clanOf(c).gnome);
    carriers += sw(carrying(c));
    burrows += sw(burrow(c));
  }
  return gnomes + label("gnome") + carriers + label("carrying") + burrows + label("burrow") +
    sw(pantsColour(1)) + sw(pantsColour(6)) + label("underpants") + sw(HIT) + label("hit") +
    sw(KNOCKOUT) + label("knockout").trimEnd();
}

/** The plain map's mark for a gnome carrying giant underpants, by clan: a Greek a to d. */
const GIANT_CARRIERS = "αβγδ";
const giantMark = (clan: number) => GIANT_CARRIERS[clan % GIANT_CARRIERS.length];

/** The second legend line, for a game with giant underpants. */
function giantLegend(clans: number, p: Painter): string {
  if (p === painters.plain) {
    return `U giant underpants  ${giantMark(0)}-${giantMark(Math.max(1, clans) - 1)} ` +
      `carrying giant underpants`;
  }
  const sw = (v: number) => `${p.fg(v)}█${p.reset}`;
  let carriers = "";
  for (let c = 0; c < clans; c++) carriers += sw(giantCarrier(c));
  return `${sw(GIANT)}${p.fg(DIM)} giant underpants  ${p.reset}${carriers}` +
    `${p.fg(DIM)} carrying giant underpants${p.reset}`;
}

// ---------------------------------------------------------------------------
// Map
// ---------------------------------------------------------------------------

/** Walls and ground never change during a game, so they are worked out once per map. */
const terrainCache = new WeakMap<GameMap, Int32Array>();

function terrain(map: GameMap): Int32Array {
  const hit = terrainCache.get(map);
  if (hit) return hit;
  const { size, rows } = map;
  const isWall = (x: number, y: number) => rows[y]?.[x] === "#";
  const px = new Int32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Fixed noise per tile, so the ground has texture but does not flicker.
      const h = hash(x, y);
      if (isWall(x, y)) {
        // Stone, lighter where the tile above is open, as if lit from the north.
        const lit = y > 0 && !isWall(x, y - 1) ? 14 : 0;
        px[y * size + x] = shade(WALL, (h % 13) - 6 + lit);
      } else {
        px[y * size + x] = shade(FLOOR, (h % 100) < 8 ? -6 : ((h >> 8) % 5) - 2);
      }
    }
  }
  terrainCache.set(map, px);
  return px;
}

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Giant underpants lying on the ground. Carried ones show as their carrier. Frames from before them have none. */
const onGround = (frame: Frame) => (frame.giants ?? []).filter((g) => g.carrier === null);

/** Tiles where a gnome was knocked out this turn, and gnomes that were hit and are still up. */
function flashes(frame: Frame) {
  const knockouts = frame.events.flatMap((e) => e.type === "knockout" ? [e] : []);
  const hit = new Set(
    frame.events.flatMap((e) => e.type === "hit" ? [`${e.clan}:${e.id}`] : []),
  );
  return { knockouts, hit: (clan: number, id: number) => hit.has(`${clan}:${id}`) };
}

// Drawing order, last on top: ground, underpants, giant underpants on the
// ground, burrows, knockout flashes, gnomes. A gnome can stand on a knockout tile only if it arrived there after
// the knockout, so it goes on top. A hit gnome flashes red for one frame; its
// clan shows again the next frame.

function blockMap(map: GameMap, frame: Frame, p: Painter, out: string[]) {
  const { size } = map;
  const px = Int32Array.from(terrain(map));
  const { knockouts, hit } = flashes(frame);
  for (const u of frame.underpants) px[u.y * size + u.x] = pantsColour(u.underpants);
  for (const g of onGround(frame)) px[g.y * size + g.x] = GIANT;
  map.burrows.forEach((b, clan) => px[b.y * size + b.x] = burrow(clan));
  for (const k of knockouts) px[k.y * size + k.x] = KNOCKOUT;
  for (const g of frame.gnomes) {
    px[g.y * size + g.x] = hit(g.clan, g.id)
      ? HIT
      : g.giant
      ? giantCarrier(g.clan)
      : g.carrying
      ? carrying(g.clan)
      : clanOf(g.clan).gnome;
  }

  const EMPTY = -1;
  for (let y = 0; y < size; y += 2) {
    let line = "";
    let fg = -2, bg = -2; // nothing emitted yet
    for (let x = 0; x < size; x++) {
      const upper = px[y * size + x];
      const lower = y + 1 < size ? px[(y + 1) * size + x] : EMPTY;
      if (upper !== fg) {
        line += p.fg(upper);
        fg = upper;
      }
      if (lower !== bg) {
        line += lower === EMPTY ? p.noBg : p.bg(lower);
        bg = lower;
      }
      line += "▀";
    }
    out.push(line + p.reset);
  }
}

function plainMap(map: GameMap, frame: Frame, out: string[]) {
  const rows = map.rows.map((r) => [...r]);
  const { knockouts } = flashes(frame);
  for (const u of frame.underpants) rows[u.y][u.x] = u.underpants >= 3 ? "@" : "*";
  for (const g of onGround(frame)) rows[g.y][g.x] = "U";
  map.burrows.forEach((b, clan) => rows[b.y][b.x] = String(clan));
  for (const k of knockouts) rows[k.y][k.x] = "X";
  for (const g of frame.gnomes) {
    const ch = clanOf(g.clan).letter;
    rows[g.y][g.x] = g.giant ? giantMark(g.clan) : g.carrying ? ch.toUpperCase() : ch;
  }
  for (const r of rows) out.push(r.join(""));
}
