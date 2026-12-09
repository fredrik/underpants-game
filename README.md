# Underpants Game

![1. Collect underpants, 2. Your agent, 3. Profit!](assets/gnome-comic-strip.jpg)

A turn-based game where clans of gnomes compete to haul underpants home. Teams instruct AI agents to implement clans in TypeScript on Deno.

> Phase 1: Collect underpants. Phase 2: Your agent. Phase 3: Profit.

## Overview

- **4 clans per game** on a 48 × 48 symmetrical grid
- **300 turns per game**, 50 ms per turn cap (500 ms turn-1 warmup, 3 s total game bank)
- **Central brain:** each turn your clan receives visible game state (gnomes, stash, walls, underpants, enemy gnomes, burrows) and returns an action per gnome (move, stay, pickup, or drop) and whether to recruit
- **Winning:** the clan with the most pairs of underpants in its stash after 300 turns wins

## Docs

- [DESIGN.md](DESIGN.md) — full game rules, round structure, and architecture notes
- [CLAUDE.md](CLAUDE.md) — project conventions and worktree workflow
