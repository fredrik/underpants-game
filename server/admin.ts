// The admin page (`GET /admin`): where the organizer runs the day. It shows
// the phase of the event and the one step that comes next, with what can be
// taken back, and every team with its clan and its last upload, so that a
// team that is not ready is seen before the clans are frozen.
//
// Who may use it is decided in server/http.ts: behind the login proxy the
// organizer's login email, and on a server without the login the admin token,
// typed once into the page. This file only draws the page.

import { kitColours } from "../viewer/browser/kits.js";
import { GRAND_GAMES, QUALIFIER_WAVES, qualifierOverAt } from "./final.ts";
import {
  DEFAULT_LAST_CALL_MINUTES,
  DEFAULT_LAST_ROUNDS,
  MAX_LAST_CALL_MINUTES,
  MAX_LAST_ROUNDS,
  PHASE_NAMES,
  PHASES,
  sayMinutes,
} from "./phase.ts";
import type { RoundCoordinator } from "./rounds.ts";
import type { ServerStore } from "./store.ts";
import type { AdminUpload } from "./types.ts";
import { escapeHtml, fillMarkers } from "./welcome.ts";

const ADMIN_HTML = new URL("./web/admin.html", import.meta.url);

const e = escapeHtml;

/** Why the page is shown as it is. */
export type AdminAccess =
  /** The organizer: the whole page. */
  | "organizer"
  /** A server without the login: the page asks for the admin token. */
  | "ask-token"
  /** Someone else behind the login. */
  | "not-organizer"
  /** Nobody can be the organizer on this server as it was started. */
  | "off";

export type AdminContext = {
  access: AdminAccess;
  store: ServerStore;
  coordinator: RoundCoordinator;
  /** Milliseconds between rounds, 0 when rounds are played only when asked for. */
  intervalMs: number;
  /** Something that could not be done, to say at the top. */
  problem: string | null;
  now?: number;
};

function card(id: string, title: string, key: string, ...bodies: string[]): string {
  return `<section class="card" id="${id}" data-key="${e(key)}">
        <div class="card-head"><h2>${title}</h2></div>
        ${bodies.join("\n        ")}
      </section>`;
}

function body(...parts: string[]): string {
  return `<div class="card-body">${parts.join("\n")}</div>`;
}

/** A one-button form that asks for one thing. */
function button(action: string, label: string, cls = ""): string {
  return `<form method="post" action="/admin"><input type="hidden" name="action" value="${action}">` +
    `<button type="submit"${cls ? ` class="${cls}"` : ""}>${label}</button></form>`;
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("sv-SE", { timeZone: "Europe/Stockholm" });
}

