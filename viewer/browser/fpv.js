// deno-lint-ignore-file no-window no-window-prefix -- this runs in a browser, where `window` is the global.
// @ts-check
/// <reference no-default-lib="true" />
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/// <reference lib="esnext" />

// The ride-along: the game through one gnome's eyes, full screen. It reads the
// same /events feed as the map viewer and plays it at its own pace. The world
// is a grid of square tiles, so the walls and the floor are ray cast in
// software at a low resolution, and gnomes, underpants and burrows are drawn
// over them as flat sprites that always face the camera.

/** @typedef {import("../../engine/types.ts").Pos} Pos */
/** @typedef {import("../../engine/types.ts").Frame} Frame */
/** @typedef {import("../../engine/types.ts").FrameGnome} FrameGnome */
/** @typedef {import("../../engine/types.ts").GameMap} GameMap */
/** @typedef {import("../../engine/types.ts").Config} Config */
/** The `start` message, as `GameStart` in viewer/stream.ts. @typedef {{ map: GameMap; teams: string[]; config: Config; kits?: import("./kits.js").KitColours[] }} GameStart */

import { paintKit, seatKit } from "./kits.js";

/**
 * Where a gnome is at some point between two frames, in tiles. `dx` and `dy`
 * are the step it is taking, or 0 when it stands still.
 *
 * @typedef {{ x: number; y: number; dx: number; dy: number; g: FrameGnome }} Place
 */

/**
 * A flat sprite standing in the world. `x` and `y` are the middle of its foot
 * in tiles, `z` how far its bottom edge is above the floor.
 *
 * @typedef {{ x: number; y: number; z: number; w: number; h: number;
 *   img: HTMLImageElement | HTMLCanvasElement; sx: number; sy: number; sw: number; sh: number;
 *   flip: boolean; alpha: number; hp: number; depth: number }} Billboard
 */

/** Pose columns in `sprites/gnomes.png`, as in the map viewer. */
const POSE = {
  IDLE: 0,
  CARRY_IDLE: 4,
  ATTACK: 7,
  HIT: 8,
  KO: 9,
  CHEER: 10,
};
const WALK_CYCLE = [1, 2, 3, 2];
const CARRY_CYCLE = [5, 6];
const GNOME_CELL = 96;
const UNDERPANTS_CELL = 96;
const UNDERPANTS_COLS = 4;
const UNDERPANTS_VARIANTS = 11;
const BASKET_INDEX = 11;
const BURROW_W = 128;
const BURROW_H = 96;
const TILE_CELL = 64;
/** `sprites/giant.png` is one sprite, drawn by viewer/giant_sprite.ts. */
const GIANT_W = 160;
const GIANT_H = 120;

/** The picture is this many pixels high and scaled up to the window, which suits the pixel art. */
const SCREEN_H = 400;
/** Horizontal field of view. */
const FOV = (78 * Math.PI) / 180;
/** Heights in tiles: a gnome's eyes, the walls, and a gnome sprite's cell. */
const EYE = 0.6;
const EYE_FALLEN = 0.16;
const WALL_H = 2;
const GNOME_SIZE = 1.15;
/** The dark starts at `NEAR` tiles and is complete at `vision + FAR_PAST` tiles. */
const NEAR = 1.5;
const FAR_PAST = 3;
const FOG_R = 9;
const FOG_G = 11;
const FOG_B = 15;
/** How much of a sprite shows through a wall: walls do not block a gnome's sight. */
const THROUGH_WALL = 0.22;
/** Turns ahead the camera looks, and how much each counts, so it turns before the gnome does. */
const LOOK_AHEAD = [1, 0.8, 0.6, 0.4];
const SPEEDS = [1, 2, 3, 4, 6, 8, 12, 20];

// ---------------------------------------------------------------------------
// Elements and sprites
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

const canvas = $("view", HTMLCanvasElement);
const whoEl = $("who", HTMLElement);
const turnEl = $("turn", HTMLElement);
const messageEl = $("message", HTMLElement);
const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));

/**
 * `gnomesKit` and `burrowsKit` mark which pixels of the sheets' first rows are
 * hat and tunic (see viewer/kit_masks.ts).
 * @type {{ gnomes: HTMLImageElement | null; gnomesKit: HTMLImageElement | null; underpants: HTMLImageElement | null; giant: HTMLImageElement | null; burrows: HTMLImageElement | null; burrowsKit: HTMLImageElement | null }}
 */
const sprites = {
  gnomes: null,
  gnomesKit: null,
  underpants: null,
  giant: null,
  burrows: null,
  burrowsKit: null,
};

/** The colours each seat wears, as on the map. @type {import("./kits.js").KitColours[]} */
let wornKits = [];

/**
 * Each seat's gnome sheet (one row of poses) and burrow sheet (shut and open),
 * painted in its kit. Empty until the game starts and the sheets are in.
 * @type {{ gnomes: HTMLCanvasElement; burrows: HTMLCanvasElement }[]}
 */
let kitSheets = [];

/** The tile sheet's pixels, for the walls and the floor. Plain colours until it has loaded. */
let tilePixels = new Uint32Array(TILE_CELL * 4 * TILE_CELL * 2);
let tileSheetW = TILE_CELL * 4;
tilePixels.fill(0xff3b302a, 0, tilePixels.length / 2);
tilePixels.fill(0xff68544b, tilePixels.length / 2);

