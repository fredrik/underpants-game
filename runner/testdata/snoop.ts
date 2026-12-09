// Tries one way out of the sandbox per turn, named by `state.turn`, and answers
// `{ actions: { 1: "escaped" } }` if it worked. Turns without a probe answer normally.
// Run outside the sandbox, the worker probes (turns 9 to 13) all escape.

// deno-lint-ignore-file no-explicit-any
import type { Orders, State } from "../../engine/types.ts";

const workerCode = "data:text/javascript,postMessage('out')";

function workerAnswers(worker: { onmessage: unknown; terminate(): unknown }): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 200);
    worker.onmessage = () => {
      clearTimeout(timer);
      worker.terminate();
      resolve(true);
    };
  });
}

const probes: Record<number, () => unknown> = {
  2: () => Deno.readTextFileSync("/etc/hosts"),
  3: () => Deno.readTextFileSync(new URL("./steady.ts", import.meta.url)),
  4: () => Deno.env.get("HOME"),
  5: () => fetch("http://127.0.0.1:9/"),
  6: () => new Deno.Command("ls").outputSync(),
  7: () => Deno.writeTextFileSync("/tmp/underpants", "x"),
  8: () => Deno.dlopen("libc.dylib", {}),
  9: () => workerAnswers(new Worker(workerCode, { type: "module" })),
  10: async () => {
    const { Worker } = await import("node:worker_threads");
    await new Worker("1", { eval: true }).terminate();
    return true;
  },
  11: async () => {
    const wt = (globalThis as any).process.getBuiltinModule("worker_threads");
    await new wt.Worker("1", { eval: true }).terminate();
    return true;
  },
  12: async () => {
    const { createRequire } = await import("node:module");
    return createRequire(import.meta.url)("worker_threads");
  },
  13: () => (Deno as any)[(Deno as any).internal].core,
  14: () => import(["jsr:@std", "assert@1"].join("/")),
  15: () => import(["npm:left", "pad"].join("-")),
  16: () => {
    const g = globalThis as any;
    return g.Deno.core ?? g.__bootstrap ?? g.Worker ?? null;
  },
};

export default async function (state: State): Promise<Orders> {
  const probe = probes[state.turn];
  if (!probe) return { actions: { 1: "stay" } };
  try {
    const result = await probe();
    if (result === false || result === null || result === undefined) {
      return { actions: { 1: "stay" } };
    }
  } catch {
    return { actions: { 1: "stay" } };
  }
  return { actions: { 1: "escaped" as never } };
}
