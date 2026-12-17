// What a page shows of the event's phase: the status pill, the clock's text
// and the banner under the header. The rankings page and the clan pages both
// use it, so that the big screen and the laptops say the same thing.

(function () {
  /** Minutes and seconds left until a time: "1:05". */
  function countdown(until, now) {
    const left = Date.parse(until) - now;
    const sec = Number.isFinite(left) ? Math.max(0, Math.ceil(left / 1000)) : 0;
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  }

  function minutes(n) {
    if (n === null || n === undefined) return "a few minutes";
    if (Number.isInteger(n)) return n === 1 ? "1 minute" : `${n} minutes`;
    const sec = Math.round(n * 60);
    return `${sec} seconds`;
  }

  /**
   * `status` is what `GET /api/rankings` answers. Gives `pill` (its class and
   * label), `clock` (the text beside it, or null for the round clock) and
   * `banner` (its class, title and text, or null for none).
   */
  function phaseView(status, now = Date.now()) {
    // A server from before the phases says only whether the clans are frozen.
    switch (status.phase ?? (status.frozen ? "frozen" : "rounds")) {
      case "last-rounds": {
        const left = status.roundsLeft ?? 0;
        const title = left === 0
          ? "The last round is being played"
          : left === 1
          ? "Last rounds: one more round"
          : `Last rounds: ${left} more rounds`;
        return {
          pill: ["running", left === 0 ? "Last round" : `Last rounds: ${left} left`],
          clock: null,
          banner: {
            kind: "last-rounds",
            title,
            text: `Then a last call of ${
              minutes(status.lastCallMinutes)
            }: no rounds, uploads still open. After it the clans are frozen for the final.`,
          },
        };
      }
      case "last-call": {
        const left = countdown(status.uploadsCloseAt, now);
        return {
          pill: ["running", "Last call"],
          clock: `Uploads close in ${left}`,
          banner: {
            kind: "last-call",
            title: `Last call: uploads close in ${left}`,
            text:
              "No more rounds are played. The version your clan has when the time is up plays the final.",
          },
        };
      }
      case "frozen":
        return {
          pill: ["frozen", "Burrows Sealed"],
          clock: "Frozen for the final",
          banner: {
            kind: "frozen",
            title: "The burrows are sealed",
            text: "Uploads are closed. The version each clan has now plays the final.",
          },
        };
      case "final":
        return {
          pill: ["frozen", "The Final"],
          clock: "The final",
          banner: {
            kind: "frozen",
            title: "The final is being played",
            text: "Uploads are closed. Watch the big screen.",
            link: { href: "/final", label: "Watch the final" },
          },
        };
      case "results":
        return {
          pill: ["frozen", "Results"],
          clock: "The final is over",
          banner: {
            kind: "frozen",
            title: "The final has been played",
            text: "The results are out.",
            link: { href: "/final", label: "See the results" },
          },
        };
      default:
        return {
          pill: status.roundInProgress ? ["running", "Running"] : ["live", "Live"],
          clock: null,
          banner: null,
        };
    }
  }

  /** Shows a banner in an element, or hides the element when there is none. */
  function showBanner(el, banner) {
    if (!banner) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.className = `phase-banner ${banner.kind}`;
    let title = el.querySelector("strong");
    let text = el.querySelector("span");
    if (!title || !text) {
      el.replaceChildren();
      title = el.appendChild(document.createElement("strong"));
      text = el.appendChild(document.createElement("span"));
    }
    if (title.textContent !== banner.title) title.textContent = banner.title;
    if (text.textContent !== banner.text) text.textContent = banner.text;
    // A way on, where the banner has one: to the final's page.
    let link = el.querySelector("a");
    if (!banner.link) {
      link?.remove();
    } else {
      if (!link) link = el.appendChild(document.createElement("a"));
      if (link.getAttribute("href") !== banner.link.href) link.href = banner.link.href;
      if (link.textContent !== banner.link.label) link.textContent = banner.link.label;
    }
  }

  /** The banner's looks, the same on every page that shows it. */
  const BANNER_CSS = `
    .phase-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: center;
      gap: 0.3rem 1.2rem;
      padding: 0.8rem 1.4rem;
      border-bottom: 1px solid #5a4410;
      background: #3d2c0a;
      color: #ffd573;
      text-align: center;
    }
    .phase-banner[hidden] {
      display: none;
    }
    .phase-banner strong {
      font-size: 1.5rem;
      letter-spacing: 0.02em;
      font-variant-numeric: tabular-nums;
    }
    .phase-banner span {
      font-size: 1rem;
      color: #f0dfb4;
    }
    .phase-banner.last-call {
      padding: 1.1rem 1.4rem;
      background: #4a2a08;
      border-bottom-color: #e69f00;
    }
    .phase-banner.last-call strong {
      font-size: 2.3rem;
      color: #ffe29a;
    }
    .phase-banner.frozen {
      background: #3b1c24;
      border-bottom-color: #e05263;
      color: #ff9ba7;
    }
    .phase-banner.frozen span {
      color: #f1c4ca;
    }
    .phase-banner a {
      padding: 0.25rem 0.9rem;
      border: 1px solid currentColor;
      border-radius: 999px;
      color: inherit;
      font-weight: 700;
      text-decoration: none;
    }
    .phase-banner a:hover {
      background: rgba(255, 255, 255, 0.12);
    }`;
  const style = document.createElement("style");
  style.textContent = BANNER_CSS;
  document.head.appendChild(style);

  globalThis.phaseView = phaseView;
  globalThis.showPhaseBanner = showBanner;
})();
