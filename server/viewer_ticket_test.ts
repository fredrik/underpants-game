import { assert, assertEquals, assertMatch } from "@std/assert";
import { TICKET_LIFETIME_MS, ViewerTickets } from "./viewer_ticket.ts";

const NOW = 1_800_000_000_000;

Deno.test("a ticket is good for its own game until it expires", async () => {
  const tickets = new ViewerTickets();
  const ticket = await tickets.issue("r1-g2", NOW);
  assertMatch(ticket, /^\d+\.[0-9a-f]{64}$/);
  assert(await tickets.check("r1-g2", ticket, NOW));
  assert(await tickets.check("r1-g2", ticket, NOW + TICKET_LIFETIME_MS));
  assertEquals(await tickets.check("r1-g2", ticket, NOW + TICKET_LIFETIME_MS + 1), false);
  assertEquals(await tickets.check("r1-g3", ticket, NOW), false);
});

Deno.test("a ticket from another key, a moved expiry or junk is refused", async () => {
  const tickets = new ViewerTickets();
  const ticket = await tickets.issue("r1-g2", NOW);
  const [expiry, signature] = ticket.split(".");

  // Another server, or the same one after a restart.
  assertEquals(await new ViewerTickets().check("r1-g2", ticket, NOW), false);
  // A later expiry with the old signature.
  assertEquals(await tickets.check("r1-g2", `${Number(expiry) + 60_000}.${signature}`, NOW), false);
  for (const junk of [null, "", "nonsense", `${expiry}.`, `.${signature}`, `${expiry}.abc`]) {
    assertEquals(await tickets.check("r1-g2", junk, NOW), false, String(junk));
  }
});

Deno.test("the same secret makes the same tickets", async () => {
  const secret = new Uint8Array(32).fill(7);
  const ticket = await new ViewerTickets(secret).issue("r1-g2", NOW);
  assert(await new ViewerTickets(secret).check("r1-g2", ticket, NOW));
});
