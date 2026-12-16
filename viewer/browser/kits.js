// @ts-check

// Every team's kit: the colours of its gnomes' hats and tunics, and of its
// burrow's bunting and awning. A team keeps its kit from game to game, so it
// is easy to spot on the big screen, and its members can pick other colours
// on the Your Team page. No DOM here, so the browser viewer, the server and
// the tests share it.
//
// The gnome and burrow sprites are painted in the first seat's sky blue, and
// viewer/kit_masks.ts marks which of their pixels are hat and which tunic. A
// colour's `hat` and `tunic` are what a hat and a tunic in it look like on
// average, shading included, so a gnome painted all sky blue looks as the
// sprite does. `accent` stands for the colour in lines and text on the
// viewer's dark ground.

/**
 * One of the colours a kit is made of.
 * @typedef {{ id: string; name: string; hat: string; tunic: string; accent: string }} Colour
 */

/**
 * A kit as a team keeps it: the ids of its hat and tunic colours.
 * @typedef {{ hat: string; tunic: string }} Kit
 */

/**
 * A kit as it is drawn: CSS hex colours for the hat and the tunic, and the
 * accent that stands for the team in lines and text.
 * @typedef {{ hat: string; tunic: string; accent: string }} KitColours
 */

/**
 * The sixteen colours. The first four are the seat colours the sprites are
 * drawn in, and with the next six they stay apart for colour-blind viewers.
 * The last five are neon.
 *
 * @type {readonly Colour[]}
 */
export const COLOURS = [
  { id: "sky", name: "Sky blue", hat: "#84c3e7", tunic: "#4e90be", accent: "#56b4e9" },
  { id: "orange", name: "Orange", hat: "#e8932c", tunic: "#b96319", accent: "#e69f00" },
  { id: "green", name: "Green", hat: "#48c29b", tunic: "#248a6c", accent: "#009e73" },
  { id: "yellow", name: "Yellow", hat: "#ece180", tunic: "#c5b03e", accent: "#f0e442" },
  { id: "navy", name: "Deep blue", hat: "#3f72bd", tunic: "#1f5a9e", accent: "#4a8fe0" },
  { id: "vermilion", name: "Vermilion", hat: "#e2683c", tunic: "#c0441a", accent: "#ec6a3a" },
  { id: "pink", name: "Pink", hat: "#e08fbf", tunic: "#a8588a", accent: "#d886b6" },
  { id: "white", name: "White", hat: "#e6e6e6", tunic: "#c4c8d0", accent: "#e6e6e6" },
  { id: "red", name: "Red", hat: "#dc4545", tunic: "#a82828", accent: "#f05a5a" },
  { id: "purple", name: "Purple", hat: "#9a6fd2", tunic: "#6a42a2", accent: "#a984e6" },
  { id: "charcoal", name: "Charcoal", hat: "#6c717c", tunic: "#3c4049", accent: "#a0a6b2" },
  { id: "neon-green", name: "Neon green", hat: "#5cff3a", tunic: "#2ad80a", accent: "#5cff3a" },
  { id: "neon-pink", name: "Neon pink", hat: "#ff4fc8", tunic: "#e0129c", accent: "#ff5ccc" },
  { id: "neon-yellow", name: "Neon yellow", hat: "#f2ff3a", tunic: "#cfe000", accent: "#f2ff3a" },
  { id: "neon-cyan", name: "Neon cyan", hat: "#45f2ff", tunic: "#00c4dc", accent: "#5cf5ff" },
  { id: "neon-orange", name: "Neon orange", hat: "#ff8c24", tunic: "#ff6400", accent: "#ff9a3a" },
];

/** A colour by its id, or undefined. @param {string} id */
export function colour(id) {
  return COLOURS.find((c) => c.id === id);
}

/** Whether `kit` is made of known colours. @param {unknown} kit @returns {kit is Kit} */
export function isKit(kit) {
  if (typeof kit !== "object" || kit === null) return false;
  const { hat, tunic } = /** @type {Record<string, unknown>} */ (kit);
  return typeof hat === "string" && typeof tunic === "string" && !!colour(hat) && !!colour(tunic);
}

/** Colours with no hue of their own, which say little about a team in a line or a name. */
const NEUTRAL = ["white", "charcoal"];

/**
 * The colours a kit is drawn in. Its accent is its tunic's, unless the tunic
 * is white or charcoal and the hat is not: then it is the hat's.
 * @param {Kit} kit
 * @returns {KitColours}
 */
export function kitColours(kit) {
  const hat = colour(kit.hat) ?? COLOURS[0];
  const tunic = colour(kit.tunic) ?? COLOURS[0];
  const accent = NEUTRAL.includes(tunic.id) && !NEUTRAL.includes(hat.id) ? hat : tunic;
  return { hat: hat.hat, tunic: tunic.tunic, accent: accent.accent };
}

