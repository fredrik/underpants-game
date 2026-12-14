// The welcome page (`GET /welcome`): where people land after the login in
// front of the public server. It is the static file web/welcome.html with a
// few markers filled in on the server: the greeting, who is logged in, how a
// team registers on this server, and the log-out link.
//
// Who is logged in comes from the `X-Auth-Request-Email` header, which the
// login proxy sets. Without that proxy anyone can send it, so it is used for
// the greeting only, never to decide what a request may do, and it is escaped
// wherever it is shown.

const WELCOME_HTML = new URL("./web/welcome.html", import.meta.url);

/** The request header the login proxy puts the person's email address in. */
export const AUTH_EMAIL_HEADER = "x-auth-request-email";

// Longer than any real address (RFC 5321 caps a path at 256), so a longer
// value is not one and is not shown.
const MAX_EMAIL_LENGTH = 320;
const MAX_NAME_LENGTH = 32;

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

/**
 * The log-out URL as given to `--logout-url`, or null if it is not an absolute
 * http(s) URL. Anything else, such as a `javascript:` URL, is never linked to.
 */
export function parseLogoutUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
}

/** The email address from the login proxy's header, or null if there is none to show. */
export function loggedInEmail(req: Request): string | null {
  const email = req.headers.get(AUTH_EMAIL_HEADER)?.trim() ?? "";
  return email !== "" && email.length <= MAX_EMAIL_LENGTH ? email : null;
}

/**
 * A first name to greet someone by, from their email address:
 * `anna.svensson@example.com` gives "Anna", `jean-luc.picard@...` "Jean-Luc".
 * It is the part before the `@`, cut at the first `.`, `_` or `+`, if that is
 * letters only (with `-` or `'` between them), capitalised. Otherwise, as for
 * `a1234@...` or anything odd, there is no name and the greeting does without.
 */
export function greetingName(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at <= 0) return null;
  const first = email.slice(0, at).split(/[._+]/)[0];
  if (first.length > MAX_NAME_LENGTH || !/^\p{L}+(?:['-]\p{L}+)*$/u.test(first)) return null;
  return first
    .split("-")
    .map((part) => part.charAt(0).toLocaleUpperCase() + part.slice(1).toLocaleLowerCase())
    .join("-");
}

export type WelcomeContext = {
  /** From `X-Auth-Request-Email`; display only. */
  email: string | null;
  /** Already checked with `parseLogoutUrl`. */
  logoutUrl: string | null;
  /** Whether teams register themselves here, and whether that needs a join code. */
  selfRegistration: boolean;
  joinCodeRequired: boolean;
  /**
   * The join code, to show in the register step. Set only when the server is
   * told to show it (`--show-join-code`) and the request came with a login
   * email; otherwise null, and the page holds no trace of the code.
   */
  joinCode: string | null;
};

function registerStep(ctx: WelcomeContext): string {
  if (!ctx.selfRegistration) {
    return `<h3>Get your team name and token</h3>
          <p>On this server the organizer hands out team names and tokens. Set them in the
          terminal you start your agent from, and the agent skips registering:</p>
          <pre>export TEAM="my-team"
export TOKEN="my-secret-token"</pre>`;
  }
  const code = !ctx.joinCodeRequired
    ? "Your agent registers the team with the server, in one request. This server needs no join code."
    : ctx.joinCode !== null
    ? "Your agent registers the team with the server, in one request, and needs the join code " +
      `to do it. Here it is: <code class="join-code">${escapeHtml(ctx.joinCode)}</code>`
    : "Your agent registers the team with the server, in one request. Registering needs a join " +
      "code, and the organizer has it: look out for it in the room.";
  return `<h3>Register your team</h3>
          <p>${code}</p>
          <p>The answer holds your team's token. The server shows it once, and it is the key to
          your team: the agent keeps it in <code>team.env</code>. Keep that file to yourselves.</p>`;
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
    logout: ctx.logoutUrl
      ? `<a class="logout" href="${escapeHtml(ctx.logoutUrl)}">Log out</a>`
      : "",
    register: registerStep(ctx),
  };
  return fillMarkers(template, values);
}
