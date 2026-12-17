// The Teams page (`GET /teams`): every live team on the server, in the order
// they were created, with its colours, its members, its active clan and its
// place in the rankings, and the clans it has retired or abandoned. It answers
// who is on which team, which the rankings cannot: they list only active clans.
//
// It shows nothing a person on another team should not see: no tokens, no
// invitations, no error messages and no email addresses. A team that has ended
// is not on it. The login is used only to mark the person's own team, and only
// behind the login proxy, as everywhere else.

import type { ServerStore } from "./store.ts";
import { kitImageUrl } from "./your_team.ts";
import { escapeHtml, fillMarkers } from "./welcome.ts";

const TEAMS_HTML = new URL("./web/teams.html", import.meta.url);

export type TeamsContext = {
  store: ServerStore;
  /** The team the person asking is on, behind the proxy; null otherwise. */
  yourTeam: string | null;
  /** Each active clan's place in the rankings, by clan id. */
  ranks: Map<string, number>;
  /** How many clans the rankings list. */
  ranked: number;
};

const e = escapeHtml;

function clanLink(clan: { name: string; slug: string }): string {
  return `<a href="/clans/${encodeURIComponent(clan.slug)}"><strong>${e(clan.name)}</strong></a>`;
}

function teamCard(ctx: TeamsContext, team: string): string {
  const { store } = ctx;
  const view = store.teamView(team)!;
  const kit = store.kitOf(team);
  const mine = team === ctx.yourTeam;

  const people = view.members.length === 0
    ? `<p class="muted">No members: the organizer added this team.</p>`
    : `<ul class="members">${
      view.members.map((m) => `<li>${e(store.players.byEmail(m.email)?.name ?? m.name)}</li>`)
        .join("")
    }</ul>`;

  const clans = store.clansOf(team);
  const active = clans.find((c) => c.status === "active");
  const rank = active ? ctx.ranks.get(active.id) : undefined;
  const activeLine = active
    ? `<p>${clanLink(active)}${
      rank !== undefined
        ? ` <span class="muted">is <a href="/live">#${rank}</a> of ${ctx.ranked} in the rankings</span>`
        : ""
    }</p>`
    : `<p class="muted">No clan yet.</p>`;
  const rest = clans.filter((c) => c.status !== "active");
  const restLine = rest.length === 0
    ? ""
    : `<p class="earlier muted">Earlier: ${
      rest.map((c) => `${clanLink(c)} <span class="badge">${c.status}</span>`).join(", ")
    }</p>`;

  return `<section class="card team${mine ? " mine" : ""}">
        ${
    kit ? `<img class="kit" src="${e(kitImageUrl(kit))}" width="160" height="48" alt="">` : ""
  }
        <div class="team-body">
          <h3>${e(view.name)}${
    mine ? ` <a class="badge yours" href="/team">your team</a>` : ""
  }</h3>
          ${people}
          ${activeLine}
          ${restLine}
        </div>
      </section>`;
}

/** The Teams page, with every value that came from outside escaped. */
export async function renderTeams(ctx: TeamsContext): Promise<string> {
  const template = await Deno.readTextFile(TEAMS_HTML);
  const teams = ctx.store.liveTeamIds();
  const lead = teams.length === 0
    ? `<p>No team has been created yet. One of you creates yours on
        <a href="/team">Your Team</a>.</p>`
    : `<p>${
      teams.length === 1 ? "One team" : `${teams.length} teams`
    } so far, in the order they were created. A team is named after its members;
        its clan is what plays, and its name leads to the clan's page.</p>`;
  return fillMarkers(template, {
    lead,
    teams: teams.map((t) => teamCard(ctx, t)).join("\n      "),
  });
}
