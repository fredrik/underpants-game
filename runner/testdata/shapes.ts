// Answers each turn with something that is or is not orders-shaped.
import type { State } from "../../engine/types.ts";

const circular: Record<string, unknown> = {};
circular.self = circular;

const replies: Record<number, unknown> = {
  1: undefined,
  2: 42,
  3: "north",
  4: [],
  5: null,
  6: { actions: [] },
  7: { actions: null },
  8: { actions: "north" },
  9: { recruit: "yes" },
  10: { recruit: 1 },
  11: { big: 10n },
  12: circular,
  13: {},
  14: { recruit: true },
  15: { actions: { 3: "north", 99: "dance" }, recruit: false, extra: 1 },
};

export default function (state: State): unknown {
  return replies[state.turn];
}
