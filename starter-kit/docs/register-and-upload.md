# How to Register and Upload Your Clan

A quick guide to getting your team on the server, uploading your clan, and reading results.

Set your server address and the team name you want once in your terminal:

```sh
export SERVER="http://127.0.0.1:8080"
export TEAM="my-team"
```

---

## 1. Register your team

> **Skip this step** if the organizer already gave you a team name and token. Set `TOKEN` to that token instead.

Send the server your team name:

```sh
curl -s -X POST "$SERVER/api/teams" \
  -H "Content-Type: application/json" \
  -d "{\"name\": \"$TEAM\"}" | jq
```

The reply holds your token:

```json
{
  "team": "my-team",
  "token": "0dae785034101c908906e3618a2491a4",
  "activeVersion": 0,
  "activeFromRound": 1
}
```

Keep it. Every other command in this guide needs it:

```sh
export TOKEN="0dae785034101c908906e3618a2491a4"
```

- **The token is shown once.** The server cannot show it again. Save it somewhere that outlasts your terminal, and out of anything you share. If it is lost, ask the organizer for a new one.
- Team names must be 1–32 characters using lowercase letters, digits, `-`, or `_`, starting with a letter or digit. Names starting with `house-` are reserved.
- **`409 Conflict`:** the name is taken. Pick another.
- **`403 Forbidden`:** the server wants a join code, is full, or does not let teams register themselves. The reply says which. If the organizer gave out a join code, send it along: `{"name": "my-team", "code": "the-join-code"}`.
- **`423 Locked`:** registration is closed for the final.
- Your team starts immediately with the starter clan (`v0`), so you are live on the ladder from the very next round.

---

## 2. Write your clan as one TypeScript file

A clan is a **single self-contained `.ts` file** with a default export function that takes the turn's `state` and returns `orders`:

```ts
import type { Action, Orders, State } from "./engine/types.ts";

export default function (state: State): Orders {
  const actions: Record<number, Action> = {};
  for (const g of state.gnomes) {
    actions[g.id] = "stay"; // "north" | "east" | "south" | "west" | "stay" | "pickup" | "drop"
  }
  return { actions, recruit: false };
}
```

A few things to keep in mind:

- `import type` statements are stripped at runtime and are fine to keep.
- Value imports from other local files or the network are blocked in the sandbox — put all your code in one file.
- Check `state.carryCap` and each gnome's `carried` count to know how many underpants a gnome can haul at once.

---

## 3. Check and upload your clan

### Optional: dry-run check (does not activate)

```sh
curl -s -X POST "$SERVER/api/clan/check" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @clan.ts | jq
```

### Upload and activate

```sh
curl -s -X PUT "$SERVER/api/clan" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @clan.ts | jq
```

What happens on upload:

- The server runs a **sandboxed turn-1 preflight check** right away (~300 ms).
- **`200 OK`:** Your clan passed, gets the next version number (`v1`, `v2`, …), and the response tells you `activeFromRound` — the exact round it enters.
- **`422 Unprocessable Entity`:** Your clan failed to load, threw, timed out, or returned invalid orders. The response includes the error and a `hint` — and **your previous working clan stays active** so a broken upload never ruins your next round.
- **`423 Locked`:** Submissions are frozen for the final.

---

## 4. Check your status, ladder, and feedback

```sh
# Your active version, upload history, and latest round summary
curl -s "$SERVER/api/me" -H "Authorization: Bearer $TOKEN" | jq

# Rolling 5-round ladder and countdown to the next round
curl -s "$SERVER/api/ladder" | jq

# Your feedback from the latest round: points, rank, stash, and your own errors
# (timeouts, crashes, invalid orders, with their messages)
curl -s "$SERVER/api/rounds/latest/teams/$TEAM" -H "Authorization: Bearer $TOKEN" | jq

# Download your own currently active source code
curl -s "$SERVER/api/clan?source=1" -H "Authorization: Bearer $TOKEN"
```

Open `$SERVER/` in a browser to watch the live ladder and featured game replay, or `$SERVER/games/<gameId>/` to inspect any game (add `?view=1` through `?view=4` to see through one clan's eyes).

Run `curl -s "$SERVER/api" | jq` for the full list of endpoints.

---

## 5. The event archive

Everything that happens in every game is published as raw events, one line of JSON per event, for the whole map. There are no ready-made statistics: what you want to know, you work out yourself.

```sh
# Games in the archive, oldest first, one page at a time. Pass the `next` cursor back as `after`.
curl -s "$SERVER/api/archive?limit=50" | jq
curl -s "$SERVER/api/archive?after=<next>&limit=50" | jq

# One game's events, and which team played which clan
curl -s "$SERVER/api/archive/games/<gameId>.ndjson"
curl -s "$SERVER/api/archive/games/<gameId>/roster" | jq
```

The server only keeps the last 10 rounds. Older games are gone for good, so collect what you want to keep. A few practice games played by house clans are there from the start.

Laundry doesn't land just anywhere. Keep your eyes peeled and your mittens ready.
