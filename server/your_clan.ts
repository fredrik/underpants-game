// The "Your Clan" page (`GET /clan`): leads a person to their own team's clan
// page. A person is on a team once they have entered the team's token here,
// or once the team's agent has added them (`/api/clan/members`). The server
// keeps the list by login email.
//
// Who is asking comes from the `X-Auth-Request-Email` header, which the login
// proxy sets. Without that proxy anyone can send it, so being on a team opens
// nothing: it decides which clan page this page sends a browser to, and every
// clan page is public already. Getting onto a team takes the team's token.

import { escapeHtml, fillMarkers } from "./welcome.ts";

const YOUR_CLAN_HTML = new URL("./web/your-clan.html", import.meta.url);

export type YourClanContext = {
  /** The person's login email, normalized, or null without a login. */
  email: string | null;
  /** The team they are on, if any. */
  team: string | null;
  /** What went wrong with the token they just sent, if anything. */
  problem: string | null;
};

const JOIN_FORM = `<section class="card">
        <div class="card-head">
          <h2>Join your team</h2>
        </div>
        <form class="join" method="post" action="/clan">
          <label>
            The team's token
            <input name="token" type="password" autocomplete="off" spellcheck="false" required>
          </label>
          <button type="submit">Join</button>
        </form>
        <ol class="steps card-foot">
          <li>
            <strong>Get the team's token</strong> from a teammate. It is <code>TOKEN</code> in the
            <code>team.env</code> file next to their clan, where their agent keeps it.
          </li>
          <li>
            <strong>Enter it here.</strong> That puts you on the team, under the address you are
            logged in with, and from then on Your Clan opens your clan's page.
          </li>
          <li>
            <strong>Or ask the team's agent</strong> to add you. It can put a teammate on the team
            by their email address.
          </li>
        </ol>
        <div class="card-body card-foot">
          <p>
            Does your team have no clan yet? Its agent registers one: start at the
            <a href="/welcome">welcome page</a>.
          </p>
        </div>
      </section>`;

/** The Your Clan page for someone it does not send straight on to a clan page. */
export async function renderYourClan(ctx: YourClanContext): Promise<string> {
  const template = await Deno.readTextFile(YOUR_CLAN_HTML);
  let lead: string;
  if (ctx.email === null) {
    lead = `<p>This server has no login in front of it, so it cannot tell who you are or which
        clan is yours. Every clan has a page of its own: find yours on the
        <a href="/live">ladder</a>, where a team's name leads to its page.</p>`;
  } else if (ctx.team === null) {
    lead = `<p>You are logged in as <strong>${escapeHtml(ctx.email)}</strong>, and you are not on
        a team yet. Join your team with its token, and Your Clan opens your clan's page from then
        on.</p>`;
  } else {
    const page = `/teams/${encodeURIComponent(ctx.team)}`;
    lead = `<p>You are logged in as <strong>${escapeHtml(ctx.email)}</strong>, and you are on
        <a href="${page}"><strong>${escapeHtml(ctx.team)}</strong></a>. A person is on one team at
        a time: joining another team takes you off this one.</p>`;
  }
  return fillMarkers(template, {
    lead,
    problem: ctx.problem ? `<p class="note" role="alert">${escapeHtml(ctx.problem)}</p>` : "",
    join: ctx.email === null ? "" : JOIN_FORM,
  });
}
