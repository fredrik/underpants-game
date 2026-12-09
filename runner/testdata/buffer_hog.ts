// Keeps 512 MB of array buffers from turn 2, which the heap cap does not cover.
import type { Orders, State } from "../../engine/types.ts";

const hoard: Uint8Array[] = [];

export default function (state: State): Orders {
  if (state.turn === 2) {
    for (let i = 0; i < 8; i++) hoard.push(new Uint8Array(64 * 1024 * 1024).fill(1));
  }
  return {};
}
