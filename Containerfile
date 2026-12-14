# The server as a container image: the HTTP API, the round scheduler, the lobby
# and the replay viewer, which are one Deno process (serve.ts). The sandboxed
# clan processes it starts run the same deno binary, inside this container.
#
#   podman build -t underpants-game .
#   podman run --rm -p 8080:8080 -v underpants-data:/data underpants-game
#
# Docker builds it too, with `docker build -f Containerfile -t underpants-game .`.
# The image is built where it runs, on the laptop or on the server. It is not
# pushed to a registry.
#
# There is no build step. The image is the Deno runtime plus the source files
# the server imports, and .dockerignore lists which those are.

# Keep in step with mise.toml. Clans run on this binary, so a different Deno
# here means different timing and a different sandbox from a local game.
ARG DENO_VERSION=2.9.8
FROM denoland/deno:${DENO_VERSION}

# Submissions, rounds and replays. Mount a volume here to keep them.
RUN mkdir /data && chown deno:deno /data
VOLUME /data

WORKDIR /app
COPY . .

# The official image's unprivileged user (uid 1993).
USER deno

# Load every module once. This fails the build if an import does not resolve,
# and proves that the server needs nothing from the network when it runs.
RUN deno cache serve.ts runner/host.ts

EXPOSE 8080

# The permissions live here and the server's own flags in CMD, so that
# `podman run <image> <flags>` replaces the flags only.
# These are the permissions of `deno task serve` in deno.json.
ENTRYPOINT ["/tini", "--", "deno", "run", \
  "--allow-read", "--allow-write", "--allow-run", "--allow-net", \
  "--allow-env=UNDERPANTS_ADMIN_TOKEN,UNDERPANTS_JOIN_CODE,UNDERPANTS_SHOW_JOIN_CODE,UNDERPANTS_VIEWER_NEEDS_LOGIN", \
  "serve.ts"]

# No demo teams: their tokens are in the source, and this may face the internet.
# Teams register themselves (POST /api/teams), or come from --teams, --team or
# the admin API (UNDERPANTS_ADMIN_TOKEN). Facing the internet, add --join-code.
CMD ["--host", "0.0.0.0", "--data", "/data", "--no-demo-teams"]
