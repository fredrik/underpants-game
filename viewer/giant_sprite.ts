// Draws the browser viewer's giant underpants sprite, pixel by pixel, and
// writes it as viewer/browser/sprites/giant.png.
//
//   deno run --allow-write viewer/giant_sprite.ts
//
// The art is a 40 x 30 grid of chunky pixels, each SCALE screen pixels wide,
// in the same style as the other sprites: a dark outline, flat colours, a lit
// left side and a shaded right side. Giant underpants are royal violet with a
// gold waistband, so they stand apart from every ordinary underpants design.

const W = 40;
const H = 30;
const SCALE = 4;

type RGBA = [number, number, number, number];

const CLEAR: RGBA = [0, 0, 0, 0];
const OUTLINE: RGBA = [36, 18, 48, 255];
const VIOLET: RGBA = [124, 58, 196, 255];
const VIOLET_LIT: RGBA = [160, 96, 232, 255];
const VIOLET_SHADE: RGBA = [88, 38, 150, 255];
const GOLD: RGBA = [255, 200, 58, 255];
const GOLD_LIT: RGBA = [255, 236, 150, 255];
const GOLD_SHADE: RGBA = [196, 128, 24, 255];
const WHITE: RGBA = [255, 250, 240, 255];

/** True for a pixel of the underpants' silhouette, outline included. */
function inside(x: number, y: number): boolean {
  if (y < 2 || y > 27 || x < 1 || x > 38) return false;
  // The waistband is straight; below it the sides taper a little.
  if (y <= 8) return true;
  const taper = Math.floor((y - 8) / 6);
  if (x < 1 + taper || x > 38 - taper) return false;
  // The leg holes: an ellipse cut from each lower corner.
  const hole = (cx: number) => ((x - cx) / 14.5) ** 2 + ((y - 29.5) / 17) ** 2 < 1;
  return !hole(-1.5) && !hole(40.5);
}

const BAND_BOTTOM = 8;

/** A five-pointed star with its top point up, for the patch on the front. */
function star(x: number, y: number, cx: number, cy: number, r: number): boolean {
  const corners = Array.from({ length: 10 }, (_, k) => {
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    const d = k % 2 ? r * 0.45 : r;
    return [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
  });
  // Even-odd point in polygon, at the pixel's centre.
  const px = x + 0.5, py = y + 0.5;
  let inStar = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
    const [xi, yi] = corners[i];
    const [xj, yj] = corners[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inStar = !inStar;
  }
  return inStar;
}

function pixel(x: number, y: number): RGBA {
  if (!inside(x, y)) return CLEAR;
  const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
  if (edge) return OUTLINE;
  if (y <= BAND_BOTTOM) {
    if (y === BAND_BOTTOM) return OUTLINE;
    if (y === 3) return GOLD_LIT;
    if (y === BAND_BOTTOM - 1) return GOLD_SHADE;
    // Studs along the band.
    if (y === 5 && x % 5 === 2) return WHITE;
    return x > 33 ? GOLD_SHADE : GOLD;
  }
  // Gold trim along each leg hole, just inside the outline.
  const nearEdge = [[-1, 0], [1, 0], [0, 1], [-1, 1], [1, 1]]
    .some(([dx, dy]) => !inside(x + dx * 2, y + dy * 2));
  if (nearEdge && y > 14) return GOLD_SHADE;
  if (star(x, y, 20, 17, 7)) return y < 16 ? GOLD_LIT : GOLD;
  // Lit on the left, shaded on the right, as the other sprites are.
  if (x < 7) return VIOLET_LIT;
  if (x > 31) return VIOLET_SHADE;
  // A few sparkles in the fabric.
  if ((x === 9 && y === 12) || (x === 30 && y === 13) || (x === 12 && y === 21)) return WHITE;
  return VIOLET;
}

function crcTable(): Uint32Array {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
}
const CRC = crcTable();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** An RGBA PNG of the sprite, scaled up without smoothing. */
export async function giantPng(): Promise<Uint8Array> {
  const w = W * SCALE;
  const h = H * SCALE;
  // Each row starts with filter byte 0.
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    for (let x = 0; x < w; x++) {
      raw.set(pixel(Math.floor(x / SCALE), Math.floor(y / SCALE)), row + 1 + x * 4);
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, w);
  view.setUint32(4, h);
  header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no interlace
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", await deflate(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

if (import.meta.main) {
  const file = new URL("./browser/sprites/giant.png", import.meta.url);
  await Deno.writeFile(file, await giantPng());
  console.log(`wrote ${file.pathname}`);
}
