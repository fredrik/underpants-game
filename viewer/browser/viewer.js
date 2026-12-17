// deno-lint-ignore-file no-window no-window-prefix -- this runs in a browser, where `window` is the global.
// @ts-check
/// <reference no-default-lib="true" />
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/// <reference lib="esnext" />

// The browser viewer. It reads the game from /events, keeps every frame, and
// plays them back at its own pace. Plain JavaScript, so the page needs no build
// step; the JSDoc types let `deno check viewer/browser/viewer.js` check it
// against the engine's types.

/** @typedef {import("../../engine/types.ts").Pos} Pos */
/** @typedef {import("../../engine/types.ts").Frame} Frame */
/** @typedef {import("../../engine/types.ts").FrameGnome} FrameGnome */
/** @typedef {import("../../engine/types.ts").Giant} Giant */
/** @typedef {import("../../engine/types.ts").GameMap} GameMap */
/** @typedef {import("../../engine/types.ts").Config} Config */
/** The `start` message, as `GameStart` in viewer/stream.ts. @typedef {{ map: GameMap; teams: string[]; clans?: { id: string; name: string }[]; config: Config; kits?: import("./kits.js").KitColours[] }} GameStart */

/**
 * Something drawn over the map for a while after a turn's event. `start` and
 * `dur` are in ms on the page's clock; `frame` is the frame it belongs to.
 * Hits and knockouts leave a faint mark while their frame is on screen.
 * `clan` is the clan it happened to, if any. `giant` is giant underpants
 * appearing, `lift` a gnome picking giant underpants up, and `strain` a
 * carrier of giant underpants that could not move for want of helpers.
 *
 * @typedef {{ kind: "hit"; at: Pos; from: Pos[]; damage: number; clan: number; victimKey: string; attackers: { key: string; at: Pos }[] }
 *   | { kind: "knockout"; at: Pos; from: Pos; clan: number; carrying: boolean; dir: number; variant: number; giant: number | null }
 *   | { kind: "deliver"; at: Pos; to: Pos; clan: number; gnomeKey: string; variant: number; giant: boolean; count: number }
 *   | { kind: "laundry"; at: Pos; underpants: number }
 *   | { kind: "giant"; at: Pos }
 *   | { kind: "lift"; at: Pos; clan: number }
 *   | { kind: "strain"; at: Pos; clan: number }
 *   | { kind: "arrive"; at: Pos; clan: number; recruit: boolean; gnomeKey: string }
 *   | { kind: "heal"; at: Pos; clan: number }} EffectShape
 * @typedef {EffectShape & { start: number; dur: number; frame: number }} Effect
 */

import { IN_VIEW, REMEMBERED, Sight } from "./sight.js";
import { paintKit, seatKit } from "./kits.js";

/**
 * By seat: the accent of the kit each seat wears (see kits.js), for lines and
 * text. Set at the start of a game; the four seat colours until then.
 * @type {string[]}
 */
let clanColors = [0, 1, 2, 3].map((c) => seatKit(c).accent);
const GROUND = "#2a303b";
const GROUND_ALT = "#2d3440";
const WALL = "#12141a";
const WALL_EDGE = "#4b5468";
const PANTS = "#f4f1ec";
const PANTS_EDGE = "#3a3a44";
const HIT = "#ff4b3e";
/** Giant underpants are violet and gold, as their sprite; the terminal viewer uses the same violet. */
const GIANT = "#b05cff";
const GIANT_GOLD = "#ffc83a";
const SKIN = "#f1c7a0";
const BEARD = "#f4f4f4";

/** Movement is animated only when a turn lasts at least this long on screen. */
const ANIMATE_MIN_MS = 50;
/** How long a single step by hand takes to animate. */
const MANUAL_STEP_MS = 240;
/** Below this tile size in device pixels, fall back to simple vector shapes. */
const SPRITE_MIN_TILE_PX = 12;

// ---------------------------------------------------------------------------
// Pixel-art sprite sheets (loaded asynchronously with procedural fallback)
// ---------------------------------------------------------------------------

/** Pose column indices in `sprites/gnomes.png` (12 cols x 4 clan rows, 96x96). */
const POSE = {
  IDLE: 0,
  WALK_1: 1,
  WALK_2: 2,
  WALK_3: 3,
  CARRY_IDLE: 4,
  CARRY_1: 5,
  CARRY_2: 6,
  ATTACK: 7,
  HIT: 8,
  KO: 9,
  CHEER: 10,
  SLEEP: 11,
};

const WALK_CYCLE = [POSE.WALK_1, POSE.WALK_2, POSE.WALK_3, POSE.WALK_2];
const CARRY_CYCLE = [POSE.CARRY_1, POSE.CARRY_2];

const GNOME_CELL = 96;
const PANTS_CELL = 96;
const PANTS_COLS = 4;
/** Variants 0..10 are bright underpants designs; index 11 is the overflowing laundry basket. */
const PANTS_VARIANTS = 11;
const BASKET_INDEX = 11;
const BURROW_W = 128;
const BURROW_H = 96;
const TILE_CELL = 64;
/** `sprites/giant.png` is one sprite, drawn by viewer/giant_sprite.ts. */
const GIANT_W = 160;
const GIANT_H = 120;

/**
 * `gnomesKit` and `burrowsKit` mark which pixels of the sheets' first rows are
 * hat and tunic (see viewer/kit_masks.ts).
 * @type {{ gnomes: HTMLImageElement | null; gnomesKit: HTMLImageElement | null; underpants: HTMLImageElement | null; giant: HTMLImageElement | null; burrows: HTMLImageElement | null; burrowsKit: HTMLImageElement | null; tiles: HTMLImageElement | null }}
 */
const sprites = {
  gnomes: null,
  gnomesKit: null,
  underpants: null,
  giant: null,
  burrows: null,
  burrowsKit: null,
  tiles: null,
};

/**
 * Loads a sprite sheet and stores it on `sprites[slot]` once decoded.
 *
 * @param {keyof typeof sprites} slot
 * @param {string} src
 * @param {() => void} [onReady]
 */
function loadSprite(slot, src, onReady) {
  const img = new Image();
  img.onload = () => {
    sprites[slot] = img;
    if (onReady) onReady();
  };
  img.src = src;
}

loadSprite("gnomes", "sprites/gnomes.png", () => paintKits());
loadSprite("gnomesKit", "sprites/gnomes-kit.png", () => paintKits());
loadSprite("underpants", "sprites/underpants.png");
loadSprite("giant", "sprites/giant.png");
loadSprite("burrows", "sprites/burrows.png", () => paintKits());
loadSprite("burrowsKit", "sprites/burrows-kit.png", () => paintKits());
loadSprite("tiles", "sprites/tiles.png", () => drawBackground());

/** The colours each seat wears. @type {import("./kits.js").KitColours[]} */
let wornKits = [];

/**
 * Each seat's gnome sheet (one row of poses) and burrow sheet (shut and open),
 * painted in its kit. Empty until the game starts and the sheets are in.
 * @type {{ gnomes: HTMLCanvasElement; burrows: HTMLCanvasElement }[]}
 */
let kitSheets = [];

/**
 * The first row of `sheet`, `w` wide, painted in `kit` where `mask` says.
 * @param {HTMLImageElement} sheet @param {HTMLImageElement} mask @param {number} w @param {import("./kits.js").KitColours} kit
 */
function paintSheet(sheet, mask, w, kit) {
  const h = GNOME_CELL;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const c =
    /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d", { willReadFrequently: true }));
  c.drawImage(mask, 0, 0);
  const where = c.getImageData(0, 0, w, h).data;
  c.clearRect(0, 0, w, h);
  c.drawImage(sheet, 0, 0, w, h, 0, 0, w, h);
  const pixels = c.getImageData(0, 0, w, h);
  paintKit(pixels.data, where, kit);
  c.putImageData(pixels, 0, 0);
  return canvas;
}

/** Paints every seat's sheets in its kit, once the game has started and the sheets are in. */
function paintKits() {
  const { gnomes, gnomesKit, burrows, burrowsKit } = sprites;
  if (!game || !gnomes || !gnomesKit || !burrows || !burrowsKit) return;
  kitSheets = wornKits.map((kit) => ({
    gnomes: paintSheet(gnomes, gnomesKit, GNOME_CELL * 12, kit),
    burrows: paintSheet(burrows, burrowsKit, BURROW_W * 2, kit),
  }));
  for (const el of document.querySelectorAll(".gnome-icon")) {
    paintIcon(/** @type {HTMLElement} */ (el));
  }
}

/** Fast deterministic non-negative integer hash for tile & item variety. @param {number} a @param {number} b @param {number} c */
function hash3(a, b, c) {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/** @param {number} x @param {number} y @param {number} slot */
const tilePantsVariant = (x, y, slot) => hash3(x, y, slot + 17) % PANTS_VARIANTS;

/** @param {number} clan @param {number} id */
const gnomePantsVariant = (clan, id) => hash3(clan, id, 91) % PANTS_VARIANTS;

/** Default horizontal facing for a gnome: toward the middle of the map. @param {number} x */
function defaultFacing(x) {
  if (!game) return 1;
  return x < game.map.size / 2 ? 1 : -1;
}

// ---------------------------------------------------------------------------
// Elements
// ---------------------------------------------------------------------------

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new () => T} type
 * @returns {T}
 */
