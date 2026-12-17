// The final: a qualifier in which every frozen clan plays 20 games, in five
// waves of four games per clan, and a grand final in which the best four play
// four games, each clan in each seat once. DESIGN.md, "The final", says why.
//
// This file holds what a final is: how it is kept on disk, how its clans are
// ranked, who sits where in the grand final, and what of it the pages are
// shown and when. The round coordinator plays the games and moves it on.
//
// The final's games are kept apart from the rounds' games. Nothing here
// reaches the rankings, the feedback, the archive or the clan pages, and a
// team's agent cannot ask for it. The pages get `FinalView`, which holds back
// whatever the big screen has not shown yet.

import type { Kit, KitColours, Phase } from "./types.ts";

/** How many waves the qualifier has. Each clan plays four games in a wave, once in each seat. */
export const QUALIFIER_WAVES = 5;
/** How long a wave is on the big screen at least, so the qualifier takes over a minute. */
export const WAVE_MS = 15_000;
/** How many clans go on to the grand final, and how many games they play there. */
export const GRAND_FINALISTS = 4;
export const GRAND_GAMES = 4;

/** A clan in the final, as it was when the final started. */
export type FinalEntrant = {
  /** The clan's id. */
  clan: string;
  name: string;
  slug: string;
  /** Its team's name. */
  team: string;
  /** Its team's colours as CSS colours, and as the ids `/kit.png` takes. */
  kit: KitColours | null;
  kitIds: Kit | null;
  version: number;
  /** Its place in the rankings when the final started, from 1. It breaks ties. */
  seed: number;
};

/** One seat of a final game as it was played. */
export type StoredSeat = {
  /** The clan's id, or a house clan's name. */
  clan: string;
  name: string;
  /** True for a house clan filling a seat. It takes no place. */
  house: boolean;
  kit: KitColours | null;
  stash: number;
  points: number;
};

export type StoredFinalGame = {
  id: string;
  /** Its game number, counting on from the rounds' games. */
  game: number;
  seats: StoredSeat[];
};

export type StoredWave = {
  wave: number;
  /** From when the big screen shows it. */
  showFrom: string;
  games: StoredFinalGame[];
};

export type StoredGrandGame = StoredFinalGame & {
  n: number;
  /** When the organizer started it and the big screen began to play it. */
  startedAt: string;
  /** When the organizer showed its result. Null until then. */
  revealedAt: string | null;
};

/** The final as kept in the data directory, in `final.json`. */
export type FinalState = {
  startedAt: string;
  /** How long a wave is on the big screen at least, in milliseconds. */
  waveMs: number;
  /**
   * Drawn at random when the final starts and mixed into every seed of its
   * maps, so that a final played after a discarded one, a dry run say, is not
   * played on the same maps.
   */
  salt: number;
  entrants: FinalEntrant[];
  /**
   * The file each clan plays the whole final from, by clan id: the version it
   * had when the final started. Never shown to a page.
   */
  files: Record<string, string>;
  waves: StoredWave[];
  /** The best four of the qualifier, best first, once all waves are played. */
  finalists: string[] | null;
  grand: StoredGrandGame[];
  /** When the organizer showed the results. Null until then. */
  resultsAt: string | null;
};

/** A clan's line in a table of the final. */
export type FinalStanding = {
  clan: string;
  /** From 1. No two clans share a place: ties are broken. */
  place: number;
  games: number;
  points: number;
  /** Underpants hauled home over those games. */
  stash: number;
};

/** A seat as a page is shown it. The figures are null until the game's result is shown. */
export type SeatView = {
  clan: string;
  name: string;
  house: boolean;
  kit: KitColours | null;
  stash: number | null;
  points: number | null;
};

export type FinalGameView = { id: string; game: number; seats: SeatView[] };

/** A clan's place when all is over. */
export type FinalResult = {
  place: number;
  clan: string;
  /** Where the place was decided. */
  from: "grand-final" | "qualifier";
  points: number;
  stash: number;
};

/** What the final's pages are given: everything the big screen has shown, and nothing more. */
export type FinalView = {
  /** The server's clock, so a page can tell how far into a wave the show is. */
  now: string;
  phase: Phase;
  /**
   * The clans of the final, best seed first. Before the final starts this is
   * the clans as they stand now; once it has, the clans it started with.
   */
  entrants: FinalEntrant[];
  /** Null until the final has started. */
  final: null | {
    startedAt: string;
    qualifier: {
      /** How many waves there are, and how many games a clan plays in each. */
      waves: number;
      gamesPerWave: number;
      /** How long a wave is on the screen at least, in milliseconds. */
      waveMs: number;
      /**
       * The waves shown so far, first to last. A wave appears here at its
       * `showFrom`, with all its games; `standings` is the table after it.
       */
      shown: {
        wave: number;
        showFrom: string;
        games: FinalGameView[];
        standings: FinalStanding[];
      }[];
      /** When the last wave has had its time on the screen. Null until every wave is played. */
      overAt: string | null;
      /** The clans that go on to the grand final, best first. Null until the qualifier is over. */
      through: string[] | null;
    };
    /** Null until the qualifier is over. */
    grand: null | {
      finalists: string[];
      /** How many games the grand final has. */
      total: number;
      /** The games started so far. A seat's figures are null until its game's result is shown. */
      games: (FinalGameView & {
        n: number;
        startedAt: string;
        revealedAt: string | null;
        /** Where the big screen plays it. */
        viewer: string;
      })[];
      /** The finalists' table over the games whose results are shown. */
      standings: FinalStanding[];
    };
    /** The final ranking, once the organizer has shown the results. Null until then. */
    results: FinalResult[] | null;
    /** When the results were shown, so a reloaded page knows how long they have been up. */
    resultsAt: string | null;
  };
};

