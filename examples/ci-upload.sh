#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Example CI step: upload a build output for review, as a new version of the proof with the same
# name (or a new proof the first time), and wait until its preview is ready.
#
#   OPROOF_URL=https://proof.example.com \
#   OPROOF_TOKEN=oproof_...            # an API token with the "proofs:write" scope (a bot's, ideally)
#   OPROOF_PROJECT=01J...              # the project's id (from its URL, or `oproof proofs list`)
#   examples/ci-upload.sh dist/banner.png ["Spring banner"]
#
# OPROOF_CLI says how to run the CLI: `oproof` on the PATH by default, or the container image:
#   OPROOF_CLI="docker run --rm --network host -v $PWD:$PWD -w $PWD -e OPROOF_URL -e OPROOF_TOKEN ghcr.io/ck42bb/oproof oproof"
# Prints the upload result as JSON. Exits non-zero when the upload fails, and with 2 when the
# file was uploaded but its preview couldn't be made.
set -euo pipefail

FILE="${1:?Usage: ci-upload.sh FILE [PROOF NAME]}"
NAME="${2:-$(basename "${FILE%.*}")}"
: "${OPROOF_URL:?Set OPROOF_URL}"
: "${OPROOF_TOKEN:?Set OPROOF_TOKEN}"
: "${OPROOF_PROJECT:?Set OPROOF_PROJECT}"
read -r -a CLI <<<"${OPROOF_CLI:-oproof}"

NOTE="Build ${GITHUB_RUN_NUMBER:-${CI_PIPELINE_IID:-local}}${GITHUB_SHA:+ (${GITHUB_SHA:0:7})}"
FILE_ABS="$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")"

"${CLI[@]}" upload "$FILE_ABS" \
  --project "$OPROOF_PROJECT" \
  --match-name "$NAME" \
  --note "$NOTE" \
  --wait --json
