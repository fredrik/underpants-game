// The Your Team page (`GET /team`): a logged-in person's team, its members and
// invitations, its token and its clans; or, for someone on no team, their
// invitations and the forms to create a team or join one with its token.
//
// Who is asking comes from the `X-Auth-Request-Email` header, which the login
// proxy sets. The server cannot tell that header from a made-up one, so the
// page does any of this only when the server is told it runs behind the proxy
// (`--behind-proxy`). Without it, the page explains how teams get going on this
// server and changes nothing. The page never changes a clan: clans are made,
// uploaded to, renamed and retired by the team's agent, through the API.

import { COLOURS, isKit, type Kit } from "../viewer/browser/kits.js";
import type { ServerStore } from "./store.ts";
import { MAX_TEAM_MEMBERS } from "./store.ts";
import { escapeHtml, fillMarkers } from "./welcome.ts";

const YOUR_TEAM_HTML = new URL("./web/your-team.html", import.meta.url);

/** What a form that changed something did, shown once the page is loaded again. */
export type YourTeamNote =
  | "created"
  | "joined"
  | "invited"
  | "withdrawn"
  | "left"
  | "ended"
  | "kit";

const NOTES: Record<YourTeamNote, string> = {
  "created": "Your team is created. Invite your teammates below, and give the token to your agent.",
  "joined": "You are on the team.",
  "invited":
    "The invitation is sent. They join by pressing Join on their own Your Team page, when they log in.",
  "withdrawn": "The invitation is withdrawn.",
  "left": "You have left the team.",
  "ended": "You have left, and the team has ended. Its clan is abandoned.",
  "kit": "Your gnomes wear their new colours from the next round.",
};

export type YourTeamContext = {
  behindProxy: boolean;
  /** The person's login email, normalized; null without the proxy or without a login. */
  email: string | null;
  store: ServerStore;
  /** The team they are on, if any. */
  team: string | null;
  /** That team's token, to show them. */
  token: string | null;
  note: YourTeamNote | null;
  problem: string | null;
  /** Colours to show instead of the team's own, picked but not yet worn. */
  trying?: Kit | null;
};

const e = escapeHtml;

function card(title: string, ...bodies: string[]): string {
  return `<section class="card">
        <div class="card-head"><h2>${title}</h2></div>
        ${bodies.join("\n        ")}
      </section>`;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${e(value)}">`;
}

/** A one-button form. */
function button(action: string, label: string, fields: Record<string, string> = {}): string {
  return `<form class="inline" method="post" action="/team">${hidden("action", action)}${
    Object.entries(fields).map(([k, v]) => hidden(k, v)).join("")
  }<button class="small" type="submit">${label}</button></form>`;
}

function clanLink(clan: { name: string; slug: string }): string {
  return `<a href="/clans/${encodeURIComponent(clan.slug)}"><strong>${e(clan.name)}</strong></a>`;
}

/** One team as an invitation shows it: its name and its clan. */
function teamLine(store: ServerStore, team: string): string {
  const clan = store.activeClanOf(team);
  return `<strong>${e(store.teamName(team))}</strong>${
    clan ? ` <span class="muted">with</span> ${clanLink(clan)}` : ""
  }`;
}

function noProxyCards(): string {
  return card(
    "Teams on this server",
    `<div class="card-body">
          <p>This server has no login in front of it, so it cannot tell who you are, and teams are
          not made here. A team's agent registers the team with <code>POST /api/teams</code>, or
          the organizer hands out the tokens.</p>
          <p>Every clan has a page of its own: find yours in the <a href="/live">rankings</a>, where
          a clan's name leads to its page.</p>
        </div>`,
  );
}

function invitationCards(ctx: YourTeamContext, email: string): string {
  const invitations = ctx.store.invitationsFor(email).filter((i) => i.team !== ctx.team);
  if (invitations.length === 0) return "";
  const rows = invitations.map((inv) =>
    `<li><span class="who">${teamLine(ctx.store, inv.team)}</span>${
      ctx.team === null
        ? button("accept", "Join", { team: inv.team })
        : `<span class="muted">Leave your team to join this one.</span>`
    }</li>`
  ).join("");
  return card(
    invitations.length === 1 ? "An invitation" : "Invitations",
    `<div class="card-body">
          <p>${
      invitations.length === 1 ? "A team has invited you." : "These teams have invited you."
    } Joining puts you on the team, under the address you are logged in with. A person is on one
          team at a time.</p>
          <ul class="people">${rows}</ul>
        </div>`,
  );
}

