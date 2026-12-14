# Underpants Game

A turn-based game where clans of gnomes compete to haul underpants home, built for a bolagshack. Teams instruct AI agents to implement clans.

- `DESIGN.md` is the working design. Read it before proposing or building anything, and keep it up to date when the design changes.
- Everything runs on Deno and is written in TypeScript (engine, server, starter kit and terminal viewer), except the browser viewer, which is plain JavaScript and HTML.
- Use the game's own words: gnome, clan, burrow, stash, underpants. Nothing team-facing (starter kit, instruction file, slides) mentions other games.
- Underpants are always called "underpants". Never "pair", "pairs", "pants", "item", "loot" or any other word, in prose, code, comments, identifiers or UI text. "Underpants" is both singular and plural: "one underpants", "three underpants", not "a pair of underpants".

## Starter kit

The starter kit is the only thing the teams get. Everything in this repo is behind the scenes.

- **Its own repo:** the kit is `git@github.com:knowit-solutions-cocreate/underpants-game-starter-kit.git`, checked out at `~/code/knowit/underpants-game-starter-kit`. Clone it there if it is missing. Edit the kit there. `starter-kit/` in this repo holds only a pointer to it: never add kit files there.
- **What it holds:** `README.md` for the team, `AGENTS.md` for the team's agent (the rules, the API and how to guide the team), and `clan.ts`, the starter clan. The team gets no script for what to say to the agent.
- **The kit's `clan.ts`:** it is `clans/starter.ts` with the type import replaced by the types themselves, and nothing else changed. Those types are what a clan gets and returns, `State` and `Orders` and what they are built from in `engine/types.ts`, and the kit's `clan.ts` is the only place the teams get them. When the starter clan or those types change, change the kit's copy the same way, and run `deno check clan.ts` in the kit.
- **Keep the two in step:** a change here that alters what the teams or their agents are told goes with a change to the kit, in the same task. That covers rules, numbers, endpoints, answers and status codes, the state and orders types, the feedback, the archive and the web pages. Before finishing a task here, check the kit against the change.
- **And the other way:** when the kit changes, check that the welcome page, the about page and `docs/server.md` still agree with it.
- **Commit messages:** the teams clone the kit, so they can read its history. Write its commit messages for them.
- **No way back:** nothing in the kit may depend on this repo. The teams get the kit and nothing else.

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
