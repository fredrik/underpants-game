// The company's list of people: a `name,email` CSV file the organizer names at
// startup (`--players FILE`), or `players.csv` in the data directory. The
// server reads it once. It never goes in the repo or the starter kit.
//
// It is used for two things: inviting a teammate, where what is typed is
// matched against the names and emails in it, and naming a team after its
// members by their first names. Names and emails are matched without regard to
// case or accents.

/** One person on the list. */
export type Player = { name: string; email: string };

/** Lower case, with accents taken off, for matching: "Åsa Ödman" gives "asa odman". */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[øØ]/g, "o")
    .replace(/[æÆ]/g, "ae")
    .replace(/ß/g, "ss")
    .replace(/[łŁ]/g, "l")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .trim();
}

// Longer than any real address (RFC 5321 caps a path at 256).
const MAX_EMAIL_LENGTH = 320;
const EMAIL_RE = /^[^\s@<>"'`,]+@[^\s@<>"'`,]+\.[^\s@<>"'`,]+$/;

/**
 * An email address as the server keeps it: trimmed and in lower case, since a
 * login may spell it either way. Null if it is not an address.
 */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_RE.test(email) ? email : null;
}

/** Splits one CSV line into fields, with `"` quoting and `""` for a quote inside one. */
function csvFields(line: string): string[] | null {
  const fields: string[] = [];
  let i = 0;
  while (true) {
    let field = "";
    if (line[i] === '"') {
      i++;
      while (true) {
        if (i >= line.length) return null;
        if (line[i] === '"') {
          if (line[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        field += line[i++];
      }
      if (i < line.length && line[i] !== ",") return null;
    } else {
      const comma = line.indexOf(",", i);
      field = comma < 0 ? line.slice(i) : line.slice(i, comma);
      i = comma < 0 ? line.length : comma;
    }
    fields.push(field.trim());
    if (i >= line.length) return fields;
    i++; // the comma
  }
}

/**
 * Reads the list from CSV text. A first line `name,email` is a header. Throws
 * on anything malformed, naming the line, so the server will not start on a
 * list it misread.
 */
export function parsePlayers(text: string, source = "players list"): Player[] {
  const players: Player[] = [];
  const seen = new Set<string>();
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    const fields = csvFields(line);
    const where = `${source}, line ${index + 1}`;
    if (fields === null || fields.length !== 2) {
      throw new Error(`${where}: expected two fields, name and email`);
    }
    const [name, rawEmail] = fields;
    if (index === 0 && fold(name) === "name" && fold(rawEmail) === "email") return;
    const email = normalizeEmail(rawEmail);
    if (name === "" || email === null) {
      throw new Error(`${where}: expected a name and an email address`);
    }
    if (seen.has(email)) throw new Error(`${where}: ${email} is on the list twice`);
    seen.add(email);
    players.push({ name, email });
  });
  return players;
}

/** The list of people, looked up by email and searched by name or email. */
export class Players {
  readonly #list: Player[];
  readonly #byEmail = new Map<string, Player>();

  constructor(list: Player[] = []) {
    this.#list = list.map((p) => ({ name: p.name, email: p.email }));
    for (const p of this.#list) this.#byEmail.set(p.email, p);
  }

  /** Reads the list from a file. Throws if it cannot be read or is malformed. */
  static async load(path: string): Promise<Players> {
    return new Players(parsePlayers(await Deno.readTextFile(path), path));
  }

  get size(): number {
    return this.#list.length;
  }

  /** Everyone on the list, by name. */
  all(): Player[] {
    return [...this.#list].sort((a, b) => fold(a.name).localeCompare(fold(b.name)));
  }

  /** The person with this (normalized) email, or null if they are not on the list. */
  byEmail(email: string): Player | null {
    return this.#byEmail.get(email) ?? null;
  }

  /**
   * The people whose name or email contains what was typed, ignoring case and
   * accents. Every word typed has to be in the name or the email.
   */
  search(query: string): Player[] {
    const words = fold(query).split(/\s+/).filter((w) => w !== "");
    if (words.length === 0) return [];
    return this.all().filter((p) => {
      const hay = `${fold(p.name)} ${p.email}`;
      return words.every((w) => hay.includes(w));
    });
  }
}

/** The first and last name of a full name: "Anna Maria Svensson" gives "Anna" and "Svensson". */
function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/);
  return { first: parts[0] ?? "", last: parts.length > 1 ? parts[parts.length - 1] : "" };
}

/**
 * A first name from an email address, for someone who is not on the list:
 * `anna.svensson@example.com` gives "Anna", `jean-luc.picard@...` "Jean-Luc".
 * It is the part before the `@`, cut at the first `.`, `_` or `+`, if that is
 * letters only (with `-` or `'` between them), capitalised. Otherwise null.
 */
export function nameFromEmail(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at <= 0) return null;
  const first = email.slice(0, at).split(/[._+]/)[0];
  if (first.length > 32 || !/^\p{L}+(?:['-]\p{L}+)*$/u.test(first)) return null;
  return first
    .split("-")
    .map((part) => part.charAt(0).toLocaleUpperCase() + part.slice(1).toLocaleLowerCase())
    .join("-");
}

/**
 * What each member is called in the team's name, in the order given: their
 * first name from the list, with the first letter of their last name added
 * when two of them share a first name. Someone not on the list goes by the
 * first name in their address, or the part of it before the `@`.
 */
export function memberNames(emails: readonly string[], players: Players): string[] {
  const people = emails.map((email) => {
    const listed = players.byEmail(email);
    if (listed) return splitName(listed.name);
    const local = email.slice(0, Math.max(0, email.lastIndexOf("@")));
    const fromEmail = nameFromEmail(email);
    if (fromEmail === null) return { first: local || email, last: "" };
    const parts = local.split(/[._+]/);
    const last = parts.length > 1 ? parts[parts.length - 1] : "";
    return { first: fromEmail, last: /^\p{L}/u.test(last) ? last : "" };
  });
  const counts = new Map<string, number>();
  for (const p of people) counts.set(fold(p.first), (counts.get(fold(p.first)) ?? 0) + 1);
  return people.map((p) =>
    (counts.get(fold(p.first)) ?? 0) > 1 && p.last !== ""
      ? `${p.first} ${p.last.charAt(0).toLocaleUpperCase()}`
      : p.first
  );
}

/** A team's name from its members' names: "Anna's team", "Anna & Fredrik & Erik's team". */
export function teamNameFrom(names: readonly string[]): string {
  return `${names.join(" & ")}'s team`;
}
