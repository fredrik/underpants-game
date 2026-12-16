// Draws a kit as a picture: a gnome standing, a gnome cheering and a burrow,
// painted the way the browser viewer paints them (see viewer/browser/kits.js).
// The Your Team page shows it while a team picks its colours, so the page needs
// no script to show them.

import { type Kit, kitColours, paintKit } from "../viewer/browser/kits.js";
import { decodePng, encodePng, type Image } from "../viewer/png.ts";

const SPRITES = new URL("../viewer/browser/sprites/", import.meta.url);
const CELL = 96;
const BURROW_W = 128;
/** Pose columns in `sprites/gnomes.png`. */
const POSES = [0, 10];

/** The sky blue row of each sheet and its mask, read once. */
let sheets: Promise<{ gnomes: Image; gnomesKit: Image; burrows: Image; burrowsKit: Image }> | null =
  null;

function loadSheets() {
  const read = async (name: string) => decodePng(await Deno.readFile(new URL(name, SPRITES)));
  sheets ??= (async () => ({
    gnomes: await read("gnomes.png"),
    gnomesKit: await read("gnomes-kit.png"),
    burrows: await read("burrows.png"),
    burrowsKit: await read("burrows-kit.png"),
  }))();
  return sheets;
}

/** Pictures already drawn, by kit. There are at most 256. */
const drawn = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

/** A PNG of `kit`: two gnomes and a burrow on a clear ground, 320 by 96. */
export function kitPng(kit: Kit): Promise<Uint8Array<ArrayBuffer>> {
  const key = `${kit.hat}/${kit.tunic}`;
  let png = drawn.get(key);
  if (!png) {
    png = draw(kit);
    drawn.set(key, png);
  }
  return png;
}

async function draw(kit: Kit): Promise<Uint8Array<ArrayBuffer>> {
  const { gnomes, gnomesKit, burrows, burrowsKit } = await loadSheets();
  const colours = kitColours(kit);
  const gnomeRow = gnomes.data.slice(0, gnomes.width * CELL * 4);
  paintKit(gnomeRow, gnomesKit.data, colours);
  const burrowRow = burrows.data.slice(0, burrows.width * CELL * 4);
  paintKit(burrowRow, burrowsKit.data, colours);

  const width = CELL * POSES.length + BURROW_W;
  const data = new Uint8Array(width * CELL * 4);
  const copy = (src: Uint8Array, srcWidth: number, sx: number, w: number, dx: number) => {
    for (let y = 0; y < CELL; y++) {
      const from = (y * srcWidth + sx) * 4;
      data.set(src.subarray(from, from + w * 4), (y * width + dx) * 4);
    }
  };
  POSES.forEach((pose, i) => copy(gnomeRow, gnomes.width, pose * CELL, CELL, i * CELL));
  copy(burrowRow, burrows.width, 0, BURROW_W, CELL * POSES.length);
  return encodePng({ width, height: CELL, data });
}