function noTeamCards(ctx: YourTeamContext, email: string): string {
  return [
    invitationCards(ctx, email),
    card(
      "Create a team",
      `<form class="join" method="post" action="/team">
          ${hidden("action", "create")}
          <p class="muted">You become its first member and get its token, which your agent needs.
          Then invite your teammates here. The team is named after its members; your agent names
          your clan.</p>
          <button type="submit">Create a team</button>
        </form>`,
    ),
    card(
      "Join with the team's token",
      `<form class="join" method="post" action="/team">
          ${hidden("action", "join-token")}
          <label>
            The team's token
            <input name="token" type="password" autocomplete="off" spellcheck="false" required>
          </label>
          <button type="submit">Join</button>
        </form>
        <div class="card-body card-foot">
          <p>A member of the team finds the token on their Your Team page. Or ask them to invite
          you: the invitation then shows up here.</p>
        </div>`,
    ),
  ].join("\n      ");
}

/** The list of people as a datalist for the invite field, saying who is on a team already. */
function peopleList(ctx: YourTeamContext): string {
  const people = ctx.store.players.all();
  if (people.length === 0) return "";
  const options = people.map((p) => {
    const team = ctx.store.teamOfMember(p.email);
    const label = team === null
      ? p.name
      : team === ctx.team
      ? `${p.name}, on your team`
      : `${p.name}, on ${ctx.store.teamName(team)}`;
    return `<option value="${e(p.email)}" label="${e(label)}">${e(label)}</option>`;
  }).join("");
  return `<datalist id="people">${options}</datalist>`;
}

function teamCards(ctx: YourTeamContext, team: string, email: string): string {
  const { store } = ctx;
  const view = store.teamView(team)!;
  const members = view.members.map((m) =>
    `<li><span class="who"><strong>${e(m.name)}</strong> <span class="muted">${e(m.email)}${
      m.email === email ? ", you" : ""
    }</span></span></li>`
  ).join("");
  const invited = view.invitations.map((i) =>
    `<li><span class="who">${e(i.email)} <span class="muted">invited, has not joined</span></span>${
      button("withdraw", "Withdraw", { email: i.email })
    }</li>`
  ).join("");
  const hasList = store.players.size > 0;
  const teamCard = card(
    "The team",
    `<div class="card-body">
          <ul class="people">${members}${invited}</ul>
        </div>`,
    view.members.length >= MAX_TEAM_MEMBERS
      ? `<div class="card-body"><p class="muted">The team has ${MAX_TEAM_MEMBERS} people, as many as a team holds.</p></div>`
      : `<form class="join card-foot" method="post" action="/team">
          ${hidden("action", "invite")}
          <label>
            Invite a teammate
            <input name="who" ${
        hasList ? 'list="people" ' : ""
      }autocomplete="off" spellcheck="false"
              placeholder="${
        hasList ? "A name or an email address" : "Their email address"
      }" required>
          </label>
          <button type="submit">Invite</button>
          ${peopleList(ctx)}
        </form>
        <div class="card-body card-foot">
          <p>The person joins by pressing Join on their own Your Team page, after they log in.
          Until then they are not on the team. Someone on another team leaves it first.</p>
        </div>`,
  );

  const tokenCard = card(
    "The team's token",
    `<div class="card-body">
          <p><strong>Give this to your agent.</strong> It is the key to your team: whoever has it
          can upload to your clan. Keep it out of git and out of chat channels.</p>
          <div class="copyable">
            <code class="token" data-copy-text>${e(ctx.token ?? "")}</code>
            <button type="button" class="copy" data-copy hidden title="Copy" aria-label="Copy"><svg class="idle" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg><svg class="done" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg></button>
          </div>
        </div>`,
  );

  const clans = store.clansOf(team);
  const active = clans.find((c) => c.status === "active");
  const rest = clans.filter((c) => c.status !== "active");
  const clanCard = card(
    "Your clan",
    `<div class="card-body">
          ${
      active
        ? `<p>${clanLink(active)} <span class="badge active">active</span></p>
          <p class="muted">Its page shows how it is doing and, to the team's members, the error
          messages from its code. Your agent uploads, renames and retires it.</p>`
        : `<p>Your team has no active clan yet. Your agent creates it: give it the token above and
          the starter kit, and it names the clan with you.</p>`
    }
        </div>`,
    rest.length === 0 ? "" : `<div class="card-body">
          <ul class="people">${
      rest.map((c) =>
        `<li><span class="who">${clanLink(c)}</span><span class="badge">${c.status}</span></li>`
      ).join("")
    }</ul>
        </div>`,
  );

  const last = view.members.length === 1;
  const leaveCard = card(
    "Leave the team",
    `<form class="join" method="post" action="/team">
          ${hidden("action", "leave")}
          ${
      last
        ? `<label class="check"><input type="checkbox" name="confirm" value="end" required>
            I am the last member: when I leave, the team ends, its token stops working and its
            clan is abandoned.</label>`
        : `<p class="muted">Really?! You'd leave your fellow gnomes to haul the underpants home
            without you?</p>
          <label class="check"><input type="checkbox" name="confirm" value="leave" required>
            Yes, I am leaving the team.</label>`
    }
          <button class="danger" type="submit">Leave</button>
        </form>`,
  );

  return [teamCard, kitCard(ctx, team), tokenCard, clanCard, invitationCards(ctx, email), leaveCard]
    .filter((c) => c !== "")
    .join("\n      ");
}

