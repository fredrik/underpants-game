// Tickets for a game's viewer stream, /games/:id/events.
//
// The stream holds every clan's moves, and the teams' agents are to get only
// their own clan's. The viewer page, /games/:id/, hands out a ticket for its
// game, and the stream answers only a request that brings one. On the public
// server the page is behind the login, so a person who can open the page can
// watch, and an agent with curl, which never gets the page, cannot download the
// stream. The server knows nothing of the login: it only trusts its own tickets.

/** How long a ticket stays good. The viewer reads the stream once, on load. */
export const TICKET_LIFETIME_MS = 15 * 60 * 1000;

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^(?:[0-9a-f]{2})+$/.test(text)) return null;
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(text.slice(2 * i, 2 * i + 2), 16);
  return bytes;
}

/**
 * Signs and checks viewer tickets. A ticket is `<expiry>.<signature>`, the
 * signature an HMAC of the game id and the expiry. The key is made at startup
 * and kept in memory only, so a restart voids every ticket: an open viewer
 * gets a new one when the page is loaded again.
 */
export class ViewerTickets {
  #key: Promise<CryptoKey>;

  /** `secret` is for tests; left out, a random key is made. */
  constructor(secret?: Uint8Array<ArrayBuffer>) {
    this.#key = crypto.subtle.importKey(
      "raw",
      secret ?? crypto.getRandomValues(new Uint8Array(32)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
  }

  /** A ticket for one game's stream, good for `TICKET_LIFETIME_MS` from `now`. */
  async issue(gameId: string, now = Date.now()): Promise<string> {
    const expiry = now + TICKET_LIFETIME_MS;
    const signature = await crypto.subtle.sign("HMAC", await this.#key, signed(gameId, expiry));
    return `${expiry}.${hex(signature)}`;
  }

  /** True if `ticket` was issued here for `gameId` and has not expired. */
  async check(gameId: string, ticket: string | null, now = Date.now()): Promise<boolean> {
    const match = /^(\d{1,15})\.([0-9a-f]+)$/.exec(ticket ?? "");
    if (!match) return false;
    const expiry = Number(match[1]);
    const signature = unhex(match[2]);
    if (signature === null || expiry < now) return false;
    return await crypto.subtle.verify("HMAC", await this.#key, signature, signed(gameId, expiry));
  }
}

function signed(gameId: string, expiry: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`viewer\n${gameId}\n${expiry}`);
}
