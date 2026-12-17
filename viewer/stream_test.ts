import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { DEFAULT_CONFIG } from "../engine/config.ts";
import type { Frame } from "../engine/types.ts";
import { GameFeed, type GameStart, serveFeed } from "./stream.ts";

const START: GameStart = {
  map: { size: 4, rows: ["####", "#..#", "#..#", "####"], burrows: [{ x: 1, y: 1 }] },
  teams: ["one", "two"],
  config: { ...DEFAULT_CONFIG, size: 4, clans: 2, turns: 5, startGnomes: 1 },
};

function frame(turn: number): Frame {
  return { turn, stashes: [turn, 0], gnomes: [], sleeping: [], underpants: [], events: [] };
}

type Message = { event: string; data: unknown };

/** Reads Server-Sent Events from a response body, one message at a time. */
class EventReader {
  #reader: ReadableStreamDefaultReader<string>;
  #buffer = "";

  constructor(body: ReadableStream<Uint8Array>) {
    this.#reader = body.pipeThrough(new TextDecoderStream()).getReader();
  }

  /** The next message, or null when the stream has closed. */
  async next(): Promise<Message | null> {
    while (true) {
      const at = this.#buffer.indexOf("\n\n");
      if (at >= 0) {
        const block = this.#buffer.slice(0, at);
        this.#buffer = this.#buffer.slice(at + 2);
        const fields = Object.fromEntries(
          block.split("\n").map((line) => {
            const colon = line.indexOf(": ");
            return [line.slice(0, colon), line.slice(colon + 2)];
          }),
        );
        return { event: fields.event, data: JSON.parse(fields.data) };
      }
      const { value, done } = await this.#reader.read();
      if (done) {
        assertEquals(this.#buffer, "", "the stream ended mid-message");
        return null;
      }
      this.#buffer += value;
    }
  }

  async cancel() {
    await this.#reader.cancel();
  }
}

async function connect(base: string): Promise<EventReader> {
  const res = await fetch(`${base}/events`);
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("content-type"), "text/event-stream");
  return new EventReader(res.body!);
}

/** Reads a whole game and checks it is start, frames 0 to `frames - 1` in order, and end. */
async function readGame(events: EventReader, frames: number) {
  const first = await events.next();
  assertEquals(first, { event: "start", data: START });
  for (let turn = 0; turn < frames; turn++) {
    assertEquals(await events.next(), { event: "frame", data: frame(turn) });
  }
  assertEquals(await events.next(), { event: "end", data: { frames } });
  assertEquals(await events.next(), null);
}

/** Runs `body` against a server for `feed`, then shuts it down and waits for it to finish. */
async function withServer(feed: GameFeed, body: (base: string) => Promise<void>) {
  const stop = new AbortController();
  const server = serveFeed(feed, { signal: stop.signal });
  try {
    await body(`http://127.0.0.1:${server.addr.port}`);
  } finally {
    stop.abort();
    await server.finished;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5));

Deno.test("a viewer that connects before the game gets all of it", async () => {
  const feed = new GameFeed(START);
  await withServer(feed, async (base) => {
    const events = await connect(base);
    const reading = readGame(events, 6);
    for (let turn = 0; turn <= 5; turn++) {
      await tick();
      feed.push(frame(turn));
    }
    feed.end();
    await reading;
  });
  assertEquals(feed.viewers, 0);
});

Deno.test("a viewer that connects mid-game gets what it missed, then the rest live", async () => {
  const feed = new GameFeed(START);
  await withServer(feed, async (base) => {
    feed.push(frame(0));
    feed.push(frame(1));
    feed.push(frame(2));
    const events = await connect(base);
    const reading = readGame(events, 6);
    for (let turn = 3; turn <= 5; turn++) {
      await tick();
      feed.push(frame(turn));
    }
    feed.end();
    await reading;
  });
});

Deno.test("a viewer that connects after the game gets all of it", async () => {
  const feed = new GameFeed(START);
  for (let turn = 0; turn <= 5; turn++) feed.push(frame(turn));
  feed.end();
  await withServer(feed, async (base) => {
    await readGame(await connect(base), 6);
    // And again, for a second viewer later on.
    await readGame(await connect(base), 6);
  });
});

Deno.test("two viewers at once both get the whole game", async () => {
  const feed = new GameFeed(START);
  await withServer(feed, async (base) => {
    const a = await connect(base);
    feed.push(frame(0));
    feed.push(frame(1));
    const b = await connect(base);
    const reading = Promise.all([readGame(a, 6), readGame(b, 6)]);
    for (let turn = 2; turn <= 5; turn++) {
      await tick();
      feed.push(frame(turn));
    }
    feed.end();
    await reading;
  });
});

