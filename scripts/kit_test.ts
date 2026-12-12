// The starter kit's copies of the engine and tools must match the repo's, must
// not reach outside starter-kit/, and must never carry the hidden pattern.

import { assert, assertEquals } from "@std/assert";
import { KIT, KIT_FILES, ROOT } from "./kit.ts";

Deno.test("the kit's copies match the repo (run deno task kit after a change)", async () => {
  const stale: string[] = [];
  for (const path of KIT_FILES) {
    const [a, b] = await Promise.all([
      Deno.readFile(new URL(path, ROOT)),
      Deno.readFile(new URL(path, KIT)).catch(() => null),
    ]);
    if (!b || a.length !== b.length || a.some((v, i) => v !== b[i])) stale.push(path);
  }
  assertEquals(stale, []);
});

Deno.test("the kit's tools only use files inside the kit", async () => {
  const kitPath = KIT.pathname;
  for (const entry of ["play.ts", "view.ts", "runner/host.ts", "clans/starter.ts"]) {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["info", "--json", new URL(entry, KIT).pathname],
      cwd: kitPath,
      stdout: "piped",
      stderr: "null",
    }).output();
    assert(out.success, `deno info failed for ${entry}`);
    const info = JSON.parse(new TextDecoder().decode(out.stdout));
    const outside = info.modules
      .map((m: { specifier: string }) => m.specifier)
      .filter((s: string) => s.startsWith("file://") && !new URL(s).pathname.startsWith(kitPath));
    assertEquals(outside, [], `${entry} reaches outside the kit`);
  }
});

Deno.test("the kit never carries the hidden pattern", async () => {
  const found: string[] = [];
  async function walk(dir: URL, rel: string) {
    for await (const e of Deno.readDir(dir)) {
      const path = rel + e.name;
      if (e.isDirectory) await walk(new URL(e.name + "/", dir), path + "/");
      else if (/\.(ts|js|json|html|md)$/.test(e.name)) {
        const text = await Deno.readTextFile(new URL(path, KIT));
        if (
          path.includes("engine/pattern") ||
          /pattern\/laundry|patternLaundry\(|basketTargets/.test(text)
        ) {
          found.push(path);
        }
      }
    }
  }
  await walk(KIT, "");
  assertEquals(found, []);
});
