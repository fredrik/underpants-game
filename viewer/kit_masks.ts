// Works out which pixels of the gnome and burrow sprites take a team's kit
// colours, and writes them as masks next to the sprites:
//
//   deno run --allow-read --allow-write viewer/kit_masks.ts
//
// The sprites come with one row per seat colour. The masks are made from the
// first row, the sky blue one, and the browser viewer paints that row in each
// team's kit (see viewer/browser/kits.js). In a mask, red marks the pixels that
// take the kit's hat colour and green the ones that take its tunic colour;
// every other pixel is clear and keeps the sprite's own colour.
//
// Cloth is told apart by its hue: nothing else in the art is sky blue.
//
// - A gnome's hat is lighter than its tunic, and the beard lies between them.
//   So the cloth splits into regions, and the lightest one is the hat. Where
//   raised arms touch the hat, the cloth is worn away at its edges (eroded) a
//   step at a time until the hat comes loose. The regions then grow back to
//   the cloth's full outline, each pixel joining the region it is nearest.
// - A burrow's awning is its largest region of cloth and takes the tunic
//   colour; the bunting flags are the small ones and take the hat colour.

import { decodePng, encodePng, type Image } from "./png.ts";

import { toHsl as hsl } from "./browser/kits.js";

const HAT = 1;
const TUNIC = 2;

/** One cell of a sprite sheet's first row. */
type Cell = { image: Image; x0: number; w: number; h: number };

/** The sky blue cloth of a cell, indexed `y * w + x` within the cell. */
function cloth(cell: Cell): Uint8Array {
  const { image, x0, w, h } = cell;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * image.width + x0 + x) * 4;
      if (image.data[i + 3] < 20) continue;
      const [hue, s, l] = hsl(image.data[i], image.data[i + 1], image.data[i + 2]);
      if (hue > 180 && hue < 235 && s > 0.35 && l > 0.15) out[y * w + x] = 1;
    }
  }
  return out;
}

/** The mask with every pixel dropped that has a side not on the mask. */
function erode(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      out[p] = mask[p] & mask[p - 1] & mask[p + 1] & mask[p - w] & mask[p + w];
    }
  }
  return out;
}

/** The pixels next to `p` in a cell `w` wide and `h` high. */
function neighbours(p: number, w: number, h: number): number[] {
  const x = p % w;
  const out = [];
  if (x > 0) out.push(p - 1);
  if (x < w - 1) out.push(p + 1);
  if (p >= w) out.push(p - w);
  if (p < w * (h - 1)) out.push(p + w);
  return out;
}

/** The connected regions of a mask, as lists of pixels. */
function regions(mask: Uint8Array, w: number, h: number): number[][] {
  const seen = new Uint8Array(w * h);
  const out: number[][] = [];
  for (let p = 0; p < w * h; p++) {
    if (!mask[p] || seen[p]) continue;
    const region: number[] = [];
    const stack = [p];
    seen[p] = 1;
    while (stack.length) {
      const q = stack.pop()!;
      region.push(q);
      for (const n of neighbours(q, w, h)) {
        if (mask[n] && !seen[n]) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    out.push(region);
  }
  return out;
}

/**
 * Grows the labels to every pixel of `cloth`, a ring at a time, so each cloth
 * pixel takes the label of the nearest labelled one. Cloth cut off from every
 * label is reached through the rest of the sprite, so none is left out.
 */
function grow(labels: Uint8Array, cloth: Uint8Array, cell: Cell): void {
  const { image, x0, w, h } = cell;
  const opaque = (p: number) =>
    image.data[(Math.floor(p / w) * image.width + x0 + p % w) * 4 + 3] >= 20;
  const reached = Uint8Array.from(labels);
  let ring: number[] = [];
  for (let p = 0; p < w * h; p++) if (labels[p]) ring.push(p);
  while (ring.length) {
    const next: number[] = [];
    for (const q of ring) {
      for (const n of neighbours(q, w, h)) {
        if (reached[n] || !opaque(n)) continue;
        reached[n] = reached[q];
        if (cloth[n]) labels[n] = reached[q];
        next.push(n);
      }
    }
    ring = next;
  }
}

/** Mean lightness of some of a cell's pixels. */
function meanLightness(cell: Cell, pixels: number[]): number {
  let sum = 0;
  for (const p of pixels) {
    const i = (Math.floor(p / cell.w) * cell.image.width + cell.x0 + p % cell.w) * 4;
    sum += hsl(cell.image.data[i], cell.image.data[i + 1], cell.image.data[i + 2])[2];
  }
  return sum / pixels.length;
}

/** Regions smaller than this are specks, left for `grow` to fill in. */
const SPECK = 15;
/** A gnome's hat region is at least this light; its tunic regions stay well below. */
const HAT_LIGHTNESS = 0.75;

/** HAT and TUNIC labels for a gnome cell. */
export function gnomeLabels(cell: Cell): Uint8Array {
  const { w, h } = cell;
  const all = cloth(cell);
  let core = all;
  for (let depth = 1; depth <= 4; depth++) {
    core = erode(core, w, h);
    const found = regions(core, w, h)
      .filter((r) => r.length >= SPECK)
      .map((r) => ({ r, light: meanLightness(cell, r) }))
      .sort((a, b) => b.light - a.light);
    if (found.length < 2) break;
    if (found[0].light < HAT_LIGHTNESS && depth < 4) continue;
    const labels = new Uint8Array(w * h);
    found.forEach(({ r }, i) => r.forEach((p) => labels[p] = i === 0 ? HAT : TUNIC));
    grow(labels, all, cell);
    return labels;
  }
  throw new Error(`no hat found in the gnome at x ${cell.x0}`);
}

/** HAT (bunting) and TUNIC (awning) labels for a burrow cell. */
export function burrowLabels(cell: Cell): Uint8Array {
  const { w, h } = cell;
  const all = cloth(cell);
  const found = regions(all, w, h).sort((a, b) => b.length - a.length);
  if (!found.length) throw new Error(`no awning found in the burrow at x ${cell.x0}`);
  const labels = new Uint8Array(w * h);
  found.forEach((r, i) => r.forEach((p) => labels[p] = i === 0 ? TUNIC : HAT));
  return labels;
}

/** A mask for the first row of a sheet of `cells` cells, each `w` by `h`. */
export function mask(
  image: Image,
  cells: number,
  w: number,
  h: number,
  labelsOf: (cell: Cell) => Uint8Array,
): Image {
  const width = cells * w;
  const data = new Uint8Array(width * h * 4);
  for (let c = 0; c < cells; c++) {
    const labels = labelsOf({ image, x0: c * w, w, h });
    for (let p = 0; p < w * h; p++) {
      if (!labels[p]) continue;
      const o = (Math.floor(p / w) * width + c * w + p % w) * 4;
      data.set(labels[p] === HAT ? [255, 0, 0, 255] : [0, 255, 0, 255], o);
    }
  }
  return { width, height: h, data };
}

if (import.meta.main) {
  const sprites = new URL("./browser/sprites/", import.meta.url);
  const jobs = [
    { from: "gnomes.png", to: "gnomes-kit.png", cells: 12, w: 96, h: 96, labels: gnomeLabels },
    { from: "burrows.png", to: "burrows-kit.png", cells: 2, w: 128, h: 96, labels: burrowLabels },
  ];
  for (const job of jobs) {
    const image = await decodePng(await Deno.readFile(new URL(job.from, sprites)));
    const out = new URL(job.to, sprites);
    await Deno.writeFile(out, await encodePng(mask(image, job.cells, job.w, job.h, job.labels)));
    console.log(`wrote ${out.pathname}`);
  }
}
