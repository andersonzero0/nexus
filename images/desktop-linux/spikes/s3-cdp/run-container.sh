#!/usr/bin/env bash
# Starts the prototype desktop under the contract's hardening invariants. $1 = name, $2 = extra docker args, env CHROMIUM_FLAGS optional.
set -euo pipefail
NAME="${1:?name}"; shift || true
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --network "${NETWORK:-nexus-env-spike}" \
  --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add KILL --cap-add SETFCAP --cap-add FSETID \
  --security-opt no-new-privileges --pids-limit 2048 --memory 4g --memory-swap 4g --shm-size 1g --cpus 2 \
  -e PUID=1000 -e PGID=1000 -e CUSTOM_USER=nexus -e PASSWORD=spike-pass-123 -e HARDEN_DESKTOP=true -e SELKIES_ENABLE_CLIPBOARD=false -e SELKIES_FILE_TRANSFERS=none \
  ${CHROMIUM_FLAGS:+-e CHROMIUM_FLAGS="$CHROMIUM_FLAGS"} "$@" nexus-desktop-linux:proto
