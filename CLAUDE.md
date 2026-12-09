# Underpants Game

A turn-based game where clans of gnomes compete to haul underpants home, built for a bolagshack. Teams instruct AI agents to implement clans.

- `DESIGN.md` is the working design. Read it before proposing or building anything, and keep it up to date when the design changes.
- Everything runs on Deno and is written in TypeScript (engine, server, starter kit and terminal viewer), except the browser viewer, which is plain JavaScript and HTML.
- Use the game's own words: gnome, clan, burrow, stash, underpants. Nothing team-facing (starter kit, instruction file, slides) mentions other games.
- Underpants are always called "underpants". Never "pair", "pairs", "pants", "item", "loot" or any other word, in prose, code, comments, identifiers or UI text. "Underpants" is both singular and plural: "one underpants", "three underpants", not "a pair of underpants".

## Starter kit

`starter-kit/` is the only part of this repo the teams see. Everything else is behind the scenes.

- It is published as its own repo with `git subtree split --prefix=starter-kit -b starter-kit-export`, which builds a branch holding only that directory and its history. Push that branch to the public repo.
- The split carries the full message of every commit that touches `starter-kit/`. Commit kit changes on their own, with messages fit for the teams to read.
- Nothing in `starter-kit/` may depend on files outside it. The teams get that directory and nothing else.

## Worktrees

Always work in a worktree, never directly in the main checkout.

- Create it from the repo root with `git worktree add .worktrees/{branch} -b {branch} main`. Branch from local `main`, not `origin/main`: local `main` can be ahead of the GitHub remote.
- One worktree per task, and one per subagent when several run at once.

## Landing

Merging a feature branch into `main` is called landing it.

- Don't land a feature until Fredrik says it is finished. A completed task is not a finished feature: commit on the branch and leave the branch and its worktree in place.
- Rebase the branch on `main` before landing.
- A branch with one commit lands as a fast-forward, with no merge commit: `git merge --ff-only {branch}`.
- A branch with several commits lands with a merge commit: `git merge --no-ff {branch} -m "{title}"`. The title describes the feature. There is no body.
- After landing, remove the worktree and delete the branch.