/** A table over some games: by points, then underpants hauled home, then the better seed. */
export function standings(
  clans: { clan: string; seed: number }[],
  games: { seats: { clan: string; house: boolean; stash: number; points: number }[] }[],
): FinalStanding[] {
  const rows = new Map(
    clans.map((c) => [c.clan, { clan: c.clan, seed: c.seed, games: 0, points: 0, stash: 0 }]),
  );
  for (const game of games) {
    for (const seat of game.seats) {
      const row = seat.house ? undefined : rows.get(seat.clan);
      if (!row) continue;
      row.games++;
      row.points += seat.points;
      row.stash += seat.stash;
    }
  }
  return [...rows.values()]
    .sort((a, b) => b.points - a.points || b.stash - a.stash || a.seed - b.seed)
    .map((row, i) => ({
      clan: row.clan,
      place: i + 1,
      games: row.games,
      points: Math.round(row.points * 100) / 100,
      stash: row.stash,
    }));
}

/** The clans that go on to the grand final: the best four of the qualifier, best first. */
export function finalists(state: FinalState): string[] {
  return standings(state.entrants, state.waves.flatMap((w) => w.games))
    .slice(0, GRAND_FINALISTS)
    .map((s) => s.clan);
}

/**
 * Who sits where in grand final game `n` (from 1): the finalists moved round
 * one seat each game, so that over four games each sits in each seat once.
 */
export function grandSeating<T>(four: T[], n: number): T[] {
  return four.map((_, seat) => four[(seat + n - 1) % four.length]);
}

/** When the last wave has had its time on the screen, or null if not every wave is played. */
export function qualifierOverAt(state: FinalState): number | null {
  if (state.waves.length < QUALIFIER_WAVES) return null;
  return Date.parse(state.waves[state.waves.length - 1].showFrom) + state.waveMs;
}

/** The final ranking: the grand final's four, then the qualifier's order from fifth place down. */
export function finalResults(state: FinalState): FinalResult[] {
  const qualifier = standings(state.entrants, state.waves.flatMap((w) => w.games));
  const through = new Set(state.finalists ?? []);
  const seeds = new Map(qualifier.map((s) => [s.clan, s.place]));
  // In the grand final a tie goes to the better place in the qualifier.
  const grand = standings(
    [...through].map((clan) => ({ clan, seed: seeds.get(clan) ?? 0 })),
    state.grand,
  );
  const results: FinalResult[] = grand.map((s) => ({
    place: s.place,
    clan: s.clan,
    from: "grand-final",
    points: s.points,
    stash: s.stash,
  }));
  for (const s of qualifier) {
    if (through.has(s.clan)) continue;
    results.push({
      place: results.length + 1,
      clan: s.clan,
      from: "qualifier",
      points: s.points,
      stash: s.stash,
    });
  }
  return results;
}

function shownSeat(seat: StoredSeat, revealed: boolean): SeatView {
  return {
    clan: seat.clan,
    name: seat.name,
    house: seat.house,
    kit: seat.kit,
    stash: revealed ? seat.stash : null,
    points: revealed ? seat.points : null,
  };
}

/** What the pages are shown of a final at a moment: only what the big screen has shown by then. */
export function finalView(
  phase: Phase,
  entrants: FinalEntrant[],
  state: FinalState | null,
  now: number,
): FinalView {
  const view: FinalView = { now: new Date(now).toISOString(), phase, entrants, final: null };
  if (state === null) return view;

  const shownWaves = state.waves.filter((w) => Date.parse(w.showFrom) <= now);
  const overAt = qualifierOverAt(state);
  const over = overAt !== null && now >= overAt;
  const seeds = state.entrants;
  const shown = shownWaves.map((w, i) => ({
    wave: w.wave,
    showFrom: w.showFrom,
    games: w.games.map((g) => ({
      id: g.id,
      game: g.game,
      seats: g.seats.map((s) => shownSeat(s, true)),
    })),
    standings: standings(seeds, shownWaves.slice(0, i + 1).flatMap((x) => x.games)),
  }));

  const through = over ? state.finalists ?? finalists(state) : null;
  let grand: NonNullable<FinalView["final"]>["grand"] = null;
  if (through !== null) {
    const qualifier = standings(seeds, state.waves.flatMap((w) => w.games));
    const place = new Map(qualifier.map((s) => [s.clan, s.place]));
    grand = {
      finalists: through,
      total: GRAND_GAMES,
      games: state.grand.map((g) => ({
        id: g.id,
        game: g.game,
        n: g.n,
        startedAt: g.startedAt,
        revealedAt: g.revealedAt,
        viewer: `/games/${g.id}/`,
        seats: g.seats.map((s) => shownSeat(s, g.revealedAt !== null)),
      })),
      standings: standings(
        through.map((clan) => ({ clan, seed: place.get(clan) ?? 0 })),
        state.grand.filter((g) => g.revealedAt !== null),
      ),
    };
  }

  view.entrants = state.entrants;
  view.final = {
    startedAt: state.startedAt,
    qualifier: {
      waves: QUALIFIER_WAVES,
      gamesPerWave: 4,
      waveMs: state.waveMs,
      shown,
      overAt: overAt === null ? null : new Date(overAt).toISOString(),
      through,
    },
    grand,
    results: state.resultsAt !== null ? finalResults(state) : null,
    resultsAt: state.resultsAt,
  };
  return view;
}
