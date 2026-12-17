// The footer every page gets: who is logged in and, behind the login proxy,
// which team they are on. The server puts it in front of a page's `</body>`,
// so the pages themselves carry no footer.

import { escapeHtml } from "./welcome.ts";

export type FooterContext = {
  /** From `X-Auth-Request-Email`, or null when nobody is logged in. */
  email: string | null;
  /** The name of the person's team, or null when they are on none. */
  team: string | null;
  /** True for the organizer, who gets a link to the admin page. */
  organizer?: boolean;
};

// Inline, like the pages' own styles, so the pages' CSP lets it through.
const FOOTER_STYLE = `<style>
    .page-footer {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 0.25rem 1.4rem;
      margin-top: 1.6rem;
      padding: 0.9rem 1.4rem;
      border-top: 1px solid #262c38;
      background: #161922;
      font: 0.82rem/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
      color: #8c95a8;
    }
    .page-footer strong {
      color: #b4bccb;
      font-weight: 600;
      word-break: break-all;
    }
    .page-footer a {
      color: #56b4e9;
      text-decoration: none;
    }
    .page-footer a:hover {
      text-decoration: underline;
    }
    </style>`;

/** The footer's HTML, or "" when nobody is logged in. */
export function pageFooter(ctx: FooterContext): string {
  if (ctx.email === null) return "";
  const parts = [
    `<span>Logged in as <strong>${escapeHtml(ctx.email.toLowerCase())}</strong></span>`,
  ];
  if (ctx.team !== null) {
    parts.push(`<span>You are in team '<strong>${escapeHtml(ctx.team)}</strong>'</span>`);
  }
  if (ctx.organizer) parts.push(`<span><a href="/admin">Run the day</a></span>`);
  return `${FOOTER_STYLE}
    <footer class="page-footer">
      ${parts.join("\n      ")}
    </footer>
`;
}

/** The page with the footer in front of its last `</body>`. */
export function withFooter(page: string, footer: string): string {
  if (footer === "") return page;
  const at = page.lastIndexOf("</body>");
  return at === -1 ? page + footer : page.slice(0, at) + footer + page.slice(at);
}
