// Plays a game's frames back in the terminal, one after another.

import type { Frame, GameMap } from "../engine/types.ts";
import { type ColorMode, colorMode, renderFrame } from "../viewer/terminal.ts";

export type WatchOptions = {
  mode: ColorMode;
  /** Turns shown per second. */
  fps: number;
};

/** The colour mode for this terminal, from the few environment variables that decide it. */
export function terminalMode(plain: boolean): ColorMode {
  if (plain) return "plain";
  const env: Record<string, string | undefined> = {};
  for (const name of ["COLORTERM", "NO_COLOR", "TERM"]) env[name] = Deno.env.get(name);
  return colorMode(env);
}

export async function watchInTerminal(
  game: { map: GameMap; teams: string[]; turns: number; maxHp: number; giants?: boolean },
  frames: Frame[],
  options: WatchOptions,
): Promise<void> {
  const out = new TextEncoder();
  const write = (text: string) => Deno.stdout.write(out.encode(text));
  const history: number[][] = [];
  // Hide the cursor while drawing, and put it back however this ends.
  await write("\x1b[?25l\x1b[2J");
  const restore = () => Deno.stdout.writeSync(out.encode("\x1b[?25h"));
  Deno.addSignalListener("SIGINT", () => {
    restore();
    Deno.exit(130);
  });
  try {
    for (const frame of frames) {
      const text = renderFrame({ ...game, history }, frame, options.mode);
      // Home, draw over the last frame line by line, then clear whatever is left below.
      await write("\x1b[H" + text.replaceAll("\n", "\x1b[K\n") + "\x1b[K\x1b[J");
      history.push(frame.stashes);
      await new Promise((done) => setTimeout(done, 1000 / options.fps));
    }
  } finally {
    restore();
    await write("\n");
  }
}