/** The picture of a kit, as `/kit.png` draws it. */
export function kitImageUrl(kit: Kit): string {
  return `/kit.png?hat=${encodeURIComponent(kit.hat)}&tunic=${encodeURIComponent(kit.tunic)}`;
}

/** One row of colour swatches to pick a hat or a tunic from. */
function swatches(part: "hat" | "tunic", picked: string): string {
  return COLOURS.map((c) =>
    `<label class="swatch" title="${e(c.name)}"><input type="radio" name="${part}" value="${c.id}"${
      c.id === picked ? " checked" : ""
    }><span style="background:${part === "hat" ? c.hat : c.tunic}"></span><span class="sr">${
      e(c.name)
    }</span></label>`
  ).join("");
}

/**
 * The team's colours: a picture of its gnomes and burrow, and a swatch for
 * each colour of hat and tunic. Works as a plain form; the page's script only
 * redraws the picture as colours are picked and marks those other teams wear.
 */
function kitCard(ctx: YourTeamContext, team: string): string {
  const own = ctx.store.kitOf(team)!;
  const shown = ctx.trying && isKit(ctx.trying) ? ctx.trying : own;
  const trying = shown.hat !== own.hat || shown.tunic !== own.tunic;
  const taken = ctx.store.takenKits(team).map((k) => `${k.hat}/${k.tunic}`).join(" ");
  const name = (id: string) => COLOURS.find((c) => c.id === id)!.name.toLowerCase();
  return card(
    "Your colours",
    `<form class="kit" method="post" action="/team" data-taken="${e(taken)}" data-worn="${
      e(`${own.hat}/${own.tunic}`)
    }">
          ${hidden("action", "kit")}
          <img class="kit-preview" src="${e(kitImageUrl(shown))}" width="320" height="96"
            alt="Your gnomes and burrow, with a ${e(name(shown.hat))} hat and a ${
      e(name(shown.tunic))
    } tunic">
          <p class="muted kit-status">${
      trying
        ? "Not worn yet: press Wear these to keep them."
        : "What your gnomes wear in every game, and your burrow too."
    }</p>
          <fieldset><legend>Hat</legend>${swatches("hat", shown.hat)}</fieldset>
          <fieldset><legend>Tunic</legend>${swatches("tunic", shown.tunic)}</fieldset>
          <p class="muted kit-taken" hidden>Another team wears these colours. Pick another hat or tunic.</p>
          <div class="kit-buttons">
            <button class="small" type="submit" formmethod="get" formaction="/team" name="try" value="1">Preview</button>
            <button type="submit">Wear these</button>
          </div>
        </form>
        <div class="card-body card-foot">
          <p>No two teams wear the same colours. New colours show from the next round's games;
          games already played keep the colours they had.</p>
        </div>`,
  );
}

/** The Your Team page, with every value that came from outside escaped. */
export async function renderYourTeam(ctx: YourTeamContext): Promise<string> {
  const template = await Deno.readTextFile(YOUR_TEAM_HTML);
  let title = "Your team";
  let lead: string;
  let cards: string;
  if (!ctx.behindProxy) {
    lead = `<p>Your team's people, its token and its clan.</p>`;
    cards = noProxyCards();
  } else if (ctx.email === null) {
    lead = `<p>The server did not get your login, so it cannot tell who you are. Log in again
        and come back.</p>`;
    cards = "";
  } else if (ctx.team === null) {
    lead = `<p>You are logged in as <strong>${e(ctx.email)}</strong>, and you are not on a team
        yet. Create one, or join your teammates' team.</p>`;
    cards = noTeamCards(ctx, ctx.email);
  } else {
    title = e(ctx.store.teamName(ctx.team));
    lead = `<p>You are logged in as <strong>${e(ctx.email)}</strong>. The team is named after its
        members, in the order they joined.</p>`;
    cards = teamCards(ctx, ctx.team, ctx.email);
  }
  const note = ctx.note && NOTES[ctx.note]
    ? `<p class="note done" role="status">${e(NOTES[ctx.note])}</p>`
    : "";
  return fillMarkers(template, {
    title,
    lead,
    problem: (ctx.problem ? `<p class="note" role="alert">${e(ctx.problem)}</p>` : "") + note,
    cards,
  });
}
