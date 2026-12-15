// @ts-check

// Every team's kit: the colours of its gnomes' hats and tunics, and of its
// burrow's bunting and awning. A team keeps its kit from game to game, so it
// is easy to spot on the big screen. No DOM here, so the browser viewer, the
// server and the tests share it.
//
// The gnome and burrow sprites are painted in the first seat's sky blue, and
// viewer/kit_masks.ts marks which of their pixels are hat and which tunic. A
// kit's colours are what a hat and a tunic look like on average, shading
// included, so a gnome painted in kit 0 looks as the sprite does.

/**
 * A kit: the cloth colours, as CSS hex colours.
 * @typedef {{ hat: string; tunic: string }} Kit
 */

/**
 * The kits teams get unless they pick their own. Kits 0 to 3 are the four
 * seat colours the sprites are drawn in, so a game of four teams looks as it
 * always has, accents included. The rest pair colours from the same set that
 * stays apart for colour-blind viewers, so that any two kits differ clearly in
 * hat or in tunic. `accent` stands for the team in lines and text on the
 * viewer's dark ground: its tunic colour, made light enough to read there.
 *
 * @type {readonly (Kit & { accent: string })[]}
 */
export const KITS = [
  { hat: "#84c3e7", tunic: "#4e90be", accent: "#56b4e9" }, // sky blue
  { hat: "#e8932c", tunic: "#b96319", accent: "#e69f00" }, // orange
  { hat: "#48c29b", tunic: "#248a6c", accent: "#009e73" }, // green
  { hat: "#ece180", tunic: "#c5b03e", accent: "#f0e442" }, // yellow
  { hat: "#e6e6e6", tunic: "#1f5a9e", accent: "#4a8fe0" }, // white and deep blue
  { hat: "#e6e6e6", tunic: "#c0441a", accent: "#ec6a3a" }, // white and vermilion
  { hat: "#e08fbf", tunic: "#a8588a", accent: "#d886b6" }, // pink
  { hat: "#e8932c", tunic: "#1f5a9e", accent: "#4a8fe0" }, // orange and deep blue
  { hat: "#84c3e7", tunic: "#c5b03e", accent: "#e3d15a" }, // sky blue and yellow
  { hat: "#e08fbf", tunic: "#248a6c", accent: "#2fb88e" }, // pink and green
];

/** Whether two kits are the same colours. @param {Kit} a @param {Kit} b */
export function sameKit(a, b) {
  return a.hat === b.hat && a.tunic === b.tunic;
}

/**
 * The kit each seat of a game wears, given the kit each seat's team has (or
 * undefined for a clan with none). A seat keeps its team's kit unless an
 * earlier seat already wears it; such a seat, and one without a kit, wears the
 * first of KITS nobody in the game has.
 *
 * @param {readonly (Kit | undefined)[]} preferred
 * @returns {Kit[]}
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
    const spare = KITS.find((k) => !taken(k)) ?? KITS.find((k) =>
      !out.some((o) => sameKit(o, k))
    ) ??
      KITS[0];
    out.push({ hat: spare.hat, tunic: spare.tunic });
  }
  return out;
}

/**
 * The kit for seat `seat` in a game whose start gives no kits: the seat's own colours.
 * @param {number} seat
 * @returns {Kit}
 */
export function seatKit(seat) {
  const { hat, tunic } = KITS[seat % 4];
  return { hat, tunic };
}

/**
 * The colour that stands for a kit in lines and text: its accent if it is one
 * of KITS, or else its tunic colour, lightened until it reads on dark ground.
 * @param {Kit} kit
 */
export function accentOf(kit) {
  const known = KITS.find((k) => sameKit(k, kit));
  if (known) return known.accent;
  const [h, s, l] = toHsl(...rgb(kit.tunic));
  return toHex(fromHsl(h, s, Math.max(l, 0.58)));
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
 * than kit 0's.
 *
 * @param {Uint8Array | Uint8ClampedArray} pixels
 * @param {Uint8Array | Uint8ClampedArray} mask
 * @param {Kit} kit
 */
export function paintKit(pixels, mask, kit) {
  const parts = [
    { from: toHsl(...rgb(KITS[0].hat)), to: toHsl(...rgb(kit.hat)) },
    { from: toHsl(...rgb(KITS[0].tunic)), to: toHsl(...rgb(kit.tunic)) },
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