function $(id, type) {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`#${id} is missing`);
  return el;
}

const stage = $("stage", HTMLElement);
const canvas = $("map", HTMLCanvasElement);
const chart = $("chart", HTMLCanvasElement);
const message = $("message", HTMLElement);
const finalBox = $("final", HTMLElement);
const ranking = $("ranking", HTMLOListElement);
const turnEl = $("turn", HTMLElement);
const turnsEl = $("turns", HTMLElement);
const liveEl = $("live", HTMLElement);
const seenByEl = $("seenby", HTMLElement);
const clansEl = $("clans", HTMLElement);
const scrub = $("scrub", HTMLElement);
const speedEl = $("speed", HTMLSelectElement);
const playIcon = /** @type {SVGPathElement} */ (/** @type {unknown} */ (
  document.getElementById("playicon")
));

const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
const chartCtx = /** @type {CanvasRenderingContext2D} */ (chart.getContext("2d"));

// ---------------------------------------------------------------------------
// The game as received, and where playback is
// ---------------------------------------------------------------------------

/** @type {GameStart | null} */
let game = null;
/** @type {Frame[]} */
let frames = [];
let ended = false;

/** The frame on screen. */
let pos = 0;
/** False until the first frame has been shown. */
let shown = false;
let playing = true;
/** Jump to each new frame as it arrives, ignoring the speed. */
let live = false;
/** Turns per second. */
let speed = Number(speedEl.value);
/** Time banked towards the next step while playing, in ms. */
let banked = 0;

// The step being animated: from frame `stepFrom` to `pos`, starting at
// `stepStart` and lasting `stepMs`. `stepFrom` is -1 when the frame was reached
// by a jump and nothing should move.
let stepFrom = -1;
let stepStart = 0;
let stepMs = 0;

/** @type {Effect[]} */
let effects = [];
/** Last horizontal facing per gnome (`+1` east, `-1` west). @type {Map<string, number>} */
const facing = new Map();
/** Underpants sprite variant currently carried per gnome (`0..10`). @type {Map<string, number>} */
const carriedVariant = new Map();

/** The clan whose eyes the map is seen through, or -1 to see everything. */
let view = -1;
/** What every clan has seen so far, built up as the frames arrive. */
/** @type {Sight | null} */
let sight = null;
/** The chosen clan's knowledge of each tile at the frame shown, or null with no clan chosen. */
/** @type {Uint8Array | null} */
let levels = null;
/** The fog over the map, drawn once per frame shown, clan and size. */
const fog = document.createElement("canvas");
let fogKey = "";

/** Device pixels per tile. A whole number, so tile edges land on pixel edges. */
let tilePx = 1;
/** The map's ground and walls, drawn once per size. */
let background = document.createElement("canvas");

/** Scrubber knob and bars, found once. */
const scrubParts = {
  buffered: /** @type {HTMLElement} */ (scrub.querySelector(".buffered")),
  played: /** @type {HTMLElement} */ (scrub.querySelector(".played")),
  knob: /** @type {HTMLElement} */ (scrub.querySelector(".knob")),
};

/** @type {{ row: HTMLElement; rank: HTMLElement; stash: HTMLElement; stats: HTMLElement }[]} */
let rows = [];

/** @param {{ clan: number; id: number }} g */
const key = (g) => `${g.clan}:${g.id}`;

/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** @param {number} t */
const easeOut = (t) => 1 - (1 - t) * (1 - t);

/** @param {number} t */
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t));

/** A clan colour with alpha. @param {string} hex @param {number} alpha */
function rgba(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** A clan colour darkened by `amount`, 0 to 1. @param {string} hex @param {number} amount */
function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const f = 1 - amount;
  return `rgb(${Math.round((n >> 16) * f)}, ${Math.round(((n >> 8) & 255) * f)}, ${
    Math.round((n & 255) * f)
  })`;
}

/** The last frame that has arrived. */
const lastIndex = () => frames.length - 1;

/** The scrubber's length in turns: the whole game, or what there is once it has ended. */
function scrubLength() {
  if (!game) return 1;
  return Math.max(1, ended ? lastIndex() : Math.max(game.config.turns, lastIndex()));
}

/** Ms a turn stays on screen while playing. */
const interval = () => 1000 / speed;

// ---------------------------------------------------------------------------
// Moving through the frames
// ---------------------------------------------------------------------------

/**
 * Shows frame `i`. A single step forward with `animate` moves the gnomes
 * smoothly and plays the turn's effects; anything else lands on the frame as is.
 *
 * @param {number} i
 * @param {boolean} animate
 */
function show(i, animate) {
  if (!frames.length) return;
  i = clamp(Math.round(i), 0, lastIndex());
  if (shown && i === pos) {
    updatePanel();
    return;
  }
  shown = true;
  const now = performance.now();
  const forward = i === pos + 1;

  if (!forward) {
    effects = [];
    facing.clear();
    carriedVariant.clear();
  }
  const manual = !playing && !live;
  const ms = manual ? MANUAL_STEP_MS : Math.min(interval() * 0.8, 400);
  const moving = animate && forward && (manual || interval() >= ANIMATE_MIN_MS);
  stepFrom = moving ? pos : -1;
  stepStart = now;
  stepMs = ms;
  pos = i;
  addEffects(i, now, animate && forward, moving ? ms * 0.5 : 0);
  updatePanel();
}

/** @param {boolean} on */
function setPlaying(on) {
  if (on && ended && pos >= lastIndex()) show(0, false);
  playing = on;
  banked = 0;
  playIcon.setAttribute("d", on ? "M3 2h3.5v12H3zM9.5 2H13v12H9.5z" : "M3 2v12l11-6z");
}

/** @param {boolean} on */
function setLive(on) {
  live = on && !ended;
  if (live) {
    setPlaying(true);
    show(lastIndex(), false);
  }
  updatePanel();
}

/** Steps by hand: pauses and leaves live mode. @param {number} by */
function step(by) {
  setPlaying(false);
  live = false;
  show(pos + by, Math.abs(by) === 1);
}

/** @param {number} turn */
function jump(turn) {
  setPlaying(false);
  live = false;
  show(turn, false);
}