Deno.test("a viewer that disconnects mid-game does not break the feed", async () => {
  const feed = new GameFeed(START);
  await withServer(feed, async (base) => {
    const stays = await connect(base);
    const staying = readGame(stays, 6);
    const leaves = await connect(base);
    feed.push(frame(0));
    feed.push(frame(1));
    assertEquals((await leaves.next())?.event, "start");
    assertEquals((await leaves.next())?.event, "frame");
    await leaves.cancel();
    // The server notices the closed connection on its own time.
    for (let i = 0; i < 100 && feed.viewers > 1; i++) await tick();
    assertEquals(feed.viewers, 1);
    for (let turn = 2; turn <= 5; turn++) feed.push(frame(turn));
    feed.end();
    await staying;
    await readGame(await connect(base), 6);
  });
  assertEquals(feed.viewers, 0);
});

Deno.test("shutting the server down closes streams of a game still going", async () => {
  const feed = new GameFeed(START);
  feed.push(frame(0));
  const stop = new AbortController();
  const server = serveFeed(feed, { signal: stop.signal });
  const events = await connect(`http://127.0.0.1:${server.addr.port}`);
  assertEquals((await events.next())?.event, "start");
  assertEquals((await events.next())?.event, "frame");
  stop.abort();
  // The stream ends, cleanly or with the connection cut; either way it is over.
  assertEquals(await events.next().catch(() => null), null);
  await server.finished;
  assertEquals(feed.viewers, 0);
});

Deno.test("the pages are served, with their scripts and sprites", async () => {
  await withServer(new GameFeed(START), async (base) => {
    const page = await fetch(`${base}/`);
    assertEquals(page.status, 200);
    assertStringIncludes(page.headers.get("content-type")!, "text/html");
    const html = await page.text();
    assertStringIncludes(html, "<canvas");
    assertStringIncludes(html, `src="viewer.js"`);
    const script = await fetch(`${base}/viewer.js`);
    assertEquals(script.status, 200);
    assertStringIncludes(script.headers.get("content-type")!, "javascript");
    const text = await script.text();
    assertStringIncludes(text, "EventSource");
    assertStringIncludes(text, `from "./sight.js"`);
    const sight = await fetch(`${base}/sight.js`);
    assertEquals(sight.status, 200);
    assertStringIncludes(sight.headers.get("content-type")!, "javascript");
    assertStringIncludes(await sight.text(), "export class Sight");
    const ride = await fetch(`${base}/fpv.html`);
    assertEquals(ride.status, 200);
    assertStringIncludes(ride.headers.get("content-type")!, "text/html");
    assertStringIncludes(await ride.text(), `src="fpv.js"`);
    const rideScript = await fetch(`${base}/fpv.js`);
    assertEquals(rideScript.status, 200);
    assertStringIncludes(rideScript.headers.get("content-type")!, "javascript");
    assertStringIncludes(await rideScript.text(), "EventSource");
    assertStringIncludes(text, `from "./kits.js"`);
    const kits = await fetch(`${base}/kits.js`);
    assertEquals(kits.status, 200);
    assertStringIncludes(kits.headers.get("content-type")!, "javascript");
    assertStringIncludes(await kits.text(), "export const COLOURS");
    for (
      const name of [
        "gnomes",
        "gnomes-kit",
        "underpants",
        "giant",
        "burrows",
        "burrows-kit",
        "tiles",
      ]
    ) {
      const sprite = await fetch(`${base}/sprites/${name}.png`);
      assertEquals(sprite.status, 200, name);
      assertEquals(sprite.headers.get("content-type"), "image/png", name);
      const bytes = new Uint8Array(await sprite.arrayBuffer());
      assertEquals([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], name);
    }
  });
});

Deno.test("unknown paths give 404", async () => {
  await withServer(new GameFeed(START), async (base) => {
    for (const path of ["/nope", "/index.html", "/events/x", "/../stream.ts"]) {
      const res = await fetch(`${base}${path}`);
      assertEquals(res.status, 404, path);
      await res.body?.cancel();
    }
  });
});

Deno.test("the feed refuses frames after the end", () => {
  const feed = new GameFeed(START);
  feed.push(frame(0));
  feed.end();
  feed.end();
  assertEquals(feed.frames, 1);
  assert(feed.ended);
  assertThrows(() => feed.push(frame(1)));
});

Deno.test("frames with and without giant underpants reach the viewer as they are", async () => {
  const feed = new GameFeed({
    ...START,
    config: { ...START.config, giant: { value: 8, helpers: 2 } },
  });
  const old = frame(0);
  const giant: Frame = {
    ...frame(1),
    gnomes: [{ clan: 0, id: 0, x: 1, y: 2, hp: 3, carrying: true, carried: 0, giant: true }],
    giants: [{ id: 1, x: 1, y: 2, carrier: { clan: 0, id: 0 } }, {
      id: 2,
      x: 2,
      y: 2,
      carrier: null,
    }],
    events: [
      { type: "giant", id: 2, x: 2, y: 2 },
      { type: "blocked", clan: 0, id: 0, by: "heavy" },
    ],
  };
  feed.push(old);
  feed.push(giant);
  feed.end();
  await withServer(feed, async (base) => {
    const events = await connect(base);
    assertEquals((await events.next())?.data, feed.start);
    assertEquals(await events.next(), { event: "frame", data: old });
    assertEquals(await events.next(), { event: "frame", data: giant });
    assertEquals((await events.next())?.event, "end");
  });
});
