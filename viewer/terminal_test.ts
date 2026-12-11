import { assert, assertEquals, assertNotEquals } from "@std/assert";
import type { Frame, GameMap } from "../engine/types.ts";
import { type ColorMode, colorMode, MAX_WIDTH, renderFrame } from "./terminal.ts";
import { demoMap } from "./terminal_demo.ts";

// deno-lint-ignore no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;
const strip = (s: string) => s.replace(ANSI, "");
const width = (line: string) => [...strip(line)].length;

const MAP: GameMap = {
  size: 8,
  rows: [
    "########",
    "#......#",
    "#......#",
    "#..##..#",
    "#..##..#",
    "#......#",
    "#......#",
    "########",
  ],
  burrows: [{ x: 1, y: 1 }, { x: 6, y: 1 }, { x: 6, y: 6 }, { x: 1, y: 6 }],
};
const TEAMS = ["Ann", "Bo", "Cy", "Di"];

const FRAME: Frame = {
  turn: 5,
  stashes: [7, 4, 6, 3],
  gnomes: [
    { clan: 0, id: 0, x: 2, y: 1, hp: 3, carrying: true },
    { clan: 0, id: 1, x: 2, y: 2, hp: 2, carrying: false },
    { clan: 1, id: 0, x: 5, y: 1, hp: 1, carrying: false },
    { clan: 2, id: 2, x: 5, y: 6, hp: 3, carrying: true },
    { clan: 3, id: 0, x: 2, y: 6, hp: 3, carrying: false },
  ],
  sleeping: [{ clan: 1, id: 1, wakes: 20 }, { clan: 2, id: 0, wakes: 9 }],
  underpants: [{ x: 3, y: 2, underpants: 1 }, { x: 4, y: 5, underpants: 4 }],
  events: [],
};

const game = { map: MAP, teams: TEAMS, turns: 300 };
const plain = (frame: Frame = FRAME, g: Parameters<typeof renderFrame>[0] = game) =>
  renderFrame(g, frame, "plain").split("\n");

/** The plain map's rows, which start after the 7 panel lines. */
const mapRows = (lines: string[]) => lines.slice(7, 7 + MAP.size);

Deno.test("colorMode: NO_COLOR and a dumb terminal give plain", () => {
  assertEquals(colorMode({ NO_COLOR: "1", COLORTERM: "truecolor" }), "plain");
  assertEquals(colorMode({ TERM: "dumb" }), "plain");
});

Deno.test("colorMode: COLORTERM picks 24-bit, anything else 256", () => {
  assertEquals(colorMode({ COLORTERM: "truecolor", TERM: "xterm-256color" }), "truecolor");
  assertEquals(colorMode({ COLORTERM: "24bit" }), "truecolor");
  assertEquals(colorMode({ TERM: "xterm-256color" }), "256");
  assertEquals(colorMode({}), "256");
  // An empty NO_COLOR does not count, as no-color.org says.
  assertEquals(colorMode({ NO_COLOR: "", COLORTERM: "truecolor" }), "truecolor");
});

Deno.test("plain: the whole frame for a small map", () => {
  const expected = [
    "Underpants  turn   5/300  ────────────────────────   2%",
    "  clan            stash  awake  asleep     hp  carry",
    "a Ann                 7      2       0    5/6      1",
    "b Bo                  4      1       1    1/3      0",
    "c Cy                  6      1       1    3/3      1",
    "d Di                  3      1       0    3/3      0",
    "turn 5: quiet",
    "########",
    "#0A..b1#",
    "#.a*...#",
    "#..##..#",
    "#..##..#",
    "#...@..#",
    "#3d..C2#",
    "########",
    "a-d gnome  A-D carrying  0-3 burrow  * @ underpants (@ 3+)  X knockout  # wall",
  ].join("\n");
  assertEquals(renderFrame(game, FRAME, "plain"), expected);
});

Deno.test("plain: every clan, a carrier, piles and burrows are where they should be", () => {
  const rows = mapRows(plain());
  const at = (x: number, y: number) => rows[y][x];
  assertEquals(at(2, 1), "A"); // clan 0, carrying
  assertEquals(at(2, 2), "a");
  assertEquals(at(5, 1), "b");
  assertEquals(at(5, 6), "C");
  assertEquals(at(2, 6), "d");
  assertEquals(at(3, 2), "*"); // 1 underpants
  assertEquals(at(4, 5), "@"); // 4 underpants
  MAP.burrows.forEach((b, clan) => assertEquals(at(b.x, b.y), String(clan)));
});

Deno.test("plain: a knockout marks its tile and the event line counts it", () => {
  const frame: Frame = {
    ...FRAME,
    events: [
      { type: "hit", clan: 0, id: 1, damage: 1, by: [{ clan: 1, id: 0 }] },
      {
        type: "knockout",
        clan: 1,
        id: 2,
        x: 3,
        y: 1,
        droppedUnderpants: false,
        dropped: 0,
        wakes: 25,
        by: [0],
      },
    ],
  };
  const lines = plain(frame);
  assertEquals(mapRows(lines)[1][3], "X");
  assertEquals(lines[6], "turn 5: 1 hit, 1 knockout");
});

