// Copy buttons: a `button[data-copy]` copies the text of the `[data-copy-text]`
// element next to it, and shows a tick for a moment once it has. The buttons
// start hidden, so a browser without the clipboard, or without scripts, shows
// no button that does nothing.

if (navigator.clipboard) {
  for (const button of document.querySelectorAll("button[data-copy]")) {
    const source = button.parentElement?.querySelector("[data-copy-text]");
    if (!source) continue;
    let reset = 0;
    const say = (text) => {
      button.title = text;
      button.setAttribute("aria-label", text);
    };
    button.hidden = false;
    button.addEventListener("click", async () => {
      clearTimeout(reset);
      try {
        await navigator.clipboard.writeText(source.textContent.trim());
        button.classList.add("copied");
        say("Copied");
      } catch {
        say("Not copied");
      }
      reset = setTimeout(() => {
        button.classList.remove("copied");
        say("Copy");
      }, 1500);
    });
  }
}
