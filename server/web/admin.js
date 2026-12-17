// Keeps the admin page current without anyone reloading it: the countdowns
// tick every second, and every two seconds the page is fetched again and its
// cards are swapped for the new ones. A card with a field being typed in is
// left alone, unless the event has moved to another phase and the card no
// longer applies.

function tick() {
  for (const el of document.querySelectorAll("[data-until]")) {
    const sec = Math.max(0, Math.ceil((Date.parse(el.dataset.until) - Date.now()) / 1000));
    const text = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    if (el.textContent !== text) el.textContent = text;
  }
}

async function refresh() {
  let res;
  try {
    res = await fetch("/admin", { headers: { accept: "text/html" }, cache: "no-store" });
  } catch {
    return; // The server is away for a moment: try again on the next turn.
  }
  if (res.status === 401 || res.status === 403) {
    // No longer let in: show what the server says now.
    location.reload();
    return;
  }
  // Anything else that is not the page, such as a proxy's error while the
  // server restarts: keep what is shown and try again on the next turn.
  if (!res.ok) return;
  const fresh = new DOMParser().parseFromString(await res.text(), "text/html");
  for (const id of ["status", "step", "teams"]) {
    const now = document.getElementById(id);
    const next = fresh.getElementById(id);
    if (!now || !next) {
      if (now || next) location.reload();
      continue;
    }
    // Left alone while someone is at it: a field being typed in, a box that
    // is ticked, or the folded-away part held open.
    const busy = (now.contains(document.activeElement) &&
      document.activeElement.tagName === "INPUT") ||
      now.querySelector("input:checked, details[open]") !== null;
    if (busy && now.dataset.key === next.dataset.key) continue;
    if (now.innerHTML !== next.innerHTML || now.dataset.key !== next.dataset.key) {
      now.replaceWith(document.importNode(next, true));
    }
  }
  tick();
}

if (document.getElementById("status")) {
  setInterval(tick, 250);
  setInterval(refresh, 2000);
}
