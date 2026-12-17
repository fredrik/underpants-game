// Streams a game to browser viewers over Server-Sent Events.
//
//   GET /                    the page (viewer/browser/index.html)
//   GET /viewer.js           the page's script (viewer/browser/viewer.js)
//   GET /sight.js            what a clan sees, which the script imports (viewer/browser/sight.js)
//   GET /kits.js             the teams' colours, which the script imports (viewer/browser/kits.js)
//   GET /sprites/<name>.png  the pixel-art sprite sheets (viewer/browser/sprites/)
//   GET /fpv.html            the ride-along page: the game through one gnome's eyes
//   GET /fpv.js              its script (viewer/browser/fpv.js)
//   GET /events              the game:
//     event: start  data: GameStart
//     event: frame  data: Frame, frame 0 first, then one per turn
//     event: end    data: { frames: number }
//
// Frames go out as fast as they come. The page sets the playback speed.

import type { ClanName, Config, Frame, GameMap } from "../engine/types.ts";

/**
 * What a viewer needs before the first frame: team names by clan, and clan
 * names, which games from before them do not have. `kits` is the colours each
 * seat wore (see viewer/browser/kits.js); a game without them shows each seat
 * in its own colours.
 */
export type GameStart = {
  map: GameMap;
  teams: string[];
  clans?: ClanName[];
  config: Config;
  kits?: { hat: string; tunic: string; accent: string }[];
};

const encoder = new TextEncoder();

function sse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** A game as a viewer follows it. Viewers that join late get everything so far, then the rest live. */
export class GameFeed {
  readonly start: GameStart;
  // Every message is encoded once and shared by all viewers. A viewer is just
  // an index into this list, so a slow one costs no memory of its own.
  #messages: Uint8Array[];
  #frames = 0;
  #ended = false;
  #wakers = new Set<() => void>();
  #viewers = 0;

  constructor(start: GameStart) {
    this.start = start;
    this.#messages = [sse("start", start)];
  }

  /** Frame 0 is the start, then one per turn. */
  push(frame: Frame): void {
    if (this.#ended) throw new Error("the game has ended");
    this.#messages.push(sse("frame", frame));
    this.#frames++;
    this.#wake();
  }

  /** No more frames. Calling it again does nothing. */
  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#messages.push(sse("end", { frames: this.#frames }));
    this.#wake();
  }

  get frames(): number {
    return this.#frames;
  }

  get ended(): boolean {
    return this.#ended;
  }

  /** How many viewers are following the feed right now. */
  get viewers(): number {
    return this.#viewers;
  }

  /**
   * The whole game so far as Server-Sent Events, then the rest as it comes.
   * The stream closes after `end`, when it is cancelled, or when `signal` aborts.
   */
  events(signal?: AbortSignal): ReadableStream<Uint8Array> {
    let next = 0;
    let done = false;
    let waker: (() => void) | null = null;
    let controller: ReadableStreamDefaultController<Uint8Array>;

    const stop = () => {
      if (done) return;
      done = true;
      this.#viewers--;
      signal?.removeEventListener("abort", onAbort);
      if (waker) {
        this.#wakers.delete(waker);
        waker();
      }
    };
    const onAbort = () => {
      stop();
      try {
        controller.close();
      } catch {
        // Already closed or cancelled.
      }
    };

    this.#viewers++;
    return new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort);
      },
      pull: async (c) => {
        while (!done && next >= this.#messages.length) {
          await new Promise<void>((resolve) => {
            waker = resolve;
            this.#wakers.add(resolve);
          });
          waker = null;
        }
        if (done) return;
        // A late viewer gets everything so far in one chunk.
        c.enqueue(concat(this.#messages.slice(next)));
        next = this.#messages.length;
        if (this.#ended) {
          stop();
          c.close();
        }
      },
      cancel: () => stop(),
    });
  }

  #wake() {
    const wakers = [...this.#wakers];
    this.#wakers.clear();
    for (const wake of wakers) wake();
  }
}

