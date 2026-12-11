# Underpants Game starter kit

Everything a team needs to build a clan of gnomes and send it out to haul underpants home.

## Start here

`PROMPT.md` is the instruction file for your agent. It holds the rules, and how to upload a clan and read its results.

1. Pick a team name. It is what the ladder shows: 1 to 32 lowercase letters, digits, `-` or `_`.

2. Start your agent in this directory and tell it:

   > Read PROMPT.md and take charge of our clan. Our team is called my-team.

   If the organizer gave out a join code, tell the agent that too.

Then tell it what kind of clan you want, and watch the ladder.

The agent registers your team with the server and gets a token back. The token is the key to your team, and the server shows it only once. The agent keeps it in `team.env`, which stays out of git. Keep that file, and keep it to yourselves.

If the organizer gave you a team name and a token instead, put them in the terminal you start your agent from, and the agent skips registering:

```sh
export TEAM="my-team"
export TOKEN="my-secret-token"
```

## What is here

- `PROMPT.md`: the instruction file for your agent
- `docs/register-and-upload.md`: registering and uploading by hand, without an agent

The kit is still being put together. It will also hold:

- the engine, so you can play games locally
- reference clans to play against
- a starter clan to build on
