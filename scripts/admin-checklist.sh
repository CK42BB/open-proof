#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Runs the admin checklist (docs/admin-guide.md#admin-checklist) non-interactively:
# fresh instance → doctor → demo content with a decision → admin → start and sign in →
# backup (while running) → restore into a fresh instance → sign in there → export →
# import into another fresh instance → identical decision records → migrate is a no-op →
# a CI script uploads two versions through the CLI with an API token (M5 exit test).
#
#   scripts/admin-checklist.sh            against the Docker image ($OPROOF_IMAGE, default oproof:checklist)
#   scripts/admin-checklist.sh --local    against apps/server/dist (run `pnpm build` first), temp data dirs
#
# Exits non-zero on the first failure.
set -euo pipefail

MODE=docker
[[ "${1:-}" == "--local" ]] && MODE=local
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${OPROOF_IMAGE:-oproof:checklist}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/admin-checklist.XXXXXX")"
chmod 777 "$WORK" # the container's user writes archives here
RUN_ID="chk$$"
ADMIN_EMAIL="admin@checklist.example"
ADMIN_PASSWORD="checklist-password-42"
PORT_A=18181
PORT_B=18182

step() { printf '\n==> %s\n' "$*"; }
die() {
  printf 'FAILED: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  set +e
  if [[ $MODE == docker ]]; then
    docker rm -f "$RUN_ID-a" "$RUN_ID-b" >/dev/null 2>&1
    docker volume rm "$RUN_ID-a" "$RUN_ID-b" "$RUN_ID-c" >/dev/null 2>&1
  else
    for f in "$WORK"/pid-*; do [[ -f $f ]] && kill "$(cat "$f")" 2>/dev/null; done
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# cli INSTANCE ARGS...: run the admin CLI against instance a, b or c.
# Archive paths are given relative to the work directory.
cli() {
  local inst="$1"
  shift
  if [[ $MODE == docker ]]; then
    local args=()
    for a in "$@"; do args+=("${a//@WORK@//work}"); done
    docker run --rm -v "$RUN_ID-$inst:/data" -v "$WORK:/work" \
      -e OPROOF_PUBLIC_URL=http://localhost:8081 "$IMAGE" oproof "${args[@]}"
  else
    local args=()
    for a in "$@"; do args+=("${a//@WORK@/$WORK}"); done
    env -u DATABASE_URL OPROOF_DATA_DIR="$WORK/$inst" OPROOF_LOG_LEVEL=warn \
      node "$ROOT/apps/server/dist/cli.js" "${args[@]}"
  fi
}

# serve INSTANCE PORT: start the server and wait until /readyz answers.
serve() {
  local inst="$1" port="$2"
  if [[ $MODE == docker ]]; then
    docker run -d --name "$RUN_ID-$inst" -v "$RUN_ID-$inst:/data" -p "127.0.0.1:$port:8081" \
      -e OPROOF_PUBLIC_URL="http://localhost:$port" "$IMAGE" >/dev/null
  else
    env -u DATABASE_URL OPROOF_DATA_DIR="$WORK/$inst" OPROOF_LOG_LEVEL=warn PORT="$port" \
      HOST=127.0.0.1 OPROOF_PUBLIC_URL="http://localhost:$port" \
      node "$ROOT/apps/server/dist/index.js" >"$WORK/server-$inst.log" 2>&1 &
    echo "$!" >"$WORK/pid-$inst"
  fi
  for _ in $(seq 1 60); do
    if curl -sf "http://127.0.0.1:$port/readyz" >/dev/null; then return 0; fi
    sleep 1
  done
  [[ $MODE == docker ]] && docker logs "$RUN_ID-$inst" >&2
  [[ $MODE == local ]] && cat "$WORK/server-$inst.log" >&2
  die "server $inst did not become ready on port $port"
}

stop() {
  local inst="$1"
  if [[ $MODE == docker ]]; then
    docker rm -f "$RUN_ID-$inst" >/dev/null
  else
    local pid
    pid="$(cat "$WORK/pid-$inst")"
    kill "$pid" && wait "$pid" 2>/dev/null || true
    rm -f "$WORK/pid-$inst"
  fi
}

sign_in() {
  local port="$1"
  local status
  status=$(curl -s -o "$WORK/login.json" -w '%{http_code}' -X POST \
    -H 'content-type: application/json' \
    -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" \
    "http://127.0.0.1:$port/api/v1/auth/login")
  [[ $status == 200 ]] || die "sign-in on port $port returned HTTP $status: $(cat "$WORK/login.json")"
}

# decisions ARCHIVE: every decision record in an export, sorted, one JSON object per line.
decisions() {
  local dir="$WORK/x-$(basename "$1" .tar.gz)"
  mkdir -p "$dir"
  if [[ $MODE == docker ]]; then
    # Archives are private to the container's user (they hold everything); let the host read
    # this one to compare it. The image has node, so no extra tools are assumed.
    docker run --rm -v "$WORK:/work" --entrypoint node "$IMAGE" \
      -e "require('fs').chmodSync('/work/$1', 0o644)"
  fi
  tar -xzf "$WORK/$1" -C "$dir"
  node -e '
    const fs = require("fs"), path = require("path");
    const root = path.join(process.argv[1], "projects");
    const rows = [];
    for (const p of fs.readdirSync(root)) {
      const f = path.join(root, p, "decisions.jsonl");
      if (fs.existsSync(f)) for (const l of fs.readFileSync(f, "utf8").split("\n")) if (l) rows.push(l);
    }
    console.log(rows.sort().join("\n"));
  ' "$dir"
}

if [[ $MODE == docker ]]; then
  docker image inspect "$IMAGE" >/dev/null || die "image $IMAGE not found (docker build -f deploy/Dockerfile -t $IMAGE .)"
  docker volume create "$RUN_ID-a" >/dev/null
  docker volume create "$RUN_ID-b" >/dev/null
  docker volume create "$RUN_ID-c" >/dev/null
else
  [[ -f "$ROOT/apps/server/dist/cli.js" ]] || die "run pnpm build first"
fi
echo "Admin checklist ($MODE mode), work directory $WORK"

step '1. doctor passes on a fresh instance'
cli a doctor

step '2. demo content (projects, versions, comments, a guest and a decision)'
cli a seed-demo --password "$ADMIN_PASSWORD"

step '3. create an admin'
cli a create-admin --email "$ADMIN_EMAIL" --name 'Checklist Admin' --password "$ADMIN_PASSWORD"

step '4. start the server, /readyz answers, the admin signs in'
serve a "$PORT_A"
sign_in "$PORT_A"

step '5. back up while the server runs'
cli a backup --out @WORK@/backup.tar.gz
stop a

step '6. restore into a fresh instance; it starts and the admin signs in'
cli b restore @WORK@/backup.tar.gz
if cli b restore @WORK@/backup.tar.gz 2>/dev/null; then die 'restore into a non-empty instance should be refused'; fi
cli b doctor
serve b "$PORT_B"
sign_in "$PORT_B"
stop b

step '7. export, import into another fresh instance, export again'
cli a export --out @WORK@/export-a.tar.gz
cli c import @WORK@/export-a.tar.gz
cli c import @WORK@/export-a.tar.gz # a second import skips what is already there
cli c export --out @WORK@/export-c.tar.gz

step '8. the decision records are identical'
decisions export-a.tar.gz >"$WORK/decisions-a.jsonl"
decisions export-c.tar.gz >"$WORK/decisions-c.jsonl"
[[ -s "$WORK/decisions-a.jsonl" ]] || die 'the export has no decision records'
diff -u "$WORK/decisions-a.jsonl" "$WORK/decisions-c.jsonl" || die 'decision records differ after import'
echo "$(wc -l <"$WORK/decisions-a.jsonl" | tr -d ' ') decision record(s) identical"

step '9. upgrade: migrations are applied and idempotent'
cli b migrate

step '10. a CI script uploads versions through the CLI with an API token'
serve a "$PORT_A"
JAR="$WORK/cookies"
curl -sf -c "$JAR" -o /dev/null -X POST -H 'content-type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" \
  "http://127.0.0.1:$PORT_A/api/v1/auth/login" || die 'sign-in failed'
api() { curl -sf -b "$JAR" -H 'X-Suite-CSRF: 1' -H 'content-type: application/json' "$@"; }
PROJECT=$(api -X POST -d '{"name":"CI uploads"}' "http://127.0.0.1:$PORT_A/api/v1/projects" |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).id))')
TOKEN=$(api -X POST -d '{"name":"CI","scopes":["proofs:write"],"expiresInDays":1}' \
  "http://127.0.0.1:$PORT_A/api/v1/tokens" |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).token))')