/** How long ago, in the words a glance takes in. */
export function ago(iso: string, now: number): string {
  const sec = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (sec < 60) return `${sec} s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  return `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min ago`;
}

/** A countdown the page's script keeps ticking: minutes and seconds until a time. */
function countdown(iso: string, now: number): string {
  const sec = Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000));
  const text = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  return `<span data-until="${e(iso)}">${text}</span>`;
}

function phaseStrip(ctx: AdminContext): string {
  const phase = ctx.coordinator.phase;
  const at = PHASES.indexOf(phase);
  const frozen = at >= PHASES.indexOf("frozen");
  const items = PHASES.map((p, i) => {
    const cls = i < at ? "done" : i === at ? `now${frozen ? " frozen" : ""}` : "";
    return `<li${cls ? ` class="${cls}"` : ""}${i === at ? ' aria-current="step"' : ""}>${
      PHASE_NAMES[p]
    }</li>`;
  });
  return `<ol class="phases">${items.join("")}</ol>`;
}

/** Where the final is, in one large line and one small. */
function finalNow(ctx: AdminContext, now: number): [string, string] {
  const final = ctx.coordinator.final;
  if (final === null) return ["The final is being played", ""];
  const names = new Map(final.entrants.map((x) => [x.clan, x.name]));
  const n = final.grand.length;
  switch (ctx.coordinator.finalStep) {
    case "qualifier-stopped":
      return [
        "The qualifier has stopped",
        `${final.waves.length} of ${QUALIFIER_WAVES} waves played. ${
          e(ctx.coordinator.qualifierProblem ?? "")
        }`,
      ];
    case "qualifier": {
      const shown = final.waves.filter((w) => Date.parse(w.showFrom) <= now).length;
      const overAt = qualifierOverAt(final);
      const clans = final.entrants.length;
      return [
        shown === 0
          ? "The qualifier: wave 1 is being played"
          : `The qualifier: wave ${shown} of ${QUALIFIER_WAVES} is on the big screen`,
        `${final.waves.length} of ${QUALIFIER_WAVES} waves played. ${clans} ${
          clans === 1 ? "clan" : "clans"
        }, 20 games each.` +
        (overAt === null ? "" : ` Over in ${countdown(new Date(overAt).toISOString(), now)}.`),
      ];
    }
    case "play-game":
      return [
        n === 0 ? "The qualifier is over" : `Grand final: ${n} of ${GRAND_GAMES} games played`,
        `In the grand final: ${
          (final.finalists ?? []).map((id) => e(names.get(id) ?? id)).join(", ")
        }.`,
      ];
    case "playing-game":
      return [
        `Grand final: game ${n + 1} is being started`,
        "It is on the big screen in a moment.",
      ];
    case "show-result":
      return [
        `Grand final: game ${n} of ${GRAND_GAMES} is on the big screen`,
        "Its result is held back until you show it.",
      ];
    case "show-results":
      return ["The grand final has been played", "The results are not shown yet."];
    default:
      return ["The final is being played", ""];
  }
}

/** A form with a box to tick before its button does anything. */
function confirmed(action: string, tick: string, label: string, cls: string): string {
  return `<form class="step confirm" method="post" action="/admin">
            <input type="hidden" name="action" value="${action}">
            <label class="tick"><input type="checkbox" name="confirm" value="yes" required> ${tick}</label>
            <button type="submit" class="${cls}">${label}</button>
          </form>`;
}

/** Throwing the final away: tucked in, since it is for dry runs and finals gone wrong. */
function discardFinal(): string {
  return body(
    `<details>
          <summary>Discard the final</summary>
          <p class="muted">For a dry run, or a final that went wrong. The final and every game played in it are thrown away, the clans are frozen as they were before it, and the final can be started anew.</p>
          ${
      confirmed(
        "final-discard",
        "Throw the final away, with everything played in it.",
        "Discard the final",
        "seal",
      )
    }
        </details>`,
  );
}

/** The final's next step: one button, or none while the qualifier plays itself. */
function finalStepBodies(ctx: AdminContext): [string, string[]] {
  const final = ctx.coordinator.final;
  const n = final?.grand.length ?? 0;
  const screen = `<p class="muted">The big screen shows <a href="/final">the final's page</a>.</p>`;
  switch (ctx.coordinator.finalStep) {
    case "qualifier-stopped":
      return ["Next: play the qualifier on", [
        body(
          `<div class="buttons">${button("final-play-on", "Play the qualifier on", "go")}</div>`,
        ),
        body(
          `<p>A game of the qualifier could not be played, so it stopped. The waves played so far are kept: playing on starts with the first wave that is not.</p>`,
        ),
      ]];
    case "qualifier":
      return ["Next: the grand final, when the qualifier is over", [
        body(
          `<p>The qualifier plays and shows itself: ${QUALIFIER_WAVES} waves of four games per clan, each on the screen for at least ${
            sayMinutes(final?.waveMs ?? 0)
          }. There is nothing to press until it is over.</p>`,
          screen,
        ),
      ]];
    case "play-game":
      return [`Next: grand final game ${n + 1} of ${GRAND_GAMES}`, [
        body(
          `<div class="buttons">${
            button("final-play-game", `Play grand final game ${n + 1}`, "go")
          }</div>`,
        ),
        body(
          `<p>The game is played at once, and the big screen then shows it from start to end. Its result is held back until you show it.</p>`,
          screen,
        ),
      ]];
    case "playing-game":
      return [`Grand final game ${n + 1} is being started`, [
        body(`<p>It takes a few seconds to play. Then the big screen shows it.</p>`),
      ]];
    case "show-result":
      return [`Next: the result of game ${n}`, [
        body(
          `<div class="buttons">${
            button("final-show-result", `Show the result of game ${n}`, "go")
          }</div>`,
        ),
        body(
          `<p>Wait until the big screen has played the game to its end. Then its result goes up, and the finalists' table moves.</p>`,
        ),
      ]];
    case "show-results":
      return ["Next: the results", [
        body(
          `<div class="buttons">${button("final-show-results", "Show the results", "go")}</div>`,
        ),
        body(
          `<p>The podium and the whole table go up on the big screen. That is the end of the final.</p>`,
        ),
      ]];
    default:
      return ["The final is over", [
        body(
          `<p>The results stay on <a href="/final">the final's page</a>.</p>`,
          `<p>Watch the grand final again: ${
            (final?.grand ?? []).map((g) =>
              `<a href="/games/${e(g.id)}/" target="_blank" rel="noopener">game ${g.n}</a>`
            ).join(", ")
          }.</p>`,
        ),
      ]];
  }
}

