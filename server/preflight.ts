// Sandboxed preflight validation for newly uploaded clans.
//
// Runs the uploaded TypeScript file inside the real ClanRunner sandbox against
// turn 1 of a real generated game. Broken uploads fail in ~300 ms with an
// actionable hint instead of silently crashing for 300 turns on the next round.

import { Game } from "../engine/game.ts";
import { generateMap } from "../engine/map.ts";
import type { Config, TimeBudget } from "../engine/types.ts";
import { ClanRunner } from "../runner/clan_runner.ts";
import type { PreflightResult } from "./types.ts";

const PREFLIGHT_SEED = 4242;
const PREFLIGHT_RIVALS = ["house-starter", "house-fighter", "house-insular"];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function diagnose(status: PreflightResult["status"], error: string | null): string {
  const msg = error ?? "";
  if (msg.includes("no default export function")) {
    return "Export a default function: `export default function (state) { return { actions: {}, recruit: false }; }`.";
  }
  if (
    msg.includes("NotCapable") || msg.includes("Requires read access") ||
    msg.includes("Module not found")
  ) {
    return "A clan must be a single self-contained file. Remove value imports from other files (type-only `import type` is fine).";
  }
  if (msg.includes("workers are not allowed") || msg.includes("node:module is not allowed")) {
    return "Web workers and dynamic module loaders are disabled in the gnome sandbox.";
  }
  if (status === "timeout" || msg.includes("did not load within")) {
    return "Turn 1 timed out. Keep module initialization and turn-1 work well under the warmup budget.";
  }
  if (status === "invalid") {
    return 'Return a plain object shaped like `{ actions: { "0": "north" }, recruit: false }`.';
  }
  if (status === "crash") {
    return "Your clan threw or failed to load on turn 1. Check the error details and try again.";
  }
  return "Check the error message and re-upload once fixed.";
}

/**
 * Validates a clan file on disk using the real sandboxed ClanRunner.
 * Checks module loading, turn-1 execution within the real warmup budget,
 * orders shape, and reports any ignored orders on turn 1.
 */
export async function runPreflight(
  filePath: string,
  config: Config,
  budget: TimeBudget,
  options: {
    startupMs?: number;
    memoryMb?: number;
    /** The team's name, and the clan's id and name when it has them, as the clan will see them. */
    team?: string;
    clan?: { id: string; name: string };
  } = {},
): Promise<PreflightResult> {
  const map = generateMap(PREFLIGHT_SEED, config);
  // The clan sits in seat 0 and sees clan and team names as it will in a real game.
  const rivals = [...PREFLIGHT_RIVALS];
  while (rivals.length < config.clans - 1) rivals.push(`house-${rivals.length + 1}`);
  const clans = [
    options.clan ?? { id: "", name: options.team ?? "you" },
    ...rivals.map((name) => ({ id: name, name })),
  ].slice(0, config.clans);
  const teams = clans.map((_, c) => (c === 0 ? options.team ?? "you" : "house"));
  const game = new Game(map, config, PREFLIGHT_SEED, undefined, { game: 0, teams, clans });
  const state = game.state(0);

  const runner = await ClanRunner.start(filePath, {
    seed: PREFLIGHT_SEED,
    budget,
    startupMs: options.startupMs ?? 4000,
    memoryMb: options.memoryMb ?? 128,
  });

  try {
    // If loading failed, ClanRunner.start recorded the reason in lastError and left pid null.
    if (runner.pid === null) {
      const error = runner.lastError ?? "the clan failed to start";
      return {
        ok: false,
        status: "crash",
        ms: 0,
        carryCap: config.carryCap,
        error,
        hint: diagnose("crash", error),
      };
    }

    const turn = await runner.ask(state);
    const ms = round2(turn.ms);
    if (turn.status !== "ok") {
      const error = runner.lastError ?? `turn 1 ended with status "${turn.status}"`;
      return {
        ok: false,
        status: turn.status,
        ms,
        carryCap: config.carryCap,
        error,
        hint: diagnose(turn.status, error),
      };
    }

    // Step the engine once to surface any unknown gnome ids or invalid action strings immediately.
    const others = Array.from({ length: config.clans - 1 }, () => null);
    game.step([turn.orders, ...others]);
    const ignoredOrders = { unknownGnome: 0, invalidAction: 0 };
    for (const event of game.frame().events) {
      if (event.type === "ignored" && event.clan === 0) {
        if (event.reason === "unknown-gnome") ignoredOrders.unknownGnome += event.count;
        else ignoredOrders.invalidAction += event.count;
      }
    }

    return {
      ok: true,
      status: "ok",
      ms,
      carryCap: config.carryCap,
      orders: turn.orders,
      ignoredOrders,
    };
  } finally {
    await runner.close();
  }
}
