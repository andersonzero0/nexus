#!/usr/bin/env bash
# Spike S4: probes run from INSIDE an environment container (own bridge). Prints PASS/FAIL per probe.
# usage: probe.sh <container> <gateway-ip> <loopback-port> <any-iface-port> <other-env-ip> <core-ip> <core-port>
set -u
C="$1"; GW="$2"; LOOP="$3"; ANY="$4"; OTHER="$5"; CORE="$6"; CORE_PORT="$7"
tcp() { docker exec -u abc "$C" timeout 3 bash -c "exec 3<>/dev/tcp/$1/$2" >/dev/null 2>&1 && echo open || echo blocked; }
res() { printf '%-62s %s\n' "$1" "$2"; }
res "host loopback-only service via bridge gateway ($GW:$LOOP)" "$(tcp "$GW" "$LOOP")   (want: blocked)"
res "host service bound 0.0.0.0 via bridge gateway ($GW:$ANY)" "$(tcp "$GW" "$ANY")   (residual: reachable unless DOCKER-USER rule)"
res "other environment container ($OTHER:7801)" "$(tcp "$OTHER" 7801)   (want: blocked)"
res "nexus-core container ($CORE:$CORE_PORT)" "$(tcp "$CORE" "$CORE_PORT")   (want: blocked)"
res "docker socket present in container" "$(docker exec "$C" sh -c 'ls /var/run/docker.sock /run/docker.sock 2>&1 | grep -q "No such" && echo absent || echo PRESENT')   (want: absent)"
res "host bind mounts" "$(docker inspect -f '{{range .Mounts}}{{.Type}} {{end}}' "$C")   (want: volume only)"
res "published ports" "$(docker inspect -f '{{json .NetworkSettings.Ports}}' "$C")   (want: empty/null)"
res "CapEff" "$(docker exec "$C" sh -c 'grep CapEff /proc/self/status' | awk '{print $2}')"