/** What is happening right now, in one large line and one small. */
function nowCard(ctx: AdminContext, now: number): string {
  const { coordinator, store } = ctx;
  const event = coordinator.event;
  const status = coordinator.status;
  const playing = coordinator.roundInProgress;
  const nextAt = coordinator.nextRoundAt;
  const round = store.currentRound;
  const played = round === 0 ? "No round played yet" : `Round ${round} has been played`;
  const next = playing
    ? "A round is being played."
    : nextAt
    ? `Next round in ${countdown(nextAt, now)}.`
    : ctx.intervalMs > 0
    ? "The next round is about to start."
    : "Rounds are played only when asked for (POST /api/admin/round).";
  let line: string;
  let sub: string;
  switch (event.phase) {
    case "rounds":
      line = played;
      sub = next;
      break;
    case "last-rounds": {
      const left = status.roundsLeft ?? 0;
      line = left === 0
        ? "The last round is being played"
        : `${left} more ${left === 1 ? "round" : "rounds"}`;
      sub = `${left === 0 ? "" : next + " "}Then a last call of ${
        sayMinutes(event.lastCallMs ?? 0)
      }, and then the clans are frozen.`;
      break;
    }
    case "last-call":
      line = `Uploads close in ${countdown(event.uploadsCloseAt!, now)}`;
      sub = `At ${clock(event.uploadsCloseAt!)}. No rounds are played${
        round === 0 ? "" : `: round ${round} was the last`
      }.`;
      break;
    case "frozen":
      line = "The clans are frozen";
      sub = `Since ${
        event.frozenAt ? clock(event.frozenAt) : "a while"
      }. Uploads are closed, and no rounds are played.`;
      break;
    case "final":
      [line, sub] = finalNow(ctx, now);
      break;
    case "results":
      line = "The final has been played";
      sub = `The results are on <a href="/final">the final's page</a>.`;
      break;
  }
  return card(
    "status",
    "Now",
    event.phase,
    body(phaseStrip(ctx)),
    body(`<p class="now-line">${line}</p>`, `<p class="now-sub">${sub}</p>`),
  );
}

function numberField(name: string, label: string, value: number, max: number, step = "1"): string {
  return `<label>${label}<input type="number" name="${name}" value="${value}" min="0" max="${max}" step="${step}" inputmode="decimal" required></label>`;
}

/** How many clans the final would start with now, and how many teams would be left out. */
function finalLineUp(ctx: AdminContext): string {
  const teams = ctx.store.liveTeamIds();
  const clans = teams.filter((id) => ctx.store.activeClanOf(id) !== null).length;
  const without = teams.length - clans;
  return `The final starts with ${clans} ${clans === 1 ? "clan" : "clans"}.` +
    (without === 0
      ? ""
      : ` ${without} ${without === 1 ? "team has" : "teams have"} no clan and ${
        without === 1 ? "is" : "are"
      } not in it.`);
}

