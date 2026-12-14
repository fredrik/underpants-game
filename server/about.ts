// The about page (`GET /about`): what the game is, how the hack is set up and
// the rules in short, for people rather than agents. It is the static file
// web/about.html with the numbers filled in from the server's own settings, so
// the page cannot say one thing while the server plays another.
//
// It gets the public rules only, the same ones `GET /api` gives out. What the
// teams are left to find out for themselves is not on the page.

import type { Config, TimeBudget } from "../engine/types.ts";
import { fillMarkers } from "./welcome.ts";

const ABOUT_HTML = new URL("./web/about.html", import.meta.url);

export type AboutContext = {
  /** The rule numbers the teams are told. */
  rules: Pick<
    Config,
    | "size"
    | "clans"
    | "turns"
    | "startGnomes"
    | "startStash"
    | "recruitCost"
    | "maxHp"
    | "carryCap"
    | "sleepTurns"
    | "vision"
  >;
  budget: TimeBudget;
  /** How many rounds the ladder adds up. */
  windowRounds: number;
};

/** The about page. Every value on it is a number from the server's settings. */
export async function renderAbout(ctx: AboutContext): Promise<string> {
  const template = await Deno.readTextFile(ABOUT_HTML);
  const { rules, budget } = ctx;
  const values: Record<string, number> = {
    size: rules.size,
    clans: rules.clans,
    turns: rules.turns,
    startGnomes: rules.startGnomes,
    startStash: rules.startStash,
    recruitCost: rules.recruitCost,
    maxHp: rules.maxHp,
    carryCap: rules.carryCap,
    sleepTurns: rules.sleepTurns,
    vision: rules.vision,
    firstTurnMs: budget.firstTurnMs,
    turnMs: budget.turnMs,
    windowRounds: ctx.windowRounds,
  };
  return fillMarkers(
    template,
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)])),
  );
}
