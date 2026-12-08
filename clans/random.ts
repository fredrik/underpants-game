// Random clan: every gnome picks a random direction. Never recruits.

import type { Clan, Dir } from "../engine/types.ts";

const DIRS: Dir[] = ["N", "E", "S", "W", "stay"];

const turn: Clan = (view) => ({
  moves: Object.fromEntries(
    view.gnomes.map((g) => [g.id, DIRS[Math.floor(Math.random() * DIRS.length)]]),
  ),
});

export default turn;