/** @param {number} dir +1 for faster, -1 for slower */
function changeSpeed(dir) {
  speedEl.selectedIndex = clamp(speedEl.selectedIndex + dir, 0, speedEl.options.length - 1);
  speed = Number(speedEl.value);
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

/**
 * Turns frame `i`'s events into effects starting at `now + delay`. Without
 * `animate` they start already finished, so only the lasting marks show.
 *
 * @param {number} i
 * @param {number} now
 * @param {boolean} animate
 * @param {number} delay
 */
function addEffects(i, now, animate, delay) {
  if (!game) return;
  const f = frames[i];
  const prev = i > 0 ? frames[i - 1] : null;
  // Fights and deliveries happen where the gnomes stand after the move, which
  // is where this frame has them. A knocked-out gnome is gone, so its event says.
  /** @type {Map<string, Pos>} */
  const at = new Map();
  for (const g of f.gnomes) at.set(key(g), g);
  for (const e of f.events) if (e.type === "knockout") at.set(key(e), { x: e.x, y: e.y });
  /** @type {Map<string, FrameGnome>} */
  const before = new Map();
  if (prev) { for (const g of prev.gnomes) before.set(key(g), g); }

  // Update each gnome's horizontal facing from movement and keep carried variants clean.
  for (const g of f.gnomes) {
    const k = key(g);
    const b = before.get(k);
    if (b && g.x !== b.x) facing.set(k, g.x > b.x ? 1 : -1);
    else if (!facing.has(k)) facing.set(k, defaultFacing(g.x));
    if (!g.carrying) carriedVariant.delete(k);
  }

  // Longer when playing slowly, so a flash is seen; shorter when fast, so they do not pile up.
  const scale = clamp(interval() / 120, 0.45, 1.4);
  const start = now + delay;
  /** @param {EffectShape} shape @param {number} ms */
  const add = (shape, ms) => {
    const dur = ms * scale;
    effects.push({ ...shape, start: animate ? start : now - dur, dur, frame: i });
  };

  for (const e of f.events) {
    switch (e.type) {
      case "pickup": {
        const k = key(e);
        const g = at.get(k);
        if (g && e.giant !== undefined) add({ kind: "lift", at: g, clan: e.clan }, 700);
        else if (g) carriedVariant.set(k, tilePantsVariant(g.x, g.y, 0));
        break;
      }
      case "blocked": {
        const g = at.get(key(e));
        if (g && e.by === "heavy") add({ kind: "strain", at: g, clan: e.clan }, 600);
        break;
      }
      case "drop": {
        carriedVariant.delete(key(e));
        break;
      }
      case "hit": {
        const victimKey = key(e);
        const victim = at.get(victimKey);
        if (!victim) break;
        const attackers = e.by.flatMap((g) => {
          const ak = key(g);
          const pos = at.get(ak);
          return pos ? [{ key: ak, at: pos }] : [];
        });
        const from = attackers.map((a) => a.at);
        add(
          { kind: "hit", at: victim, from, damage: e.damage, clan: e.clan, victimKey, attackers },
          650,
        );
        break;
      }
      case "knockout": {
        const k = key(e);
        const was = before.get(k);
        const pos = { x: e.x, y: e.y };
        const carrying = was?.carrying ?? e.droppedUnderpants;
        const dir = was && pos.x !== was.x
          ? (pos.x > was.x ? 1 : -1)
          : (facing.get(k) ?? defaultFacing(pos.x));
        const variant = carriedVariant.get(k) ?? gnomePantsVariant(e.clan, e.id);
        carriedVariant.delete(k);
        facing.delete(k);
        const giant = e.giant ?? null;
        add(
          {
            kind: "knockout",
            at: pos,
            from: was ?? pos,
            clan: e.clan,
            carrying,
            dir,
            variant,
            giant,
          },
          1100,
        );
        break;
      }
      case "deliver": {
        const k = key(e);
        const g = at.get(k);
        const variant = carriedVariant.get(k) ?? gnomePantsVariant(e.clan, e.id);
        carriedVariant.delete(k);
        if (g) {
          add(
            {
              kind: "deliver",
              at: g,
              to: game.map.burrows[e.clan],
              clan: e.clan,
              gnomeKey: k,
              variant,
              giant: e.giant !== undefined,
              count: e.count,
            },
            e.giant !== undefined ? 1000 : 600,
          );
        }
        break;
      }
      case "laundry":
        add({ kind: "laundry", at: { x: e.x, y: e.y }, underpants: e.underpants }, 1000);
        break;
      case "giant":
        add({ kind: "giant", at: { x: e.x, y: e.y } }, 1400);
        break;
      case "wake":
      case "recruit":
        add(
          {
            kind: "arrive",
            at: { x: e.x, y: e.y },
            clan: e.clan,
            recruit: e.type === "recruit",
            gnomeKey: key(e),
          },
          700,
        );
        break;
      case "heal": {
        const g = at.get(key(e));
        if (g) add({ kind: "heal", at: g, clan: e.clan }, 500);
        break;
      }
    }
  }
  // A long fast run must not keep thousands of old effects around.
  if (effects.length > 400) effects = effects.slice(-400);
}

// ---------------------------------------------------------------------------
// Drawing the map
// ---------------------------------------------------------------------------

function resize() {
  if (!game) return;
  const n = game.map.size;
  const dpr = window.devicePixelRatio || 1;
  const style = getComputedStyle(stage);
  const width = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = stage.clientHeight - parseFloat(style.paddingTop) -
    parseFloat(style.paddingBottom);
  tilePx = Math.max(2, Math.floor((Math.min(width, height) * dpr) / n));
  const px = tilePx * n;
  canvas.width = px;
  canvas.height = px;
  canvas.style.width = `${px / dpr}px`;
  canvas.style.height = `${px / dpr}px`;
  drawBackground();
  drawChart();
}

/** Ground, walls and each burrow's home tiles, which never change. */
function drawBackground() {
  if (!game) return;
  const { size, rows, burrows } = game.map;
  const px = tilePx * size;
  background = document.createElement("canvas");
  background.width = px;
  background.height = px;
  const b = /** @type {CanvasRenderingContext2D} */ (background.getContext("2d"));
  const t = tilePx;
  const wall = (/** @type {number} */ x, /** @type {number} */ y) =>
    x < 0 || y < 0 || x >= size || y >= size || rows[y][x] === "#";

  const tileSheet = sprites.tiles;
  const useSprites = tileSheet !== null && t >= SPRITE_MIN_TILE_PX;

  /** @param {number} col @param {number} row @param {number} x @param {number} y */
  const drawTile = (col, row, x, y) => {
    if (!tileSheet) return;
    b.drawImage(
      tileSheet,
      col * TILE_CELL,
      row * TILE_CELL,
      TILE_CELL,
      TILE_CELL,
      x * t,
      y * t,
      t,
      t,
    );
  };

  // Mark each burrow's 3x3 home courtyard so it gets the woven bedroom rug tile.
  const home = new Uint8Array(size * size);
  game.teams.forEach((_, c) => {
    const p = burrows[c];
    if (!p) return;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const hx = p.x + dx;
        const hy = p.y + dy;
        if (hx >= 0 && hy >= 0 && hx < size && hy < size) home[hy * size + hx] = 1;
      }
    }
  });

  if (useSprites) {
    b.imageSmoothingEnabled = true;
    b.imageSmoothingQuality = "high";
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (wall(x, y)) {
          if (!wall(x, y + 1)) {
            // South-facing 2.5D bedroom skirting-board / wainscoting elevation.
            const frontCol = hash3(x, y, 3) % 3 === 0 ? 2 : 3;
            drawTile(frontCol, 1, x, y);
          } else {
            const capCol = !wall(x, y + 2) ? 1 : 0;
            drawTile(capCol, 1, x, y);
          }
        } else if (home[y * size + x]) {
          drawTile(2, 0, x, y);
        } else {
          // Subtle walnut floorboard variation (mostly col 0 & 1, occasional knot col 3).
          const h = hash3(x, y, 7) % 10;
          const floorCol = h === 0 ? 3 : h % 2;
          drawTile(floorCol, 0, x, y);
        }
      }
    }
    // Crisp trim where raised wall caps meet open ground, plus a subtle floor cast shadow south of walls.
    const edge = Math.max(1, Math.round(t * 0.08));
    const shadowH = Math.max(2, Math.round(t * 0.2));
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (wall(x, y)) {
          b.fillStyle = "#5c4a40";
          if (!wall(x, y - 1)) b.fillRect(x * t, y * t, t, edge);
          if (!wall(x - 1, y)) b.fillRect(x * t, y * t, edge, t);
          if (!wall(x + 1, y)) b.fillRect((x + 1) * t - edge, y * t, edge, t);
        } else if (wall(x, y - 1)) {
          b.fillStyle = "rgba(0, 0, 0, 0.28)";
          b.fillRect(x * t, y * t, t, shadowH);
        }
      }
    }
  } else {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        b.fillStyle = wall(x, y) ? WALL : (x + y) % 2 ? GROUND_ALT : GROUND;
        b.fillRect(x * t, y * t, t, t);
      }
    }
    // A light edge where a wall meets open ground makes the walls read as raised.
    const edge = Math.max(1, Math.round(t * 0.08));
    b.fillStyle = WALL_EDGE;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!wall(x, y)) continue;
        if (!wall(x, y - 1)) b.fillRect(x * t, y * t, t, edge);
        if (!wall(x, y + 1)) b.fillRect(x * t, (y + 1) * t - edge, t, edge);
        if (!wall(x - 1, y)) b.fillRect(x * t, y * t, edge, t);
        if (!wall(x + 1, y)) b.fillRect((x + 1) * t - edge, y * t, edge, t);
      }
    }
  }

  // The 8 tiles next to a burrow, where its gnomes heal and appear.
  game.teams.forEach((_, c) => {
    const p = burrows[c];
    if (!p) return;
    b.fillStyle = rgba(clanColors[c], useSprites ? 0.14 : 0.16);
    b.fillRect((p.x - 1) * t, (p.y - 1) * t, 3 * t, 3 * t);
    b.strokeStyle = rgba(clanColors[c], 0.5);
    b.lineWidth = Math.max(1, Math.round(t * 0.06));
    b.strokeRect((p.x - 1) * t + 0.5, (p.y - 1) * t + 0.5, 3 * t - 1, 3 * t - 1);
  });
}

/**
 * Text at a point in tile units, drawn in device pixels so it stays sharp at
 * any tile size.
 *
 * @param {string} text
 * @param {number} x
 * @param {number} y
 * @param {number} size in tiles
 * @param {string} fill
 */
