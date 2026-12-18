// The menu at the top of the pages. The pages carry it themselves; once
// uploads freeze for the final, the server adds a link to the final's page
// after Live, and that link takes Live's green, since the final is then
// what is on.

// Inline, like the pages' own styles, so the pages' CSP lets it through.
const FINAL_LINK_STYLE = `<style>
    .header-links a.pill[href="/live"],
    .header-links a.pill[href="/live"]:hover {
      background: #1f2430;
      border-color: #333b4c;
      color: #c9cfdb;
    }
    .header-links a.pill[href="/live"]:hover,
    .header-links a.pill[href="/live"][aria-current="page"] {
      border-color: #56b4e9;
      color: #e8eaf0;
    }
    .header-links a.pill[href="/final"],
    .header-links a.pill[href="/final"]:hover {
      background: #0f3a2c;
      border-color: #009e73;
      color: #7df3c9;
      text-decoration: none;
    }
  </style>`;

const LIVE_LINK = /<a class="pill" href="\/live"( aria-current="page")?>Live<\/a>/;

/** The page with a link to `/final` after the menu's Live link; a page without a menu as it is. */
export function withFinalLink(page: string): string {
  const live = LIVE_LINK.exec(page);
  if (!live) return page;
  const end = live.index + live[0].length;
  const withLink = `${page.slice(0, end)}\n        <a class="pill" href="/final">Final</a>${
    page.slice(end)
  }`;
  const at = withLink.indexOf("</head>");
  return at === -1
    ? withLink
    : withLink.slice(0, at) + FINAL_LINK_STYLE + "\n  " + withLink.slice(at);
}
