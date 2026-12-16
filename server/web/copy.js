// Copy buttons: a `button[data-copy]` copies the text of the `[data-copy-text]`
// element next to it. The buttons start hidden, so a browser without the
// clipboard, or without scripts, shows no button that does nothing.

if (navigator.clipboard) {
  for (const button of document.querySelectorAll("button[data-copy]")) {
    const source = button.parentElement?.querySelector("[data-copy-text]");
    if (!source) continue;
    const label = button.textContent;
    let reset = 0;
    button.hidden = false;
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(source.textContent.trim());
        button.textContent = "Copied";
      } catch {
        button.textContent = "Not copied";
      }
      clearTimeout(reset);
      reset = setTimeout(() => (button.textContent = label), 1500);
    });
  }
}
