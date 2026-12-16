// The welcome page (`GET /welcome`): where people land after the login in
// front of the public server. It is the static file web/welcome.html with a
// few markers filled in on the server: the greeting, who is logged in and how
// a team gets going on this server.
//
// Who is logged in comes from the `X-Auth-Request-Email` header, which the
// login proxy sets. Without that proxy anyone can send it, so here it is used
// for the greeting, and behind the proxy to say whether the person is on a
// team. It is escaped wherever it is shown.

import { nameFromEmail } from "./players.ts";

const WELCOME_HTML = new URL("./web/welcome.html", import.meta.url);

/** The request header the login proxy puts the person's email address in. */
export const AUTH_EMAIL_HEADER = "x-auth-request-email";

// Longer than any real address (RFC 5321 caps a path at 256), so a longer
// value is not one and is not shown.
const MAX_EMAIL_LENGTH = 320;

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

/**
 * Fills the `{{ name }}` markers of a page with their values. A marker with no
 * value is left as it is. The values go in as they are, so anything in them
 * that came from outside must be escaped first.
 */
export function fillMarkers(template: string, values: Record<string, string>): string {
  // One pass with a function, so nothing in a value is read as a marker or as
  // a `$` pattern of String.replace.
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (marker, key: string) => values[key] ?? marker);
}

/** The email address from the login proxy's header, or null if there is none to show. */
export function loggedInEmail(req: Request): string | null {
  const email = req.headers.get(AUTH_EMAIL_HEADER)?.trim() ?? "";
  return email !== "" && email.length <= MAX_EMAIL_LENGTH ? email : null;
}

/**
 * A first name to greet someone by, from their email address:
 * `anna.svensson@example.com` gives "Anna". Null if there is none to be had.
 */
export const greetingName = nameFromEmail;

export type WelcomeContext = {
  /** From `X-Auth-Request-Email`; display only, unless the server is behind the login proxy. */
  email: string | null;
  /** The server runs behind the login proxy, so teams are made on the Your Team page. */
  behindProxy: boolean;
  /** Without the proxy: whether teams register through `POST /api/teams`. */
  selfRegistration: boolean;
  /** The team the person is on, behind the proxy, or null. */
  team: string | null;
};

function teamStep(ctx: WelcomeContext): string {
  if (ctx.behindProxy && ctx.team !== null) {
    return `<h3>Your team is ready</h3>
          <p>You are on a team. <a href="/team">Your Team</a> shows its members and its token:
          give the token to your agent.</p>`;
  }
  if (ctx.behindProxy) {
    return `<h3>Create your team, or join it</h3>
          <p>One of you creates the team on <a href="/team">Your Team</a>, with one button, and
          invites the others there. An invited teammate presses Join on their own Your Team page.
          The page shows the team's token, the key your agent needs.</p>`;
  }
  if (ctx.selfRegistration) {
    return `<h3>Register your team</h3>
          <p>This server has no login in front of it, so your agent registers the team itself, in
          one request, and keeps the token it gets in <code>team.env</code>.</p>`;
  }
  return `<h3>Get your team's token</h3>
          <p>On this server the organizer hands out the tokens. Set yours in the terminal you start
          your agent from:</p>
          <pre>export TOKEN="our-secret-token"</pre>`;
}

/** The welcome page, with every value that came from outside escaped. */
export async function renderWelcome(ctx: WelcomeContext): Promise<string> {
  const template = await Deno.readTextFile(WELCOME_HTML);
  const name = ctx.email ? greetingName(ctx.email) : null;
  const values: Record<string, string> = {
    greeting: name ? `Welcome to the burrows, ${escapeHtml(name)}!` : "Welcome to the burrows!",
    who: ctx.email
      ? `<span class="who">Logged in as <strong>${escapeHtml(ctx.email)}</strong></span>`
      : "",
    team: teamStep(ctx),
  };
  return fillMarkers(template, values);
}
