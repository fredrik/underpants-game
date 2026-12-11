// A worker for the balance harness: plays the jobs it is sent, one at a time,
// and posts each result back.

/// <reference lib="deno.worker" />

import { type Job, playJob } from "./tournament.ts";

self.onmessage = async (e: MessageEvent<Job>) => {
  try {
    self.postMessage({ result: await playJob(e.data) });
  } catch (err) {
    self.postMessage({ error: `game ${e.data.game}: ${err instanceof Error ? err.stack : err}` });
  }
};