/** @param {string} src @param {(img: HTMLImageElement) => void} onReady */
function loadImage(src, onReady) {
  const img = new Image();
  img.onload = () => onReady(img);
  img.src = src;
}

loadImage("sprites/gnomes.png", (img) => (sprites.gnomes = img, paintKits()));
loadImage("sprites/gnomes-kit.png", (img) => (sprites.gnomesKit = img, paintKits()));
loadImage("sprites/underpants.png", (img) => sprites.underpants = img);
loadImage("sprites/giant.png", (img) => sprites.giant = img);
loadImage("sprites/burrows.png", (img) => (sprites.burrows = img, paintKits()));
loadImage("sprites/burrows-kit.png", (img) => (sprites.burrowsKit = img, paintKits()));
loadImage("sprites/tiles.png", (img) => {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext("2d"));
  g.drawImage(img, 0, 0);
  tilePixels = new Uint32Array(g.getImageData(0, 0, img.width, img.height).data.buffer);
  tileSheetW = img.width;
});

/**
 * The first row of `sheet`, `w` wide, painted in `kit` where `mask` says, as on the map.
 * @param {HTMLImageElement} sheet @param {HTMLImageElement} mask @param {number} w @param {import("./kits.js").KitColours} kit
 */
function paintSheet(sheet, mask, w, kit) {
  const h = GNOME_CELL;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g =
    /** @type {CanvasRenderingContext2D} */ (c.getContext("2d", { willReadFrequently: true }));
  g.drawImage(mask, 0, 0);
  const where = g.getImageData(0, 0, w, h).data;
  g.clearRect(0, 0, w, h);
  g.drawImage(sheet, 0, 0, w, h, 0, 0, w, h);
  const pixels = g.getImageData(0, 0, w, h);
  paintKit(pixels.data, where, kit);
  g.putImageData(pixels, 0, 0);
  return c;
}

/** Paints every seat's sheets in its kit, once the game has started and the sheets are in. */
function paintKits() {
  const { gnomes, gnomesKit, burrows, burrowsKit } = sprites;
  if (!game || !gnomes || !gnomesKit || !burrows || !burrowsKit) return;
  kitSheets = wornKits.map((kit) => ({
    gnomes: paintSheet(gnomes, gnomesKit, GNOME_CELL * 12, kit),
    burrows: paintSheet(burrows, burrowsKit, BURROW_W * 2, kit),
  }));
}

/** A seat's gnome sheet and the row its gnomes are on. @param {number} clan */
function gnomeSheet(clan) {
  const painted = kitSheets[clan];
  return painted ? { img: painted.gnomes, row: 0 } : { img: sprites.gnomes, row: clan % 4 };
}

