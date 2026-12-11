// The hidden pattern is the teams' puzzle, so its code must never reach them.
// Only the server's entry point and the balance harness (balance/, behind the
// scenes) may import it: not the engine, the clans, the viewers, the local
// tools or the starter kit.

import { assertEquals } from "@std/assert";

const ROOT = new URL("../../", import.meta.url);
const ALLOWED = new Set(["serve.ts"]);
const SKIP = new Set([".git", ".worktrees", "node_modules", "replays", "server-data"]);

async function* files(dir: URL, rel = ""): AsyncGenerator<string> {
  for await (const entry of Deno.readDir(dir)) {
    if (SKIP.has(entry.name)) continue;
    const path = rel + entry.name;
    if (entry.isDirectory) {
      if (path === "engine/pattern") continue;
      yield* files(new URL(entry.name + "/", dir), path + "/");
    } else if (/\.(ts|js|html)$/.test(entry.name)) {
      yield path;
    }
  }
}

Deno.test("only the server imports the hidden pattern", async () => {
  const importers: string[] = [];
  for await (const path of files(ROOT)) {
    const text = await Deno.readTextFile(new URL(path, ROOT));
    if (
      /pattern\/(laundry|maps)\.ts/.test(text) && !ALLOWED.has(path) && !path.startsWith("balance/")
    ) importers.push(path);
  }
  assertEquals(importers, []);
});
