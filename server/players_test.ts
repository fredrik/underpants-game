import { assertEquals, assertThrows } from "@std/assert";
import {
  fold,
  memberNames,
  nameFromEmail,
  normalizeEmail,
  parsePlayers,
  Players,
  teamNameFrom,
} from "./players.ts";

const LIST = new Players([
  { name: "Anna Svensson", email: "anna.svensson@example.com" },
  { name: "Anna Berg", email: "anna.berg@example.com" },
  { name: "Erik Öberg", email: "erik.oberg@example.com" },
  { name: "Åsa Lind", email: "asa.lind@example.com" },
]);

Deno.test("the list is read with or without a header, with quotes, and refuses anything malformed", () => {
  assertEquals(parsePlayers("name,email\nAnna Svensson,Anna.Svensson@Example.com\n"), [
    { name: "Anna Svensson", email: "anna.svensson@example.com" },
  ]);
  assertEquals(parsePlayers("﻿Anna Svensson,anna@example.com\r\n\r\nBo Ek,bo@example.com"), [
    { name: "Anna Svensson", email: "anna@example.com" },
    { name: "Bo Ek", email: "bo@example.com" },
  ]);
  assertEquals(parsePlayers('"Svensson, Anna ""Ankan""",anna@example.com'), [
    { name: 'Svensson, Anna "Ankan"', email: "anna@example.com" },
  ]);
  for (
    const bad of [
      "Anna Svensson",
      "Anna,anna@example.com,extra",
      "Anna,not-an-email",
      ",anna@example.com",
      '"Anna,anna@example.com',
      '"Anna"x,anna@example.com',
    ]
  ) {
    assertThrows(() => parsePlayers(bad, "players.csv"), Error, "players.csv, line 1");
  }
  assertThrows(
    () => parsePlayers("Anna,anna@example.com\nAnna S,ANNA@example.com"),
    Error,
    "on the list twice",
  );
});

Deno.test("matching ignores case and accents", () => {
  assertEquals(fold("  Åsa Ödman "), "asa odman");
  assertEquals(fold("Søren Ærø Straße"), "soren aero strasse");
  assertEquals(normalizeEmail(" Anna@Example.COM "), "anna@example.com");
  assertEquals(normalizeEmail("not an email"), null);
  assertEquals(normalizeEmail(7), null);

  assertEquals(LIST.search("asa").map((p) => p.name), ["Åsa Lind"]);
  assertEquals(LIST.search("OBERG").map((p) => p.name), ["Erik Öberg"]);
  assertEquals(LIST.search("anna").map((p) => p.name), ["Anna Berg", "Anna Svensson"]);
  assertEquals(LIST.search("anna sv").map((p) => p.name), ["Anna Svensson"]);
  assertEquals(LIST.search("anna.berg@").map((p) => p.name), ["Anna Berg"]);
  assertEquals(LIST.search("   "), []);
  assertEquals(LIST.search("nobody"), []);
  assertEquals(LIST.byEmail("erik.oberg@example.com")?.name, "Erik Öberg");
  assertEquals(LIST.byEmail("nobody@example.com"), null);
  assertEquals(LIST.size, 4);
});

Deno.test("a team is named after its members' first names, in the order they joined", () => {
  assertEquals(teamNameFrom(memberNames(["erik.oberg@example.com"], LIST)), "Erik's team");
  assertEquals(
    teamNameFrom(memberNames(["anna.svensson@example.com", "erik.oberg@example.com"], LIST)),
    "Anna & Erik's team",
  );
  // Two members with one first name get the first letter of their last name.
  assertEquals(
    memberNames(
      ["anna.svensson@example.com", "erik.oberg@example.com", "anna.berg@example.com"],
      LIST,
    ),
    ["Anna S", "Erik", "Anna B"],
  );
  // Someone not on the list goes by the first name in their address, or what is before the @.
  assertEquals(memberNames(["jean-luc.picard@example.com", "a1234@example.com"], LIST), [
    "Jean-Luc",
    "a1234",
  ]);
  assertEquals(
    memberNames(["bo.ek@example.com", "bo.lund@example.com"], new Players()),
    ["Bo E", "Bo L"],
  );
  assertEquals(nameFromEmail("björn+hack@example.com"), "Björn");
  assertEquals(nameFromEmail("<b>@example.com"), null);
});