Deno.test("colour: a hit gnome and a knockout tile change the map", () => {
  for (const mode of ["truecolor", "256"] as const) {
    const quiet = renderFrame(game, FRAME, mode).split("\n");
    const hit = renderFrame(game, {
      ...FRAME,
      events: [{ type: "hit", clan: 1, id: 0, damage: 1, by: [{ clan: 0, id: 0 }] }],
    }, mode).split("\n");
    // Gnome (5, 1) sits in map line 0, the first after the panel.
    assertNotEquals(hit[7], quiet[7]);
    assertEquals(hit.slice(8), quiet.slice(8));

    const ko = renderFrame(game, {
      ...FRAME,
      events: [{
        type: "knockout",
        clan: 1,
        id: 2,
        x: 4,
        y: 4,
        droppedUnderpants: true,
        dropped: 1,
        wakes: 25,
        by: [0],
      }],
    }, mode).split("\n");
    assertNotEquals(ko[9], quiet[9]); // (4, 4) is in map line 2
    assertEquals(ko.slice(10), quiet.slice(10));
  }
});

Deno.test("colour: each clan's gnome, a carrier and a burrow have their own colour", () => {
  // Truecolor escapes name the colour, so collect the colour of each tile.
  const lines = renderFrame(game, FRAME, "truecolor").split("\n").slice(7, 11);
  const tile = (x: number, y: number) => {
    const line = lines[y >> 1];
    let fg = "", bg = "", col = 0;
    // deno-lint-ignore no-control-regex
    for (const m of line.matchAll(/\x1b\[(\d+)(?:;2;(\d+;\d+;\d+))?m|▀/g)) {
      if (m[0] === "▀") {
        if (col++ === x) return y % 2 ? bg : fg;
      } else if (m[1] === "38") fg = m[2];
      else if (m[1] === "48") bg = m[2];
    }
    throw new Error(`no tile ${x},${y}`);
  };
  const gnomes = [tile(2, 2), tile(5, 1), tile(2, 6)]; // clans 0, 1, 3, empty-handed
  const burrows = MAP.burrows.map((b) => tile(b.x, b.y));
  const carriers = [tile(2, 1), tile(5, 6)]; // clans 0, 2
  const all = [...gnomes, ...burrows, ...carriers, tile(3, 2), tile(4, 5), tile(3, 1)];
  assertEquals(new Set(all).size, all.length, all.join(" "));
});

Deno.test("panel: the figures are right in every mode", () => {
  for (const mode of ["truecolor", "256", "plain"] as const) {
    const lines = renderFrame(game, FRAME, mode).split("\n").map(strip);
    const row = (clan: number) => lines[2 + clan].slice(2).trim().split(/\s+/);
    assertEquals(row(0), ["Ann", "7", "2", "0", "5/6", "1"]);
    assertEquals(row(1), ["Bo", "4", "1", "1", "1/3", "0"]);
    assertEquals(row(2), ["Cy", "6", "1", "1", "3/3", "1"]);
    assertEquals(row(3), ["Di", "3", "1", "0", "3/3", "0"]);
  }
});

Deno.test("panel: long names are cut and the sparkline holds the last 24 frames", () => {
  const history = Array.from({ length: 40 }, (_, t) => [t, 0, 40 - t, 5]);
  const lines = plain(FRAME, {
    ...game,
    teams: ["A name far too long to fit", ...TEAMS.slice(1)],
    history,
  });
  assert(lines[2].startsWith("a A name far to… "), lines[2]);
  const spark = (clan: number) => lines[2 + clan].slice(-24);
  assert(/^[▁-█]{24}$/.test(spark(0)), lines[2]);
  assertEquals(spark(0).at(-2), "█"); // 39, the highest in view
  assertEquals(spark(2)[spark(2).length - 2], "▁"); // 1, the lowest in view
  for (let clan = 0; clan < 4; clan++) assertEquals(width(lines[2 + clan]), width(lines[2]));
});

Deno.test("a 48 x 48 map: colour is 48 x 24 in a 32-line frame, plain is 56 lines", () => {
  const map = demoMap();
  const history = Array.from({ length: 100 }, () => [100, 200, 300, 400]);
  const frame = { ...FRAME, turn: 300, stashes: [999, 999, 999, 999] };
  const g = { map, teams: TEAMS.map((t) => t.repeat(10)), turns: 300, history };
  const sizes: Record<ColorMode, number> = { truecolor: 32, "256": 32, plain: 56 };
  for (const mode of ["truecolor", "256", "plain"] as const) {
    const lines = renderFrame(g, frame, mode).split("\n");
    assertEquals(lines.length, sizes[mode], mode);
    for (const l of lines) assert(width(l) <= MAX_WIDTH, `${mode}: ${strip(l)}`);
    const mapLines = lines.slice(7, -1);
    for (const l of mapLines) assertEquals(width(l), 48);
  }
});

Deno.test("plain: no escape codes at all", () => {
  const map = demoMap();
  const history = [[1, 2, 3, 4]];
  const frame: Frame = {
    ...FRAME,
    events: [
      { type: "hit", clan: 0, id: 1, damage: 1, by: [{ clan: 1, id: 0 }] },
      {
        type: "knockout",
        clan: 1,
        id: 2,
        x: 3,
        y: 1,
        droppedUnderpants: false,
        dropped: 0,
        wakes: 25,
        by: [0],
      },
      { type: "deliver", clan: 0, id: 0, count: 1 },
    ],
  };
  const out = renderFrame({ map, teams: TEAMS, turns: 300, history }, frame, "plain");
  assert(!out.includes("\x1b"));
});

Deno.test("colour: an odd-sized map leaves the last half line without a background", () => {
  const map: GameMap = {
    size: 5,
    rows: ["#####", "#...#", "#...#", "#...#", "#####"],
    burrows: [],
  };
  const frame: Frame = { ...FRAME, gnomes: [], sleeping: [], underpants: [], stashes: [] };
  const lines = renderFrame({ map, teams: [], turns: 10 }, frame, "truecolor").split("\n");
  // 3 panel lines with no clans, 3 map lines, the legend.
  assertEquals(lines.length, 3 + 3 + 1);
  assert(lines[5].includes("\x1b[49m"));
});

/** FRAME with one giant underpants on the ground at (4, 2) and one carried by clan 1's gnome 0 at (5, 1). */
const GIANT_FRAME: Frame = {
  ...FRAME,
  gnomes: FRAME.gnomes.map((g) =>
    g.clan === 1 && g.id === 0 ? { ...g, carrying: true, carried: 0, giant: true } : g
  ),
  giants: [
    { id: 1, x: 4, y: 2, carrier: null },
    { id: 2, x: 5, y: 1, carrier: { clan: 1, id: 0 } },
  ],
};
const giantGame = { ...game, giants: true };

Deno.test("plain: giant underpants on the ground and their carrier have their own marks", () => {
  const rows = mapRows(plain(GIANT_FRAME, giantGame));
  assertEquals(rows[2][4], "U");
  assertEquals(rows[1][5], "β"); // clan 1, carrying giant underpants
  assertEquals(rows[1][2], "A"); // clan 0, carrying ordinary underpants, as before
});

Deno.test("plain: the legend gets a line for giant underpants only in a game with them", () => {
  const without = plain(FRAME);
  assertEquals(without.length, 7 + MAP.size + 1);
  const lines = plain(GIANT_FRAME, giantGame);
  assertEquals(lines.length, 7 + MAP.size + 2);
  assertEquals(lines.at(-1), "U giant underpants  α-δ carrying giant underpants");
  assertEquals(lines.slice(0, -1), plain(GIANT_FRAME));
});

Deno.test("plain: a replay from before giant underpants draws as before", () => {
  // No `giants` in the frame and no `giant` on its gnomes.
  assertEquals(
    renderFrame(game, FRAME, "plain"),
    renderFrame(game, { ...FRAME, giants: [] }, "plain"),
  );
});

Deno.test("the event line counts giant underpants apart from ordinary ones", () => {
  const frame: Frame = {
    ...GIANT_FRAME,
    events: [
      { type: "deliver", clan: 0, id: 0, count: 2 },
      { type: "deliver", clan: 2, id: 2, count: 8, giant: 3 },
      { type: "giant", id: 4, x: 3, y: 5 },
    ],
  };
  const lines = plain(frame, giantGame);
  assertEquals(
    lines[6],
    "turn 5: 1 underpants delivered, 1 giant underpants delivered, 1 giant underpants appeared",
  );
});

Deno.test("colour: giant underpants and each clan's giant carrier have their own colours", () => {
  const lines = renderFrame(giantGame, GIANT_FRAME, "truecolor").split("\n").slice(7, 11);
  const plainLines = renderFrame(game, FRAME, "truecolor").split("\n").slice(7, 11);
  // (4, 2) and (5, 1) change; nothing else does.
  assertNotEquals(lines[1], plainLines[1]); // y 2
  assertNotEquals(lines[0], plainLines[0]); // y 1
  assertEquals(lines.slice(2), plainLines.slice(2));
  const colours = (s: string) => new Set([...s.matchAll(/;2;(\d+;\d+;\d+)m/g)].map((m) => m[1]));
  const before = new Set([...plainLines.flatMap((l) => [...colours(l)])]);
  const added = [...colours(lines[0] + lines[1])].filter((c) => !before.has(c));
  assertEquals(added.length, 2, added.join(" ")); // the giant underpants and its carrier
});

Deno.test("a 48 x 48 map with giant underpants: one more legend line, still 80 columns", () => {
  const map = demoMap();
  const g = { map, teams: TEAMS.map((t) => t.repeat(10)), turns: 300, giants: true };
  const sizes: Record<ColorMode, number> = { truecolor: 33, "256": 33, plain: 57 };
  for (const mode of ["truecolor", "256", "plain"] as const) {
    const lines = renderFrame(g, GIANT_FRAME, mode).split("\n");
    assertEquals(lines.length, sizes[mode], mode);
    for (const l of lines) assert(width(l) <= MAX_WIDTH, `${mode}: ${strip(l)}`);
  }
});
