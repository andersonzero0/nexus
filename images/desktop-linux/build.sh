#!/usr/bin/env bash
# Builds the linux-desktop template image and records its identity (T139).
#   pnpm images:build desktop-linux      (the argument is optional; only desktop-linux exists today)
# Prints progress lines (the environment runtime streams them as image_progress events) and exits non-zero on failure.
set -euo pipefail

TEMPLATE="${1:-desktop-linux}"
if [[ "$TEMPLATE" != "desktop-linux" ]]; then
  echo "unknown template '$TEMPLATE' (available: desktop-linux)" >&2
  exit 2
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
REF="${NEXUS_DESKTOP_IMAGE_REF:-nexus-desktop-linux:1.0.0}"
LOCK="$HERE/image.lock.json"

echo "[1/3] bundling env-agent"
( cd "$ROOT" && pnpm --silent --filter @nexus/env-agent build )
[[ -s "$ROOT/images/env-agent/dist/env-agent.mjs" ]] || { echo "env-agent bundle missing" >&2; exit 1; }

echo "[2/3] building $REF"
# --build-context hands the bundle to the Dockerfile without widening the main context.
docker build --progress=plain \
  --build-context "agent=$ROOT/images/env-agent/dist" \
  -t "$REF" -f "$HERE/Dockerfile" "$HERE"

echo "[3/3] recording image identity"
IMAGE_ID="$(docker image inspect "$REF" --format '{{.Id}}')"
[[ "$IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "unexpected image id '$IMAGE_ID'" >&2; exit 1; }
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
printf '{\n  "template": "linux-desktop",\n  "ref": "%s",\n  "digest": "%s",\n  "builtAt": "%s"\n}\n' "$REF" "$IMAGE_ID" "$BUILT_AT" > "$LOCK.tmp"
mv "$LOCK.tmp" "$LOCK"
echo "ready $REF $IMAGE_ID"
