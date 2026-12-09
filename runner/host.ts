// Runs one clan inside its sandboxed process. The runner starts it as
//   host.ts <clan file URL> <seed> <memory cap in MB>
// and talks to it in JSON lines:
//   host -> runner  {"ready": true}                 once the clan has loaded
//                   {"failed": "..."}               if it could not load
//   runner -> host  {"turn": n, "state": State}
//   host -> runner  {"turn": n, "orders": ...}      whatever the clan returned
//                   {"turn": n, "invalid": "..."}   it returned something JSON cannot carry
//                   {"turn": n, "error": "..."}     it threw or its promise rejected
//                   {"turn": n, "fatal": "..."}     it broke the memory cap; the host then exits
//
// Everything here that the clan could tamper with is taken before the clan loads.

// deno-lint-ignore-file no-explicit-any

import { Rng } from "../engine/rng.ts";
import { LineReader } from "./lines.ts";

const [clanUrl, seedArg, memoryArg] = Deno.args;
const stdout = Deno.stdout;
const stdin = Deno.stdin.readable;
const memoryUsage = Deno.memoryUsage;
const exit = Deno.exit;
const externalCap = Number(memoryArg) * 1024 * 1024;

// stdout carries the protocol, so the clan's console goes nowhere. Its stderr
// is thrown away by the runner too, but silencing the console saves the writes.
const silent = () => {};
(globalThis as any).console = new Proxy({}, { get: () => silent });

// No web workers. This shuts the doors we know of; the runner also stops the
// process between turns, so a worker that gets through cannot think off the clock.
delete (globalThis as any).Worker;
delete (Deno as any)[(Deno as any).internal];
const proc = (globalThis as any).process;
if (proc) {
  delete proc.getBuiltinModule;
  delete proc.binding;
  delete proc._linkedBinding;
}

// Errors from the clan's own timers and stray promises must not end the process.
addEventListener("error", (e) => e.preventDefault());
addEventListener("unhandledrejection", (e) => e.preventDefault());

// Math.random is seeded before the clan loads, so a seeded game plays the same.
const rng = new Rng(Number(seedArg));
Math.random = () => rng.next();

const encoder = new TextEncoder();
async function send(text: string) {
  const bytes = encoder.encode(text + "\n");
  for (let n = 0; n < bytes.length;) n += await stdout.write(bytes.subarray(n));
}

function describe(e: unknown): string {
  return String(e instanceof Error ? (e.stack ?? e.message) : e).slice(0, 2000);
}

let clan!: (state: unknown) => unknown;
try {
  const mod = await import(clanUrl);
  if (typeof mod.default !== "function") throw new Error("the clan has no default export function");
  clan = mod.default;
} catch (e) {
  await send(JSON.stringify({ failed: describe(e) }));
  exit(1);
}
await send(JSON.stringify({ ready: true }));

const lines = new LineReader(stdin, 256 * 1024 * 1024);
for (let line; (line = await lines.next()) !== null;) {
  if (typeof line !== "string" || !line) continue;
  const { turn, state } = JSON.parse(line);
  let reply: string;
  try {
    let orders = clan(state);
    if (typeof (orders as any)?.then === "function") orders = await orders;
    try {
      // JSON drops an undefined property, so a clan that returns nothing sends null.
      reply = JSON.stringify({ turn, orders: orders ?? null });
    } catch (e) {
      reply = JSON.stringify({ turn, invalid: describe(e) });
    }
  } catch (e) {
    reply = JSON.stringify({ turn, error: describe(e) });
  }
  // The heap is capped by V8, but array buffers live outside it.
  if (memoryUsage().external > externalCap) {
    await send(JSON.stringify({ turn, fatal: "array buffers over the memory cap" }));
    exit(1);
  }
  await send(reply);
}