/** The step that comes next, and what can be taken back. */
function stepCard(ctx: AdminContext): string {
  const event = ctx.coordinator.event;
  const back = button("back-to-rounds", "Back to rounds");
  const takenBack =
    `<p class="muted">Everything up to the start of the final can be taken back.</p>`;
  let title: string;
  let bodies: string[];
  switch (event.phase) {
    case "rounds":
      title = "Next: end the rounds";
      bodies = [
        body(
          `<form class="step" method="post" action="/admin">
            <input type="hidden" name="action" value="end-rounds">
            ${numberField("rounds", "More rounds", DEFAULT_LAST_ROUNDS, MAX_LAST_ROUNDS)}
            ${
            numberField(
              "lastCallMinutes",
              "Last call, minutes",
              DEFAULT_LAST_CALL_MINUTES,
              MAX_LAST_CALL_MINUTES,
              "any",
            )
          }
            <button type="submit" class="go">End the rounds</button>
          </form>`,
        ),
        body(
          `<p>That many more rounds are played. Then comes the last call: no rounds, uploads still open. When it runs out, the clans are frozen for the final.</p>`,
          `<p class="muted">A round being played when you press does not count as one of them. Everything up to the start of the final can be taken back.</p>`,
        ),
      ];
      break;
    case "last-rounds":
      title = "Next: the last call, when the last round is over";
      bodies = [
        body(
          `<div class="buttons">${button("add-round", "One more round")}${
            button("add-minute", "One more minute of last call")
          }${back}</div>`,
        ),
        body(
          `<p>The last call starts by itself when the last round's results are out, and lasts ${
            sayMinutes(event.lastCallMs ?? 0)
          }.</p>`,
          takenBack,
        ),
      ];
      break;
    case "last-call":
      title = "Next: the clans are frozen, when the last call runs out";
      bodies = [
        body(
          `<div class="buttons">${button("add-minute", "One more minute")}${
            button("add-round", "One more round")
          }${button("freeze", "Freeze now", "seal")}${back}</div>`,
        ),
        body(
          `<p>The clans are frozen by themselves when the time is up. One more round goes back to the last rounds for that round, and then the last call starts over in full.</p>`,
          takenBack,
        ),
      ];
      break;
    case "frozen":
      title = "Next: the final";
      bodies = [
        body(
          confirmed(
            "final-start",
            "Start the final. There is no way back to the rounds from it.",
            "Start the final",
            "go",
          ),
          `<p>${
            finalLineUp(ctx)
          } Each plays 20 games in the qualifier, which the big screen shows on <a href="/final">the final's page</a>; the best four then play the grand final, one game at a time, when you say so.</p>`,
        ),
        body(
          `<form class="step" method="post" action="/admin">
            <input type="hidden" name="action" value="reopen">
            ${numberField("lastCallMinutes", "Minutes", 1, MAX_LAST_CALL_MINUTES, "any")}
            <button type="submit">Open uploads again</button>
          </form>`,
          `<p class="muted">For a team in trouble: a new last call of that many minutes, open to every team, and then the clans are frozen again.</p>`,
        ),
        body(`<div class="buttons">${back}</div>`, takenBack),
      ];
      break;
    default:
      [title, bodies] = finalStepBodies(ctx);
      bodies.push(discardFinal());
  }
  const key = `${event.phase}:${ctx.coordinator.finalStep}:${
    ctx.coordinator.final?.grand.length ?? 0
  }`;
  return card("step", title, key, ...bodies);
}

