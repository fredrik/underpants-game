// The colour picker on the Your Team page: redraws the picture of the team's
// colours as they are picked, and marks the colours other teams wear. Without
// it the form still works: Preview shows the picked colours, and Wear these
// keeps them.

const form = document.querySelector("form.kit");
if (form) {
  const img = form.querySelector(".kit-preview");
  const status = form.querySelector(".kit-status");
  const warn = form.querySelector(".kit-taken");
  const preview = form.querySelector("button[formmethod]");
  const wear = form.querySelector("button:not([formmethod])");
  const taken = new Set((form.dataset.taken || "").split(" ").filter(Boolean));
  const names = (part) =>
    Object.fromEntries(
      [...form.querySelectorAll(`input[name="${part}"]`)].map((i) => [
        i.value,
        i.parentElement.title.toLowerCase(),
      ]),
    );
  const hatNames = names("hat");
  const tunicNames = names("tunic");
  preview.hidden = true;

  const update = () => {
    const data = new FormData(form);
    const hat = String(data.get("hat"));
    const tunic = String(data.get("tunic"));
    img.src = `/kit.png?hat=${encodeURIComponent(hat)}&tunic=${encodeURIComponent(tunic)}`;
    img.alt = `Your gnomes and burrow, with a ${hatNames[hat]} hat and a ${
      tunicNames[tunic]
    } tunic`;
    for (const input of form.querySelectorAll('input[name="hat"]')) {
      input.parentElement.classList.toggle("taken", taken.has(`${input.value}/${tunic}`));
    }
    for (const input of form.querySelectorAll('input[name="tunic"]')) {
      input.parentElement.classList.toggle("taken", taken.has(`${hat}/${input.value}`));
    }
    const clash = taken.has(`${hat}/${tunic}`);
    const worn = form.dataset.worn === `${hat}/${tunic}`;
    warn.hidden = !clash;
    wear.disabled = clash || worn;
    status.textContent = worn
      ? "What your gnomes wear in every game, and your burrow too."
      : "Not worn yet: press Wear these to keep them.";
  };
  form.addEventListener("change", update);
  update();
}
