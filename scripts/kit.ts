// Copies the engine and the local tools into the starter kit, so teams can play
// whole games on their own machines. The kit must not depend on anything outside
// starter-kit/, so these are copies, kept in step by scripts/kit_test.ts.
//
//   deno task kit
//
// The hidden pattern (engine/pattern/) never goes in: the kit's games use the
// plain generators, random maps and random laundry.

/** Every file the kit carries a copy of, by its path in the repo and in the kit. */
export const KIT_FILES = [
  "engine/config.ts",
  "engine/game.ts",
  "engine/geometry.ts",
  "engine/laundry.ts",
  "engine/map.ts",
  "engine/map_grid.ts",
  "engine/rng.ts",
  "engine/types.ts",
  "runner/clan_runner.ts",
  "runner/host.ts",
  "runner/lines.ts",
  "runner/sandbox_imports.json",
  "play/feedback.ts",
  "play/play_game.ts",
  "play/replay.ts",
  "play/summary.ts",
  "play/watch.ts",
  "viewer/stream.ts",
  "viewer/terminal.ts",
  "viewer/browser/index.html",
  "viewer/browser/sight.js",
  "viewer/browser/viewer.js",
  "viewer/browser/sprites/burrows.png",
  "viewer/browser/sprites/giant.png",
  "viewer/browser/sprites/gnomes.png",
  "viewer/browser/sprites/tiles.png",
  "viewer/browser/sprites/underpants.png",
  "play.ts",
  "view.ts",
  "clans/starter.ts",
  "clans/fighter.ts",
  "clans/insular.ts",
  "clans/idle.ts",
];

export const ROOT = new URL("../", import.meta.url);
export const KIT = new URL("../starter-kit/", import.meta.url);

if (import.meta.main) {
  for (const path of KIT_FILES) {
    const to = new URL(path, KIT);
    await Deno.mkdir(new URL(".", to), { recursive: true });
    await Deno.copyFile(new URL(path, ROOT), to);
  }
  console.log(`Copied ${KIT_FILES.length} files into starter-kit/.`);
}
