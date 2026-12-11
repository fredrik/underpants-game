// The starting values from DESIGN.md.

import type { Config, TimeBudget } from "./types.ts";

export const DEFAULT_CONFIG: Config = {
  size: 48,
  clans: 4,
  turns: 300,
  startGnomes: 3,
  startStash: 6,
  recruitCost: 3,
  maxHp: 3,
  carryCap: 1,
  healing: 1,
  sleepTurns: 20,
  vision: 6,
  laundry: {
    first: 2,
    every: 15,
    baskets: 1,
    underpants: 2,
    center: 6,
    border: 3,
    sharpness: 2,
  },
  giant: { value: 8, helpers: 2 },
};

export const DEFAULT_BUDGET: TimeBudget = {
  firstTurnMs: 500,
  turnMs: 50,
  bankMs: 3000,
};