function label(text, x, y, size, fill) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const px = Math.max(9, size * tilePx);
  ctx.font = `700 ${px}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = px * 0.24;
  ctx.strokeStyle = "rgba(10, 12, 16, 0.9)";
  ctx.strokeText(text, x * tilePx, y * tilePx);
  ctx.fillStyle = fill;
  ctx.fillText(text, x * tilePx, y * tilePx);
  ctx.restore();
}

/**
 * One underpants centred on (cx, cy), `w` tiles wide.
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} w
 * @param {string} fill
 */
function pants(cx, cy, w, fill) {
  const h = w * 0.72;
  const x = cx - w / 2;
  const y = cy - h / 2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w * 0.6, y + h);
  ctx.lineTo(cx, y + h * 0.42);
  ctx.lineTo(x + w * 0.4, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineJoin = "round";
  ctx.lineWidth = w * 0.09;
  ctx.strokeStyle = PANTS_EDGE;
  ctx.stroke();
  // The waistband.
  ctx.beginPath();
  ctx.moveTo(x + w * 0.05, y + h * 0.2);
  ctx.lineTo(x + w * 0.95, y + h * 0.2);
  ctx.lineWidth = w * 0.06;
  ctx.stroke();
}

/**
 * Draws a single underpants (0..10) or laundry basket (11) sprite centred on (cx, cy).
 * Falls back to procedural briefs while the sheet is loading or at tiny tile sizes.
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} size in tiles
 * @param {number} index 0..11
 */
function drawPantsSprite(cx, cy, size, index) {
  const sheet = sprites.underpants;
  if (!sheet || tilePx < SPRITE_MIN_TILE_PX) {
    pants(cx, cy, size * 0.82, PANTS);
    return;
  }
  const col = index % PANTS_COLS;
  const row = Math.floor(index / PANTS_COLS);
  ctx.drawImage(
    sheet,
    col * PANTS_CELL,
    row * PANTS_CELL,
    PANTS_CELL,
    PANTS_CELL,
    cx - size / 2,
    cy - size / 2,
    size,
    size,
  );
}

/**
 * Giant underpants centred on (cx, cy), `w` tiles wide. Falls back to big
 * violet briefs with a gold band while the sprite loads or at tiny tile sizes.
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} w
 */
function drawGiantSprite(cx, cy, w) {
  const sheet = sprites.giant;
  if (!sheet || tilePx < SPRITE_MIN_TILE_PX) {
    pants(cx, cy, w * 0.9, GIANT);
    const h = w * 0.9 * 0.72;
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.4, cy - h / 2 + h * 0.2);
    ctx.lineTo(cx + w * 0.4, cy - h / 2 + h * 0.2);
    ctx.lineWidth = w * 0.08;
    ctx.strokeStyle = GIANT_GOLD;
    ctx.stroke();
    return;
  }
  const h = w * (GIANT_H / GIANT_W);
  ctx.drawImage(sheet, 0, 0, GIANT_W, GIANT_H, cx - w / 2, cy - h / 2, w, h);
}

/**
 * Giant underpants lying on tile (x, y): wider than the tile, on a slowly
 * breathing gold glow so they stand out from every pile.
 *
 * @param {number} x
 * @param {number} y
 * @param {number} now
 */
function drawGiant(x, y, now) {
  const cx = x + 0.5;
  const glow = 0.5 + 0.5 * Math.sin(now / 420 + x * 1.3 + y * 0.7);
  ctx.beginPath();
  ctx.ellipse(cx, y + 0.8, 0.78, 0.2, 0, 0, Math.PI * 2);
  ctx.fillStyle = rgba(GIANT_GOLD, 0.16 + 0.14 * glow);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(cx, y + 0.8, 0.6, 0.13, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
  ctx.fill();
  drawGiantSprite(cx, y + 0.45, 1.5);
}

/** @param {Pos} p @param {number} clan @param {number} pulse 0 to 1 after a delivery */
function drawBurrow(p, clan, pulse) {
  const sheet = kitSheets[clan]?.burrows ?? sprites.burrows;
  if (sheet && tilePx >= SPRITE_MIN_TILE_PX) {
    const row = kitSheets[clan] ? 0 : clan % 4;
    const cx = p.x + 0.5;
    const cy = p.y + 0.48;
    const sc = 1 + 0.06 * pulse;
    const w = 1.62 * sc;
    const h = w * (BURROW_H / BURROW_W);
    // Soft shadow anchoring the skirting-board burrow on the rug.
    ctx.beginPath();
    ctx.ellipse(cx, p.y + 0.9, 0.72, 0.16, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
    ctx.fill();
    ctx.drawImage(sheet, 0, row * BURROW_H, BURROW_W, BURROW_H, cx - w / 2, cy - h / 2, w, h);
    if (pulse > 0.01) {
      ctx.save();
      ctx.globalAlpha = clamp(pulse, 0, 1);
      ctx.drawImage(
        sheet,
        BURROW_W,
        row * BURROW_H,
        BURROW_W,
        BURROW_H,
        cx - w / 2,
        cy - h / 2,
        w,
        h,
      );
      ctx.restore();
    }
    return;
  }
  const color = clanColors[clan];
  const cx = p.x + 0.5;
  const base = p.y + 0.86;
  ctx.beginPath();
  ctx.arc(cx, base, 0.5 + 0.08 * pulse, Math.PI, 0);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 0.06;
  ctx.strokeStyle = shade(color, 0.55);
  ctx.stroke();
  // The way in.
  ctx.beginPath();
  ctx.arc(cx, base, 0.22, Math.PI, 0);
  ctx.closePath();
  ctx.fillStyle = "#0b0c10";
  ctx.fill();
}

/** @param {number} x @param {number} y @param {number} underpants */
function drawPile(x, y, underpants) {
  const cx = x + 0.5;
  const cy = y + 0.54;
  if (sprites.underpants && tilePx >= SPRITE_MIN_TILE_PX) {
    // Ground contact shadow so bright fabrics sit crisply on the floorboards.
    ctx.beginPath();
    ctx.ellipse(cx, y + 0.82, underpants >= 3 ? 0.44 : 0.36, 0.11, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
    ctx.fill();
    if (underpants >= 3) {
      // Jackpots of many underpants show the overflowing wicker laundry basket.
      drawPantsSprite(cx, y + 0.48, 1.06, BASKET_INDEX);
    } else if (underpants === 2) {
      const s = 0.78;
      drawPantsSprite(cx + 0.12, cy - 0.08, s * 0.95, tilePantsVariant(x, y, 1));
      drawPantsSprite(cx - 0.04, cy + 0.05, s, tilePantsVariant(x, y, 0));
    } else {
      drawPantsSprite(cx, cy, 0.84, tilePantsVariant(x, y, 0));
    }
    if (underpants > 1) label(String(underpants), x + 0.84, y + 0.82, 0.52, "#ffffff");
    return;
  }
  // Bigger with more underpants, up to five; the number says exactly how many.
  const w = 0.62 + 0.06 * Math.min(underpants - 1, 5);
  if (underpants > 1) pants(cx + 0.07, cy - 0.09, w, "#c9c4bc");
  pants(cx, cy, w, PANTS);
  if (underpants > 1) label(String(underpants), x + 0.82, y + 0.8, 0.5, "#ffffff");
}

/**
 * A gnome centred on (cx, cy) in tile units. Uses the pixel-art gnome sheet
 * when loaded (4 clan rows x 12 poses), with carried underpants hoisted
 * overhead between the gnome's raised hands so carriers read at a glance.
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} clan
 * @param {boolean} carrying
 * @param {number} [pose]
 * @param {number} [dir] +1 facing east, -1 facing west
 * @param {number} [variant] carried underpants sprite index (0..10)
 * @param {boolean} [giant] what it carries is giant underpants
 */
function drawGnome(cx, cy, clan, carrying, pose = POSE.IDLE, dir = 1, variant = 0, giant = false) {
  const sheet = kitSheets[clan]?.gnomes ?? sprites.gnomes;
  if (sheet && tilePx >= SPRITE_MIN_TILE_PX) {
    const row = kitSheets[clan] ? 0 : clan % 4;
    const size = 1.46;
    const footY = cy + 0.44;
    // Soft ground shadow + faint clan-coloured foot ring for instant team legibility.
    ctx.beginPath();
    ctx.ellipse(cx, footY - 0.03, 0.36, 0.11, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(cx, footY - 0.03, 0.38, 0.12, 0, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(clanColors[clan], 0.55);
    ctx.lineWidth = 0.055;
    ctx.stroke();

    const drawY = footY - size * (92 / GNOME_CELL);
    const flip = dir < 0 && pose !== POSE.IDLE && pose !== POSE.CARRY_IDLE && pose !== POSE.CHEER;
    ctx.save();
    if (flip) {
      ctx.translate(cx, 0);
      ctx.scale(-1, 1);
      ctx.translate(-cx, 0);
    }
    ctx.drawImage(
      sheet,
      pose * GNOME_CELL,
      row * GNOME_CELL,
      GNOME_CELL,
      GNOME_CELL,
      cx - size / 2,
      drawY,
      size,
      size,
    );
    ctx.restore();

    if (carrying && giant) {
      // Giant underpants are hoisted overhead too, wider than the gnome, and
      // they weigh it down: a slower, deeper bob than ordinary underpants.
      const bob = pose === POSE.CARRY_1 || pose === POSE.CARRY_2 ? 0.03 : 0;
      drawGiantSprite(cx, footY - size * 0.9 + bob, 1.3);
    } else if (carrying) {
      // Hoist the carried underpants clearly overhead between the gnome's raised hands.
      const bob = pose === POSE.CARRY_1 || pose === POSE.CARRY_2 ? -0.04 : 0;
      drawPantsSprite(cx, footY - size * 0.86 + bob, 0.72, variant);
    }
    return;
  }

  const color = clanColors[clan];
  const dark = shade(color, 0.6);
  // Drawn a quarter larger than its tile's middle, so it reads from the back of
  // the room; the hat tip may reach into the tile above.
  ctx.save();
  ctx.translate(cx, cy + 0.04);
  ctx.scale(1.25, 1.25);
  ctx.translate(-cx, -cy);
  ctx.lineJoin = "round";

  // Shadow.
  ctx.beginPath();
  ctx.ellipse(cx, cy + 0.4, 0.3, 0.08, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
  ctx.fill();

  // Body.
  ctx.beginPath();
  ctx.moveTo(cx - 0.3, cy + 0.4);
  ctx.quadraticCurveTo(cx - 0.3, cy - 0.04, cx, cy - 0.04);
  ctx.quadraticCurveTo(cx + 0.3, cy - 0.04, cx + 0.3, cy + 0.4);
  ctx.closePath();
  ctx.fillStyle = shade(color, 0.25);
  ctx.fill();
  ctx.lineWidth = 0.05;
  ctx.strokeStyle = dark;
  ctx.stroke();

  // Face and beard.
  ctx.beginPath();
  ctx.arc(cx, cy - 0.06, 0.13, 0, Math.PI * 2);
  ctx.fillStyle = SKIN;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - 0.14, cy - 0.04);
  ctx.lineTo(cx + 0.14, cy - 0.04);
  ctx.lineTo(cx, cy + 0.24);
  ctx.closePath();
  ctx.fillStyle = BEARD;
  ctx.fill();

  // Hat, leaning a little.
  ctx.beginPath();
  ctx.moveTo(cx - 0.21, cy - 0.11);
  ctx.lineTo(cx + 0.21, cy - 0.11);
  ctx.lineTo(cx + 0.06, cy - 0.5);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 0.05;
  ctx.strokeStyle = dark;
  ctx.stroke();

  if (carrying && giant) drawGiantSprite(cx, cy - 0.5, 0.9);
  else if (carrying) pants(cx + 0.14, cy + 0.16, 0.48, PANTS);
  ctx.restore();
}

/** HP pips under a hurt gnome. @param {number} cx @param {number} cy @param {number} hp @param {number} max */
function drawHp(cx, cy, hp, max) {
  const width = 0.76;
  const height = 0.13;
  const gap = 0.04;
  const x = cx - width / 2;
  const y = cy + 0.33;
  ctx.fillStyle = "rgba(8, 9, 12, 0.92)";
  ctx.fillRect(x - 0.03, y - 0.03, width + 0.06, height + 0.06);
  const pip = (width - gap * (max - 1)) / max;
  for (let i = 0; i < max; i++) {
    ctx.fillStyle = i < hp ? "#ffffff" : "#6b2020";
    ctx.fillRect(x + i * (pip + gap), y, pip, height);
  }
}

/**
 * The 8 spikes of a burst, from radius r0 to r1.
 *
 * @param {Pos} at
 * @param {number} r0
 * @param {number} r1
 */
function spikes(at, r0, r1) {
  const cx = at.x + 0.5;
  const cy = at.y + 0.5;
  ctx.beginPath();
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4 + Math.PI / 8;
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
  }
  ctx.stroke();
}

/** @param {Pos} at @param {number} r */
function ring(at, r) {
  ctx.beginPath();
  ctx.arc(at.x + 0.5, at.y + 0.5, Math.max(0.01, r), 0, Math.PI * 2);
}

/**
 * Effects under the gnomes: rings and lasting marks.
 *
 * @param {Effect} e
 * @param {number} t progress, 0 to 1, or more once it has finished
 */
function drawEffectUnder(e, t) {
  const done = t >= 1;
  // Only hits and knockouts leave a mark. The rest must stop here: the canvas
  // ignores a negative alpha and would draw them at full strength.
  if (done && e.kind !== "hit" && e.kind !== "knockout") return;
  ctx.lineCap = "round";
  switch (e.kind) {
    case "hit": {
      if (done) {
        ctx.globalAlpha = 0.75;
        ctx.strokeStyle = HIT;
        ctx.lineWidth = 0.08;
        ring(e.at, 0.5);
        ctx.stroke();
        break;
      }
      // A ring snapping outwards, and a streak from each fighter that dealt a blow.
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = HIT;
      ctx.lineWidth = 0.14 * (1 - t) + 0.04;
      ring(e.at, 0.35 + 0.5 * easeOut(t));
      ctx.stroke();
      ctx.lineWidth = 0.1;
      for (const f of e.from) {
        const k = 0.35 + 0.4 * easeOut(Math.min(1, t * 2));
        ctx.beginPath();
        ctx.moveTo(f.x + 0.5, f.y + 0.5);
        ctx.lineTo(f.x + 0.5 + (e.at.x - f.x) * k, f.y + 0.5 + (e.at.y - f.y) * k);
        ctx.stroke();
      }
      break;
    }
    case "knockout": {
      if (done) {
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = HIT;
        ctx.lineWidth = 0.12;
        const cx = e.at.x + 0.5;
        const cy = e.at.y + 0.5;
        ctx.beginPath();
        ctx.moveTo(cx - 0.28, cy - 0.28);
        ctx.lineTo(cx + 0.28, cy + 0.28);
        ctx.moveTo(cx + 0.28, cy - 0.28);
        ctx.lineTo(cx - 0.28, cy + 0.28);
        ctx.stroke();
        break;
      }
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = clanColors[e.clan];
      ctx.lineWidth = 0.12;
      ring(e.at, 0.4 + 1.3 * easeOut(t));
      ctx.stroke();
      break;
    }
    case "laundry": {
      ctx.globalAlpha = (1 - t) * 0.9;
      ctx.strokeStyle = PANTS;
      ctx.lineWidth = 0.07;
      ring(e.at, 0.3 + 0.9 * easeOut(t));
      ctx.stroke();
      break;
    }
    case "arrive": {
      // A ring closing in on the tile the gnome appears on.
      ctx.globalAlpha = 1 - t * t;
      ctx.strokeStyle = clanColors[e.clan];
      ctx.lineWidth = 0.09;
      ring(e.at, 1.1 - 0.6 * easeOut(t));
      ctx.stroke();
      break;
    }
    case "deliver": {
      // The burrow's rim lights up as the underpants arrive, in gold and
      // twice over for giant underpants.
      const k = clamp((t - 0.5) / 0.5, 0, 1);
      if (k <= 0) break;
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = clanColors[e.clan];
      ctx.lineWidth = 0.08;
      ring(e.to, 0.55 + 0.6 * k);
      ctx.stroke();
      if (e.giant) {
        ctx.strokeStyle = GIANT_GOLD;
        ctx.lineWidth = 0.1;
        ring(e.to, 0.7 + 1.4 * easeOut(k));
        ctx.stroke();
      }
      break;
    }
    case "giant": {
      // Two gold rings and a violet one roll out where giant underpants appear.
      ctx.globalAlpha = 1 - t;
      ctx.lineWidth = 0.1;
      ctx.strokeStyle = GIANT_GOLD;
      ring(e.at, 0.4 + 1.6 * easeOut(t));
      ctx.stroke();
      ring(e.at, 0.3 + 0.9 * easeOut(t));
      ctx.stroke();
      ctx.strokeStyle = GIANT;
      ctx.lineWidth = 0.07;
      ring(e.at, 0.35 + 1.25 * easeOut(t));
      ctx.stroke();
      break;
    }
    case "lift": {
      // A gold ring closing in on the gnome that takes the giant underpants.
      ctx.globalAlpha = 1 - t * t;
      ctx.strokeStyle = GIANT_GOLD;
      ctx.lineWidth = 0.09;
      ring(e.at, 1.2 - 0.7 * easeOut(t));
      ctx.stroke();
      break;
    }
  }
  ctx.globalAlpha = 1;
}

/**
 * Effects over the gnomes: bursts, flying underpants and numbers.
 *
 * @param {Effect} e
 * @param {number} t progress, 0 to 1; below 0 before it starts
 * @param {number} move progress of the step's movement, 0 to 1
 */
function drawEffectOver(e, t, move) {
  if (t >= 1) return;
  if (t < 0) {
    if (e.kind === "knockout") {
      const x = e.from.x + (e.at.x - e.from.x) * move;
      const y = e.from.y + (e.at.y - e.from.y) * move;
      const walkPose = e.carrying
        ? CARRY_CYCLE[Math.floor(move * CARRY_CYCLE.length) % CARRY_CYCLE.length]
        : WALK_CYCLE[Math.floor(move * WALK_CYCLE.length) % WALK_CYCLE.length];
      drawGnome(
        x + 0.5,
        y + 0.5,
        e.clan,
        e.carrying,
        walkPose,
        e.dir,
        e.variant,
        e.giant !== null,
      );
    }
    return;
  }
  ctx.lineCap = "round";
  switch (e.kind) {
    case "hit": {
      // A white flash on the gnome, then the damage rising.
      if (t < 0.35) {
        ctx.globalAlpha = 0.85 * (1 - t / 0.35);
        ctx.fillStyle = "#ffffff";
        ring(e.at, 0.42);
        ctx.fill();
      }
      ctx.globalAlpha = 1 - easeInOut(t);
      label(`-${e.damage}`, e.at.x + 0.5, e.at.y - 0.1 - 0.5 * t, 0.62, HIT);
      break;
    }
    case "knockout": {
      // Knockback reel into dizzy spiral-eyed KO sprite (or rotated vector fallback).
      ctx.save();
      ctx.globalAlpha = 1 - t;
      if (sprites.gnomes && tilePx >= SPRITE_MIN_TILE_PX) {
        const koPose = t < 0.28 ? POSE.HIT : POSE.KO;
        const hop = t < 0.28
          ? -Math.sin((t / 0.28) * Math.PI) * 0.22
          : 0.08 * easeOut((t - 0.28) / 0.72);
        drawGnome(e.at.x + 0.5, e.at.y + 0.5 + hop, e.clan, false, koPose, e.dir, e.variant);
      } else {
        const fall = easeOut(Math.min(1, t * 2));
        ctx.translate(e.at.x + 0.5, e.at.y + 0.5);
        ctx.rotate((fall * Math.PI) / 2);
        drawGnome(0, 0, e.clan, e.carrying && t < 0.15, POSE.IDLE, 1, 0, e.giant !== null);
      }
      ctx.restore();
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 0.1;
      spikes(e.at, 0.3 + 0.6 * easeOut(t), 0.55 + 1.0 * easeOut(t));
      ctx.strokeStyle = HIT;
      ctx.lineWidth = 0.07;
      spikes(e.at, 0.25 + 0.5 * easeOut(t), 0.45 + 0.8 * easeOut(t));
      break;
    }
    case "deliver": {
      // Giant underpants show what they add to the stash, rising from the burrow.
      if (e.giant && t > 0.45) {
        const r = (t - 0.45) / 0.55;
        ctx.globalAlpha = 1 - easeInOut(r);
        label(`+${e.count}`, e.to.x + 0.5, e.to.y - 0.3 - 0.6 * r, 0.8, GIANT_GOLD);
        ctx.globalAlpha = 1;
      }
      // The underpants hop from the gnome into the burrow.
      const k = easeInOut(Math.min(1, t / 0.6));
      if (k >= 1) break;
      const x = e.at.x + (e.to.x - e.at.x) * k + 0.5;
      const y = e.at.y + (e.to.y - e.at.y) * k + 0.35 - Math.sin(k * Math.PI) * 0.55;
      if (e.giant) drawGiantSprite(x, y - 0.15, 1.3 * (1 - 0.45 * k));
      else drawPantsSprite(x, y, 0.68 * (1 - 0.35 * k), e.variant);
      break;
    }
    case "laundry": {
      if (t < 0.6) {
        ctx.globalAlpha = 1 - t / 0.6;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 0.05;
        spikes(e.at, 0.45, 0.45 + 0.35 * easeOut(t / 0.6));
      }
      break;
    }
    case "arrive": {
      if (e.recruit) {
        ctx.globalAlpha = 1 - easeInOut(t);
        label("+", e.at.x + 0.5, e.at.y - 0.1 - 0.4 * t, 0.8, clanColors[e.clan]);
      }
      break;
    }
    case "heal": {
      ctx.globalAlpha = 0.7 * (1 - t);
      label("+", e.at.x + 0.85, e.at.y + 0.1 - 0.3 * t, 0.42, "#bff5c8");
      break;
    }
    case "giant": {
      if (t < 0.7) {
        ctx.globalAlpha = 1 - t / 0.7;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 0.07;
        spikes(e.at, 0.7, 0.7 + 0.6 * easeOut(t / 0.7));
      }
      break;
    }
    case "strain": {
      // Too few helpers: the carrier strains under the load and stays put.
      ctx.globalAlpha = 1 - easeInOut(t);
      label("!", e.at.x + 1.25, e.at.y - 0.45 - 0.15 * t, 0.6, GIANT_GOLD);
      break;
    }
  }
  ctx.globalAlpha = 1;
}

/** Dark enough that walls do not show through where the clan has never looked. */
const FOG = [9, 11, 15];
/** How much of the map a remembered tile still shows, 0 to 1. */
const REMEMBERED_SHOWS = 0.4;

/**
 * A canvas one pixel per tile, with the fog's colour at `alpha(level)` per tile.
 *
 * @param {Uint8Array} tileLevels
 * @param {number} n
 * @param {(level: number) => number} alpha 0 to 255
 */
function tileImage(tileLevels, n, alpha) {
  const small = document.createElement("canvas");
  small.width = n;
  small.height = n;
  const c = /** @type {CanvasRenderingContext2D} */ (small.getContext("2d"));
  const img = c.createImageData(n, n);
  for (let k = 0; k < tileLevels.length; k++) {
    img.data.set([...FOG, alpha(tileLevels[k])], k * 4);
  }
  c.putImageData(img, 0, 0);
  return small;
}

/**
 * Builds the chosen clan's fog for the frame shown, unless it is already
 * built for this frame, clan and size.
 */
function updateFog() {
  if (!game || !sight || view < 0 || !frames.length) {
    levels = null;
    fogKey = "";
    return;
  }
  const key = `${pos} ${view} ${tilePx}`;
  if (key === fogKey) return;
  fogKey = key;
  const n = game.map.size;
  const tileLevels = sight.levels(view, pos, frames[pos]);
  levels = tileLevels;

  const px = n * tilePx;
  if (fog.width !== px) {
    fog.width = px;
    fog.height = px;
  }
  const f = /** @type {CanvasRenderingContext2D} */ (fog.getContext("2d"));
  f.clearRect(0, 0, px, px);
  const dim = Math.round(255 * (1 - REMEMBERED_SHOWS));
  // Tiles drawn as one pixel each, scaled up without smoothing, keep sharp tile edges.
  f.imageSmoothingEnabled = false;
  f.drawImage(tileImage(tileLevels, n, (l) => (l === IN_VIEW ? 0 : dim)), 0, 0, px, px);
  // The soft edge: the view, scaled up smoothly, lifts the fog for half a tile
  // past its border. It ends at tile centres, so it stays on the tile grid.
  f.globalCompositeOperation = "destination-out";
  f.imageSmoothingEnabled = true;
  f.imageSmoothingQuality = "high";
  f.globalAlpha = 0.7;
  f.drawImage(tileImage(tileLevels, n, (l) => (l === IN_VIEW ? 255 : 0)), 0, 0, px, px);
  // Never-seen tiles go fully dark afterwards, sharp, so the soft edge reveals nothing there.
  f.globalCompositeOperation = "source-over";
  f.globalAlpha = 1;
  f.imageSmoothingEnabled = false;
  f.drawImage(
    tileImage(tileLevels, n, (l) => (l === IN_VIEW || l === REMEMBERED ? 0 : 255)),
    0,
    0,
    px,
    px,
  );
}

/** True if the chosen clan sees tile `p` now, or no clan is chosen. @param {Pos} p */
function seen(p) {
  if (!levels || !game) return true;
  return levels[p.y * game.map.size + p.x] === IN_VIEW;
}

/** True if the chosen clan would know of effect `e`: its own, or in view. @param {Effect} e */
function knows(e) {
  if (!levels) return true;
  // Every clan is told where every giant underpants is, so it sees them appear.
  if (e.kind === "giant") return true;
  if ("clan" in e && e.clan === view) return true;
  return seen(e.at);
}

/** @param {number} now */
function draw(now) {
  if (!game || !frames.length) return;
  const f = frames[pos];
  const maxHp = game.config.maxHp;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(background, 0, 0);
  // The fog goes under the burrows: every clan knows where all of them are.
  updateFog();
  if (levels) ctx.drawImage(fog, 0, 0);
  // From here on, one unit is one tile.
  ctx.setTransform(tilePx, 0, 0, tilePx, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // Progress of the current step's movement: 1 means everyone is where the frame says.
  const moving = stepFrom >= 0 && now < stepStart + stepMs;
  const move = moving ? easeInOut(clamp((now - stepStart) / stepMs, 0, 1)) : 1;
  /** @type {Map<string, FrameGnome>} */
  const before = new Map();
  if (moving) { for (const g of frames[stepFrom].gnomes) before.set(key(g), g); }

  // Effects that are still going, and the lasting marks of the frame on screen.
  effects = effects.filter((e) => now < e.start + e.dur || e.frame === pos);
  // A gnome knocked out this turn is not in the frame, so its knockout draws it
  // walking to where it falls until the effect starts.
  const active = effects.map((e) => ({ e, t: (now - e.start) / e.dur }))
    .filter(({ e, t }) => t >= 0 || (e.kind === "knockout" && e.frame === pos));

  const pulses = new Array(game.teams.length).fill(0);
  for (const { e, t } of active) {
    if (e.kind === "deliver" && t > 0.5 && t < 1) {
      pulses[e.clan] = Math.max(pulses[e.clan], Math.sin(((t - 0.5) / 0.5) * Math.PI));
    }
  }
  game.teams.forEach((_, c) => {
    const p = game?.map.burrows[c];
    if (p) drawBurrow(p, c, pulses[c]);
  });

  for (const p of f.underpants) if (seen(p)) drawPile(p.x, p.y, p.underpants);

  // Giant underpants are always drawn, through the fog too: every clan knows
  // where they are. One dropped in a knockout waits until its carrier, still
  // walking there, falls.
  const giants = f.giants ?? [];
  const falling = new Set(
    active.flatMap(({ e, t }) =>
      e.kind === "knockout" && e.giant !== null && t < 0 && e.frame === pos ? [e.giant] : []
    ),
  );
  for (const g of giants) {
    if (g.carrier === null && !falling.has(g.id)) drawGiant(g.x, g.y, now);
  }

  for (const { e, t } of active) if (t >= 0 && knows(e)) drawEffectUnder(e, t);

  // Derive transient action poses (attack, hit, cheer) from active effects.
  /** @type {Map<string, { pose: number; dir?: number }>} */
  const eventPose = new Map();
  for (const { e, t } of active) {
    if (t < 0 || t >= 1) continue;
    if (e.kind === "hit" && t < 0.5) {
      for (const a of e.attackers) {
        const dir = e.at.x !== a.at.x ? (e.at.x > a.at.x ? 1 : -1) : undefined;
        eventPose.set(a.key, { pose: POSE.ATTACK, dir });
      }
      eventPose.set(e.victimKey, { pose: POSE.HIT });
    } else if ((e.kind === "deliver" || e.kind === "arrive") && t < 0.7) {
      if (!eventPose.has(e.gnomeKey)) eventPose.set(e.gnomeKey, { pose: POSE.CHEER });
    }
  }

  // Sort by y so taller gnome sprites overlap cleanly in top-down depth order.
  const visibleGnomes = f.gnomes
    .filter((g) => g.clan === view || seen(g))
    .sort((a, b) => a.y - b.y || a.x - b.x);

  // A carried giant underpants whose carrier is out of the chosen clan's sight
  // is drawn on its own, where the carrier stands.
  const shownKeys = new Set(visibleGnomes.map(key));
  for (const g of giants) {
    if (g.carrier && !shownKeys.has(key(g.carrier))) {
      ctx.globalAlpha = 0.8;
      drawGiantSprite(g.x + 0.5, g.y + 0.3, 1.3);
      ctx.globalAlpha = 1;
    }
  }

  for (const g of visibleGnomes) {
    const k = key(g);
    let x = g.x;
    let y = g.y;
    let alpha = 1;
    let stepped = false;
    if (moving) {
      const b = before.get(k);
      // Only a one-tile step is a move; anything else (there should be none) snaps.
      if (b && Math.abs(b.x - g.x) + Math.abs(b.y - g.y) === 1) {
        x = b.x + (g.x - b.x) * move;
        y = b.y + (g.y - b.y) * move;
        stepped = true;
      } else if (!b) {
        alpha = move;
      }
    }
    const override = eventPose.get(k);
    const dir = override?.dir ?? facing.get(k) ?? defaultFacing(g.x);
    let pose = g.carrying ? POSE.CARRY_IDLE : POSE.IDLE;
    if (override) {
      pose = override.pose;
    } else if (stepped) {
      pose = g.carrying
        ? CARRY_CYCLE[Math.floor(move * CARRY_CYCLE.length) % CARRY_CYCLE.length]
        : WALK_CYCLE[Math.floor(move * WALK_CYCLE.length) % WALK_CYCLE.length];
    }
    const variant = g.carrying ? (carriedVariant.get(k) ?? gnomePantsVariant(g.clan, g.id)) : 0;
    ctx.globalAlpha = alpha;
    drawGnome(x + 0.5, y + 0.5, g.clan, g.carrying, pose, dir, variant, g.giant === true);
    if (g.hp < maxHp) drawHp(x + 0.5, y + 0.5, g.hp, maxHp);
    ctx.globalAlpha = 1;
  }

  for (const { e, t } of active) if (knows(e)) drawEffectOver(e, t, move);
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

/** Ranks with ties sharing a place: 10, 7, 7, 3 gives 1, 2, 2, 4. @param {number[]} stashes */
function ranks(stashes) {
  return stashes.map((s) => 1 + stashes.filter((o) => o > s).length);
}

/** Clan indices in rank order, tied clans in seat order. @param {number[]} place */
function byRank(place) {
  return place.map((_, c) => c).sort((a, b) => place[a] - place[b] || a - b);
}

/**
 * Sees the game through clan `c`'s eyes, or everything for -1 or a seat that
 * is not in this game. The address keeps `?view=N` so the view can be linked to.
 *
 * @param {number} c
 */
function setView(c) {
  view = game && c >= 0 && c < game.teams.length ? c : -1;
  fogKey = "";
  const url = new URL(location.href);
  if (view < 0) url.searchParams.delete("view");
  else url.searchParams.set("view", String(view + 1));
  history.replaceState(null, "", url);

  rows.forEach(({ row }, i) => row.classList.toggle("viewing", i === view));
  document.body.classList.toggle("viewing", view >= 0);
  document.body.style.setProperty("--view", view >= 0 ? clanColors[view] : "transparent");
  seenByEl.hidden = view < 0;
  if (game && view >= 0) {
    const name = document.createElement("b");
    name.textContent = clanName(view);
    name.style.color = clanColors[view];
    seenByEl.replaceChildren("seen by ", name);
  }
}

/** A small sprite icon for a clan's gnome, in its kit once that is painted. @param {number} clan @param {number} pose */
function gnomeIcon(clan, pose) {
  const el = document.createElement("span");
  el.className = "gnome-icon";
  el.dataset.clan = String(clan);
  el.dataset.pose = String(pose);
  paintIcon(el);
  return el;
}

/** A clan's name, or its team's name in a game from before clans had names of their own. @param {number} c */
function clanName(c) {
  return game?.clans?.[c]?.name ?? game?.teams[c] ?? "";
}

/** Shows a gnome icon from its clan's painted sheet, or from the seat's row of `sprites/gnomes.png`. @param {HTMLElement} el */
function paintIcon(el) {
  const clan = Number(el.dataset.clan);
  const pose = Number(el.dataset.pose);
  const sheet = kitSheets[clan]?.gnomes;
  if (sheet) {
    el.style.backgroundImage = `url(${sheet.toDataURL()})`;
    el.style.backgroundSize = "1200% 100%";
    el.style.backgroundPosition = `${(pose * 100) / 11}% 0%`;
  } else {
    el.style.backgroundPosition = `${(pose * 100) / 11}% ${((clan % 4) * 100) / 3}%`;
  }
}

function buildPanel() {
  if (!game) return;
  clansEl.replaceChildren();
  rows = game.teams.map((team, c) => {
    const name = clanName(c);
    const row = document.createElement("div");
    row.className = "clan";
    row.style.setProperty("--clan", clanColors[c]);
    row.title = `See the game as ${name} sees it; again for everything (0)`;
    row.onclick = () => setView(view === c ? -1 : c);
    const rank = document.createElement("div");
    rank.className = "rank";
    const avatar = gnomeIcon(c, POSE.IDLE);
    avatar.classList.add("avatar");
    const who = document.createElement("div");
    const nameEl = document.createElement("div");
    nameEl.className = "name";
    nameEl.textContent = name;
    nameEl.title = name === team ? name : `${name}, played by ${team}`;
    const stats = document.createElement("div");
    stats.className = "stats";
    who.append(nameEl, stats);
    const stash = document.createElement("div");
    stash.className = "stash";
    stash.title = "Stash";
    row.append(rank, avatar, who, stash);
    clansEl.append(row);
    return { row, rank, stash, stats };
  });
  document.title = `${game.teams.map((_, c) => clanName(c)).join(" · ")} · Underpants Game`;
}

/** @param {HTMLElement} el @param {[number, string][]} parts */
function setStats(el, parts) {
  el.replaceChildren();
  parts.forEach(([n, word], i) => {
    if (i) el.append(" · ");
    const b = document.createElement("b");
    b.textContent = String(n);
    el.append(b, ` ${word}`);
  });
}

function updatePanel() {
  if (!game || !frames.length) return;
  const f = frames[pos];
  const place = ranks(f.stashes);
  rows.forEach((row, c) => {
    const awake = f.gnomes.filter((g) => g.clan === c);
    const asleep = f.sleeping.filter((g) => g.clan === c).length;
    const carried = awake.filter((g) => g.carrying).length;
    row.rank.textContent = String(place[c]);
    row.stash.textContent = String(f.stashes[c] ?? 0);
    setStats(row.stats, [[awake.length, "awake"], [asleep, "asleep"], [carried, "carried"]]);
  });
  // Rows stand in rank order, tied clans in seat order. Moved only when the
  // order changes, so a row under the pointer is not taken away every frame.
  const order = byRank(place);
  if (order.some((c, i) => clansEl.children[i] !== rows[c].row)) {
    clansEl.append(...order.map((c) => rows[c].row));
  }
  turnEl.textContent = String(f.turn);
  turnsEl.textContent = `/ ${game.config.turns}`;
  liveEl.hidden = ended;
  liveEl.classList.toggle("on", live);

  const length = scrubLength();
  const played = (100 * pos) / length;
  scrubParts.played.style.width = `${played}%`;
  scrubParts.knob.style.left = `${played}%`;
  scrubParts.buffered.style.width = `${(100 * lastIndex()) / length}%`;

  const over = ended && pos === lastIndex();
  finalBox.hidden = !over;
  if (over) {
    ranking.replaceChildren(...order.map((c) => {
      const li = document.createElement("li");
      // Every clan sharing first place stands out, not only the first listed.
      if (place[c] === 1) li.className = "top";
      const placeEl = document.createElement("span");
      placeEl.className = "place";
      placeEl.textContent = `${place[c]}.`;
      const icon = gnomeIcon(c, place[c] === 1 ? POSE.CHEER : POSE.IDLE);
      const name = document.createElement("span");
      name.textContent = game ? clanName(c) : "";
      name.style.color = clanColors[c];
      const underpants = document.createElement("span");
      underpants.className = "underpants";
      underpants.textContent = `${f.stashes[c]} underpants`;
      li.append(placeEl, icon, name, underpants);
      return li;
    }));
  }
  drawChart();
}

/** Every clan's stash over the turns shown so far, never past the frame on screen. */
function drawChart() {
  if (!game || !frames.length) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(chart.clientWidth * dpr));
  const h = Math.max(1, Math.round(chart.clientHeight * dpr));
  if (chart.width !== w || chart.height !== h) {
    chart.width = w;
    chart.height = h;
  }
  const c = chartCtx;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, w, h);

  // Labels follow the panel's text size, which grows with the screen.
  const font = Math.round(parseFloat(getComputedStyle(chart).fontSize) * 0.65 * dpr);
  const left = font * 2.6;
  const right = 6 * dpr;
  const top = font * 0.8;
  const bottom = font * 1.8;
  const plotW = w - left - right;
  const plotH = h - top - bottom;
  if (plotW < 10 || plotH < 10) return;

  let most = 0;
  for (let i = 0; i <= pos; i++) for (const s of frames[i].stashes) most = Math.max(most, s);
  // A round top: 10, 20, 50, 100, 200 ...
  let yMax = 10;
  for (let k = 1; yMax < most; k++) yMax = [1, 2, 5][k % 3] * 10 ** (1 + Math.floor(k / 3));
  const xMax = Math.max(1, game.config.turns, lastIndex());
  const X = (/** @type {number} */ turn) => left + (plotW * turn) / xMax;
  const Y = (/** @type {number} */ v) => top + plotH * (1 - v / yMax);

  c.font = `${font}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  c.fillStyle = "#6f788a";
  c.strokeStyle = "#252a35";
  c.lineWidth = dpr;
  c.textBaseline = "middle";
  c.textAlign = "right";
  for (const v of [0, yMax / 2, yMax]) {
    c.beginPath();
    c.moveTo(left, Math.round(Y(v)) + 0.5);
    c.lineTo(w - right, Math.round(Y(v)) + 0.5);
    c.stroke();
    c.fillText(String(v), left - font * 0.5, Y(v));
  }
  c.textBaseline = "top";
  c.textAlign = "left";
  c.fillText("0", left, h - bottom + font * 0.5);
  c.textAlign = "right";
  c.fillText(`turn ${xMax}`, w - right, h - bottom + font * 0.5);
  c.textAlign = "center";
  c.fillText("stash", left + plotW / 2, h - bottom + font * 0.5);

  // Stepped lines: a stash changes at a turn and holds until the next change.
  c.lineWidth = 2.5 * dpr;
  c.lineJoin = "round";
  game.teams.forEach((_, clan) => {
    c.strokeStyle = clanColors[clan];
    c.beginPath();
    c.moveTo(X(0), Y(frames[0].stashes[clan] ?? 0));
    for (let i = 1; i <= pos; i++) {
      c.lineTo(X(i), Y(frames[i - 1].stashes[clan] ?? 0));
      c.lineTo(X(i), Y(frames[i].stashes[clan] ?? 0));
    }
    c.stroke();
  });
  c.strokeStyle = "#6f788a";
  c.lineWidth = dpr;
  c.beginPath();
  c.moveTo(Math.round(X(pos)) + 0.5, top);
  c.lineTo(Math.round(X(pos)) + 0.5, top + plotH);
  c.stroke();
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