/** The map viewer's hash, so both views pick the same tile and underpants variants. @param {number} a @param {number} b @param {number} c */
function hash3(a, b, c) {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** @param {{ clan: number; id: number }} g */
const key = (g) => `${g.clan}:${g.id}`;

// ---------------------------------------------------------------------------
// The game as received, and where playback is
// ---------------------------------------------------------------------------

/** @type {GameStart | null} */
let game = null;
/** @type {Frame[]} */
let frames = [];
/** Per frame, its gnomes by key. @type {Map<string, FrameGnome>[]} */
let gnomesAt = [];
/** Per frame, where each gnome knocked out that turn fell. @type {Map<string, Pos>[]} */
let knockoutsAt = [];
let ended = false;

/** Where playback is, in turns. Its whole part is the frame, the rest how far into the next step. */
let playhead = 0;
let playing = true;
/** Turns per second. */
let speed = 4;

/** Per tile: the floor's column in the tile sheet, or 255 for a wall. */
let floorTile = new Uint8Array(0);
/** Per tile: the wall's column in the tile sheet. */
let wallTile = new Uint8Array(0);

const params = new URLSearchParams(location.search);
/** The gnome ridden along with. */
let clan = Math.max(0, Number(params.get("clan") ?? 1) - 1) || 0;
let gnomeId = params.has("gnome") ? Number(params.get("gnome")) : -1;
/** `?turn=N` opens on that turn. */
let openAt = Number(params.get("turn") ?? 0) || 0;

/** The camera: its place in tiles, the way it looks in radians, and its height. */
const cam = { x: 0, y: 0, angle: 0, eye: EYE, placed: false };

const lastIndex = () => frames.length - 1;

// ---------------------------------------------------------------------------
// Where gnomes are between frames
// ---------------------------------------------------------------------------

/**
 * Where gnome `k` is at turn `t`, or null while it is not on the map. A gnome
 * knocked out next turn walks to where it falls.
 *
 * @param {string} k
 * @param {number} t
 * @returns {Place | null}
 */
function placeAt(k, t) {
  const last = lastIndex();
  const i = clamp(Math.floor(t), 0, last);
  const a = gnomesAt[i].get(k);
  if (!a) return null;
  if (i >= last) return { x: a.x, y: a.y, dx: 0, dy: 0, g: a };
  /** @type {Pos | undefined} */
  const b = gnomesAt[i + 1].get(k) ?? knockoutsAt[i + 1].get(k);
  // Only a one-tile step is a move; anything else stays put until the next frame.
  if (!b || Math.abs(b.x - a.x) + Math.abs(b.y - a.y) !== 1) {
    return { x: a.x, y: a.y, dx: 0, dy: 0, g: a };
  }
  const frac = t - i;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return { x: a.x + dx * frac, y: a.y + dy * frac, dx, dy, g: a };
}

/**
 * The way gnome `k` is heading at turn `t`, from where it will be over the
 * next few turns, or null if it is going nowhere. Looking ahead turns a zigzag
 * into a diagonal and starts a turn before the corner.
 *
 * @param {string} k
 * @param {number} t
 * @returns {number | null}
 */
function headingAhead(k, t) {
  const from = placeAt(k, t);
  if (!from) return null;
  let vx = 0;
  let vy = 0;
  let prev = from;
  for (let n = 0; n < LOOK_AHEAD.length; n++) {
    const p = placeAt(k, Math.min(t + n + 1, lastIndex()));
    // Knocked out, or woken somewhere else: the walk ends there.
    if (!p || Math.abs(p.x - prev.x) + Math.abs(p.y - prev.y) > 1.5) break;
    vx += LOOK_AHEAD[n] * (p.x - from.x);
    vy += LOOK_AHEAD[n] * (p.y - from.y);
    prev = p;
  }
  return Math.hypot(vx, vy) < 0.05 ? null : Math.atan2(vy, vx);
}

/**
 * The way gnome `k` last walked before turn `t`, or towards the middle of the
 * map if it has not moved yet.
 *
 * @param {string} k
 * @param {number} t
 * @param {Pos} at
 */
function headingBehind(k, t, at) {
  for (let i = Math.min(Math.floor(t), lastIndex()); i > 0; i--) {
    const b = gnomesAt[i].get(k);
    const a = gnomesAt[i - 1].get(k);
    if (!a || !b) break;
    if (a.x !== b.x || a.y !== b.y) return Math.atan2(b.y - a.y, b.x - a.x);
  }
  const mid = (game?.map.size ?? 0) / 2;
  return Math.atan2(mid - at.y - 0.5, mid - at.x - 0.5);
}

// ---------------------------------------------------------------------------
// Choosing the gnome
// ---------------------------------------------------------------------------

/** The ids of clan `c`'s gnomes at frame `i`, awake first and then asleep, each in id order. @param {number} c @param {number} i */
function roster(c, i) {
  const f = frames[i];
  if (!f) return [];
  const ids = (/** @type {{ clan: number; id: number }[]} */ list) =>
    list.filter((g) => g.clan === c).map((g) => g.id).sort((a, b) => a - b);
  return [...ids(f.gnomes), ...ids(f.sleeping)];
}

/** Rides along with gnome `id` of clan `c`, and keeps the choice in the address. @param {number} c @param {number} id */
function ride(c, id) {
  clan = c;
  gnomeId = id;
  cam.placed = false;
  const url = new URL(location.href);
  url.searchParams.set("clan", String(clan + 1));
  url.searchParams.set("gnome", String(gnomeId));
  url.searchParams.delete("turn");
  history.replaceState(null, "", url);
}

/** Makes sure the gnome ridden along with exists at the frame shown, or picks the clan's first. */
function settle() {
  if (!game || !frames.length) return;
  if (clan >= game.teams.length) clan = 0;
  const ids = roster(clan, Math.floor(playhead));
  if (!ids.includes(gnomeId) && ids.length) ride(clan, ids[0]);
}

/** The next or previous gnome of the clan, in id order. @param {number} by */
function switchGnome(by) {
  const ids = roster(clan, Math.floor(playhead)).sort((a, b) => a - b);
  if (!ids.length) return;
  const at = ids.indexOf(gnomeId);
  ride(clan, ids[(at + by + ids.length) % ids.length]);
}

/** The next or previous clan, and its first gnome. @param {number} by */
function switchClan(by) {
  if (!game) return;
  const n = game.teams.length;
  const c = (clan + by + n) % n;
  const ids = roster(c, Math.floor(playhead));
  ride(c, ids.length ? ids[0] : -1);
}

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

let W = 0;
const H = SCREEN_H;
/** Pixels per tile at one tile's distance. */
let F = 1;
/** @type {ImageData} */
let image;
let pixels = new Uint32Array(0);
/** Per column, how far away its wall is. */
let zbuf = new Float32Array(0);
/** Per row above the horizon, the colour of the dark overhead. */
const sky = new Uint32Array(H >> 1);

/** A pixel as the image data keeps it. @param {number} r @param {number} g @param {number} b */
const rgb = (r, g, b) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
const FOG_PIXEL = rgb(FOG_R, FOG_G, FOG_B);

function resize() {
  const w = clamp(Math.round((H * window.innerWidth) / Math.max(1, window.innerHeight)), 240, 1400);
  if (w === W) return;
  W = w;
  canvas.width = W;
  canvas.height = H;
  F = (W / 2) / Math.tan(FOV / 2);
  image = ctx.createImageData(W, H);
  pixels = new Uint32Array(image.data.buffer);
  zbuf = new Float32Array(W);
  // The gloom overhead: a little lighter high up, the fog's own colour towards the horizon.
  for (let y = 0; y < sky.length; y++) {
    const k = clamp(1 - y / (sky.length * 0.7), 0, 1) ** 2;
    sky[y] = rgb(FOG_R + 22 * k, FOG_G + 20 * k, FOG_B + 30 * k);
  }
}

/** How much light is left at `d` tiles: 1 near, 0 where the dark is complete. @param {number} d @param {number} far */
function lightAt(d, far) {
  const f = clamp((d - NEAR) / (far - NEAR), 0, 1);
  return 1 - f * f;
}

/** Which tile-sheet column each tile's floor and wall use, worked out once per map. */
function prepareMap() {
  if (!game) return;
  const { size, rows, burrows } = game.map;
  floorTile = new Uint8Array(size * size);
  wallTile = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const k = y * size + x;
      if (rows[y][x] === "#") {
        floorTile[k] = 255;
        wallTile[k] = hash3(x, y, 3) % 3 === 0 ? 2 : 3;
      } else {
        const h = hash3(x, y, 7) % 10;
        floorTile[k] = h === 0 ? 3 : h % 2;
      }
    }
  }
  // The rug around each burrow.
  for (const p of burrows) {
    for (let y = p.y - 1; y <= p.y + 1; y++) {
      for (let x = p.x - 1; x <= p.x + 1; x++) {
        if (x >= 0 && y >= 0 && x < size && y < size && floorTile[y * size + x] !== 255) {
          floorTile[y * size + x] = 2;
        }
      }
    }
  }
}

