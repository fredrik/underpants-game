// The figures a team gets back about its clan after a game, worked out from
// the replay's orders and the events the engine reports when it plays them back.

import type { Action, ClanId, Frame, Replay } from "../engine/types.ts";

export type ClanFeedback = {
  clan: ClanId;
  team: string;
  /** Underpants in the stash at the end: the score. */
  stash: number;
  /** 3, 2, 1 and 0 by rank. Clans with the same stash share their points. */
  points: number;
  /** The stash after every turn, starting with the stash before turn 1. */
  stashOverTime: number[];
  economy: {
    pickedUp: number;
    delivered: number;
    /** Underpants put down with `drop`. */
    dropped: number;
    /** Underpants lost when a carrying gnome was knocked out. */
    droppedOnKnockout: number;
    recruits: number;
  };
  movement: {
    /** Gnome-turns awake on the map. */
    gnomeTurns: number;
    /** Gnome-turns spent on `stay`, or with no valid order. */
    idleGnomeTurns: number;
    /** Moves that failed, by what was in the way. `helpers`: giant underpants without enough helpers. */
    failedMoves: { wall: number; burrow: number; own: number; enemy: number; helpers: number };
  };
  fights: {
    hitsGiven: number;
    hitsTaken: number;
    /** Knockouts this clan had a fighter in on. */
    knockoutsGiven: number;
    knockoutsTaken: number;
  };
  ignoredOrders: { unknownGnome: number; invalidAction: number };
  /** Time per turn on the server's clock, in ms, over the turns the clan was asked. */
  timing: { p50: number; p95: number; max: number };
  turns: { ok: number; invalid: number; timeout: number; crash: number; outOfTime: number };
};

const BUSY: ReadonlySet<Action> = new Set(["north", "east", "south", "west", "pickup", "drop"]);

/** Feedback for every clan, by clan. `frames` are the replay's frames, from `replayFrames`. */
export function feedback(replay: Replay, frames: Frame[]): ClanFeedback[] {
  const clans = replay.teams.map((team, clan): ClanFeedback => ({
    clan,
    team,
    stash: frames[frames.length - 1].stashes[clan],
    points: 0,
    stashOverTime: frames.map((frame) => frame.stashes[clan]),
    economy: { pickedUp: 0, delivered: 0, dropped: 0, droppedOnKnockout: 0, recruits: 0 },
    movement: {
      gnomeTurns: 0,
      idleGnomeTurns: 0,
      failedMoves: { wall: 0, burrow: 0, own: 0, enemy: 0, helpers: 0 },
    },
    fights: { hitsGiven: 0, hitsTaken: 0, knockoutsGiven: 0, knockoutsTaken: 0 },
    ignoredOrders: { unknownGnome: 0, invalidAction: 0 },
    timing: { p50: 0, p95: 0, max: 0 },
    turns: { ok: 0, invalid: 0, timeout: 0, crash: 0, outOfTime: 0 },
  }));

  for (const frame of frames) {
    for (const event of frame.events) {
      if (event.type === "laundry" || event.type === "giant") continue;
      const own = clans[event.clan];
      switch (event.type) {
        case "blocked":
          own.movement.failedMoves[event.by]++;
          break;
        case "hit":
          own.fights.hitsTaken += event.damage;
          for (const attacker of event.by) clans[attacker.clan].fights.hitsGiven++;
          break;
        case "knockout":
          own.fights.knockoutsTaken++;
          own.economy.droppedOnKnockout += event.dropped ?? Number(event.droppedUnderpants);
          for (const clan of event.by) clans[clan].fights.knockoutsGiven++;
          break;
        case "pickup":
          own.economy.pickedUp++;
          break;
        case "drop":
          own.economy.dropped += event.count ?? 1;
          break;
        case "deliver":
          own.economy.delivered += event.count ?? 1;
          break;
        case "recruit":
          own.economy.recruits++;
          break;
        case "ignored":
          if (event.reason === "unknown-gnome") own.ignoredOrders.unknownGnome += event.count;
          else own.ignoredOrders.invalidAction += event.count;
          break;
      }
    }
  }

  const times: number[][] = clans.map(() => []);
  replay.turns.forEach((turn, t) => {
    turn.forEach((clanTurn, clan) => {
      const own = clans[clan];
      own.turns[clanTurn.status === "out-of-time" ? "outOfTime" : clanTurn.status]++;
      if (clanTurn.status !== "out-of-time") times[clan].push(clanTurn.ms);
      // The gnomes that could take orders this turn are the ones on the map in the frame before it.
      const actions = clanTurn.orders?.actions as Record<string, unknown> | undefined;
      for (const gnome of frames[t].gnomes) {
        if (gnome.clan !== clan) continue;
        own.movement.gnomeTurns++;
        const action = actions && typeof actions === "object" ? actions[gnome.id] : undefined;
        if (!BUSY.has(action as Action)) own.movement.idleGnomeTurns++;
      }
    });
  });

  clans.forEach((own, clan) => {
    const sorted = times[clan].sort((a, b) => a - b);
    const at = (share: number) =>
      sorted.length
        ? round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))])
        : 0;
    own.timing = { p50: at(0.5), p95: at(0.95), max: at(1) };
  });

  // Points by rank, best first: clans level on stash share the points of the places they fill.
  const places = clans.map((_, i) => clans.length - 1 - i);
  const ranked = [...clans].sort((a, b) => b.stash - a.stash);
  for (let i = 0; i < ranked.length;) {
    let j = i;
    while (j < ranked.length && ranked[j].stash === ranked[i].stash) j++;
    const share = places.slice(i, j).reduce((sum, p) => sum + p, 0) / (j - i);
    for (let k = i; k < j; k++) ranked[k].points = share;
    i = j;
  }
  return clans;
}

function round(ms: number): number {
  return Math.round(ms * 100) / 100;
}