let lastTick = performance.now();

/** @param {number} now */
function tick(now) {
  // A hidden tab gets no frames; do not make up for the whole gap on return.
  const dt = Math.min(now - lastTick, 250);
  lastTick = now;
  if (game && frames.length) {
    if (live) {
      if (pos < lastIndex()) show(lastIndex(), true);
    } else if (playing) {
      const ms = interval();
      banked += dt;
      if (pos >= lastIndex()) {
        // Waiting at the newest frame: show the next one as soon as it arrives.
        banked = Math.min(banked, ms);
        if (ended) setPlaying(false);
      }
      while (banked >= ms && pos < lastIndex()) {
        banked -= ms;
        show(pos + 1, true);
      }
    }
    draw(now);
  }
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

$("play", HTMLButtonElement).onclick = () => {
  if (live) live = false;
  setPlaying(!playing);
  updatePanel();
};
$("back", HTMLButtonElement).onclick = () => step(-1);
$("fwd", HTMLButtonElement).onclick = () => step(1);
$("first", HTMLButtonElement).onclick = () => jump(0);
$("last", HTMLButtonElement).onclick = () => (ended ? jump(lastIndex()) : setLive(true));
liveEl.onclick = () => setLive(!live);
speedEl.onchange = () => {
  speed = Number(speedEl.value);
  speedEl.blur();
};

/** @param {PointerEvent} e */
function scrubTo(e) {
  const r = scrub.getBoundingClientRect();
  jump(clamp((e.clientX - r.left) / r.width, 0, 1) * scrubLength());
}
scrub.addEventListener("pointerdown", (e) => {
  scrub.setPointerCapture(e.pointerId);
  scrubTo(e);
});
scrub.addEventListener("pointermove", (e) => {
  if (scrub.hasPointerCapture(e.pointerId)) scrubTo(e);
});

window.addEventListener("keydown", (e) => {
  if (!game || e.metaKey || e.ctrlKey || e.altKey) return;
  const by = e.shiftKey ? 10 : 1;
  switch (e.key) {
    case " ":
      $("play", HTMLButtonElement).click();
      break;
    case "ArrowLeft":
      step(-by);
      break;
    case "ArrowRight":
      step(by);
      break;
    case "ArrowUp":
      changeSpeed(1);
      break;
    case "ArrowDown":
      changeSpeed(-1);
      break;
    case "Home":
      jump(0);
      break;
    case "End":
      jump(lastIndex());
      break;
    case "l":
    case "L":
      setLive(!live);
      break;
    case "0":
    case "Escape":
      setView(-1);
      break;
    case "v":
    case "V":
      // The ride-along: this turn through one gnome's eyes, of the clan whose view is chosen.
      location.href = `fpv.html?turn=${pos}${view >= 0 ? `&clan=${view + 1}` : ""}`;
      break;
    case "f":
    case "F":
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen().catch(() => {});
      break;
    default:
      return;
  }
  // Keep a focused button or the speed list from also acting on the key.
  e.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
});

// The controls fade when the mouse rests, so they do not distract on the big screen.
let idleTimer = 0;
function wakeControls() {
  document.body.classList.remove("idle");
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => document.body.classList.add("idle"), 3000);
}
window.addEventListener("pointermove", wakeControls);
wakeControls();