/** Every team with its clan and its last upload, the ones without a clan first. */
function teamsCard(ctx: AdminContext, now: number): string {
  const { store } = ctx;
  const teams = store.liveTeamIds().map((id) => {
    const view = store.teamView(id)!;
    const clan = store.activeClanOf(id);
    const version = clan ? store.clanSubmissions(clan.id)?.active ?? null : null;
    const kit = store.kitOf(id);
    return { id, name: view.name, members: view.members.length, clan, version, kit };
  });
  teams.sort((a, b) =>
    Number(a.clan !== null) - Number(b.clan !== null) ||
    Date.parse(b.version?.uploadedAt ?? "") - Date.parse(a.version?.uploadedAt ?? "") ||
    a.name.localeCompare(b.name)
  );
  const without = teams.filter((t) => t.clan === null).length;
  const summary = teams.length === 0
    ? "No teams yet."
    : `${teams.length} ${teams.length === 1 ? "team" : "teams"}, ` +
      (without === 0
        ? "every one with a clan."
        : `${without} without a clan: ${
          without === 1 ? "it is" : "they are"
        } not in the final as things stand.`);
  const rows = teams.map((t) => {
    const colours = t.kit ? kitColours(t.kit) : null;
    const swatch = colours
      ? `<span class="kit" style="background: linear-gradient(${e(colours.hat)} 40%, ${
        e(colours.tunic)
      } 40%)" aria-hidden="true"></span>`
      : "";
    const people = t.members === 0
      ? `<span class="muted">nobody</span>`
      : `${t.members} ${t.members === 1 ? "person" : "people"}`;
    if (!t.clan || !t.version) {
      return `<tr class="missing"><td>${swatch}${
        e(t.name)
      }</td><td>${people}</td><td colspan="3"><span class="flag">No clan</span></td></tr>`;
    }
    return `<tr><td>${swatch}${e(t.name)}</td><td>${people}</td>` +
      `<td><a href="/clans/${encodeURIComponent(t.clan.slug)}">${e(t.clan.name)}</a></td>` +
      `<td class="num">v${t.version.version}</td>` +
      `<td class="num">${clock(t.version.uploadedAt)} <span class="muted">${
        ago(t.version.uploadedAt, now)
      }</span></td></tr>`;
  });
  const table = teams.length === 0 ? "" : `<table class="teams">
          <thead><tr><th>Team</th><th>People</th><th>Clan</th><th>Version</th><th>Last upload</th></tr></thead>
          <tbody>
            ${rows.join("\n            ")}
          </tbody>
        </table>`;
  return card(
    "teams",
    "Teams",
    "teams",
    body(`<p>${summary} <a href="/admin/uploads">Every upload</a>.</p>`),
    table,
  );
}

function dateAndClock(iso: string): string {
  return new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" });
}

