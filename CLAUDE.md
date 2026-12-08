# Underpants Game

A turn-based game where clans of gnomes compete to haul underpants home, built for a bolagshack. Teams instruct AI agents to implement clans.

- `DESIGN.md` is the working design. Read it before proposing or building anything, and keep it up to date when the design changes.
- Everything is TypeScript on Deno: engine, server, starter kit and viewer.
- Use the game's own words: gnome, clan, burrow, stash, underpants. Nothing team-facing (starter kit, instruction file, slides) mentions other games.

## Worktrees

Always work in a worktree, never directly in the main checkout.

- Create it from the repo root with `git worktree add .worktrees/{branch} -b {branch} main`. There is no remote, so branch from local `main`.
- One worktree per task, and one per subagent when several run at once.
- When the work is done, merge the branch into `main`, then remove the worktree and delete the branch.