new ResizeObserver(resize).observe(stage);
new ResizeObserver(drawChart).observe(chart);
// Moving the window to a screen with another pixel density changes no sizes.
(function watchDensity() {
  matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => {
    resize();
    watchDensity();
  }, { once: true });
})();

// ---------------------------------------------------------------------------
// The feed: start, then frame after frame, then end
// ---------------------------------------------------------------------------

// The game server hands the page a ticket for its stream. A local viewer has none, and needs none.
const ticketMeta = /** @type {HTMLMetaElement | null} */ (
  document.querySelector('meta[name="viewer-ticket"]')
);
const ticket = ticketMeta?.content ?? "";
const source = new EventSource(ticket ? `events?ticket=${encodeURIComponent(ticket)}` : "events");

// `?screen` in the address is for a big screen that shows the game inside another page:
// the map as large as it goes, and nothing to press.
if (new URLSearchParams(location.search).has("screen")) document.body.classList.add("screen");

// `?view=N` in the address, 1 to 4, opens the game as the clan in that seat sees it.
const viewAt = Number(new URLSearchParams(location.search).get("view") ?? 0) - 1;

source.addEventListener("start", (e) => {
  const start = /** @type {GameStart} */ (JSON.parse(e.data));
  // A reconnect to the same game resends it from the start; keep what we have.
  if (game && JSON.stringify(start) === JSON.stringify(game)) return;
  game = start;
  wornKits = start.kits?.length === start.teams.length
    ? start.kits
    : start.teams.map((_, c) => seatKit(c));
  clanColors = wornKits.map((k) => k.accent);
  kitSheets = [];
  paintKits();
  frames = [];
  ended = false;
  pos = 0;
  shown = false;
  stepFrom = -1;
  effects = [];
  facing.clear();
  carriedVariant.clear();
  live = false;
  setPlaying(true);
  buildPanel();
  sight = new Sight(start.map.size, start.config.vision, start.teams.length);
  setView(viewAt);
  resize();
  message.textContent = "Waiting for the first turn…";
});

// `?turn=N` in the address opens the game paused on that turn, so a moment can be linked to.
let openAt = Number(new URLSearchParams(location.search).get("turn") ?? NaN);

source.addEventListener("frame", (e) => {
  const f = /** @type {Frame} */ (JSON.parse(e.data));
  // Frame i is the result of turn i, so a resent frame lands on itself.
  if (f.turn > frames.length) return;
  frames[f.turn] = f;
  sight?.add(f.turn, f);
  if (f.turn === openAt && openAt > 0) {
    openAt = NaN;
    message.textContent = "";
    // The turn before first, so the turn asked for arrives as a step and shows its events.
    jump(f.turn - 1);
    step(1);
    return;
  }
  if (frames.length === 1) {
    message.textContent = "";
    show(0, false);
  }
  updatePanel();
});

source.addEventListener("end", () => {
  ended = true;
  live = false;
  // Stop here, or EventSource reconnects and asks for the game again.
  source.close();
  updatePanel();
});

source.onerror = () => {
  if (!ended && !frames.length) message.textContent = "Connection lost, retrying…";
};

requestAnimationFrame(tick);