function kib(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

/** One row of a list of facts, left out when there is nothing to say. */
function fact(label: string, value: string | null | undefined): string {
  return value === null || value === undefined || value === ""
    ? ""
    : `<dt>${label}</dt><dd>${value}</dd>`;
}

/** One upload: a line to scan, and everything known about it when opened. */
function uploadRow(u: AdminUpload, now: number): string {
  const p = u.preflight;
  const models = u.models.length === 0
    ? `<span class="muted">not said</span>`
    : u.models.map((m) => `<code>${e(m)}</code>`).join(" ");
  const clanState = u.clan.status !== "active"
    ? ` <span class="tag">${e(u.clan.status)}</span>`
    : u.clan.activeVersion === u.version
    ? ` <span class="tag live">active</span>`
    : "";
  const members = u.team.members.length === 0
    ? `<span class="muted">nobody</span>`
    : u.team.members.map((m) => `${e(m.name)} <span class="muted">${e(m.email)}</span>`)
      .join("<br>");
  const ignored = p.ignoredOrders
    ? `${p.ignoredOrders.unknownGnome} to unknown gnomes, ${p.ignoredOrders.invalidAction} invalid`
    : null;
  const orders = p.orders === undefined
    ? ""
    : `<p class="label">Orders on turn 1 of the preflight</p><pre>${
      e(JSON.stringify(p.orders, null, 2))
    }</pre>`;
  const key = `${u.clan.id}:${u.version}`;
  return `<details class="upload" data-key="${e(key)}">
          <summary>
            <span class="caret" aria-hidden="true">▸</span>
            <span class="when"><span>${clock(u.uploadedAt)}</span> <span class="muted">${
    ago(u.uploadedAt, now)
  }</span></span>
            <span class="who">${e(u.team.name)}</span>
            <span class="what"><a href="/clans/${encodeURIComponent(u.clan.slug)}">${
    e(u.clan.name)
  }</a> v${u.version}${clanState}</span>
            <span class="models">${models}</span>
          </summary>
          <div class="upload-body">
            <dl>
              ${
    fact("Uploaded", `${dateAndClock(u.uploadedAt)} <span class="muted">${e(u.uploadedAt)}</span>`)
  }
              ${fact("Team", `${e(u.team.name)} <span class="muted">${e(u.team.id)}</span>`)}
              ${fact("Members now", members)}
              ${
    fact(
      "Clan",
      `${e(u.clan.name)} <span class="muted">${e(u.clan.slug)} · ${e(u.clan.id)}</span>`,
    )
  }
              ${fact("Clan status", `${e(u.clan.status)}, playing v${u.clan.activeVersion}`)}
              ${fact("Version", `v${u.version}${u.version === 1 ? " (created the clan)" : ""}`)}
              ${fact("Models", models)}
              ${
    fact(
      "Sent with",
      u.userAgent ? `<code>${e(u.userAgent)}</code>` : `<span class="muted">not recorded</span>`,
    )
  }
              ${fact("Size", `${kib(u.bytes)} <span class="muted">${u.bytes} bytes</span>`)}
              ${fact("SHA-256", `<code>${e(u.sha256)}</code>`)}
              ${fact("Preflight", `${p.ok ? "passed" : "failed"}, ${e(p.status)}, ${p.ms} ms`)}
              ${fact("Carry cap", p.carryCap === undefined ? null : String(p.carryCap))}
              ${fact("Ignored orders", ignored)}
              ${fact("Error", p.error ? `<code>${e(p.error)}</code>` : null)}
              ${fact("Hint", p.hint ? e(p.hint) : null)}
            </dl>
            ${orders}
          </div>
        </details>`;
}

/** Every upload of every clan, newest first. */
function uploadsCard(ctx: AdminContext, now: number): string {
  const uploads = ctx.store.allUploads();
  const clans = new Set(uploads.map((u) => u.clan.id)).size;
  const teams = new Set(uploads.map((u) => u.team.id)).size;
  const summary = uploads.length === 0
    ? "No uploads yet."
    : `${uploads.length} ${uploads.length === 1 ? "upload" : "uploads"} of ${clans} ${
      clans === 1 ? "clan" : "clans"
    } by ${teams} ${teams === 1 ? "team" : "teams"}. Open one to see all that is known about it.`;
  return `<section class="card" id="uploads" data-key="uploads">
        <div class="card-head"><h2>Uploads</h2></div>
        <div class="card-body"><p id="uploads-summary">${summary}</p>
        <p class="muted">Only uploads that passed the preflight are kept. Who in a team sent one is not known: the team's agents all use the team's token.</p></div>
        <div class="uploads">
        ${uploads.map((u) => uploadRow(u, now)).join("\n        ")}
        </div>
      </section>`;
}

/** The whole page, as the person asking may see it. */
export async function renderAdmin(
  ctx: AdminContext,
  view: "day" | "uploads" = "day",
): Promise<string> {
  const template = await Deno.readTextFile(ADMIN_HTML);
  const now = ctx.now ?? Date.now();
  const problem = ctx.problem ? `<p class="note" role="alert">${e(ctx.problem)}</p>` : "";
  if (ctx.access === "organizer" && view === "uploads") {
    return fillMarkers(template, {
      title: "Every upload",
      lead:
        `<p>Every version every clan has had, newest first, retired clans included. <a href="/admin">Back to running the day</a>.</p>`,
      problem,
      cards: uploadsCard(ctx, now),
    });
  }
  if (ctx.access === "organizer") {
    return fillMarkers(template, {
      title: "Run the day",
      lead:
        `<p>The event goes through its phases in order, and only you move it on. The <a href="/live">rankings page</a> tells everyone what you do here.</p>`,
      problem,
      cards: [nowCard(ctx, now), stepCard(ctx), teamsCard(ctx, now)].join("\n\n      "),
    });
  }
  if (ctx.access === "ask-token") {
    return fillMarkers(template, {
      title: "Run the day",
      lead:
        `<p>This page is for the organizer. This server has no login in front of it, so it asks for the admin token it was started with.</p>`,
      problem,
      cards: card(
        "login",
        "The admin token",
        "login",
        body(
          `<form class="step" method="post" action="/admin">
            <input type="hidden" name="action" value="login">
            <label>Token<input type="password" name="token" autocomplete="off" required autofocus></label>
            <button type="submit" class="go">Open</button>
          </form>`,
        ),
      ),
    });
  }
  return fillMarkers(template, {
    title: "For the organizer",
    lead: ctx.access === "not-organizer"
      ? `<p>This page is where the organizer runs the day, and it answers to the organizer's login alone. Yours is not it.</p>`
      : `<p>This page is where the organizer runs the day. This server was started with nobody to answer to: it needs the organizer's login email behind the login proxy (<code>--admin-email</code>), or an admin token without it (<code>--admin-token</code>).</p>`,
    problem,
    cards: "",
  });
}
