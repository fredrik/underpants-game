// @ts-check

// What a clan can see, for the browser viewer's fog. No DOM here, so the page
// and viewer/sight_test.ts share it.

/** @typedef {import("../../engine/types.ts").Frame} Frame */

/** In `firstSeen`, a tile that has never been in view. */
export const NEVER = 0x7fffffff;

/** Levels of `Sight.levels`. */
export const UNKNOWN = 0;
export const REMEMBERED = 1;
export const IN_VIEW = 2;

/**
 * The tiles `clan` sees in `frame`, indexed `y * size + x`: 1 in view, 0 not.
 * A tile is in view when it is within `vision` tiles in both x and y of one of
 * the clan's gnomes on the map. Walls do not block sight. This is what the
 * engine tells the clan for the turn after the frame.
 *
 * @param {Pick<Frame, "gnomes">} frame
 * @param {number} clan
 * @param {number} size
 * @param {number} vision
 * @returns {Uint8Array}
 */
export function inView(frame, clan, size, vision) {
  const view = new Uint8Array(size * size);
  for (const g of frame.gnomes) {
    if (g.clan !== clan) continue;
    const x0 = Math.max(0, g.x - vision);
    const x1 = Math.min(size - 1, g.x + vision);
    const y0 = Math.max(0, g.y - vision);
    const y1 = Math.min(size - 1, g.y + vision);
    for (let y = y0; y <= y1; y++) view.fill(1, y * size + x0, y * size + x1 + 1);
  }
  return view;
}

/** Every clan's sight over a game, built up frame by frame as the frames arrive. */
export class Sight {
  /**
   * @param {number} size
   * @param {number} vision
   * @param {number} clans
   */
  constructor(size, vision, clans) {
    this.size = size;
    this.vision = vision;
    /** How many frames have been added; the next must be this one. */
    this.frames = 0;
    /** Per clan, the first frame each tile was in view, or `NEVER`. */
    this.firstSeen = Array.from({ length: clans }, () => new Int32Array(size * size).fill(NEVER));
  }

  /**
   * Adds frame `index`. Frames must come in order from 0; a frame already
   * added, or one that skips ahead, is ignored.
   *
   * @param {number} index
   * @param {Pick<Frame, "gnomes">} frame
   */
  add(index, frame) {
    if (index !== this.frames) return;
    this.firstSeen.forEach((first, clan) => {
      const view = inView(frame, clan, this.size, this.vision);
      for (let k = 0; k < view.length; k++) if (view[k] && first[k] === NEVER) first[k] = index;
    });
    this.frames++;
  }

  /**
   * How well `clan` knows each tile at frame `index`: `IN_VIEW` now,
   * `REMEMBERED` from an earlier frame, or `UNKNOWN`. Right for any frame
   * already added, also when going backwards.
   *
   * @param {number} clan
   * @param {number} index
   * @param {Pick<Frame, "gnomes">} frame frame `index` itself
   * @returns {Uint8Array}
   */
  levels(clan, index, frame) {
    const view = inView(frame, clan, this.size, this.vision);
    const first = this.firstSeen[clan];
    const out = new Uint8Array(view.length);
    for (let k = 0; k < out.length; k++) {
      out[k] = view[k] ? IN_VIEW : first[k] <= index ? REMEMBERED : UNKNOWN;
    }
    return out;
  }
}
