// A made-up final for rehearsing the big screen with no server: /final?rehearsal.
//
// It makes up clans, plays a qualifier of five waves and a grand final of four
// games with pretend results, and answers a `FinalView` (server/final.ts) for
// any moment of a fixed timeline, as `GET /final/state` would. final.js loads
// it only in rehearsal and feeds what it answers to the same code as the real
// feed. `clans` (2 to 24), `speed` and `at` (seconds into the timeline) come
// from the page's query string.

(function () {
  /** The timeline, in seconds from the start of the rehearsal. */
  const T = {
    lastCallUntil: 5,
    start: 12,
    /** When each wave is shown from. The third comes late, as if the server were still playing it. */
    waves: [14, 29, 48, 63, 78],
    waveMs: 15_000,
    /** Each grand final game: when the organizer starts it and when he shows its result. */
    grand: [[108, 133], [148, 173], [188, 213], [228, 253]],
    results: 268,
  };

  /** The sixteen colours of viewer/browser/kits.js: id, hat, tunic, accent. */
  const COLOURS = [
    ["sky", "#84c3e7", "#4e90be", "#56b4e9"],
    ["orange", "#e8932c", "#b96319", "#e69f00"],
    ["green", "#48c29b", "#248a6c", "#009e73"],
    ["yellow", "#ece180", "#c5b03e", "#f0e442"],
    ["navy", "#3f72bd", "#1f5a9e", "#4a8fe0"],
    ["vermilion", "#e2683c", "#c0441a", "#ec6a3a"],
    ["pink", "#e08fbf", "#a8588a", "#d886b6"],
    ["white", "#e6e6e6", "#c4c8d0", "#e6e6e6"],
    ["red", "#dc4545", "#a82828", "#f05a5a"],
    ["purple", "#9a6fd2", "#6a42a2", "#a984e6"],
    ["charcoal", "#6c717c", "#3c4049", "#a0a6b2"],
    ["neon-green", "#5cff3a", "#2ad80a", "#5cff3a"],
    ["neon-pink", "#ff4fc8", "#e0129c", "#ff5ccc"],
    ["neon-yellow", "#f2ff3a", "#cfe000", "#f2ff3a"],
    ["neon-cyan", "#45f2ff", "#00c4dc", "#5cf5ff"],
    ["neon-orange", "#ff8c24", "#ff6400", "#ff9a3a"],
  ].map(([id, hat, tunic, accent]) => ({ id, hat, tunic, accent }));
  const NEUTRAL = ["white", "charcoal"];

  const CLAN_NAMES = [
    "Laundry Lords",
    "Burrow Bandits",
    "The Waistband Gang",
    "Elastic Order",
    "Gnome Sweet Gnome",
    "Stash Hounds",
    "Tumble Dryers",
    "Clothesline Raiders",
    "Sock Drawer Society",
    "Moss Beards",
    "Midnight Washers",
    "The Lint Brigade",
    "Peg Pinchers",
    "Cap Collectors",
    "Underpants Express",
    "The Spin Cycle",
    "Mushroom Ring",
    "Hamper Heroes",
    "Tunic Tacticians",
    "Rinse and Repeat",
    "Garden Gnomads",
    "Fold Patrol",
    "Toadstool Thieves",
    "Bleach Brothers",
  ];
  const PEOPLE = [
    "Anna",
    "Erik",
    "Sara",
    "Johan",
    "Maria",
    "Karl",
    "Emma",
    "Lars",
    "Lina",
    "Oskar",
    "Elin",
    "Nils",
    "Ida",
    "Gustav",
    "Maja",
    "Henrik",
    "Klara",
    "Axel",
    "Sofia",
    "Viktor",
    "Frida",
    "Jonas",
    "Moa",
    "Pelle",
    "Linnea",
    "Mats",
    "Hanna",
    "Olle",
    "Petra",
    "Ali",
    "Noor",
    "Mikael",
    "Tove",
    "Rasmus",
    "Saga",
    "Ebba",
    "Hugo",
    "Alva",
    "Leo",
    "Wilma",
  ];
  const HOUSE = ["House Clan Burrowby", "House Clan Mossfoot", "House Clan Stitchwick"];

  /** A small seeded random generator, so a rehearsal with the same clans is the same show. */
  function random(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(list, rnd) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function normal(rnd) {
    return Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
  }

  /** The clans of the rehearsal, best seed first, each with how good it secretly is. */
  function makeClans(n, rnd) {
    const names = shuffle(CLAN_NAMES, rnd);
    const people = shuffle(PEOPLE, rnd);
    const hats = shuffle(COLOURS, rnd);
    const tunics = shuffle(COLOURS, rnd);
    const clans = [];
    for (let i = 0; i < n; i++) {
      // A few clearly better, a tight middle, a tail.
      const strength = i < 3
        ? 9.2 - i * 0.7
        : i < n - 3
        ? 6 - (i - 3) * 0.06
        : 4.2 - (i - n + 3) * 0.5;
      // Small teams when there are many clans, so that the people go round.
      const size = 1 + Math.floor(rnd() * (n > 13 ? 1.6 : 3));
      if (people.length < size) people.push(...shuffle(PEOPLE, rnd));
      const members = people.splice(0, size);
      const team = `${members.join(" & ")}'s team`;
      const hat = hats[i % 16];
      let tunic = tunics[(i * 7) % 16];
      if (i >= 16 && tunic.id === hat.id) tunic = tunics[(i * 7 + 1) % 16];
      const accent = NEUTRAL.includes(tunic.id) && !NEUTRAL.includes(hat.id)
        ? hat.accent
        : tunic.accent;
      clans.push({
        clan: `rehearsal-clan-${i + 1}`,
        name: names[i % names.length],
        slug: names[i % names.length].toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        team,
        kit: { hat: hat.hat, tunic: tunic.tunic, accent },
        kitIds: { hat: hat.id, tunic: tunic.id },
        version: 1 + Math.floor(rnd() * 14),
        strength: strength + normal(rnd) * 0.2,
      });
    }
    // The seeds are the rankings, which follow how good a clan is, roughly.
    clans.sort((a, b) => b.strength + normal(rnd) * 0.6 - a.strength);
    clans.forEach((c, i) => c.seed = i + 1);
    return clans;
  }

  /** 3, 2, 1, 0 by stash, ties sharing. */
  function points(stashes) {
    const order = stashes.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s);
    const out = new Array(stashes.length).fill(0);
    let k = 0;
    while (k < order.length) {
      let m = k;
      while (m + 1 < order.length && order[m + 1].s === order[k].s) m++;
      let sum = 0;
      for (let p = k; p <= m; p++) sum += Math.max(0, 3 - p);
      for (let p = k; p <= m; p++) out[order[p].i] = Math.round(sum / (m - k + 1) * 100) / 100;
      k = m + 1;
    }
    return out;
  }

  function seat(clan, house, kit, stash) {
    return { clan, name: clan, house, kit, stash, points: 0 };
  }

  /** Plays a game between seats of clans (or null for a house clan). */
  function play(seated, rnd, houseKits) {
    let h = 0;
    const seats = seated.map((c) => {
      const strength = c ? c.strength : 4.5;
      const stash = Math.max(0, Math.round(strength + normal(rnd) * 2.4));
      if (c) return { clan: c.clan, name: c.name, house: false, kit: c.kit, stash, points: 0 };
      const name = HOUSE[h++ % HOUSE.length];
      return { ...seat(name, true, houseKits, stash), name };
    });
    const p = points(seats.map((s) => s.stash));
    seats.forEach((s, i) => s.points = p[i]);
    return seats;
  }

  /** server/final.ts `standings`: by points, then underpants, then the better seed. */
  function standings(clans, games) {
    const rows = new Map(
      clans.map((c) => [c.clan, { clan: c.clan, seed: c.seed, games: 0, points: 0, stash: 0 }]),
    );
    for (const game of games) {
      for (const s of game.seats) {
        const row = s.house ? undefined : rows.get(s.clan);
        if (!row) continue;
        row.games++;
        row.points += s.points;
        row.stash += s.stash;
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

  /** The whole made-up final, played out in advance. */
  function makeFinal(n) {
    const rnd = random(1000 + n * 31);
    const clans = makeClans(n, rnd);
    const houseKit = { hat: "#6c717c", tunic: "#3c4049", accent: "#a0a6b2" };
    let number = 1200;
    const waves = T.waves.map((_, w) => {
      const games = [];
      if (n >= 4) {
        // Each clan once in each seat: seat s of game g is clan g + offset[s].
        const offsets = [0, ...shuffle([...Array(n - 1)].map((_, i) => i + 1), rnd).slice(0, 3)];
        for (let g = 0; g < n; g++) {
          const seated = offsets.map((o) => clans[(g + o) % n]);
          games.push({ id: `final-q${w + 1}-${g + 1}`, game: ++number, seats: play(seated, rnd) });
        }
      } else {
        for (let g = 0; g < 4; g++) {
          const seated = [0, 1, 2, 3].map((s) => clans[(s + g) % 4] ?? null);
          games.push({
            id: `final-q${w + 1}-${g + 1}`,
            game: ++number,
            seats: play(seated, rnd, houseKit),
          });
        }
      }
      return games;
    });
    const qualifier = standings(clans, waves.flat());
    const finalists = qualifier.slice(0, 4).map((s) => s.clan);
    const byId = new Map(clans.map((c) => [c.clan, c]));
    const four = [0, 1, 2, 3].map((i) => byId.get(finalists[i]) ?? null);
    const grand = T.grand.map((_, k) => {
      // server/final.ts `grandSeating`: one seat round each game.
      const seated = four.map((_, s) => four[(s + k) % 4]);
      return {
        id: `final-g${k + 1}`,
        game: ++number,
        n: k + 1,
        seats: play(seated, rnd, houseKit),
      };
    });
    const place = new Map(qualifier.map((s) => [s.clan, s.place]));
    const grandSeeds = finalists.map((clan) => ({ clan, seed: place.get(clan) }));
    const results = standings(grandSeeds, grand).map((s) => ({
      place: s.place,
      clan: s.clan,
      from: "grand-final",
      points: s.points,
      stash: s.stash,
    }));
    for (const s of qualifier) {
      if (finalists.includes(s.clan)) continue;
      results.push({
        place: results.length + 1,
        clan: s.clan,
        from: "qualifier",
        points: s.points,
        stash: s.stash,
      });
    }
    const entrants = clans.map(({ strength: _, ...e }) => e);
    return { clans, entrants, waves, finalists, grand, grandSeeds, results };
  }

  /**
   * Starts a rehearsal. Gives `now()`, the rehearsal's clock, `seconds()`, how
   * far into the timeline it is, and `view()`, what `GET /final/state` would
   * answer at that moment.
   */
  function start({ clans = 12, speed = 1, at = 0 } = {}) {
    const n = Math.max(2, Math.min(24, Math.round(clans) || 12));
    const fin = makeFinal(n);
    const realStart = Date.now();
    const base = realStart;
    const now = () => base + at * 1000 + (Date.now() - realStart) * speed;
    const iso = (sec) => new Date(base + sec * 1000).toISOString();
    const seconds = () => (now() - base) / 1000;

    function view() {
      const nowMs = now();
      const t = (nowMs - base) / 1000;
      const phase = t < T.lastCallUntil
        ? "last-call"
        : t < T.start
        ? "frozen"
        : t < T.results
        ? "final"
        : "results";
      const v = { now: new Date(nowMs).toISOString(), phase, entrants: fin.entrants, final: null };
      if (t < T.start) return v;

      const shownWaves = T.waves.filter((s) => s <= t).map((s, i) => ({ s, i }));
      const shown = shownWaves.map(({ s, i }) => ({
        wave: i + 1,
        showFrom: iso(s),
        games: fin.waves[i].map((g) => ({ id: g.id, game: g.game, seats: g.seats })),
        standings: standings(fin.clans, fin.waves.slice(0, i + 1).flat()),
      }));
      const lastWave = T.waves[T.waves.length - 1];
      // The last wave is played a little before it is shown.
      const overAtSec = t >= lastWave - 2 ? lastWave + T.waveMs / 1000 : null;
      const over = overAtSec !== null && t >= overAtSec;
      let grand = null;
      if (over) {
        const started = fin.grand.filter((_, k) => T.grand[k][0] <= t);
        const revealed = started.filter((g) => T.grand[g.n - 1][1] <= t);
        grand = {
          finalists: fin.finalists,
          total: T.grand.length,
          games: started.map((g) => {
            const [from, reveal] = T.grand[g.n - 1];
            const isRevealed = reveal <= t;
            return {
              id: g.id,
              game: g.game,
              n: g.n,
              startedAt: iso(from),
              revealedAt: isRevealed ? iso(reveal) : null,
              viewer: `/games/${g.id}/`,
              seats: g.seats.map((s) => ({
                ...s,
                stash: isRevealed ? s.stash : null,
                points: isRevealed ? s.points : null,
              })),
            };
          }),
          standings: standings(fin.grandSeeds, revealed),
        };
      }
      v.final = {
        startedAt: iso(T.start),
        qualifier: {
          waves: T.waves.length,
          gamesPerWave: 4,
          waveMs: T.waveMs,
          shown,
          overAt: overAtSec === null ? null : iso(overAtSec),
          through: over ? fin.finalists : null,
        },
        grand,
        results: t >= T.results ? fin.results : null,
      };
      return v;
    }

    return { now, seconds, view, clans: n };
  }

  globalThis.FinalRehearsal = { start, timeline: T };
})();