[[ -n $PROJECT && -n $TOKEN ]] || die 'could not create a project and a token'
# Two "builds" of a 2×2 PNG (red, then blue).
png() { node -e 'require("fs").writeFileSync(process.argv[2], Buffer.from(process.argv[1], "base64"))' "$1" "$WORK/banner.png"; }
png iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWM4oaFxQkODAUIBACEuBGGj1lj9AAAAAElFTkSuQmCC
if [[ $MODE == docker ]]; then
  CI_CLI="docker run --rm --network host -v $WORK:$WORK -w $WORK -e OPROOF_URL -e OPROOF_TOKEN $IMAGE oproof"
else
  CI_CLI="node $ROOT/apps/server/dist/cli.js"
fi
run_ci() {
  OPROOF_URL="http://127.0.0.1:$PORT_A" OPROOF_TOKEN="$TOKEN" OPROOF_PROJECT="$PROJECT" \
    OPROOF_CLI="$CI_CLI" GITHUB_RUN_NUMBER="$1" "$ROOT/examples/ci-upload.sh" "$WORK/banner.png" 'Spring banner'
}
first=$(run_ci 1) || die "first CI upload failed: $first"
png iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWPQ0DihoXGCAUIBABwuBGEfKWxEAAAAAElFTkSuQmCC
second=$(run_ci 2) || die "second CI upload failed: $second"
node -e '
  const [a, b] = process.argv.slice(1).map((s) => JSON.parse(s));
  if (a.versionNumber !== 1 || b.versionNumber !== 2) throw new Error("expected versions 1 and 2");
  if (a.proofId !== b.proofId) throw new Error("the second upload made a new proof");
  if (a.renderStatus !== "ready" || b.renderStatus !== "ready") throw new Error("preview not ready");
  console.log("Versions 1 and 2 of " + a.url + " uploaded and prepared");
' "$first" "$second" || die 'CI uploads did not produce two versions of one proof'
stop a

printf '\nAdmin checklist passed (%s mode).\n' "$MODE"