const PAGE_FILES: Record<string, { file: URL; type: string }> = {
  "/": {
    file: new URL("./browser/index.html", import.meta.url),
    type: "text/html; charset=utf-8",
  },
  "/viewer.js": {
    file: new URL("./browser/viewer.js", import.meta.url),
    type: "text/javascript; charset=utf-8",
  },
  "/sight.js": {
    file: new URL("./browser/sight.js", import.meta.url),
    type: "text/javascript; charset=utf-8",
  },
  "/kits.js": {
    file: new URL("./browser/kits.js", import.meta.url),
    type: "text/javascript; charset=utf-8",
  },
  "/sprites/gnomes-kit.png": {
    file: new URL("./browser/sprites/gnomes-kit.png", import.meta.url),
    type: "image/png",
  },
  "/sprites/burrows-kit.png": {
    file: new URL("./browser/sprites/burrows-kit.png", import.meta.url),
    type: "image/png",
  },
  "/fpv.html": {
    file: new URL("./browser/fpv.html", import.meta.url),
    type: "text/html; charset=utf-8",
  },
  "/fpv.js": {
    file: new URL("./browser/fpv.js", import.meta.url),
    type: "text/javascript; charset=utf-8",
  },
  "/sprites/gnomes.png": {
    file: new URL("./browser/sprites/gnomes.png", import.meta.url),
    type: "image/png",
  },
  "/sprites/underpants.png": {
    file: new URL("./browser/sprites/underpants.png", import.meta.url),
    type: "image/png",
  },
  "/sprites/giant.png": {
    file: new URL("./browser/sprites/giant.png", import.meta.url),
    type: "image/png",
  },
  "/sprites/burrows.png": {
    file: new URL("./browser/sprites/burrows.png", import.meta.url),
    type: "image/png",
  },
  "/sprites/tiles.png": {
    file: new URL("./browser/sprites/tiles.png", import.meta.url),
    type: "image/png",
  },
};

/** The pages that read the stream, and so carry a ticket for it: the map and the ride-along. */
export const TICKETED_PAGES: ReadonlySet<string> = new Set(["/", "/fpv.html"]);

/** Where a viewer page takes its ticket for the stream from (see server/viewer_ticket.ts). */
const TICKET_META = '<meta name="viewer-ticket" content="">';

/**
 * Serves one static asset of the browser viewer (`/` through `/sprites/*.png`),
 * or null if unknown. With `ticket`, a page that reads the stream carries it,
 * and no cache may keep the page.
 */
export async function serveViewerAsset(
  pathname: string,
  ticket?: string,
): Promise<Response | null> {
  const page = PAGE_FILES[pathname];
  if (!page) return null;
  const bytes = await Deno.readFile(page.file);
  if (TICKETED_PAGES.has(pathname) && ticket !== undefined) {
    if (!/^[0-9a-f.]+$/.test(ticket)) throw new Error(`not a viewer ticket: ${ticket}`);
    const html = new TextDecoder().decode(bytes)
      .replace(TICKET_META, `<meta name="viewer-ticket" content="${ticket}">`);
    return new Response(html, {
      headers: { "content-type": page.type, "cache-control": "private, no-store" },
    });
  }
  return new Response(bytes, {
    headers: { "content-type": page.type, "cache-control": "no-cache" },
  });
}

/** Builds the Server-Sent Events HTTP response for a game feed. */
export function sseResponse(feed: GameFeed, signal?: AbortSignal): Response {
  return new Response(feed.events(signal), {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      // Keeps proxies from holding frames back.
      "x-accel-buffering": "no",
    },
  });
}

/** Serves the page at `/` and the feed at `/events` as Server-Sent Events. Listens on 127.0.0.1 unless told otherwise. */
export function serveFeed(
  feed: GameFeed,
  options: {
    /** 0 or left out picks a free port. */
    port?: number;
    hostname?: string;
    /** Aborting it closes every open stream and shuts the server down. */
    signal?: AbortSignal;
    /** Called once the server listens. Quiet by default. */
    onListen?: (addr: Deno.NetAddr) => void;
  } = {},
): Deno.HttpServer<Deno.NetAddr> {
  const { port = 0, hostname = "127.0.0.1", signal, onListen = () => {} } = options;
  const handler = async (req: Request): Promise<Response> => {
    const { pathname } = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed", { status: 405 });
    }
    if (pathname === "/events") {
      // A viewer that goes away cancels its stream. The server's signal closes
      // the rest, or they would keep a shutdown waiting for the game to end.
      return sseResponse(feed, signal);
    }
    return await serveViewerAsset(pathname) ?? new Response("not found", { status: 404 });
  };
  return Deno.serve({ port, hostname, signal, onListen }, handler);
}
