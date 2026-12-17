// The big screen of the final, at /final: what a room watches on the projector.
//
// It asks `GET /final/state` every second for a `FinalView` (server/final.ts)
// and works out what to show from that view and the server's clock alone, so
// every screen in the room shows the same moment and a reloaded page picks the
// show up where it is. Six views, by state: before the final, the qualifier,
// the qualifier over, a grand final game being played, its result, and the
// results.
//
// `/final?rehearsal` runs the whole show with no server: final-rehearsal.js
// makes up a final and answers views from it, fed to the same code. It takes
// `clans` (2 to 24), `speed` and `at` (seconds into the show).

(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const REHEARSAL = params.has("rehearsal");
  const SCRIPT_SRC = document.currentScript ? document.currentScript.src : location.href;
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------------------
  // Small helpers

  function esc(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  }

  /** Points as people read them: 3, 2.5, 1.33. */
  function fmt(n) {
    if (n === null || n === undefined) return "–";
    const r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/0$/, "");
  }

  /** "1 point", "2.5 points". */
  function points(n) {
    return `<b>${fmt(n)}</b> ${n === 1 ? "point" : "points"}`;
  }

  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }

  const easeOut = (p) => 1 - Math.pow(1 - p, 3);

  /** Colours for a clan with no kit, and for a house clan. */
  const GREY = { hat: "#8a919e", tunic: "#4a505c", accent: "#b4bccb" };

  const CSS_COLOUR = /^#[0-9a-fA-F]{3,8}$|^[a-z]+$/;
  function kitStyle(kit) {
    const k = kit ?? GREY;
    const c = (x, d) => CSS_COLOUR.test(String(x)) ? x : d;
    return `--hat:${c(k.hat, GREY.hat)};--tunic:${c(k.tunic, GREY.tunic)};--accent:${
      c(k.accent, GREY.accent)
    }`;
  }

  /** A clan's kit as a badge: hat colour over tunic colour. */
  function badge(kit, cls = "") {
    return `<span class="kit ${cls}" style="${kitStyle(kit)}"></span>`;
  }

  /** A clan's kit as the server draws it, two gnomes and a burrow; a badge if that will not load. */
  function kitPicture(entrant, cls = "") {
    if (!entrant.kitIds) return badge(entrant.kit, `kit-big ${cls}`);
    const q = `hat=${encodeURIComponent(entrant.kitIds.hat)}&tunic=${
      encodeURIComponent(entrant.kitIds.tunic)
    }`;
    return `<img class="kitpic ${cls}" alt="" src="/kit.png?${q}" style="${
      kitStyle(entrant.kit)
    }">`;
  }

  // A kit picture that does not load becomes a badge, and missing sprites draw plainly.
  document.addEventListener("error", (e) => {
    const el = e.target;
    if (el instanceof HTMLImageElement && el.classList.contains("kitpic")) {
      const span = document.createElement("span");
      span.className = `kit kit-big ${[...el.classList].filter((c) => c !== "kitpic").join(" ")}`;
      span.setAttribute("style", el.getAttribute("style") ?? "");
      el.replaceWith(span);
    }
  }, true);
  const spriteCheck = new Image();
  spriteCheck.onerror = () => document.body.classList.add("no-sprites");
  spriteCheck.src = "/sprites/underpants.png";

  /** One underpants sprite (0 to 10), or the laundry basket (11). */
  function underpants(variant, cls = "") {
    const v = variant % 12;
    return `<span class="up ${cls}" style="--col:${v % 4};--row:${Math.floor(v / 4)}"></span>`;
  }

  // ---------------------------------------------------------------------------
  // The view and the server's clock

  /** What the feed last answered. */
  let view = null;
  /** The server's clock now, in milliseconds. */
  let clock = () => Date.now();
  let lastOk = 0;
  let rehearsal = null;

  function accept(v) {
    view = v;
    lastOk = Date.now();
    rebuildEntrants(v.entrants);
  }

  /** Asks the server for the view every second, and keeps its clock from the quickest answers. */
  function startLive() {
    const samples = [];
    let offset = 0;
    clock = () => Date.now() + offset;
    async function poll() {
      const t0 = Date.now();
      try {
        const res = await fetch("/final/state", { cache: "no-store" });
        if (res.ok) {
          const v = await res.json();
          const t1 = Date.now();
          samples.push({ rtt: t1 - t0, offset: Date.parse(v.now) - (t0 + t1) / 2 });
          if (samples.length > 15) samples.shift();
          offset = samples.reduce((a, b) => b.rtt < a.rtt ? b : a).offset;
          accept(v);
        }
      } catch {
        // The next poll tries again; the screen keeps what it has.
      }
      setTimeout(poll, Math.max(100, 1000 - (Date.now() - t0)));
    }
    poll();
  }

  function startRehearsal() {
    const speed = Math.max(0.1, Number(params.get("speed")) || 1);
    const script = document.createElement("script");
    script.src = new URL("final-rehearsal.js", SCRIPT_SRC).href;
    script.onload = () => {
      rehearsal = globalThis.FinalRehearsal.start({
        clans: Number(params.get("clans")) || 12,
        speed,
        at: Number(params.get("at")) || 0,
      });
      clock = rehearsal.now;
      const feed = () => accept(rehearsal.view());
      feed();
      setInterval(feed, 1000 / speed);
    };
    document.head.appendChild(script);
    $("rehearsal-mark").hidden = false;
    // In a rehearsal an error shows in the title, where a headless run sees it.
    globalThis.addEventListener("error", (e) => {
      document.title = `Error: ${e.message}`;
    });
  }

  // ---------------------------------------------------------------------------
  // The clans

  let entrantsKey = "";
  let byClan = new Map();

  function rebuildEntrants(entrants) {
    const key = entrants.map((e) => `${e.clan}:${e.name}:${e.team}:${e.seed}`).join("|");
    if (key === entrantsKey) return;
    entrantsKey = key;
    byClan = new Map(entrants.map((e) => [e.clan, e]));
  }

  /** A clan of the final by its id, or a stand-in if the view does not name it. */
  function ent(clan) {
    return byClan.get(clan) ??
      { clan, name: clan, slug: "", team: "", kit: null, kitIds: null, version: 0, seed: 999 };
  }

  /** The clans in seed order with nothing played, as a table. */
  function seedTable(entrants) {
    return [...entrants].sort((a, b) => a.seed - b.seed)
      .map((e, i) => ({ clan: e.clan, place: i + 1, games: 0, points: 0, stash: 0 }));
  }

  // ---------------------------------------------------------------------------
  // Effects: underpants flying from a game to a clan's row, points landing

  const fx = $("fx");

  function centre(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, ok: r.width > 0 };
  }

  /** Sends `count` underpants from one element to another. */
  function fly(from, to, count, delay = 0) {
    const a = centre(from), b = centre(to);
    if (!a.ok || !b.ok) return;
    for (let i = 0; i < count; i++) {
      const el = document.createElement("div");
      el.innerHTML = underpants(Math.floor(Math.random() * 11), "flyer");
      const sprite = el.firstElementChild;
      fx.appendChild(sprite);
      const jx = (Math.random() - 0.5) * 40, jy = (Math.random() - 0.5) * 30;
      const lift = -80 - Math.random() * 120;
      const mx = (a.x + b.x) / 2 + jx, my = Math.min(a.y, b.y) + lift;
      const spin = (Math.random() - 0.5) * 720;
      sprite.animate([
        {
          transform: `translate(${a.x + jx}px, ${a.y + jy}px) scale(0.6) rotate(0deg)`,
          opacity: 0,
        },
        {
          transform: `translate(${a.x + jx}px, ${a.y + jy}px) scale(1.1) rotate(0deg)`,
          opacity: 1,
          offset: 0.1,
        },
        {
          transform: `translate(${mx}px, ${my}px) scale(1) rotate(${spin / 2}deg)`,
          opacity: 1,
          offset: 0.5,
        },
        { transform: `translate(${b.x}px, ${b.y}px) scale(0.45) rotate(${spin}deg)`, opacity: 0.2 },
      ], {
        duration: 650 + Math.random() * 150,
        delay: delay + i * 55,
        easing: "ease-in",
        fill: "both",
      })
        .onfinish = () => sprite.remove();
    }
  }

  /** Shows "+3" rising from an element. */
  function floatPoints(to, text) {
    const b = centre(to);
    if (!b.ok) return;
    // Beside the number it lands on, not over it.
    b.x -= to.getBoundingClientRect().width * 0.9;
    const el = document.createElement("div");
    el.className = "float-points";
    el.textContent = text;
    fx.appendChild(el);
    el.animate([
      { transform: `translate(${b.x}px, ${b.y}px) translate(-50%, -50%) scale(0.6)`, opacity: 0 },
      {
        transform: `translate(${b.x}px, ${b.y - 10}px) translate(-50%, -50%) scale(1.25)`,
        opacity: 1,
        offset: 0.2,
      },
      {
        transform: `translate(${b.x}px, ${b.y - 46}px) translate(-50%, -50%) scale(1)`,
        opacity: 0,
      },
    ], { duration: 1300, easing: "ease-out", fill: "both" }).onfinish = () => el.remove();
  }

  /** Underpants drifting across an element, forever: the screen is never dead. */
  function fillStream(el, count, cls) {
    let html = "";
    for (let i = 0; i < count; i++) {
      const dur = 5 + Math.random() * 7;
      html += `<span class="${cls}" style="--y:${(Math.random() * 100).toFixed(1)}%;--d:${
        dur.toFixed(2)
      }s;--delay:${(-Math.random() * dur).toFixed(2)}s;--s:${
        (0.6 + Math.random() * 0.9).toFixed(2)
      }">${underpants(Math.floor(Math.random() * 11))}</span>`;
    }
    el.innerHTML = html;
  }

  // ---------------------------------------------------------------------------
  // A table of clans whose rows move to their places and whose numbers tick

  /** A number on the screen that ticks from what it showed to what it should show. */
  function ticker(el, decimals) {
    const t = { el, from: 0, to: null, t0: 0, text: "" };
    t.set = (to, instant) => {
      if (to === t.to) return;
      t.from = instant || t.to === null ? to : t.value();
      t.to = to;
      t.t0 = instant ? -1e9 : performance.now();
    };
    t.value = () => {
      if (t.to === null) return 0;
      const p = clamp01((performance.now() - t.t0) / 900);
      return t.from + (t.to - t.from) * easeOut(p);
    };
    t.tick = () => {
      if (t.to === null) return;
      const v = t.value();
      const text = decimals ? fmt(v) : String(Math.round(v));
      if (text !== t.text) {
        t.text = text;
        el.textContent = text;
      }
    };
    return t;
  }

  /**
   * A table of clans: a header and a row per clan, placed by position so that
   * a new order slides the rows. `cut` draws a line under that many rows.
   */
  function makeBoard(
    el,
    {
      cut = 0,
      cutLabel = "Through",
      maxRow = 80,
      games = true,
      narrow = false,
      gain = false,
      labels = {},
    } = {},
  ) {
    el.classList.add("board");
    el.classList.toggle("narrow", narrow);
    el.classList.toggle("no-games", !games);
    el.classList.toggle("with-gain", gain);
    el.innerHTML = `<div class="bhead">
        <span class="place">#</span><span class="kit-col"></span><span class="who">Clan</span>
        <span class="delta"></span>
        ${games ? `<span class="num">${labels.games ?? "Games"}</span>` : ""}
        <span class="num" title="Underpants">${
      narrow ? underpants(0) : labels.stash ?? "Underpants"
    }</span>
        ${gain ? `<span class="num gain">${labels.gain ?? "This wave"}</span>` : ""}
        <span class="num pts">${labels.points ?? "Points"}</span>
      </div><div class="bbody"><div class="cut" hidden>${
      cutLabel ? `<span>${cutLabel} &#9650;</span>` : ""
    }</div></div>`;
    const body = el.querySelector(".bbody");
    const cutEl = body.querySelector(".cut");
    const rows = new Map();
    let rh = 40, count = 0;

    function row(clan) {
      let r = rows.get(clan);
      if (r) return r;
      const e = ent(clan);
      const div = document.createElement("div");
      div.className = "row";
      div.dataset.clan = clan;
      div.setAttribute("style", kitStyle(e.kit));
      div.innerHTML = `<span class="place"></span>${badge(e.kit)}
        <span class="who"><span class="name">${esc(e.name)}</span><span class="team">${
        esc(e.team)
      }</span></span>
        <span class="delta"></span>
        ${games ? '<span class="num games"></span>' : ""}
        <span class="num stash"></span>${gain ? '<span class="num gain"></span>' : ""}
        <span class="num pts"></span>`;
      body.appendChild(div);
      r = {
        el: div,
        place: div.querySelector(".place"),
        delta: div.querySelector(".delta"),
        games: games ? ticker(div.querySelector(".games"), false) : null,
        stash: ticker(div.querySelector(".stash"), false),
        points: ticker(div.querySelector(".pts"), true),
        gain: gain ? div.querySelector(".gain") : null,
        gainText: "",
        pos: -1,
        placeText: "",
        deltaText: "",
      };
      rows.set(clan, r);
      return r;
    }

    function layout(n) {
      const avail = body.clientHeight || el.clientHeight - 40;
      const next = Math.max(24, Math.min(maxRow, Math.floor(avail / Math.max(n, 1))));
      if (next === rh && n === count) return;
      rh = next;
      count = n;
      body.style.setProperty("--rh", `${rh}px`);
      el.classList.toggle("tall", rh >= 56);
      for (const r of rows.values()) {
        if (r.pos >= 0) r.el.style.transform = `translateY(${r.pos * rh}px)`;
      }
      cutEl.hidden = !(cut > 0 && n > cut);
      cutEl.style.top = `${cut * rh}px`;
    }

    /**
     * Shows rows, top to bottom. Each is `{ clan, place, games, stash, points, delta }`.
     * `instant` skips the ticking and the sliding.
     */
    function update(list, instant) {
      layout(list.length);
      const seen = new Set();
      list.forEach((line, pos) => {
        seen.add(line.clan);
        const r = row(line.clan);
        if (r.pos !== pos) {
          if (instant || r.pos < 0) {
            r.el.classList.add("still");
            r.el.style.transform = `translateY(${pos * rh}px)`;
            void r.el.offsetWidth;
            r.el.classList.remove("still");
          } else {
            r.el.style.transform = `translateY(${pos * rh}px)`;
          }
          r.pos = pos;
        }
        const placeText = String(line.place);
        if (placeText !== r.placeText) r.place.textContent = r.placeText = placeText;
        const d = line.delta ?? 0;
        const deltaText = d > 0 ? `▲${d}` : d < 0 ? `▼${-d}` : "";
        if (deltaText !== r.deltaText) {
          r.deltaText = deltaText;
          r.delta.textContent = deltaText;
          r.delta.className = `delta ${d > 0 ? "gain" : d < 0 ? "loss" : ""}`;
        }
        r.el.classList.toggle("top", line.place <= cut);
        if (r.gain) {
          // What the clan has taken in this wave so far. It stays on the row,
          // and jumps each time a game adds to it.
          const g = line.gain;
          const gainText = g === null || g === undefined ? "" : `+${fmt(g)}`;
          if (gainText !== r.gainText) {
            r.gainText = gainText;
            r.gain.textContent = gainText;
            if (!instant && gainText !== "") {
              r.gain.classList.remove("bump");
              void r.gain.offsetWidth;
              r.gain.classList.add("bump");
            }
          }
        }
        r.games?.set(line.games, instant);
        r.stash.set(line.stash, instant);
        r.points.set(line.points, instant);
      });
      for (const [clan, r] of rows) {
        if (!seen.has(clan)) {
          r.el.remove();
          rows.delete(clan);
        }
      }
    }

    function tick() {
      for (const r of rows.values()) {
        r.games?.tick();
        r.stash.tick();
        r.points.tick();
      }
    }

    /** Lights a clan's row up, as points land on it. */
    function hit(clan) {
      const r = rows.get(clan);
      if (!r) return;
      r.el.classList.remove("hit");
      void r.el.offsetWidth;
      r.el.classList.add("hit");
    }

    function target(clan) {
      return rows.get(clan)?.el.querySelector(".pts") ?? null;
    }

    function relayout() {
      count = -1;
      layout(rows.size);
    }

    return { update, tick, hit, target, relayout };
  }

  // ---------------------------------------------------------------------------
  // View 1: before the final

  let beforeKey = null;

  function renderBefore(v) {
    const entrants = v ? [...v.entrants].sort((a, b) => a.seed - b.seed) : [];
    const key = v ? `${v.phase}|${entrantsKey}` : "waiting";
    if (key === beforeKey) return;
    beforeKey = key;
    let line;
    if (!v) line = "Connecting to the server&hellip;";
    else if (v.phase === "frozen") {
      line = "The burrows are sealed. The final starts soon.";
    } else if (v.phase === "final" || v.phase === "results") line = "The final starts now.";
    else line = "The final comes after the rounds.";
    $("before-line").innerHTML = line;
    const n = entrants.length;
    const cols = n <= 4 ? Math.max(n, 1) : n <= 10 ? 2 : 3;
    const grid = $("lineup");
    grid.style.setProperty("--cols", String(cols));
    grid.classList.toggle("three", cols >= 3);
    grid.classList.toggle("dense", n > 15);
    $("s-before").classList.toggle("dense", n > 15);
    grid.innerHTML = n === 0
      ? '<p class="muted">No clans yet.</p>'
      : entrants.map((e, i) =>
        `<div class="entrant" style="${kitStyle(e.kit)};--i:${i}">
          <span class="seed">${e.seed}</span>
          ${kitPicture(e)}
          <span class="who"><span class="name">${esc(e.name)}</span><span class="team">${
          esc(e.team)
        }</span></span>
        </div>`
      ).join("");
    $("lineup-title").textContent = n === 0
      ? ""
      : v.phase === "frozen"
      ? `The line-up: ${n} clans, in seed order`
      : `The clans as they stand: ${n}, in rankings order`;
  }

  // ---------------------------------------------------------------------------
  // View 2: the qualifier

  /** Card timing within a wave, as parts of `waveMs`. */
  const CARDS_FROM = 0.03, CARDS_SPAN = 0.57, SETTLE_AT = 0.75;
  /** How long a card's stashes count up, and how long the underpants fly. */
  const COUNT_MS = 900, FLY_MS = 700;

  const qual = {
    board: null,
    cards: new Map(),
    wave: null,
    fired: new Set(),
    applied: new Set(),
    instant: true,
  };

  function gameTimes(showFrom, W, G, j) {
    const cardAt = showFrom + W * CARDS_FROM + j * (W * CARDS_SPAN / Math.max(G, 1));
    return { cardAt, landAt: cardAt + COUNT_MS, applyAt: cardAt + COUNT_MS + FLY_MS };
  }

  function makeCard(game) {
    const div = document.createElement("div");
    div.className = "gcard";
    div.innerHTML = `<div class="ghead">Game ${esc(game.game)}</div>` +
      game.seats.map((s) => {
        const e = s.house ? null : ent(s.clan);
        const kit = s.house ? null : e.kit;
        return `<div class="gseat ${s.house ? "house" : ""}" style="${kitStyle(kit)}">
          ${badge(kit)}
          <span class="nm">${esc(s.house ? s.name : e.name)}${
          s.house ? ' <span class="tag">house</span>' : ""
        }</span>
          <span class="st">0</span>
          <span class="pt">${s.points === null ? "" : `+${fmt(s.points)}`}</span>
        </div>`;
      }).join("");
    return {
      el: div,
      game,
      stashEls: [...div.querySelectorAll(".st")],
      seatEls: [...div.querySelectorAll(".gseat")],
    };
  }

  function renderQualifier(v, now) {
    const f = v.final, q = f.qualifier, W = q.waveMs;
    if (!qual.board) qual.board = makeBoard($("q-board"), { cut: 4, maxRow: 72, gain: true });
    const shown = q.shown;
    let cur = shown.length - 1;
    while (cur >= 0 && Date.parse(shown[cur].showFrom) > now) cur--;
    const n = v.entrants.length;
    const G = shown[0]?.games.length ?? Math.max(n, 4);
    const total = q.waves * G;
    const prev = cur > 0 ? shown[cur - 1].standings : seedTable(v.entrants);
    const feed = $("q-feed");

    // A new wave: the last one's cards go.
    if (qual.wave !== cur) {
      qual.wave = cur;
      for (const c of qual.cards.values()) {
        c.el.classList.add("gone");
        setTimeout(() => c.el.remove(), 700);
      }
      qual.cards.clear();
    }

    let list, played = 0, status, label, busy = false, holding = false, fill = 0;
    if (cur < 0) {
      list = prev.map((s) => ({ ...s, delta: 0, gain: null }));
      label = `Wave 1 of ${q.waves}`;
      status = "Wave 1 is being played";
      busy = true;
    } else {
      const w = shown[cur];
      const t0 = Date.parse(w.showFrom);
      const el = now - t0;
      fill = clamp01(el / W);
      const values = new Map(prev.map((s) => [s.clan, { ...s }]));
      let inCount = 0;
      w.games.forEach((g, j) => {
        const { cardAt, landAt, applyAt } = gameTimes(t0, W, w.games.length, j);
        if (now >= cardAt) {
          inCount++;
          let card = qual.cards.get(g.id);
          if (!card) {
            card = makeCard(g);
            qual.cards.set(g.id, card);
            if (now - cardAt > 600) card.el.classList.add("still");
            feed.prepend(card.el);
          }
          const p = clamp01((now - cardAt) / COUNT_MS);
          g.seats.forEach((s, k) => {
            const text = String(Math.round((s.stash ?? 0) * easeOut(p)));
            if (card.stashEls[k].textContent !== text) card.stashEls[k].textContent = text;
          });
          card.el.classList.toggle("done", p >= 1);
        }
        const flyKey = `${g.id}:fly`;
        if (now >= landAt && !qual.fired.has(flyKey)) {
          qual.fired.add(flyKey);
          const card = qual.cards.get(g.id);
          if (card && now - landAt < 700 && !qual.instant) {
            g.seats.forEach((s, k) => {
              if (s.house) return;
              const to = qual.board.target(s.clan);
              if (to) fly(card.seatEls[k], to, Math.min(5, 1 + Math.floor((s.stash ?? 0) / 3)));
            });
          }
        }
        if (now >= applyAt) {
          played++;
          for (const s of g.seats) {
            const row = s.house ? undefined : values.get(s.clan);
            if (!row) continue;
            row.games++;
            row.stash += s.stash ?? 0;
            row.points += s.points ?? 0;
          }
          if (!qual.applied.has(g.id)) {
            qual.applied.add(g.id);
            if (now - applyAt < 700 && !qual.instant) {
              // The row lights up, and its "this wave" figure jumps: that
              // figure stays, where a "+3" flying past was gone too soon.
              for (const s of g.seats) {
                if (!s.house) qual.board.hit(s.clan);
              }
            }
          }
        }
      });
      // Only the newest cards stay; older ones slide away.
      const room = Math.max(2, Math.floor(feed.clientHeight / cardHeight()));
      [...qual.cards.values()].slice(0, -room).forEach((c) => {
        if (!c.el.classList.contains("gone")) {
          c.el.classList.add("gone");
          setTimeout(() => c.el.remove(), 700);
        }
      });
      for (let k = 0; k < cur; k++) played += shown[k].games.length;
      const settled = el >= W * SETTLE_AT;
      const had = new Map(prev.map((s) => [s.clan, s]));
      // A clan's gain shows once its first game of the wave has landed.
      const gained = (s) => {
        const before = had.get(s.clan);
        return before && s.games > before.games ? s.points - before.points : null;
      };
      if (settled) {
        list = w.standings.map((s) => ({
          ...s,
          delta: (had.get(s.clan)?.place ?? s.place) - s.place,
          gain: gained(s),
        }));
      } else {
        list = prev.map((s) => {
          const live = values.get(s.clan);
          return { ...live, place: s.place, delta: 0, gain: gained(live) };
        });
      }
      const next = cur + 1;
      if (el >= W && next < q.waves && shown.length <= next) {
        holding = true;
        busy = true;
        label = `Wave ${next + 1} of ${q.waves}`;
        status = `Wave ${next + 1} is being played`;
      } else if (!settled) {
        label = `Wave ${w.wave} of ${q.waves}`;
        status = inCount < w.games.length
          ? `Games coming in: ${inCount} of ${w.games.length}`
          : "The underpants are counted";
        busy = inCount < w.games.length;
      } else {
        label = `Wave ${w.wave} of ${q.waves}`;
        status = w.wave >= q.waves
          ? "Every wave is in"
          : `Wave ${w.wave} is in. Wave ${w.wave + 1} comes next.`;
      }
    }

    qual.board.update(list, qual.instant);
    qual.board.tick();
    qual.instant = false;

    setText("q-wave", label);
    setText("q-status", status);
    setText("q-games", `${played} of ${total}`);
    const panel = $("q-panel");
    panel.classList.toggle("busy", busy);
    panel.classList.toggle("holding", holding || cur < 0);
    const segs = $("q-progress");
    if (segs.childElementCount !== q.waves) {
      segs.innerHTML = Array.from({ length: q.waves }, () => "<span><i></i></span>").join("");
    }
    [...segs.children].forEach((s, k) => {
      const p = k < cur ? 1 : k === cur ? fill : 0;
      s.firstElementChild.style.width = `${(p * 100).toFixed(1)}%`;
      s.classList.toggle("waiting", (holding && k === cur + 1) || (cur < 0 && k === 0));
    });
  }

  let cardH = 0;
  function cardHeight() {
    if (!cardH) {
      const c = $("q-feed").querySelector(".gcard:not(.gone)");
      if (c) cardH = c.getBoundingClientRect().height + 12;
    }
    return cardH || 200;
  }

  function setText(id, text) {
    const el = $(id);
    if (el.textContent !== text) el.textContent = text;
  }

  // ---------------------------------------------------------------------------
  // View 3: the qualifier is over

  let throughKey = null;

  function renderThrough(v) {
    const q = v.final.qualifier;
    const last = q.shown[q.shown.length - 1];
    const table = last ? last.standings : seedTable(v.entrants);
    const through = q.through ?? table.slice(0, 4).map((s) => s.clan);
    const key = `${through.join()}|${entrantsKey}|${table.map((s) => s.clan).join()}`;
    if (key === throughKey) return;
    throughKey = key;
    const all = table.length <= through.length;
    setText(
      "through-sub",
      all
        ? `All ${through.length} clans go through: the qualifier cuts the field down to four, and there were no more than that.`
        : `The best ${through.length} of ${table.length} clans in the qualifier, with their points over its ${q.waves} waves`,
    );
    const byId = new Map(table.map((s) => [s.clan, s]));
    $("through-cards").innerHTML = through.map((clan, i) => {
      const e = ent(clan), s = byId.get(clan);
      return `<div class="finalist" style="${kitStyle(e.kit)};--i:${i}">
        <span class="fplace">${i + 1}</span>
        ${kitPicture(e)}
        <span class="name">${esc(e.name)}</span>
        <span class="team">${esc(e.team)}</span>
        <span class="fpts">${points(s?.points ?? 0)}</span>
        <span class="fstash">${s?.stash ?? 0} underpants in ${s?.games ?? 0} games</span>
      </div>`;
    }).join("");
    const rest = table.filter((s) => !through.includes(s.clan));
    const restEl = $("through-rest");
    restEl.hidden = rest.length === 0;
    const cols = rest.length > 14 ? 3 : rest.length > 5 ? 2 : 1;
    restEl.style.setProperty("--cols", String(cols));
    restEl.classList.toggle("crowded", cols >= 3);
    restEl.style.setProperty("--rows", String(Math.max(1, Math.ceil(rest.length / cols))));
    $("through-rest-list").innerHTML = rest.map((s) => {
      const e = ent(s.clan);
      return `<div class="mini" style="${kitStyle(e.kit)}">
        <span class="place">${s.place}</span>${badge(e.kit)}
        <span class="who"><span class="name">${esc(e.name)}</span><span class="team">${
        esc(e.team)
      }</span></span>
        <span class="num">${points(s.points)}</span>
      </div>`;
    }).join("");
  }

  // ---------------------------------------------------------------------------
  // Views 4 and 5: a grand final game, and its result

  const grand = {
    playBoard: null,
    resultBoard: null,
    playKey: null,
    resultKey: null,
    iframe: null,
  };

  /** The finalists' table over some grand final games, as server/final.ts works it out. */
  function grandTable(finalists, games) {
    const rows = new Map(
      finalists.map((clan, i) => [clan, { clan, seed: i + 1, games: 0, points: 0, stash: 0 }]),
    );
    for (const g of games) {
      for (const s of g.seats) {
        const r = s.house ? undefined : rows.get(s.clan);
        if (!r) continue;
        r.games++;
        r.points += s.points ?? 0;
        r.stash += s.stash ?? 0;
      }
    }
    return [...rows.values()]
      .sort((a, b) => b.points - a.points || b.stash - a.stash || a.seed - b.seed)
      .map((r, i) => ({ ...r, place: i + 1, points: Math.round(r.points * 100) / 100 }));
  }

  function renderPlay(v) {
    const g = v.final.grand;
    const game = g.games[g.games.length - 1];
    if (!grand.playBoard) {
      // No games column: beside the game there is room for the names or for it, not both.
      grand.playBoard = makeBoard($("play-board"), { maxRow: 84, narrow: true, games: false });
    }
    if (grand.playKey !== game.id) {
      grand.playKey = game.id;
      setText("play-title", `Game ${game.n} of ${g.total}`);
      const stage = $("play-stage");
      if (REHEARSAL) {
        stage.innerHTML = `<div class="standin">
            <div class="standin-stream"></div>
            <strong>Rehearsal: no game here</strong>
            <span>On the day, grand final game ${game.n} plays here in the game viewer, from ${
          esc(game.viewer)
        }</span>
          </div>`;
        fillStream(stage.querySelector(".standin-stream"), 18, "drift");
      } else {
        stage.innerHTML = "";
        const iframe = document.createElement("iframe");
        // `?screen`: the viewer with the map as large as it goes and nothing to press.
        iframe.src = `${game.viewer}?screen`;
        iframe.title = `Grand final game ${game.n}`;
        iframe.allow = "autoplay; fullscreen";
        stage.appendChild(iframe);
      }
      grand.playBoard.update(g.standings.map((s) => ({ ...s, delta: 0 })), true);
    }
    grand.playBoard.update(g.standings.map((s) => ({ ...s, delta: 0 })), false);
    grand.playBoard.tick();
    setText(
      "play-sub",
      game.n === 1
        ? "The four finalists. Points over the four games decide places one to four."
        : `Points after ${game.n - 1} of ${g.total} games`,
    );
  }

  /** Leaves the game viewer once its game is no longer the one being played. */
  function leavePlay() {
    if (grand.playKey === null) return;
    grand.playKey = null;
    setTimeout(() => {
      if (grand.playKey === null) $("play-stage").innerHTML = "";
    }, 1200);
  }

  const RESULT_COUNT_MS = 1800, RESULT_MOVE_AT = 2800;

  function renderResult(v, now) {
    const g = v.final.grand;
    const game = g.games[g.games.length - 1];
    const at = Date.parse(game.revealedAt);
    if (!grand.resultBoard) {
      grand.resultBoard = makeBoard($("result-board"), { maxRow: 96, narrow: true });
    }
    if (grand.resultKey !== game.id) {
      grand.resultKey = game.id;
      // Underpants fly only for a result that is being shown now, not one loaded late.
      grand.resultFired = now - at > RESULT_COUNT_MS - 200;
      setText("result-title", `Grand final: game ${game.n} of ${g.total}`);
      const ranked = game.seats.map((s, i) => ({ s, i }))
        .sort((a, b) =>
          (b.s.points ?? 0) - (a.s.points ?? 0) || (b.s.stash ?? 0) - (a.s.stash ?? 0)
        );
      $("result-card").innerHTML = ranked.map(({ s, i }) => {
        const e = s.house ? null : ent(s.clan);
        return `<div class="rseat ${s.house ? "house" : ""}" style="${
          kitStyle(s.house ? null : e.kit)
        }">
          ${badge(s.house ? null : e.kit, "kit-mid")}
          <span class="who"><span class="name">${
          esc(s.house ? s.name : e.name)
        }</span><span class="team">Seat ${i + 1} &middot; ${
          s.house ? "house clan" : esc(e.team)
        }</span></span>
          <span class="rst" data-stash="${s.stash ?? 0}">0</span>
          <span class="rpt">+${fmt(s.points)}</span>
        </div>`;
      }).join("");
      setText(
        "result-next",
        game.n < g.total ? `Game ${game.n + 1} of ${g.total} comes next` : "The results come next",
      );
    }
    const p = clamp01((now - at) / RESULT_COUNT_MS);
    const card = $("result-card");
    card.querySelectorAll(".rst").forEach((el) => {
      const text = String(Math.round(Number(el.dataset.stash) * easeOut(p)));
      if (el.textContent !== text) el.textContent = text;
    });
    card.classList.toggle("done", p >= 1);
    const before = grandTable(
      g.finalists,
      g.games.filter((x) => x.revealedAt !== null && x.id !== game.id),
    );
    const moved = now >= at + RESULT_MOVE_AT;
    const prevPlace = new Map(before.map((s) => [s.clan, s.place]));
    const list = moved
      ? g.standings.map((s) => ({ ...s, delta: (prevPlace.get(s.clan) ?? s.place) - s.place }))
      : before.map((s) => ({ ...s, delta: 0 }));
    grand.resultBoard.update(list, false);
    if (!grand.resultFired && now >= at + RESULT_COUNT_MS) {
      grand.resultFired = true;
      card.querySelectorAll(".rseat").forEach((el, k) => {
        const seatsByRank = [...game.seats].sort((a, b) =>
          (b.points ?? 0) - (a.points ?? 0) || (b.stash ?? 0) - (a.stash ?? 0)
        );
        const s = seatsByRank[k];
        if (!s || s.house) return;
        const to = grand.resultBoard.target(s.clan);
        if (to) {
          fly(el, to, Math.min(6, 1 + Math.floor((s.stash ?? 0) / 3)));
          setTimeout(() => {
            grand.resultBoard.hit(s.clan);
            floatPoints(to, `+${fmt(s.points)}`);
          }, 800);
        }
      });
    }
    grand.resultBoard.tick();
  }

  // ---------------------------------------------------------------------------
  // View 6: the results

  const res = { key: null, seenAt: null, board: null };

  function renderResults(v, now) {
    const results = v.final.results;
    const key = `${results.map((r) => `${r.clan}:${r.place}`).join()}|${entrantsKey}`;
    // From when the results were shown, so a reloaded page does not start the
    // podium over. A view without the time counts from when the page saw them.
    if (res.seenAt === null) {
      const shownAt = Date.parse(v.final.resultsAt ?? "");
      res.seenAt = Number.isFinite(shownAt) ? shownAt : now;
    }
    if (key !== res.key) {
      res.key = key;
      const top = results.filter((r) => r.place <= 4).sort((a, b) => a.place - b.place);
      const order = [top[1], top[0], top[2]].filter(Boolean);
      const step = (r) => {
        const e = ent(r.clan);
        return `<div class="step p${r.place}" style="${kitStyle(e.kit)}">
          <div class="crest">
            ${kitPicture(e)}
            <span class="name">${esc(e.name)}</span>
            <span class="team">${esc(e.team)}</span>
            <span class="spts">${points(r.points)} &middot; ${r.stash} underpants</span>
          </div>
          <div class="block"><span>${r.place}</span></div>
        </div>`;
      };
      $("podium-steps").innerHTML = order.map(step).join("");
      const fourth = top[3];
      $("podium-fourth").innerHTML = fourth
        ? (() => {
          const e = ent(fourth.clan);
          return `<div class="fourth" style="${kitStyle(e.kit)}"><span class="fplace">4</span>${
            badge(e.kit, "kit-mid")
          }<span class="who"><span class="name">${esc(e.name)}</span><span class="team">${
            esc(e.team)
          }</span></span><span class="num">${points(fourth.points)}</span></div>`;
        })()
        : "";
      if (!res.board) {
        res.board = makeBoard($("results-board"), {
          cut: 4,
          // No label on the line: in this narrower table it sat on the names.
          cutLabel: "",
          maxRow: 64,
          games: false,
        });
      }
      res.board.update(
        [...results].sort((a, b) => a.place - b.place).map((r) => ({ ...r, games: 0, delta: 0 })),
        true,
      );
      const grandClans = new Set(
        results.filter((r) => r.from === "grand-final").map((r) => r.clan),
      );
      markGrand(grandClans);
      // The grand final's games can be watched again, each in a tab of its own.
      const played = v.final.grand?.games ?? [];
      $("results-games").innerHTML = played.length === 0 || REHEARSAL
        ? ""
        : `<span>Watch the grand final again:</span>${
          played.map((g) =>
            `<a href="${esc(g.viewer)}" target="_blank" rel="noopener">Game ${esc(g.n)}</a>`
          ).join("")
        }`;
      setText(
        "results-note",
        grandClans.size
          ? `Places 1 to ${grandClans.size} by the grand final's points; from ${
            grandClans.size + 1
          } down by the qualifier's`
          : "",
      );
    }
    $("s-results").classList.toggle("with-table", now - res.seenAt > 10_000);
    res.board.tick();
  }

  function markGrand(clans) {
    const board = $("results-board");
    board.querySelectorAll(".row").forEach((row) => {
      row.classList.toggle("gf", clans.has(row.dataset.clan));
    });
  }

  // ---------------------------------------------------------------------------
  // Which view shows, and the frame loop

  /** Which of the six views the view and the clock call for. */
  function decide(v, now) {
    const f = v?.final;
    if (!f) return "before";
    if (f.results) return "results";
    const g = f.grand;
    if (g && g.games.length > 0) {
      return g.games[g.games.length - 1].revealedAt === null ? "play" : "result";
    }
    const q = f.qualifier;
    const over = q.overAt !== null && now >= Date.parse(q.overAt) && q.through !== null;
    return g || over ? "through" : "qual";
  }

  const SCREENS = {
    before: "s-before",
    qual: "s-qual",
    through: "s-through",
    play: "s-play",
    result: "s-result",
    results: "s-results",
  };
  let current = null;

  function pill(screen, v) {
    const f = v?.final;
    switch (screen) {
      case "before":
        return !v ? "Connecting" : v.phase === "frozen" ? "Burrows sealed" : "Before the final";
      case "qual":
        return "The qualifier";
      case "through":
        return "The qualifier is over";
      case "play":
      case "result": {
        const g = f.grand;
        return `Grand final · game ${g.games[g.games.length - 1].n} of ${g.total}`;
      }
      default:
        return "Results";
    }
  }

  function show(screen) {
    if (screen === current) return;
    if (current === "play") leavePlay();
    if (screen === "qual") qual.instant = true;
    current = screen;
    for (const [name, id] of Object.entries(SCREENS)) {
      $(id).classList.toggle("on", name === screen);
    }
    document.body.dataset.screen = screen;
    // The three parts of the final, with the one on the screen lit.
    // Between the qualifier and the grand final, the one is done and the other comes next.
    const between = screen === "through";
    const part = { qual: 0, through: 1, play: 1, result: 1, results: 2 }[screen] ?? -1;
    [...$("stages").children].forEach((li, i) => {
      li.classList.toggle("now", i === part && !between);
      li.classList.toggle("done", i < part);
      li.classList.toggle("next", i === part && between);
    });
  }

  let lastFrame = 0;
  function frame() {
    lastFrame = performance.now();
    const now = clock();
    const screen = decide(view, now);
    show(screen);
    setText("state-pill", pill(screen, view));
    if (screen === "before") renderBefore(view);
    else if (screen === "qual") renderQualifier(view, now);
    else if (screen === "through") renderThrough(view);
    else if (screen === "play") renderPlay(view);
    else if (screen === "result") renderResult(view, now);
    else renderResults(view, now);
    const lost = !REHEARSAL && lastOk > 0 && Date.now() - lastOk > 5000;
    $("offline").hidden = !lost;
    if (rehearsal) {
      setText(
        "rehearsal-time",
        `${Math.floor(rehearsal.seconds())} s · ${rehearsal.clans} clans`,
      );
    }
  }

  function loop() {
    try {
      frame();
    } finally {
      requestAnimationFrame(loop);
    }
  }

  fillStream($("q-stream"), 26, "drift");
  fillStream($("rain"), 40, "fall");
  addEventListener("resize", () => {
    cardH = 0;
    for (const b of [qual.board, grand.playBoard, grand.resultBoard, res.board]) b?.relayout();
  });

  if (REHEARSAL) startRehearsal();
  else startLive();
  requestAnimationFrame(loop);
  // Headless and hidden tabs may not run animation frames: keep the screen current anyway.
  setInterval(() => {
    if (performance.now() - lastFrame > 200) frame();
  }, 250);
})();