/**
 * The kits new teams get, in turn, until each is worn. The first four are the
 * seat colours, so a game of four teams looks as it always has; any two of the
 * ten differ clearly in hat or in tunic, for colour-blind viewers too.
 * @type {readonly Kit[]}
 */
export const DEFAULT_KITS = [
  { hat: "sky", tunic: "sky" },
  { hat: "orange", tunic: "orange" },
  { hat: "green", tunic: "green" },
  { hat: "yellow", tunic: "yellow" },
  { hat: "white", tunic: "navy" },
  { hat: "white", tunic: "vermilion" },
  { hat: "pink", tunic: "pink" },
  { hat: "orange", tunic: "navy" },
  { hat: "sky", tunic: "yellow" },
  { hat: "pink", tunic: "green" },
];

/** Whether two kits are the same. @param {Kit} a @param {Kit} b */
export function sameKit(a, b) {
  return a.hat === b.hat && a.tunic === b.tunic;
}

/**
 * A kit for a new team, given the kits that teams wear: the first of
 * DEFAULT_KITS nobody wears, or else the first of all the others.
 * @param {readonly Kit[]} worn
 * @returns {Kit | null} null once every kit is worn
 */
export function freeKit(worn) {
  const free = (/** @type {Kit} */ k) => !worn.some((w) => sameKit(w, k));
  const ready = DEFAULT_KITS.find(free);
  if (ready) return { ...ready };
  for (const tunic of COLOURS) {
    for (const hat of COLOURS) {
      const kit = { hat: hat.id, tunic: tunic.id };
      if (free(kit)) return kit;
    }
  }
  return null;
}

/**
 * The colours each seat of a game wears, given the kit each seat's team has
 * (or undefined for a clan with none). A seat keeps its team's kit unless an
 * earlier seat already wears it; such a seat, and one without a kit, wears the
 * first of DEFAULT_KITS nobody in the game has.
 *
 * @param {readonly (Kit | undefined)[]} preferred
 * @returns {KitColours[]}
 */
export function seatKits(preferred) {
  /** @type {Kit[]} */
  const out = [];
  const taken = (/** @type {Kit} */ k) =>
    out.some((o) => sameKit(o, k)) || preferred.some((p) => p && sameKit(p, k));
  for (const kit of preferred) {
    if (kit && !out.some((o) => sameKit(o, kit))) {
      out.push({ hat: kit.hat, tunic: kit.tunic });
      continue;
    }
    const spare = DEFAULT_KITS.find((k) => !taken(k)) ??
      DEFAULT_KITS.find((k) => !out.some((o) => sameKit(o, k))) ?? DEFAULT_KITS[0];
    out.push({ ...spare });
  }
  return out.map(kitColours);
}

/**
 * The colours for seat `seat` in a game whose start gives none: the seat's own.
 * @param {number} seat
 * @returns {KitColours}
 */
export function seatKit(seat) {
  return kitColours(DEFAULT_KITS[seat % 4]);
}

/** @param {[number, number, number]} c */
export function toHex(c) {
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** @param {string} hex @returns {[number, number, number]} */
export function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Hue in degrees, saturation and lightness 0 to 1.
 * @param {number} r @param {number} g @param {number} b
 * @returns {[number, number, number]}
 */
export function toHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

/**
 * @param {number} h @param {number} s @param {number} l
 * @returns {[number, number, number]}
 */
export function fromHsl(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60
    ? [c, x, 0]
    : h < 120
    ? [x, c, 0]
    : h < 180
    ? [0, c, x]
    : h < 240
    ? [0, x, c]
    : h < 300
    ? [x, 0, c]
    : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** @param {number} v */
function unit(v) {
  return Math.min(1, Math.max(0, v));
}

/**
 * Paints the kit onto the first row of a sprite sheet, in place. `pixels` is
 * the sky blue row, `mask` its mask from viewer/kit_masks.ts, both RGBA and
 * the same size. A cloth pixel keeps its shading: it is as much lighter or
 * darker than the kit's colour, and as much more or less saturated, as it was
 * than sky blue's.
 *
 * @param {Uint8Array | Uint8ClampedArray} pixels
 * @param {Uint8Array | Uint8ClampedArray} mask
 * @param {{ hat: string; tunic: string }} kit the hat and tunic as CSS hex colours
 */
export function paintKit(pixels, mask, kit) {
  const parts = [
    { from: toHsl(...rgb(COLOURS[0].hat)), to: toHsl(...rgb(kit.hat)) },
    { from: toHsl(...rgb(COLOURS[0].tunic)), to: toHsl(...rgb(kit.tunic)) },
  ];
  for (let i = 0; i < pixels.length; i += 4) {
    if (!mask[i + 3]) continue;
    const { from, to } = parts[mask[i] ? 0 : 1];
    const [, s, l] = toHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
    const [r, g, b] = fromHsl(
      to[0],
      unit(from[1] ? s * to[1] / from[1] : to[1]),
      unit(l + to[2] - from[2]),
    );
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
  }
}
