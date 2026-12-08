// Reads newline-delimited text from a byte stream. Lines are buffered as they
// arrive, so a reader can wait for the next one with a deadline and a late
// line is still there for the next read.

export class LineReader {
  #lines: string[] = [];
  #waiters: ((line: string | null) => void)[] = [];
  #closed = false;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.#pump(stream);
  }

  async #pump(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true });
        let nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          this.#push(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      }
    } catch {
      // A broken pipe ends the stream like a close.
    }
    if (buffer) this.#push(buffer);
    this.#closed = true;
    for (const w of this.#waiters.splice(0)) w(null);
  }

  #push(line: string) {
    const w = this.#waiters.shift();
    if (w) w(line);
    else this.#lines.push(line);
  }

  /** The next line, or null when the stream has ended. */
  next(): Promise<string | null> {
    if (this.#lines.length) return Promise.resolve(this.#lines.shift()!);
    if (this.#closed) return Promise.resolve(null);
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  /** The next line, "timeout" if none arrives within `ms`, or null at the end. */
  nextWithin(ms: number): Promise<string | null | "timeout"> {
    if (this.#lines.length || this.#closed) return this.next();
    return new Promise((resolve) => {
      const waiter = (line: string | null) => {
        clearTimeout(timer);
        resolve(line);
      };
      const timer = setTimeout(() => {
        const i = this.#waiters.indexOf(waiter);
        if (i >= 0) this.#waiters.splice(i, 1);
        resolve("timeout");
      }, Math.max(0, ms));
      this.#waiters.push(waiter);
    });
  }
}