/**
 * The overhead dark, the floor and the walls, into `pixels`, and each column's
 * wall distance into `zbuf`.
 *
 * @param {number} far where the dark is complete, in tiles
 */
function castWorld(far) {
  if (!game) return;
  const size = game.map.size;
  const half = H >> 1;
  const dirX = Math.cos(cam.angle);
  const dirY = Math.sin(cam.angle);
  // The map's y grows southwards, so looking east the right-hand side is south.
  const rightX = -dirY;
  const rightY = dirX;
  const cx = cam.x;
  const cy = cam.y;
  const tex = tilePixels;
  const tw = tileSheetW;

  for (let y = 0; y < half; y++) pixels.fill(sky[y], y * W, (y + 1) * W);

  // The floor, row by row: every pixel of a row is equally far away.
  const left = (0.5 - W / 2) / F;
  for (let y = half; y < H; y++) {
    const dist = (cam.eye * F) / (y + 0.5 - half);
    const light = lightAt(dist, far);
    const row = y * W;
    if (light <= 0.01) {
      pixels.fill(FOG_PIXEL, row, row + W);
      continue;
    }
    let wx = cx + dist * (dirX + rightX * left);
    let wy = cy + dist * (dirY + rightY * left);
    const stepX = (dist * rightX) / F;
    const stepY = (dist * rightY) / F;
    for (let x = 0; x < W; x++, wx += stepX, wy += stepY) {
      const tx = Math.floor(wx);
      const ty = Math.floor(wy);
      let p = FOG_PIXEL;
      if (tx >= 0 && ty >= 0 && tx < size && ty < size) {
        const col = floorTile[ty * size + tx];
        if (col !== 255) {
          const u = ((wx - tx) * TILE_CELL) | 0;
          const v = ((wy - ty) * TILE_CELL) | 0;
          const t = tex[v * tw + col * TILE_CELL + u];
          p = 0xff000000 |
            ((FOG_B + (((t >> 16) & 255) - FOG_B) * light) << 16) |
            ((FOG_G + (((t >> 8) & 255) - FOG_G) * light) << 8) |
            (FOG_R + ((t & 255) - FOG_R) * light);
        }
      }
      pixels[row + x] = p;
    }
  }

  // The walls, column by column: step each ray from tile edge to tile edge until it hits one.
  for (let x = 0; x < W; x++) {
    const camX = (x + 0.5 - W / 2) / F;
    const rx = dirX + rightX * camX;
    const ry = dirY + rightY * camX;
    let mx = Math.floor(cx);
    let my = Math.floor(cy);
    const ddx = Math.abs(1 / rx);
    const ddy = Math.abs(1 / ry);
    const sx = rx < 0 ? -1 : 1;
    const sy = ry < 0 ? -1 : 1;
    let sideX = (rx < 0 ? cx - mx : mx + 1 - cx) * ddx;
    let sideY = (ry < 0 ? cy - my : my + 1 - cy) * ddy;
    let side = 0;
    let dist = 0;
    let hit = false;
    while (dist < far) {
      if (sideX < sideY) {
        dist = sideX;
        sideX += ddx;
        mx += sx;
        side = 0;
      } else {
        dist = sideY;
        sideY += ddy;
        my += sy;
        side = 1;
      }
      if (mx < 0 || my < 0 || mx >= size || my >= size || floorTile[my * size + mx] === 255) {
        hit = true;
        break;
      }
    }
    zbuf[x] = hit ? dist : Infinity;
    if (!hit || dist >= far) continue;
    dist = Math.max(dist, 0.02);
    // Walls that run north to south are a little darker, so corners read.
    const light = lightAt(dist, far) * (side ? 0.78 : 1);
    const along = side ? cx + dist * rx : cy + dist * ry;
    const u = ((along - Math.floor(along)) * TILE_CELL) | 0;
    const inside = mx >= 0 && my >= 0 && mx < size && my < size;
    const col = inside ? wallTile[my * size + mx] : 3;
    const texX = col * TILE_CELL + u;
    const top = half - ((WALL_H - cam.eye) * F) / dist;
    const bottom = half + (cam.eye * F) / dist;
    const y0 = Math.max(0, Math.ceil(top));
    const y1 = Math.min(H, Math.ceil(bottom));
    const perPixel = WALL_H / (bottom - top);
    for (let y = y0; y < y1; y++) {
      // Height above the floor; the wall tile repeats once per tile of height.
      const up = (bottom - y) * perPixel;
      const v = TILE_CELL - 1 - (((up - Math.floor(up)) * TILE_CELL) | 0);
      const t = tex[(TILE_CELL + v) * tw + texX];
      pixels[y * W + x] = 0xff000000 |
        ((FOG_B + (((t >> 16) & 255) - FOG_B) * light) << 16) |
        ((FOG_G + (((t >> 8) & 255) - FOG_G) * light) << 8) |
        (FOG_R + ((t & 255) - FOG_R) * light);
    }
  }
}

