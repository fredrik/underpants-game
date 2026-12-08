// Streams a game to viewers over Server-Sent Events on localhost.
//
//   GET /        the browser viewer (viewer/index.html)
//   GET /events  the game as an SSE stream:
//     event: start   data: the replay header (Replay without frames)
//     event: frame   data: one Replay frame, frame 0 (before turn 1) first
//     event: end     data: { scores, winner, stats }
//
// Every connection gets the whole game from frame 0, one frame per `pace` ms.
// A live game fills the feed as it plays; a viewer that catches up waits for
// the next frame.

import type { ClanStats } from "./game.ts";
import type { Frame, Replay, ReplayHeader } from "./runner.ts";

export interface GameEnd {
  scores: number[];
  /** Index of the winning clan, or null for a tie. */
  winner: number | null;
  /** Null when streaming a saved replay, which has no stats. */
  stats: ClanStats[] | null;
}

/** The frames of one game so far, and its end once it has one. */
export class GameFeed {
  readonly frames: Frame[] = [];
  end: GameEnd | null = null;
  #waiters: (() => void)[] = [];

  push(frame: Frame) {
    this.frames.push(frame);
    this.#wake();
  }

  finish(end: GameEnd) {
    this.end = end;
    this.#wake();
  }

  /** Resolves on the next push or finish. */
  changed(): Promise<void> {
    return new Promise((r) => this.#waiters.push(r));
  }

  #wake() {
    const waiters = this.#waiters;
    this.#waiters = [];
    waiters.forEach((w) => w());
  }

  /** A feed holding a whole saved replay. */
  static fromReplay(replay: Replay): GameFeed {
    const feed = new GameFeed();
    feed.frames.push(...replay.frames);
    const scores = replay.frames.at(-1)?.stashes ?? [];
    const best = Math.max(...scores);
    const leaders = scores.flatMap((s, i) => (s === best ? [i] : []));
    feed.finish({ scores, winner: leaders.length === 1 ? leaders[0] : null, stats: null });
    return feed;
  }
}

export interface StreamOptions {
  /** Time between frames sent to one viewer. */
  paceMs: number;
  /** Ports to try in order; after them the system picks a free one. */
  ports: number[];
}

export const DEFAULT_STREAM_OPTIONS: StreamOptions = {
  paceMs: 100,
  ports: [8000, 8001, 8002, 8003, 8004, 8005, 8006, 8007, 8008, 8009, 8010],
};

const HOST = "127.0.0.1";
const PAGE = new URL("../viewer/index.html", import.meta.url);

function sse(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function events(header: ReplayHeader, feed: GameFeed, paceMs: number): Response {
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (!closed) controller.enqueue(sse(event, data));
      };
      send("start", header);
      let i = 0;
      while (!closed) {
        if (i < feed.frames.length) {
          send("frame", feed.frames[i++]);
          await new Promise((r) => setTimeout(r, paceMs));
        } else if (feed.end) {
          send("end", feed.end);
          closed = true;
          controller.close();
        } else {
          await feed.changed();
        }
      }
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

/** Serves the viewer and the game's stream until the process ends. Returns the URL. */
export async function serveGame(
  header: ReplayHeader,
  feed: GameFeed,
  options: Partial<StreamOptions> = {},
): Promise<string> {
  const opts = { ...DEFAULT_STREAM_OPTIONS, ...options };
  const page = await Deno.readTextFile(PAGE);
  const handler = (req: Request): Response => {
    const { pathname } = new URL(req.url);
    if (pathname === "/") {
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (pathname === "/events") return events(header, feed, opts.paceMs);
    return new Response("not found", { status: 404 });
  };
  for (const port of [...opts.ports, 0]) {
    try {
      const server = Deno.serve({ hostname: HOST, port, onListen: () => {} }, handler);
      return `http://${HOST}:${server.addr.port}/`;
    } catch (e) {
      if (!(e instanceof Deno.errors.AddrInUse)) throw e;
    }
  }
  throw new Error("no free port");
}
