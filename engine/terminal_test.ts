import { assert, assertEquals } from "@std/assert";
import { Game, render } from "./game.ts";
import { type Frame, replayHeader, snapshot } from "./runner.ts";
import { renderFrame } from "./terminal.ts";

// deno-lint-ignore no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const width = (s: string) => [...strip(s)].length;
const names = ["clans/a/greedy.ts", "x/raider.ts"];

function played(turns: number, config = {}) {
  const game = new Game({ seed: 7, ...config });
  const history: number[][] = [];
  let frame: Frame = snapshot(game);
  for (let i = 0; i < turns; i++) {
    game.step([null, null]);
    frame = snapshot(game);
    history.push(frame.stashes);
  }
  return { game, header: replayHeader(game, names), frame, history };
}

for (const mode of ["truecolor", "256"] as const) {
  Deno.test(`renderFrame ${mode}: 48x48 board in 28 lines, under 80 columns`, () => {
    const { header, frame, history } = played(30);
    const lines = renderFrame(header, frame, { mode, history }).split("\n");
    // 3 header lines, 24 board lines, 1 legend line.
    assertEquals(lines.length, 3 + 24 + 1);
    for (const l of lines.slice(3, 27)) assertEquals(width(l), 48);
    for (const l of lines) assert(width(l) <= 80, strip(l));
    assert(strip(lines[0]).includes("turn  30/300"));
    assert(strip(lines[1]).includes("greedy"));
    assert(strip(lines[2]).includes("raider"));
    // The sparkline holds the last 24 turns.
    assertEquals(width(lines[1]), width(lines[2]));
    assert(/[▁-█]{24}$/.test(strip(lines[1])));
  });
}

Deno.test("renderFrame none: same board as render(game)", () => {
  const { game, header, frame } = played(25);
  const out = renderFrame(header, frame, { mode: "none" });
  assertEquals(out.split("\n").slice(1).join("\n"), render(game));
  assert(!out.includes("\x1b"));
});

Deno.test("renderFrame: odd height leaves the last half line empty", () => {
  const { header, frame } = played(0, { mapSize: 21 });
  const lines = renderFrame(header, frame, { mode: "truecolor" }).split("\n");
  assertEquals(lines.length, 3 + 11 + 1);
  assert(lines[13].includes("\x1b[49m"));
});

Deno.test("renderFrame: 300 frames are fast", () => {
  const game = new Game({ seed: 7 });
  const header = replayHeader(game, names);
  const history: number[][] = [];
  let ms = 0;
  while (!game.over) {
    game.step([null, null]);
    const frame = snapshot(game);
    history.push(frame.stashes);
    const t0 = performance.now();
    renderFrame(header, frame, { mode: "truecolor", history });
    ms += performance.now() - t0;
  }
  assert(ms < 1000, `${ms} ms`);
});
