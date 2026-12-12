// Reads newline-delimited text from a byte stream, with a cap on the length of
// a line and a deadline on each wait. Lines are buffered as they arrive, so a
// line that comes in while nobody waits is kept for the next read.

/** Stands in for a line longer than the cap. The rest of that line is thrown away unread. */
export const TOO_LONG: unique symbol = Symbol("too long");

export type Line = string | typeof TOO_LONG;

export class LineReader {
  #items: Line[] = [];
  #waiter: ((item: Line | null) => void) | null = null;
  #ended = false;
  #maxBytes: number;
  /** Settles once the stream has ended and nothing more will be read. */
  readonly done: Promise<void>;

  constructor(stream: ReadableStream<Uint8Array>, maxBytes: number) {
    this.#maxBytes = maxBytes;
    this.done = this.#pump(stream);
  }

  async #pump(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let parts: Uint8Array[] = [];
    let size = 0;
    let skipping = false;
    try {
      for await (const chunk of stream) {
        let start = 0;
        while (start < chunk.length) {
          const nl = chunk.indexOf(10, start);
          const end = nl < 0 ? chunk.length : nl;
          if (!skipping) {
            if (size + end - start > this.#maxBytes) {
              // Report it now rather than at the newline, so a huge line
              // cannot make the reader wait for megabytes it will not use.
              skipping = true;
              parts = [];
              size = 0;
              this.#push(TOO_LONG);
            } else if (end > start) {
              parts.push(chunk.subarray(start, end));
              size += end - start;
            }
          }
          if (nl < 0) break;
          if (!skipping) this.#push(decoder.decode(concat(parts, size)));
          parts = [];
          size = 0;
          skipping = false;
          start = nl + 1;
        }
      }
    } catch {
      // A broken pipe ends the stream like a close.
    }
    // A last line without its newline is incomplete, so it is dropped.
    this.#ended = true;
    const w = this.#waiter;
    this.#waiter = null;
    w?.(null);
  }

  #push(item: Line) {
    const w = this.#waiter;
    if (w) {
      this.#waiter = null;
      w(item);
    } else {
      this.#items.push(item);
    }
  }

  /** Forgets the lines that have arrived but not been read. */
  clear() {
    this.#items.length = 0;
  }

  /**
   * The next line, `TOO_LONG`, null once the stream has ended, or "timeout" if
   * nothing comes within `ms`. Only one read may wait at a time.
   */
  next(ms = Infinity): Promise<Line | null | "timeout"> {
    if (this.#items.length) return Promise.resolve(this.#items.shift()!);
    if (this.#ended) return Promise.resolve(null);
    if (this.#waiter) throw new Error("only one read may wait at a time");
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      this.#waiter = (item) => {
        clearTimeout(timer);
        resolve(item);
      };
      if (ms !== Infinity) {
        timer = setTimeout(() => {
          this.#waiter = null;
          resolve("timeout");
        }, Math.max(0, ms));
      }
    });
  }
}

function concat(parts: Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