/**
 * Draws one sprite, lit by its distance. The part behind a wall shows faintly.
 *
 * @param {Billboard} b
 * @param {number} far
 * @param {number} maxHp
 */
function drawBillboard(b, far, maxHp) {
  const depth = b.depth;
  const dirX = Math.cos(cam.angle);
  const dirY = Math.sin(cam.angle);
  const side = (b.x - cam.x) * -dirY + (b.y - cam.y) * dirX;
  const w = (b.w * F) / depth;
  const h = (b.h * F) / depth;
  const left = W / 2 + (side * F) / depth - w / 2;
  const top = H / 2 + ((cam.eye - b.z) * F) / depth - h;
  const light = lightAt(depth, far) * b.alpha;
  if (light <= 0.02) return;
  const x0 = Math.max(0, Math.round(left));
  const x1 = Math.min(W, Math.round(left + w));
  // Runs of columns that are all in front of the wall, or all behind it.
  for (let a = x0; a < x1;) {
    const open = depth < zbuf[a];
    let e = a + 1;
    while (e < x1 && (depth < zbuf[e]) === open) e++;
    // x0 and x1 are rounded, so the edge runs can reach just past the sprite:
    // clamp, or a far sprite samples the next cell on its sheet.
    const u0 = Math.max(0, (a - left) / w);
    const u1 = Math.min(1, (e - left) / w);
    ctx.globalAlpha = open ? light : light * THROUGH_WALL;
    if (b.flip) {
      ctx.save();
      ctx.translate(a + e, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(b.img, b.sx + b.sw * (1 - u1), b.sy, b.sw * (u1 - u0), b.sh, a, top, e - a, h);
      ctx.restore();
    } else {
      ctx.drawImage(b.img, b.sx + b.sw * u0, b.sy, b.sw * (u1 - u0), b.sh, a, top, e - a, h);
    }
    a = e;
  }
  ctx.globalAlpha = 1;

  // HP pips over a hurt gnome that is in plain sight.
  const mid = Math.round(left + w / 2);
  if (b.hp >= 0 && b.hp < maxHp && mid >= 0 && mid < W && depth < zbuf[mid]) {
    const pip = Math.max(2, Math.round(w * 0.12));
    const gap = Math.max(1, Math.round(pip * 0.3));
    const x = Math.round(mid - (maxHp * (pip + gap) - gap) / 2);
    const y = Math.round(top - pip * 0.4);
    ctx.fillStyle = "rgba(8, 9, 12, 0.9)";
    ctx.fillRect(x - 1, y - 1, maxHp * (pip + gap) - gap + 2, Math.ceil(pip / 2) + 2);
    for (let n = 0; n < maxHp; n++) {
      ctx.fillStyle = n < b.hp ? "#ffffff" : "#6b2020";
      ctx.fillRect(x + n * (pip + gap), y, pip, Math.ceil(pip / 2));
    }
  }
}

/**
 * The sprites in sight at turn `t`: everything within the gnome's own square
 * of vision, and every burrow.
 *
 * @param {number} t
 * @param {string} self
 * @returns {Billboard[]}
 */
function billboards(t, self) {
  if (!game) return [];
  const i = clamp(Math.floor(t), 0, lastIndex());
  const frac = t - i;
  const f = frames[i];
  const vision = game.config.vision + 0.5;
  const rightX = -Math.sin(cam.angle);
  const rightY = Math.cos(cam.angle);
  /** @type {Billboard[]} */
  const out = [];
  const inSight = (/** @type {number} */ x, /** @type {number} */ y) =>
    Math.max(Math.abs(x + 0.5 - cam.x), Math.abs(y + 0.5 - cam.y)) <= vision;

  /**
   * @param {HTMLImageElement | HTMLCanvasElement | null} img
   * @param {number} x @param {number} y @param {number} z @param {number} w @param {number} h
   * @param {number} sx @param {number} sy @param {number} sw @param {number} sh
   * @param {boolean} [flip] @param {number} [alpha] @param {number} [hp]
   */
  const add = (img, x, y, z, w, h, sx, sy, sw, sh, flip = false, alpha = 1, hp = -1) => {
    if (!img) return;
    const depth = (x + 0.5 - cam.x) * Math.cos(cam.angle) + (y + 0.5 - cam.y) * Math.sin(cam.angle);
    if (depth < 0.2) return;
    out.push({ x: x + 0.5, y: y + 0.5, z, w, h, img, sx, sy, sw, sh, flip, alpha, hp, depth });
  };
  /** @param {number} x @param {number} y @param {number} z @param {number} size @param {number} index */
  const addUnderpants = (x, y, z, size, index) =>
    add(
      sprites.underpants,
      x,
      y,
      z,
      size,
      size,
      (index % UNDERPANTS_COLS) * UNDERPANTS_CELL,
      Math.floor(index / UNDERPANTS_COLS) * UNDERPANTS_CELL,
      UNDERPANTS_CELL,
      UNDERPANTS_CELL,
    );

  /** Giant underpants `w` tiles wide, their bottom edge `z` above the floor. @param {number} x @param {number} y @param {number} z @param {number} w @param {number} [alpha] */
  const addGiant = (x, y, z, w, alpha = 1) =>
    add(sprites.giant, x, y, z, w, w * (GIANT_H / GIANT_W), 0, 0, GIANT_W, GIANT_H, false, alpha);

  game.map.burrows.forEach((p, c) => {
    const painted = kitSheets[c]?.burrows;
    const row = painted ? 0 : c % 4;
    add(painted ?? sprites.burrows, p.x, p.y, 0, 1.5, 1.125, 0, row * BURROW_H, BURROW_W, BURROW_H);
  });

  for (const p of f.underpants) {
    if (!inSight(p.x, p.y)) continue;
    if (p.underpants >= 3) addUnderpants(p.x, p.y, 0, 0.85, BASKET_INDEX);
    else addUnderpants(p.x, p.y, 0, 0.55, hash3(p.x, p.y, 17) % UNDERPANTS_VARIANTS);
  }

  // Giant underpants lying about are always drawn, out of sight too, as on the
  // map: every clan knows where they are.
  const giants = f.giants ?? [];
  for (const g of giants) if (g.carrier === null) addGiant(g.x, g.y, 0, 1.5);

  // What happened last turn shows in the gnomes' poses for the first part of this one.
  /** @type {Map<string, { pose: number; towards?: Pos }>} */
  const acting = new Map();
  if (frac < 0.6) {
    for (const e of f.events) {
      if (e.type === "hit") {
        const victim = gnomesAt[i].get(key(e)) ?? knockoutsAt[i].get(key(e));
        acting.set(key(e), { pose: POSE.HIT });
        for (const by of e.by) acting.set(key(by), { pose: POSE.ATTACK, towards: victim });
      } else if (e.type === "deliver" || e.type === "wake" || e.type === "recruit") {
        if (!acting.has(key(e))) acting.set(key(e), { pose: POSE.CHEER });
      }
    }
  }

  for (const g of f.gnomes) {
    const k = key(g);
    if (k === self) continue;
    const p = placeAt(k, t);
    if (!p || !inSight(p.x, p.y)) continue;
    const act = acting.get(k);
    const moving = p.dx !== 0 || p.dy !== 0;
    let pose = g.carrying ? POSE.CARRY_IDLE : POSE.IDLE;
    let facing = 0;
    if (act) {
      pose = act.pose;
      if (act.towards) facing = (act.towards.x - p.x) * rightX + (act.towards.y - p.y) * rightY;
    } else if (moving) {
      pose = g.carrying
        ? CARRY_CYCLE[Math.floor(frac * CARRY_CYCLE.length) % CARRY_CYCLE.length]
        : WALK_CYCLE[Math.floor(frac * WALK_CYCLE.length) % WALK_CYCLE.length];
      facing = p.dx * rightX + p.dy * rightY;
    }
    // The sheet's gnomes walk and strike to the right; mirror them when they go left on screen.
    const sheet = gnomeSheet(g.clan);
    add(
      sheet.img,
      p.x,
      p.y,
      -0.045,
      GNOME_SIZE,
      GNOME_SIZE,
      pose * GNOME_CELL,
      sheet.row * GNOME_CELL,
      GNOME_CELL,
      GNOME_CELL,
      facing < -0.3,
      1,
      g.hp,
    );
    if (g.giant) addGiant(p.x, p.y, 0.62, 1.2);
    else if (g.carrying) {
      addUnderpants(p.x, p.y, 0.66, 0.56, hash3(g.clan, g.id, 91) % UNDERPANTS_VARIANTS);
    }
  }

  // A carried giant underpants whose carrier is out of sight shows on its own,
  // fainter, where the carrier walks.
  for (const g of giants) {
    if (!g.carrier || key(g.carrier) === self) continue;
    const p = placeAt(key(g.carrier), t) ?? { x: g.x, y: g.y };
    if (!inSight(p.x, p.y)) addGiant(p.x, p.y, 0.62, 1.2, 0.8);
  }

  // Gnomes knocked out last turn lie where they fell and fade.
  for (const e of f.events) {
    if (e.type !== "knockout" || key(e) === self || !inSight(e.x, e.y)) continue;
    const sheet = gnomeSheet(e.clan);
    add(
      sheet.img,
      e.x,
      e.y,
      -0.045,
      GNOME_SIZE,
      GNOME_SIZE,
      POSE.KO * GNOME_CELL,
      sheet.row * GNOME_CELL,
      GNOME_CELL,
      GNOME_CELL,
      false,
      1 - frac,
    );
  }

  return out.sort((a, b) => b.depth - a.depth);
}

/** The shortest way round from angle `from` to angle `to`. @param {number} to @param {number} from */
function turn(to, from) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Puts the camera on the gnome and draws the picture.
 *
 * @param {number} dt ms since the last picture
 */
function draw(dt) {
  if (!game || !frames.length || !W) return;
  settle();
  const t = playhead;
  const i = clamp(Math.floor(t), 0, lastIndex());
  const frac = t - i;
  const f = frames[i];
  const self = `${clan}:${gnomeId}`;
  const far = game.config.vision + FAR_PAST;

  const place = placeAt(self, t);
  let asleepFor = 0;
  /** @type {Pos | null} */
  let at = place;
  if (!place) {
    // Knocked out: the camera lies where the gnome fell until it wakes.
    for (let k = i; k > 0 && !at; k--) {
      at = knockoutsAt[k].get(self) ?? null;
      asleepFor = t - k;
    }
  }

  if (at) {
    const x = at.x + 0.5;
    const y = at.y + 0.5;
    // A new gnome, a jump in time or waking at the burrow: look the right way at once.
    const jumped = !cam.placed || Math.hypot(x - cam.x, y - cam.y) > 1.5;
    cam.x = x;
    cam.y = y;
    cam.placed = true;
    const ahead = place ? headingAhead(self, t) : null;
    if (jumped) {
      cam.angle = ahead ?? headingBehind(self, t, at);
    } else if (ahead !== null) {
      // Ease towards the heading, over about half a turn.
      const tau = clamp(500 / speed, 60, 260);
      cam.angle += turn(ahead, cam.angle) * (1 - Math.exp(-dt / tau));
    }
    const walking = place && (place.dx !== 0 || place.dy !== 0);
    cam.eye = place
      ? EYE + (walking ? Math.sin(frac * Math.PI * 2) * 0.018 : 0)
      : EYE + (EYE_FALLEN - EYE) * clamp(asleepFor / 0.4, 0, 1);
  }

  if (!cam.placed) {
    ctx.fillStyle = "#090b0f";
    ctx.fillRect(0, 0, W, H);
  } else {
    castWorld(far);
    ctx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = false;
    for (const b of billboards(t, self)) drawBillboard(b, far, game.config.maxHp);

    // The underpants the gnome carries, held up in front of it. Giant ones
    // fill the lower part of the view, and weigh the bob down.
    if (place?.g.giant && sprites.giant) {
      const w = W * 0.62;
      const h = w * (GIANT_H / GIANT_W);
      const bob = Math.abs(Math.sin(frac * Math.PI)) * H * 0.025;
      ctx.drawImage(
        sprites.giant,
        0,
        0,
        GIANT_W,
        GIANT_H,
        Math.round(W / 2 - w / 2),
        Math.round(H - h * 0.62 + bob),
        Math.round(w),
        Math.round(h),
      );
    } else if (place?.g.carrying && sprites.underpants) {
      const index = hash3(clan, gnomeId, 91) % UNDERPANTS_VARIANTS;
      const size = H * 0.5;
      const bob = Math.abs(Math.sin(frac * Math.PI * 2)) * H * 0.02;
      ctx.drawImage(
        sprites.underpants,
        (index % UNDERPANTS_COLS) * UNDERPANTS_CELL,
        Math.floor(index / UNDERPANTS_COLS) * UNDERPANTS_CELL,
        UNDERPANTS_CELL,
        UNDERPANTS_CELL,
        Math.round(W / 2 - size / 2),
        Math.round(H - size * 0.72 + bob),
        size,
        size,
      );
    }

    // A red flash when the gnome was hit last turn.
    if (frac < 0.6 && f.events.some((e) => e.type === "hit" && key(e) === self)) {
      ctx.fillStyle = `rgba(255, 60, 50, ${0.45 * (1 - frac / 0.6)})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (!place) {
      ctx.fillStyle = `rgba(9, 11, 15, ${clamp(asleepFor * 0.6, 0, 0.72)})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  updateHud(f, place, self);
}

// ---------------------------------------------------------------------------
// The words over the picture
// ---------------------------------------------------------------------------

let hudKey = "";

/** @param {Frame} f @param {Place | null} place @param {string} self */
function updateHud(f, place, self) {
  if (!game) return;
  const sleeping = f.sleeping.find((g) => key(g) === self);
  const hp = place ? place.g.hp : 0;
  const state = [
    clan,
    gnomeId,
    hp,
    f.turn,
    f.stashes[clan],
    speed,
    playing,
    ended,
    sleeping?.wakes ?? (place ? -1 : -2),
  ].join(" ");
  if (state === hudKey) return;
  hudKey = state;

  whoEl.style.setProperty("--clan", wornKits[clan]?.accent ?? seatKit(clan).accent);
  const dot = document.createElement("span");
  dot.className = "dot";
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = game.teams[clan];
  const hearts = document.createElement("span");
  hearts.className = "hp";
  hearts.textContent = place
    ? "♥".repeat(hp) + "♡".repeat(Math.max(0, game.config.maxHp - hp))
    : "";
  whoEl.replaceChildren(dot, name, gnomeId >= 0 ? ` · gnome ${gnomeId}` : "", hearts);

  const over = ended && f.turn >= lastIndex();
  turnEl.textContent = `Turn ${f.turn} / ${game.config.turns} · stash ${f.stashes[clan] ?? 0} · ${
    over ? "the end" : playing ? `${speed}/s` : "paused"
  }`;

  if (place) messageEl.textContent = "";
  else if (sleeping) {
    messageEl.textContent = `Knocked out. Asleep in the burrow until turn ${sleeping.wakes}.`;
  } else messageEl.textContent = `${game.teams[clan]} has no gnomes on the map.`;
}

// ---------------------------------------------------------------------------
// The loop and the keys
// ---------------------------------------------------------------------------

let lastTick = performance.now();

/** @param {number} now */
function tick(now) {
  // A hidden tab gets no frames; do not make up for the whole gap on return.
  const dt = Math.min(now - lastTick, 250);
  lastTick = now;
  if (game && frames.length) {
    if (playing) playhead = Math.min(playhead + (dt / 1000) * speed, lastIndex());
    draw(dt);
  }
  requestAnimationFrame(tick);
}

/** Jumps to turn `to` and pauses there. @param {number} to */
function jump(to) {
  playing = false;
  playhead = clamp(to, 0, lastIndex());
  cam.placed = false;
}

window.addEventListener("keydown", (e) => {
  if (!game || e.metaKey || e.ctrlKey || e.altKey) return;
  switch (e.key) {
    case "ArrowLeft":
      switchGnome(-1);
      break;
    case "ArrowRight":
      switchGnome(1);
      break;
    case "ArrowUp":
      switchClan(-1);
      break;
    case "ArrowDown":
      switchClan(1);
      break;
    case " ":
      if (!playing && ended && playhead >= lastIndex()) playhead = 0;
      playing = !playing;
      break;
    case "[":
    case "]": {
      const at = SPEEDS.indexOf(speed) + (e.key === "]" ? 1 : -1);
      speed = SPEEDS[clamp(at, 0, SPEEDS.length - 1)];
      break;
    }
    case ",":
      jump(Math.ceil(playhead) - 1);
      break;
    case ".":
      jump(Math.floor(playhead) + 1);
      break;
    case "Home":
      playhead = 0;
      cam.placed = false;
      playing = true;
      break;
    case "f":
    case "F":
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen().catch(() => {});
      break;
    case "Escape":
    case "m":
    case "M":
      // Back to the map, on the same turn and with the same clan's view.
      location.href = `./?turn=${Math.floor(playhead)}&view=${clan + 1}`;
      break;
    default:
      return;
  }
  hudKey = "";
  e.preventDefault();
});

// The key list fades when the mouse rests.
let idleTimer = 0;
function wakeKeys() {
  document.body.classList.remove("idle");
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => document.body.classList.add("idle"), 4000);
}
window.addEventListener("pointermove", wakeKeys);
window.addEventListener("keydown", wakeKeys);
wakeKeys();

window.addEventListener("resize", resize);
resize();

// ---------------------------------------------------------------------------
// The feed: start, then frame after frame, then end
// ---------------------------------------------------------------------------

// The game server hands the page a ticket for its stream, as it does the map. A local viewer has none.
const ticketMeta = /** @type {HTMLMetaElement | null} */ (
  document.querySelector('meta[name="viewer-ticket"]')
);
const ticket = ticketMeta?.content ?? "";
const source = new EventSource(ticket ? `events?ticket=${encodeURIComponent(ticket)}` : "events");

source.addEventListener("start", (e) => {
  const start = /** @type {GameStart} */ (JSON.parse(e.data));
  // A reconnect to the same game resends it from the start; keep what we have.
  if (game && JSON.stringify(start) === JSON.stringify(game)) return;
  game = start;
  wornKits = start.kits?.length === start.teams.length
    ? start.kits
    : start.teams.map((_, c) => seatKit(c));
  kitSheets = [];
  paintKits();
  frames = [];
  gnomesAt = [];
  knockoutsAt = [];
  ended = false;
  playhead = 0;
  cam.placed = false;
  prepareMap();
  document.title = `Ride along · ${game.teams.join(" · ")} · Underpants Game`;
  messageEl.textContent = "Waiting for the first turn…";
});

source.addEventListener("frame", (e) => {
  const f = /** @type {Frame} */ (JSON.parse(e.data));
  // Frame i is the result of turn i, so a resent frame lands on itself.
  if (f.turn > frames.length) return;
  frames[f.turn] = f;
  gnomesAt[f.turn] = new Map(f.gnomes.map((g) => [key(g), g]));
  knockoutsAt[f.turn] = new Map(
    f.events.flatMap((ev) =>
      ev.type === "knockout" ? [/** @type {[string, Pos]} */ ([key(ev), { x: ev.x, y: ev.y }])] : []
    ),
  );
  if (frames.length === 1) messageEl.textContent = "";
  if (openAt > 0 && f.turn === openAt) {
    playhead = openAt;
    openAt = 0;
  }
});

source.addEventListener("end", () => {
  ended = true;
  // Stop here, or EventSource reconnects and asks for the game again.
  source.close();
  hudKey = "";
});

source.onerror = () => {
  if (!ended && !frames.length) messageEl.textContent = "Connection lost, retrying…";
};

requestAnimationFrame(tick);
